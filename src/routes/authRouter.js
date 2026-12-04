const express = require("express");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { authAttempt, authBlocked } = require("../metrics.js");
const jwt = require("jsonwebtoken");
const config = require("../config.js");
const { asyncHandler, StatusCodeError } = require("../endpointHelper.js");
const { DB, Role } = require("../database/database.js");
const { passwordProblem } = require("../passwordPolicy.js");
const { emailProblem, nameProblem } = require("../userInput.js");

// Tokens stop working after this long, even if nobody logs out (V16).
const TOKEN_LIFETIME = config.jwtExpiresIn ?? "1d";

// Failed logins allowed in each 15 minute window before answering 429 (V9).
// Successful logins don't count. Three counts, so that an attacker's failures
// block the attacker, not the account's owner (N5):
//
// | Key           | Limit | Stops                                             |
// | ------------- | ----- | ------------------------------------------------- |
// | IP            | 30    | one client trying a few passwords on many accounts |
// | account       | 100   | many clients guessing one account (backstop)      |
// | account + IP  | 10    | one client guessing one account                   |
//
// A blocked request doesn't count toward the others, so each IP adds at most 10
// failures to an account: tripping the backstop takes 10 IPs. With the password
// rules, 100 guesses per 15 minutes can't realistically find a password.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

// The client's address. ipKeyGenerator groups an IPv6 /56 together, because one
// person usually controls a whole block of IPv6 addresses.
const clientKey = (req) => `ip:${ipKeyGenerator(req.ip)}`;

// Failures are counted per account, not per spelling of the email. MySQL
// matches emails ignoring case and accents, so counting the typed text let
// "víctim@…" get 10 more guesses at "victim@…" (N3). Asking MySQL which
// account it is makes every spelling it accepts share one count.
function accountKey(req) {
  // Several limiters ask for it, so look the account up once per request
  req.rateLimitAccountKey ??= lookUpAccountKey(req);
  return req.rateLimitAccountKey;
}

async function lookUpAccountKey(req) {
  // A password check on an account's own route (PUT /api/user/:userId)
  if (req.params?.userId !== undefined) {
    return `account:${Number(req.params.userId)}`;
  }
  const email = req.body?.email;
  if (typeof email !== "string" || !email) {
    return "account:none"; // the login itself rejects these
  }
  const userId = await DB.getUserIdByEmail(email);
  // No account to protect: count the text, so the per-IP limit isn't the only one
  return userId ? `account:${userId}` : `email:${email.toLowerCase()}`;
}
const loginLimiters = [
  { limit: 30, keyGenerator: clientKey },
  { limit: 100, keyGenerator: accountKey },
  {
    limit: 10,
    keyGenerator: async (req) => `${await accountKey(req)}|${clientKey(req)}`,
  },
].map(({ limit, keyGenerator }) =>
  rateLimit({
    windowMs: LOGIN_WINDOW_MS,
    limit,
    keyGenerator,
    // Only a wrong password counts: 404 from login, 401 from a password check
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => ![401, 404].includes(res.statusCode),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // Counted apart from failures: no password was checked, so it isn't a
    // guess. This also covers blocked password changes (PUT /api/user).
    handler: (req, res) => {
      authBlocked();
      res.status(429).json({ message: "too many failed logins, try again later" });
    },
  }),
);

// New accounts allowed per IP per hour (N4). Each one costs about 170 ms of
// bcrypt work, so unlimited signups could keep the server busy, and every
// attempt counts, so registration can't check emails in bulk either (N6).
// Off in tests, which register many users from one address.
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  keyGenerator: clientKey,
  skip: () => process.env.NODE_ENV === "test",
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (req, res) => {
    res
      .status(429)
      .json({ message: "too many new accounts from this address, try again later" });
  },
});

const authRouter = express.Router();

authRouter.docs = [
  {
    method: "POST",
    path: "/api/auth",
    description: "Register a new user",
    example: `curl -X POST localhost:3000/api/auth -d '{"name":"pizza diner", "email":"d@jwt.com", "password":"a long diner password"}' -H 'Content-Type: application/json'`,
    response: {
      user: {
        id: 2,
        name: "pizza diner",
        email: "d@jwt.com",
        roles: [{ role: "diner" }],
      },
      token: "tttttt",
    },
  },
  {
    method: "PUT",
    path: "/api/auth",
    description: "Login existing user",
    example: `curl -X PUT localhost:3000/api/auth -d '{"email":"admin@example.com", "password":"your long password"}' -H 'Content-Type: application/json'`,
    response: {
      user: {
        id: 1,
        name: "常用名字",
        email: "admin@example.com",
        roles: [{ role: "admin" }],
      },
      token: "tttttt",
    },
  },
  {
    method: "DELETE",
    path: "/api/auth",
    requiresAuth: true,
    description: "Logout a user",
    example: `curl -X DELETE localhost:3000/api/auth -H 'Authorization: Bearer tttttt'`,
    response: { message: "logout successful" },
  },
];

async function setAuthUser(req, res, next) {
  const token = readAuthToken(req);
  if (token) {
    try {
      // Check the database to make sure the token hasn't been logged out.
      if (await DB.isLoggedIn(token)) {
        const claims = jwt.verify(token, config.jwtSecret, {
          algorithms: ["HS256"],
        });
        // Roles come from the database, not the token, so a removed role
        // stops working right away (V16).
        req.user = await DB.getUserById(claims.id);
        req.user.isRole = (role) =>
          !!req.user.roles.find((r) => r.role === role);
      }
    } catch {
      req.user = null;
    }
  }
  next();
}

// Authenticate token
authRouter.authenticateToken = (req, res, next) => {
  if (!req.user) {
    return res.status(401).send({ message: "unauthorized" });
  }
  next();
};

// register
authRouter.post(
  "/",
  registrationLimiter,
  asyncHandler(async (req, res) => {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res
        .status(400)
        .json({ message: "name, email, and password are required" });
    }
    const problem =
      nameProblem(name) ??
      emailProblem(email) ??
      passwordProblem(password, { email, name });
    if (problem) {
      throw new StatusCodeError(problem, 400);
    }
    const user = await DB.addUser({
      name,
      email,
      password,
      roles: [{ role: Role.Diner }],
    });
    const auth = await setAuth(user);
    res.json({ user: user, token: auth });
  }),
);

// login
authRouter.put(
  "/",
  ...loginLimiters,
  asyncHandler(async (req, res) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        throw new StatusCodeError("email and password are required", 400);
      }
      const user = await DB.getUser(email, password);
      const auth = await setAuth(user);
      authAttempt(true);
      res.json({ user: user, token: auth });
    } catch (e) {
      authAttempt(false);
      throw e;
    }
  }),
);

// logout
authRouter.delete(
  "/",
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    await clearAuth(req);
    res.json({ message: "logout successful" });
  }),
);

async function setAuth(user) {
  const token = jwt.sign(user, config.jwtSecret, {
    algorithm: "HS256",
    expiresIn: TOKEN_LIFETIME,
  });
  // Stored with the session, so the database can drop it once it expires (N4)
  await DB.loginUser(user.id, token, jwt.decode(token).exp);
  return token;
}

async function clearAuth(req) {
  const token = readAuthToken(req);
  if (token) {
    await DB.logoutUser(token);
  }
}

function readAuthToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    return authHeader.split(" ")[1];
  }
  return null;
}

// Wrong passwords anywhere (logins and the current-password check when changing
// a password or email) share these limits, so neither can be used to guess more.
const passwordLimiters = loginLimiters;

module.exports = { authRouter, setAuthUser, setAuth, passwordLimiters };

// N4 and N5: registration limits, and login limits that an attacker can't use
// to lock someone else out. Different clients are simulated with X-Forwarded-For.
const request = require("supertest");
const app = require("../service");
const { DB, Role } = require("../database/database.js");
const config = require("../config.js");

const dbHost = config.db.connection.host;
if (!["127.0.0.1", "localhost"].includes(dbHost)) {
  throw new Error(
    `Refusing to run tests against non-local database host: ${dbHost}`,
  );
}

const randomName = () => Math.random().toString(36).substring(2, 12);
// Every test gets its own made-up IPs, so the counts don't mix between tests
const randomIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const created = [];

beforeAll(() => {
  // Read the client IP from X-Forwarded-For, as behind the load balancer
  app.set("trust proxy", true);
});

afterAll(async () => {
  for (const id of created) await DB.deleteUser(id);
  await DB.close();
});

async function newAccount() {
  const account = {
    name: "rate limited",
    email: `${randomName()}@test.com`,
    password: "a long account password",
  };
  account.id = (await DB.addUser({ ...account, roles: [{ role: Role.Diner }] })).id;
  created.push(account.id);
  return account;
}

const login = (ip, email, password) =>
  request(app)
    .put("/api/auth")
    .set("X-Forwarded-For", ip)
    .send({ email, password });

// ---- N5: an attacker's failures only block the attacker ----

test("10 failures from one IP block that IP, not the account's owner", async () => {
  const victim = await newAccount();
  const other = await newAccount();
  const attacker = randomIp();

  for (let i = 0; i < 10; i++) {
    expect((await login(attacker, victim.email, "a wrong guess")).status).toBe(404);
  }

  // the attacker can't keep guessing, not even with the right password
  expect((await login(attacker, victim.email, "a wrong guess")).status).toBe(429);
  expect((await login(attacker, victim.email, victim.password)).status).toBe(429);
  // the owner, on another IP, logs in fine
  expect((await login(randomIp(), victim.email, victim.password)).status).toBe(200);
  // and the attacker's IP isn't banned from other accounts
  expect((await login(attacker, other.email, other.password)).status).toBe(200);
});

test("failures from many IPs on one account hit the backstop", async () => {
  const victim = await newAccount();

  // 10 IPs, 10 failures each: the most each IP can add before it's blocked
  for (let ip = 0; ip < 10; ip++) {
    const address = randomIp();
    for (let i = 0; i < 10; i++) {
      expect((await login(address, victim.email, "a wrong guess")).status).toBe(404);
    }
  }

  expect((await login(randomIp(), victim.email, victim.password)).status).toBe(429);
}, 60000);

test("one IP failing on many accounts hits the per-IP limit", async () => {
  const attacker = randomIp();
  for (let i = 0; i < 30; i++) {
    await login(attacker, `${randomName()}@test.com`, "a wrong guess");
  }
  const account = await newAccount();

  expect((await login(attacker, account.email, account.password)).status).toBe(429);
});

// ---- N4: registration ----

describe("registration", () => {
  // The registration limit is off in the other test files (NODE_ENV=test),
  // because they register many users from one address.
  beforeAll(() => {
    process.env.NODE_ENV = "rate-limit-test";
  });
  afterAll(() => {
    process.env.NODE_ENV = "test";
  });

  const register = (ip) =>
    request(app)
      .post("/api/auth")
      .set("X-Forwarded-For", ip)
      .send({
        name: "new diner",
        email: `${randomName()}@test.com`,
        password: "a long registration password",
      });

  test("is limited to 10 an hour per IP", async () => {
    const ip = randomIp();
    for (let i = 0; i < 10; i++) {
      const res = await register(ip);
      expect(res.status).toBe(200);
      created.push(res.body.user.id);
    }

    const blocked = await register(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ message: "too many new accounts from this address, try again later" });

    // someone else can still register
    const other = await register(randomIp());
    expect(other.status).toBe(200);
    created.push(other.body.user.id);
  });

  test("rejected registrations count too, so emails can't be checked in bulk", async () => {
    const ip = randomIp();
    const existing = await newAccount();
    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post("/api/auth")
        .set("X-Forwarded-For", ip)
        .send({ name: "probe", email: existing.email, password: "a long probing password" });
      expect(res.status).toBe(409);
    }

    expect((await register(ip)).status).toBe(429);
  });
});

// ---- N4: expired sessions are removed ----

test("expired sessions are deleted and stop working", async () => {
  const account = await newAccount();
  const loginRes = await login(randomIp(), account.email, account.password);
  const token = loginRes.body.token;
  const signature = token.split(".")[2];

  // Pretend the session expired an hour ago
  const connection = await DB.getConnection();
  try {
    await connection.execute(
      "UPDATE auth SET expiresAt = NOW() - INTERVAL 1 HOUR WHERE token=?",
      [signature],
    );
  } finally {
    connection.release();
  }
  expect(await DB.isLoggedIn(token)).toBe(false);

  // The next login by anyone cleans it up. (Another account: logging the same
  // one in within the same second would make the identical token again.)
  const someoneElse = await newAccount();
  await login(randomIp(), someoneElse.email, someoneElse.password);
  const check = await DB.getConnection();
  try {
    const [rows] = await check.execute("SELECT token FROM auth WHERE token=?", [signature]);
    expect(rows).toEqual([]);
  } finally {
    check.release();
  }
});

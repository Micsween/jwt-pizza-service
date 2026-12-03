const request = require("supertest");
const app = require("../service");
const { DB, Role } = require("../database/database.js");
const config = require("../config.js");
const testUser = {
  name: "pizza diner",
  email: "reg@test.com",
  password: "a long diner password",
};
const testAdmin = {
  name: "admin",
  email: "admin@test.com",
  password: "a long admin password",
};

const dbHost = config.db.connection.host;
if (!["127.0.0.1", "localhost"].includes(dbHost)) {
  throw new Error(
    `Refusing to run tests against non-local database host: ${dbHost}`,
  );
  //claude recommended this and I actually think its a great idea
}

function randomName() {
  return Math.random().toString(36).substring(2, 12);
}

let testUserId;
let testAdminAuthToken;

beforeAll(async () => {
  testUser.email = Math.random().toString(36).substring(2, 12) + "@test.com";
  const registerRes = await request(app).post("/api/auth").send(testUser);
  testUserId = registerRes.body.user.id;

  testAdmin.email = Math.random().toString(36).substring(2, 12) + "@admin.com";
  await DB.addUser({ ...testAdmin, roles: [{ role: Role.Admin }] });
  const adminRes = await request(app).put("/api/auth").send(testAdmin);
  testAdminAuthToken = adminRes.body.token;
});

afterAll(async () => {
  await DB.close();
});

//happy path 200
test("delete user", async () => {
  const deleteRes = await request(app)
    .delete(`/api/user/${testUserId}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);

  expect(deleteRes.status).toBe(200);
  expect(deleteRes.body).toEqual({ deleted: true });

  //the deleted user shouldn't be able to log in anymore
  const loginRes = await request(app).put("/api/auth").send(testUser);
  expect(loginRes.status).toBe(404);
  expect(loginRes.body.message).toBe("unknown user");

  //fix it
  const registerRes = await request(app).post("/api/auth").send(testUser);
  testUserId = registerRes.body.user.id;
});

//bad path 401

test("delete user unauthenticated", async () => {
  const deleteRes = await request(app)
    .delete(`/api/user/${testUserId}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}imabaddie`);

  expect(deleteRes.status).toBe(401);
  expect(deleteRes.body).toEqual({ message: "unauthorized" });

  //the user we tried to delete should still be able to login
  const loginRes = await request(app).put("/api/auth").send(testUser);
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.token).toMatch(
    /^[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*$/,
  );
});

test("list users unauthorized", async () => {
  const listUsersRes = await request(app).get("/api/user");
  expect(listUsersRes.status).toBe(401);
});

//happy path list user with name that exists
test("list users", async () => {
  //a random name so the search can only match the user we just registered
  const uniqueName = randomName();
  const [user] = await registerUser(uniqueName);
  const listUsersRes = await request(app)
    .get(`/api/user?page=1&limit=10&name=${uniqueName}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(listUsersRes.status).toBe(200);
  expect(listUsersRes.body.users).toEqual([
    {
      email: user.email,
      id: user.id,
      name: uniqueName,
      roles: [{ role: Role.Diner }],
    },
  ]);
  expect(listUsersRes.body.more).toBe(false);
  //delete the user we just made
  await request(app)
    .delete(`/api/user/${uniqueName}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
});

//happy path default page load
test("list users paginates at limit and reports more", async () => {
  //every user shares a random prefix so the wildcard search only matches the users made here
  const prefix = randomName();
  const registered = await Promise.all(
    Array.from({ length: 11 }, (_, i) => registerUser(`${prefix}${i}`)),
  );

  const listUsersRes = await request(app)
    .get(`/api/user?page=1&limit=10&name=${prefix}*`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(listUsersRes.status).toBe(200);
  expect(listUsersRes.body.users).toHaveLength(10);
  expect(listUsersRes.body.more).toBe(true);

  //delete the users we just made
  for (const [user] of registered) {
    const deleteRes = await request(app)
      .delete(`/api/user/${user.id}`)
      .set("Authorization", `Bearer ${testAdminAuthToken}`);
    expect(deleteRes.status).toBe(200);
  }
});

//happy path but the user doesn't exist
test("list users returns empty when no name matches", async () => {
  //a random name that was never registered, so nothing should match it
  const missingName = randomName();
  const listUsersRes = await request(app)
    .get(`/api/user?page=1&limit=10&name=${missingName}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(listUsersRes.status).toBe(200);
  expect(listUsersRes.body.users).toEqual([]);
  expect(listUsersRes.body.more).toBe(false);
});

//bad path 401 with an invalid token
test("list users as non-admin", async () => {
  const [user, userToken] = await registerUser(randomName());
  const listUsersRes = await request(app)
    .get(`/api/user?page=1&limit=10&name=*`)
    .set("Authorization", `Bearer ${userToken}imabaddie`);

  expect(listUsersRes.status).toBe(401);
  expect(listUsersRes.body).toEqual({ message: "unauthorized" });

  const deleteRes = await request(app)
    .delete(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(deleteRes.status).toBe(200);
});
//bad path 403 with valid token but not an admin
test("list users forbidden for non-admin", async () => {
  const [user, userToken] = await registerUser(randomName());
  const listUsersRes = await request(app)
    .get(`/api/user?page=1&limit=10&name=*`)
    .set("Authorization", `Bearer ${userToken}`);

  expect(listUsersRes.status).toBe(403);
  expect(listUsersRes.body).toEqual({ message: "unauthorized" });

  const deleteRes = await request(app)
    .delete(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(deleteRes.status).toBe(200);
});

// updateUser used to look the user up with no password (see V1), so make sure
// profile edits that leave the password alone still work
test("update user without changing the password", async () => {
  const [user, userToken] = await registerUser(randomName());
  const newName = randomName();

  const updateRes = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${userToken}`)
    .send({ name: newName, email: user.email });
  expect(updateRes.status).toBe(200);
  expect(updateRes.body.user).toEqual({
    id: user.id,
    name: newName,
    email: user.email,
    roles: [{ role: Role.Diner }],
  });

  // the returned token works, and the original password still logs in
  const meRes = await request(app)
    .get("/api/user/me")
    .set("Authorization", `Bearer ${updateRes.body.token}`);
  expect(meRes.body).toMatchObject({ id: user.id, name: newName });
  const loginRes = await request(app)
    .put("/api/auth")
    .send({ email: user.email, password: user.password });
  expect(loginRes.status).toBe(200);
});

test("update user password", async () => {
  const [user, userToken] = await registerUser(randomName());

  const updateRes = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${userToken}`)
    .send({
      email: user.email,
      password: "a long new password",
      currentPassword: user.password,
    });
  expect(updateRes.status).toBe(200);

  const login = (password) =>
    request(app).put("/api/auth").send({ email: user.email, password });
  expect((await login("a long new password")).status).toBe(200);
  expect((await login(user.password)).status).toBe(404);
});

// V16: a password change used to leave every old session working
test("changing the password logs out old sessions", async () => {
  const [user, oldToken] = await registerUser(randomName());

  const updateRes = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${oldToken}`)
    .send({ password: "a long new password", currentPassword: user.password });
  expect(updateRes.status).toBe(200);

  const me = (token) =>
    request(app).get("/api/user/me").set("Authorization", `Bearer ${token}`);
  expect((await me(oldToken)).status).toBe(401);
  // the token that came back with the change still works
  expect((await me(updateRes.body.token)).status).toBe(200);
});

test("tokens expire", async () => {
  const [, token] = await registerUser(randomName());
  const { iat, exp } = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  );
  expect(exp).toBeGreaterThan(iat);
});

// V4: name and email used to be pasted into the UPDATE statement
test("update user stores SQL in the name as plain text", async () => {
  const [user, userToken] = await registerUser(randomName());
  const [other] = await registerUser(randomName());
  const sneakyName = `x', email='${other.email}' WHERE id=${other.id} -- `;

  const updateRes = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${userToken}`)
    .send({ name: sneakyName });

  expect(updateRes.status).toBe(200);
  expect(updateRes.body.user).toMatchObject({ id: user.id, name: sneakyName, email: user.email });
  const otherNow = await DB.getUserById(other.id);
  expect(otherNow).toMatchObject({ name: other.name, email: other.email });
});

// V5: changing your email to someone else's used to return their account
test("update user can't take another user's email", async () => {
  const [user, userToken] = await registerUser(randomName());
  const [other] = await registerUser(randomName());

  const updateRes = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${userToken}`)
    .send({ email: other.email, currentPassword: user.password });

  expect(updateRes.status).toBe(409);
  expect(updateRes.body).toEqual({ message: "email is already in use" });
  expect(updateRes.body.token).toBeUndefined();
  expect((await DB.getUserById(user.id)).email).toBe(user.email);
});

test("register can't reuse an email", async () => {
  const [user] = await registerUser(randomName());

  const registerRes = await request(app)
    .post("/api/auth")
    .send({ name: "copycat", email: user.email, password: "a long imitation password" });

  expect(registerRes.status).toBe(409);
  expect(registerRes.body.token).toBeUndefined();
});

test("an admin updating someone else gets no token for them", async () => {
  const [user] = await registerUser(randomName());
  const newName = randomName();

  const updateRes = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`)
    .send({ name: newName });

  expect(updateRes.status).toBe(200);
  expect(updateRes.body.user).toMatchObject({ id: user.id, name: newName });
  expect(updateRes.body.token).toBeUndefined();
});

// V7, V13: page and limit used to go straight into the SQL text
test.each([
  ["limit", "limit=1 UNION SELECT password FROM user", "invalid limit"],
  ["limit", "limit=0", "invalid limit"],
  ["page", "page=abc", "invalid page"],
  ["page", "page=0", "invalid page"],
])("list users rejects a bad %s (%s)", async (_label, query, message) => {
  const listUsersRes = await request(app)
    .get(`/api/user?${query}`)
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(listUsersRes.status).toBe(400);
  expect(listUsersRes.body).toEqual({ message });
});

test("list users works without page and limit, and caps the limit", async () => {
  const defaultRes = await request(app)
    .get("/api/user")
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(defaultRes.status).toBe(200);
  expect(defaultRes.body.users.length).toBeLessThanOrEqual(10);

  const hugeRes = await request(app)
    .get("/api/user?limit=99999")
    .set("Authorization", `Bearer ${testAdminAuthToken}`);
  expect(hugeRes.status).toBe(200);
  expect(hugeRes.body.users.length).toBeLessThanOrEqual(100);
});

// N7: a stolen token alone used to be enough to change the password or email
describe("changing your own password or email needs the current password", () => {
  const update = (user, token, body) =>
    request(app)
      .put(`/api/user/${user.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);
  const canLogIn = async (email, password) =>
    (await request(app).put("/api/auth").send({ email, password })).status === 200;

  test.each([
    ["the password", () => ({ password: "an attacker chosen password" })],
    ["the email", () => ({ email: `${randomName()}@attacker.com` })],
  ])("changing %s without it is refused", async (_label, change) => {
    const [user, token] = await registerUser(randomName());

    const res = await update(user, token, change());

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "current password is required to change your password or email",
    });
    expect(await canLogIn(user.email, user.password)).toBe(true);
  });

  test("a wrong current password is refused", async () => {
    const [user, token] = await registerUser(randomName());

    const res = await update(user, token, {
      password: "an attacker chosen password",
      currentPassword: "a wrong guess at it",
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: "current password is incorrect" });
    expect(await canLogIn(user.email, user.password)).toBe(true);
  });

  test("changing the email works with it", async () => {
    const [user, token] = await registerUser(randomName());
    const newEmail = `${randomName()}@test.com`;

    const res = await update(user, token, { email: newEmail, currentPassword: user.password });

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(newEmail);
    expect(await canLogIn(newEmail, user.password)).toBe(true);
  });

  // What the frontend sends when only the name changes
  test("changing only the name doesn't need it", async () => {
    const [user, token] = await registerUser(randomName());

    const res = await update(user, token, { name: "new name", email: user.email });

    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe("new name");
  });

  test("an admin changing someone else's password doesn't need theirs", async () => {
    const [user] = await registerUser(randomName());

    const res = await request(app)
      .put(`/api/user/${user.id}`)
      .set("Authorization", `Bearer ${testAdminAuthToken}`)
      .send({ password: "an admin chosen password" });

    expect(res.status).toBe(200);
    expect(await canLogIn(user.email, "an admin chosen password")).toBe(true);
  });

  test("guessing the current password is rate limited like logins", async () => {
    const [user, token] = await registerUser(randomName());
    const guess = () =>
      update(user, token, { password: "an attacker chosen password", currentPassword: "a wrong guess" });

    for (let i = 0; i < 10; i++) {
      expect((await guess()).status).toBe(401);
    }
    expect((await guess()).status).toBe(429);
    // the guesses count toward the same limit as logins
    const loginRes = await request(app)
      .put("/api/auth")
      .send({ email: user.email, password: user.password });
    expect(loginRes.status).toBe(429);
  });

  test("someone else's forbidden updates don't lock the account", async () => {
    const [victim] = await registerUser(randomName());
    const [, attackerToken] = await registerUser(randomName());

    for (let i = 0; i < 15; i++) {
      const res = await update(victim, attackerToken, {
        password: "an attacker chosen password",
        currentPassword: "a wrong guess",
      });
      expect(res.status).toBe(403);
    }
    expect(await canLogIn(victim.email, victim.password)).toBe(true);
  });
});

async function registerUser(name = "pizza diner") {
  const testUser = {
    name,
    email: `${randomName()}@test.com`,
    password: "a long diner password",
  };
  const registerRes = await request(app).post("/api/auth").send(testUser);
  registerRes.body.user.password = testUser.password;

  return [registerRes.body.user, registerRes.body.token];
}
//Return a list of users
// Handle the pagination of the list
// Handle the name filter

const request = require("supertest");
const app = require("../service");
const { DB } = require("../database/database.js");
const config = require("../config.js");
const { passwordProblem, MIN_CHARACTERS, MAX_BYTES } = require("../passwordPolicy.js");

const dbHost = config.db.connection.host;
if (!["127.0.0.1", "localhost"].includes(dbHost)) {
  throw new Error(
    `Refusing to run tests against non-local database host: ${dbHost}`,
  );
}

const randomName = () => Math.random().toString(36).substring(2, 12);

afterAll(async () => {
  await DB.close();
});

// ---- the rules (NIST SP 800-63B) ----

test.each([
  ["a long passphrase", "correct horse battery pizza"],
  ["exactly the minimum", "x".repeat(MIN_CHARACTERS - 1) + "y"],
  ["exactly the byte limit", "ab".repeat(MAX_BYTES / 2)],
  ["spaces and symbols", "  my pizza is 🍕 hot!  "],
  ["no digits or capitals (no composition rules)", "lowercase words only here"],
  ["15 characters that are 3 bytes each", "常用名字常用名字常用名字常用名"],
])("accepts %s", (_label, password) => {
  expect(passwordProblem(password)).toBeNull();
});

test.each([
  ["a number", 1234567890123456, "password must be text"],
  ["an array", ["a long diner password"], "password must be text"],
  ["an object", { toString: () => "a long diner password" }, "password must be text"],
  ["null", null, "password must be text"],
  ["one character", "1", `password must be at least ${MIN_CHARACTERS} characters`],
  ["14 characters", "abcdefghij1234", `password must be at least ${MIN_CHARACTERS} characters`],
  // 14 characters, even though it's 28 bytes: length is counted in characters
  ["14 two-byte characters", "é".repeat(14), `password must be at least ${MIN_CHARACTERS} characters`],
  ["73 bytes", "a".repeat(41) + "b".repeat(32), "password must be at most"],
  // 25 characters, but 75 bytes: bcrypt would ignore the end
  ["25 three-byte characters", "常".repeat(24) + "用", "password must be at most"],
  ["a common password", "passwordpassword", "password is too common"],
  ["a common password in disguise", "Pássword Password!", "password is too common"],
  ["a keyboard row", "qwertyuiopasdfgh", "password is too common"],
  ["the service's name", "JWT pizza JWT pizza", "password is too common"],
  ["one repeated character", "aaaaaaaaaaaaaaaa", "password is too easy to guess"],
  ["one repeated symbol", "!!!!!!!!!!!!!!!!", "password is too easy to guess"],
])("rejects %s", (_label, password, message) => {
  expect(passwordProblem(password)).toContain(message);
});

test("rejects a password built from the email or name", () => {
  const context = { email: "michelangelo@test.com", name: "Pizza Lover" };
  expect(passwordProblem("michelangelo2026!!", context)).toBe(
    "password can't contain your email or name",
  );
  expect(passwordProblem("i am a pizza lover", context)).toBe(
    "password can't contain your email or name",
  );
  // short names and emails aren't checked, or every password would collide
  expect(passwordProblem("a long diner password", { email: "d@x.com", name: "Al" })).toBeNull();
});

test("the message never contains the password", () => {
  for (const password of ["short", "passwordpassword", "x".repeat(80), "aaaaaaaaaaaaaaaa"]) {
    expect(passwordProblem(password)).not.toContain(password);
  }
});

// ---- the routes use it ----

test("register rejects a weak password", async () => {
  const res = await request(app)
    .post("/api/auth")
    .send({ name: "weak", email: `${randomName()}@test.com`, password: "1" });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ message: `password must be at least ${MIN_CHARACTERS} characters` });
  expect(res.body.token).toBeUndefined();
});

test("register rejects a password that isn't text", async () => {
  const res = await request(app)
    .post("/api/auth")
    .send({ name: "weak", email: `${randomName()}@test.com`, password: ["a long diner password"] });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ message: "password must be text" });
});

test("register rejects a password containing the email", async () => {
  const local = "pizza" + randomName();
  const res = await request(app)
    .post("/api/auth")
    .send({ name: "weak", email: `${local}@test.com`, password: `my ${local} password` });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ message: "password can't contain your email or name" });
});

test("changing to a weak password is rejected, and the old one still works", async () => {
  const user = { name: "Al", email: `${randomName()}@test.com`, password: "a long rule checking password" };
  const registerRes = await request(app).post("/api/auth").send(user);
  const { id } = registerRes.body.user;

  try {
    const updateRes = await request(app)
      .put(`/api/user/${id}`)
      .set("Authorization", `Bearer ${registerRes.body.token}`)
      .send({ password: "passwordpassword", currentPassword: user.password });
    expect(updateRes.status).toBe(400);
    expect(updateRes.body).toEqual({ message: "password is too common" });

    const loginRes = await request(app).put("/api/auth").send(user);
    expect(loginRes.status).toBe(200);

    // an empty password still means "don't change it"
    const nameRes = await request(app)
      .put(`/api/user/${id}`)
      .set("Authorization", `Bearer ${loginRes.body.token}`)
      .send({ name: "Al renamed", password: "" });
    expect(nameRes.status).toBe(200);
  } finally {
    await DB.deleteUser(id);
  }
});

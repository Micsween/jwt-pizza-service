// N3 (remaining part): emails and names are checked before they're saved.
const request = require("supertest");
const app = require("../service");
const { DB } = require("../database/database.js");
const config = require("../config.js");
const { emailProblem, nameProblem } = require("../userInput.js");

const dbHost = config.db.connection.host;
if (!["127.0.0.1", "localhost"].includes(dbHost)) {
  throw new Error(
    `Refusing to run tests against non-local database host: ${dbHost}`,
  );
}

const randomName = () => Math.random().toString(36).substring(2, 12);
const password = "a long input checking password";
const created = [];

afterAll(async () => {
  for (const id of created) await DB.deleteUser(id);
  await DB.close();
});

// ---- the rules ----

test.each([
  "d@jwt.com",
  "first.last+pizza@mail.example.org",
  "ü@例え.jp",
  "a".repeat(64) + "@" + "b".repeat(185) + ".com", // 254 characters
])("accepts the email %s", (email) => {
  expect(emailProblem(email)).toBeNull();
});

test.each([
  ["no @", "not-an-email"],
  ["two @", "a@b@c.com"],
  ["nothing before the @", "@jwt.com"],
  ["no domain", "pizza@"],
  ["no dot in the domain", "pizza@localhost"],
  ["a space", "pizza lover@jwt.com"],
  ["a leading space", " pizza@jwt.com"],
  ["255 characters", "a".repeat(64) + "@" + "b".repeat(186) + ".com"],
  ["a number", 12345],
  ["an array", ["d@jwt.com"]],
])("rejects an email with %s", (_label, email) => {
  expect(emailProblem(email)).toBe("email must be a valid email address");
});

test.each([
  ["a normal name", "pizza diner", null],
  ["a non-Latin name", "常用名字", null],
  ["255 characters", "x".repeat(255), null],
  ["256 characters", "x".repeat(256), "name must be at most 255 characters"],
  ["only spaces", "   ", "name can't be empty"],
  ["a number", 42, "name must be text"],
])("name check: %s", (_label, name, message) => {
  expect(nameProblem(name)).toBe(message);
});

// ---- the routes use them ----

test("register rejects an invalid email", async () => {
  const res = await request(app)
    .post("/api/auth")
    .send({ name: "diner", email: "not-an-email", password });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ message: "email must be a valid email address" });
});

test("register rejects a name too long to store (it used to be a 500)", async () => {
  const res = await request(app)
    .post("/api/auth")
    .send({ name: "x".repeat(256), email: `${randomName()}@test.com`, password });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ message: "name must be at most 255 characters" });
});

describe("updating a user", () => {
  let user;
  let token;
  beforeAll(async () => {
    const email = `${randomName()}@test.com`;
    const res = await request(app)
      .post("/api/auth")
      .send({ name: "diner", email, password });
    user = { ...res.body.user, password };
    token = res.body.token;
    created.push(user.id);
  });
  const update = (body) =>
    request(app)
      .put(`/api/user/${user.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

  test("rejects changing to an invalid email", async () => {
    const res = await update({ email: "pizza@localhost", currentPassword: password });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "email must be a valid email address" });
  });

  test("rejects a name too long to store", async () => {
    const res = await update({ name: "x".repeat(256), email: user.email });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "name must be at most 255 characters" });
  });

  // An account made before emails were checked can still edit its name, because
  // the frontend sends the unchanged email along with it.
  test("an unchanged email isn't checked again", async () => {
    const connection = await DB.getConnection();
    try {
      await connection.execute("UPDATE user SET email=? WHERE id=?", [`legacy-${user.id}`, user.id]);
    } finally {
      connection.release();
    }

    const res = await update({ name: "renamed diner", email: `legacy-${user.id}` });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ name: "renamed diner", email: `legacy-${user.id}` });
    token = res.body.token;
  });
});

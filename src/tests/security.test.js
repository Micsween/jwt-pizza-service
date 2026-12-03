// Service-wide protections from SECURITY_README.md that aren't tied to one router.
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
let diner;
let dinerToken;

beforeAll(async () => {
  diner = {
    name: "security diner",
    email: `${randomName()}@test.com`,
    password: "a long diner password",
  };
  const registerRes = await request(app).post("/api/auth").send(diner);
  diner.id = registerRes.body.user.id;
  dinerToken = registerRes.body.token;
});

afterAll(async () => {
  await DB.deleteUser(diner.id);
  await DB.close();
});

// V12
test("unexpected errors don't reveal their message or stack", async () => {
  jest
    .spyOn(DB, "getMenu")
    .mockRejectedValue(new Error("ER_PARSE_ERROR near 'SELECT secret'"));

  const res = await request(app).get("/api/order/menu");

  expect(res.status).toBe(500);
  expect(res.body).toEqual({ message: "internal server error" });
});

test("expected errors keep their message", async () => {
  const res = await request(app).put("/api/auth").send({ email: diner.email });
  expect(res.status).toBe(400);
  expect(res.body).toEqual({ message: "email and password are required" });
});

test("a malformed JSON body is a 400, not a 500", async () => {
  const res = await request(app)
    .put("/api/auth")
    .set("Content-Type", "application/json")
    .send("{ not json");
  expect(res.status).toBe(400);
  expect(res.body.stack).toBeUndefined();
});

test("the docs and headers don't reveal internals", async () => {
  const res = await request(app).get("/api/docs");
  expect(res.status).toBe(200);
  expect(res.body.config).toBeUndefined();
  expect(res.text).not.toContain(config.db.connection.host);
  expect(res.headers["x-powered-by"]).toBeUndefined();
});

// V19
test("CORS only allows known origins", async () => {
  const evil = await request(app)
    .get("/api/order/menu")
    .set("Origin", "https://evil.example");
  expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
  expect(evil.headers["access-control-allow-credentials"]).toBeUndefined();

  const local = await request(app)
    .get("/api/order/menu")
    .set("Origin", "http://localhost:5173");
  expect(local.headers["access-control-allow-origin"]).toBe(
    "http://localhost:5173",
  );
});

// V7, V13
test.each([
  "limit=1 UNION SELECT password FROM user",
  "limit=-1",
  "page=-1",
  "page=1;DROP TABLE franchise",
])("list franchises rejects %s", async (query) => {
  const res = await request(app).get(`/api/franchise?${query}`);
  expect(res.status).toBe(400);
});

test("list franchises caps the limit and doesn't join it as text", async () => {
  const getSpy = jest.spyOn(DB, "getFranchise");
  const res = await request(app).get("/api/franchise?limit=99999");
  expect(res.status).toBe(200);
  expect(res.body.franchises.length).toBeLessThanOrEqual(100);
  expect(getSpy).not.toHaveBeenCalled(); // only admins get the expensive version

  // limit + 1 used to join as text, so limit=1 asked the database for 11 rows
  const oneRes = await request(app).get("/api/franchise?limit=1");
  expect(oneRes.body.franchises.length).toBeLessThanOrEqual(1);
});

test("a huge order is refused before anything is saved", async () => {
  const addSpy = jest.spyOn(DB, "addDinerOrder");
  const items = Array.from({ length: 1000 }, () => ({ menuId: 1 }));

  const res = await request(app)
    .post("/api/order")
    .set("Authorization", `Bearer ${dinerToken}`)
    .send({ franchiseId: 1, storeId: 1, items });

  expect(res.status).toBe(500);
  expect(addSpy).not.toHaveBeenCalled();
});

// V16
test("roles come from the database, not the token", async () => {
  const franchisee = {
    name: "short lived franchisee",
    email: `${randomName()}@test.com`,
    password: "a long franchisee password",
  };
  const { id } = await DB.addUser({ ...franchisee, roles: [{ role: Role.Diner }] });
  const franchise = await DB.createFranchise({
    name: "Revoked Franchise " + randomName(),
    admins: [{ email: franchisee.email }],
  });
  const loginRes = await request(app).put("/api/auth").send(franchisee);
  const token = loginRes.body.token;
  const roles = async () =>
    (
      await request(app).get("/api/user/me").set("Authorization", `Bearer ${token}`)
    ).body.roles.map((r) => r.role);

  try {
    expect(await roles()).toContain(Role.Franchisee);
    await DB.deleteFranchise(franchise.id);
    expect(await roles()).not.toContain(Role.Franchisee);
  } finally {
    await DB.deleteUser(id);
  }
});

// N3: MySQL matches emails ignoring case and accents, so the limit has to count
// per account, not per spelling of the email.
test("a locked account can't be reached with another spelling of its email", async () => {
  const name = randomName();
  const target = {
    name: "spelling target",
    email: `strasse${name}@test.com`,
    password: "a long target password",
  };
  const { id } = await DB.addUser({ ...target, roles: [{ role: Role.Diner }] });
  const login = (email, password) =>
    request(app).put("/api/auth").send({ email, password });

  try {
    for (let i = 0; i < 10; i++) {
      await login(target.email, "not the password");
    }
    // The accented spelling is the bypass review N3 confirmed
    const accented = await login(`stràsse${name}@test.com`, target.password);
    expect(accented.status).toBe(429);
    // None of these may log in either, whether or not MySQL matches them
    for (const variant of [
      target.email.toUpperCase(),
      `STRÁSSÉ${name}@TÉST.CÓM`,
      `straße${name}@test.com`,
    ]) {
      expect((await login(variant, target.password)).status).not.toBe(200);
    }
  } finally {
    await DB.deleteUser(id);
  }
});

// V9. Last, because it uses up this file's login allowance.
test("too many failed logins for one account are blocked", async () => {
  // its own account, so failures from other tests don't count toward the limit
  const target = {
    name: "brute force target",
    email: `${randomName()}@test.com`,
    password: "a long target password",
  };
  const { id } = await DB.addUser({ ...target, roles: [{ role: Role.Diner }] });
  const login = (password) =>
    request(app).put("/api/auth").send({ email: target.email, password });

  for (let i = 0; i < 10; i++) {
    expect((await login("not the password")).status).toBe(404);
  }
  const blocked = await login("not the password");
  expect(blocked.status).toBe(429);
  expect(blocked.body).toEqual({ message: "too many failed logins, try again later" });
  // even the right password waits out the window
  expect((await login(target.password)).status).toBe(429);
  await DB.deleteUser(id);
});

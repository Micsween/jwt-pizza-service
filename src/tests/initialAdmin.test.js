const mysql = require("mysql2/promise");
const request = require("supertest");
const realConfig = require("../config.js");

const dbHost = realConfig.db.connection.host;
if (!["127.0.0.1", "localhost"].includes(dbHost)) {
  throw new Error(
    `Refusing to run tests against non-local database host: ${dbHost}`,
  );
}

// V2: new databases used to always get the same admin email and password.
// Each test starts the database layer against its own brand new database.
let dbName;
let loadedDBs = [];

function loadDB(defaultAdmin) {
  let loaded;
  jest.isolateModules(() => {
    jest.doMock("../config.js", () => ({
      ...realConfig,
      defaultAdmin,
      db: {
        ...realConfig.db,
        connection: { ...realConfig.db.connection, database: dbName },
      },
    }));
    loaded = require("../database/database.js").DB;
  });
  loadedDBs.push(loaded);
  return loaded;
}

async function adminConnection() {
  return mysql.createConnection({
    host: dbHost,
    port: realConfig.db.connection.port,
    user: realConfig.db.connection.user,
    password: realConfig.db.connection.password,
  });
}

async function databaseExists() {
  const connection = await adminConnection();
  try {
    const [rows] = await connection.query("SHOW DATABASES LIKE ?", [dbName]);
    return rows.length > 0;
  } finally {
    await connection.end();
  }
}

// The admin is added in the background once the database is ready.
async function waitForLogin(DB, email, password) {
  for (let i = 0; i < 40; i++) {
    try {
      return await DB.getUser(email, password);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("admin was never created");
}

beforeEach(() => {
  dbName = "pizza_test_" + Math.random().toString(36).substring(2, 12);
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  jest.dontMock("../config.js");
  await Promise.all(loadedDBs.map((DB) => DB.close()));
  loadedDBs = [];
  const connection = await adminConnection();
  await connection.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await connection.end();
});

test("a new database gets the configured admin, not a built-in one", async () => {
  const admin = { email: "owner@test.com", password: "a configured password" };
  const DB = loadDB(admin);
  await DB.initialized;

  const user = await waitForLogin(DB, admin.email, admin.password);
  expect(user.roles).toEqual([{ role: "admin" }]);
  await expect(DB.getUser("a@jwt.com", "admin")).rejects.toThrow(
    "unknown user",
  );
});

test.each([
  ["defaultAdmin is missing", undefined],
  ["the password is missing", { email: "owner@test.com" }],
  ["the password is empty", { email: "owner@test.com", password: "" }],
  ["the email is missing", { password: "a configured password" }],
])("refuses to create a database when %s", async (_label, defaultAdmin) => {
  const DB = loadDB(defaultAdmin);

  await expect(DB.initialized).rejects.toThrow("defaultAdmin");
  // Otherwise the next start would find a database with no admin in it
  expect(await databaseExists()).toBe(false);
});

test("an existing database doesn't need defaultAdmin", async () => {
  const connection = await adminConnection();
  await connection.query(`CREATE DATABASE ${dbName}`);
  await connection.end();

  await expect(loadDB(undefined).initialized).resolves.toBeUndefined();
});

test("the docs don't contain the old admin login", async () => {
  const app = require("../service");
  // Loading the service starts the database, so don't finish before it has
  const { DB } = require("../database/database.js");
  await DB.initialized;
  loadedDBs.push(DB);
  const docsRes = await request(app).get("/api/docs");
  expect(docsRes.status).toBe(200);
  expect(docsRes.text).not.toContain("a@jwt.com");
  expect(docsRes.text).not.toContain('\\"password\\":\\"admin\\"');
});

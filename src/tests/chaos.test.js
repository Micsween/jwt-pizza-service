// The chaos switch: only an admin can turn it on, and while it's on orders fail
// with 500 and count as creation failures. No real database or factory.
const request = require("supertest");
const jwt = require("jsonwebtoken");
const config = require("../config.js");

jest.mock("../database/database.js", () => ({
  Role: { Diner: "diner", Franchisee: "franchisee", Admin: "admin" },
  DB: {
    isLoggedIn: jest.fn(async () => true),
    // User 1 is an admin, everyone else is a diner
    getUserById: jest.fn(async (id) => ({
      id,
      name: "test user",
      email: "t@test.com",
      roles: [{ role: id === 1 ? "admin" : "diner" }],
    })),
    addDinerOrder: jest.fn(async (user, order) => ({
      ...order,
      items: order.items.map((item) => ({ menuId: item.menuId, description: "Veggie", price: 0.05 })),
      id: 1,
    })),
  },
}));

const adminToken = jwt.sign({ id: 1 }, config.jwtSecret);
const dinerToken = jwt.sign({ id: 7 }, config.jwtSecret);
const orderReq = { franchiseId: 1, storeId: 1, items: [{ menuId: 1 }] };

let app;
let fetchSpy;

beforeEach(() => {
  // A fresh app each time, so chaos starts off
  jest.resetModules();
  app = require("../service.js");
  // The factory always succeeds; logging and metrics pushes just get "ok"
  fetchSpy = jest.spyOn(global, "fetch").mockImplementation(async (url) =>
    url.startsWith(config.factory.url)
      ? { ok: true, json: async () => ({ jwt: "factory-jwt", reportUrl: "http://fake" }) }
      : { ok: true },
  );
});

afterEach(() => {
  fetchSpy.mockRestore();
  jest.restoreAllMocks();
});

const setChaos = (token, state) =>
  request(app).put(`/api/order/chaos/${state}`).set("Authorization", `Bearer ${token}`);
const placeOrder = () =>
  request(app).post("/api/order").set("Authorization", `Bearer ${dinerToken}`).send(orderReq);

test("an admin can turn chaos on and off", async () => {
  expect((await setChaos(adminToken, "true")).body).toEqual({ chaos: true });
  expect((await setChaos(adminToken, "false")).body).toEqual({ chaos: false });
});

test("a diner can't turn chaos on", async () => {
  const res = await setChaos(dinerToken, "true");
  expect(res.status).toBe(403);

  jest.spyOn(Math, "random").mockReturnValue(0);
  expect((await placeOrder()).status).toBe(200);
});

test("without a login the switch answers 401", async () => {
  expect((await request(app).put("/api/order/chaos/true")).status).toBe(401);
});

test("while chaos is on, an unlucky order fails with 500 before the factory", async () => {
  await setChaos(adminToken, "true");
  jest.spyOn(Math, "random").mockReturnValue(0.1); // below 0.5: fail

  const res = await placeOrder();

  expect(res.status).toBe(500);
  const factoryCalls = fetchSpy.mock.calls.filter(([url]) => url.startsWith(config.factory.url));
  expect(factoryCalls).toEqual([]);
});

test("while chaos is on, a lucky order still goes through", async () => {
  await setChaos(adminToken, "true");
  jest.spyOn(Math, "random").mockReturnValue(0.9); // 0.5 or more: pass

  expect((await placeOrder()).status).toBe(200);
});

test("with chaos off, orders never fail on purpose", async () => {
  jest.spyOn(Math, "random").mockReturnValue(0);
  expect((await placeOrder()).status).toBe(200);
});

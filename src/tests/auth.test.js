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
let testUserAuthToken;
let testAdminAuthToken;
const crustyPizza = {
  title: "Crusty",
  description: "A dry mouthed favorite",
  image: "pizza4.png",
  price: 0.0028,
};
let crustyId;
let testFranchise;
let testStore;

const dbHost = config.db.connection.host;
if (!["127.0.0.1", "localhost"].includes(dbHost)) {
  throw new Error(
    `Refusing to run tests against non-local database host: ${dbHost}`,
  );
  //claude recommended this and I actually think its a great idea
}

beforeAll(async () => {
  testUser.email = Math.random().toString(36).substring(2, 12) + "@test.com";
  const registerRes = await request(app).post("/api/auth").send(testUser);
  testUserAuthToken = registerRes.body.token;

  testAdmin.email = Math.random().toString(36).substring(2, 12) + "@admin.com";
  await DB.addUser({ ...testAdmin, roles: [{ role: Role.Admin }] }); //add the admin to the database :D
  const adminRes = await request(app).put("/api/auth").send(testAdmin); //log in as the admin
  testAdminAuthToken = adminRes.body.token;

  const addedCrusty = await DB.addMenuItem(crustyPizza);
  crustyId = addedCrusty.id;

  // Orders must name a real store of a real franchise (V8)
  testFranchise = await DB.createFranchise({
    name: "Order Franchise " + Math.random().toString(36).substring(2, 12),
    admins: [],
  });
  testStore = await DB.createStore(testFranchise.id, { name: "SLC" });
});

afterAll(async () => {
  await DB.removeMenuItem({ id: crustyId });
  await DB.deleteFranchise(testFranchise.id);
  await DB.close();
});

test("login", async () => {
  const loginRes = await request(app).put("/api/auth").send(testUser);
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.token).toMatch(
    /^[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*$/,
  );

  const { password, ...user } = { ...testUser, roles: [{ role: "diner" }] };
  expect(password).toBe(password);
  expect(loginRes.body.user).toMatchObject(user);
});

// V1: login used to skip the password check when no password was sent
test.each([
  ["missing", undefined],
  ["empty", ""],
  ["null", null],
  ["false", false],
  ["zero", 0],
])("login is rejected when the password is %s", async (_label, password) => {
  const loginRes = await request(app)
    .put("/api/auth")
    .send({ email: testUser.email, password });
  expect(loginRes.status).toBe(400);
  expect(loginRes.body.message).toBe("email and password are required");
  expect(loginRes.body.token).toBeUndefined();
});

test("login is rejected when the email is missing", async () => {
  const loginRes = await request(app)
    .put("/api/auth")
    .send({ password: testUser.password });
  expect(loginRes.status).toBe(400);
  expect(loginRes.body.message).toBe("email and password are required");
});

test("login is rejected when the password is wrong", async () => {
  const loginRes = await request(app)
    .put("/api/auth")
    .send({ email: testUser.email, password: testUser.password + "wrong" });
  expect(loginRes.status).toBe(404);
  expect(loginRes.body.token).toBeUndefined();
});

// The database layer must not trust the route to have checked the password
test("getUser rejects a missing password", async () => {
  await expect(DB.getUser(testUser.email)).rejects.toThrow("unknown user");
});

// The factory is faked so tests never reach the real one.
function fakeFactory() {
  return jest.spyOn(global, "fetch").mockResolvedValue({
    ok: true,
    json: async () => ({
      jwt: "factory.jwt.token",
      reportUrl: "http://factory/report",
    }),
  });
}

function placeOrder(order) {
  return request(app)
    .post("/api/order")
    .set("Authorization", `Bearer ${testUserAuthToken}`)
    .send(order);
}

test("buy a pizza as a registered user", async () => {
  const order = {
    franchiseId: testFranchise.id,
    storeId: testStore.id,
    items: [{ menuId: crustyId }],
  };
  const fetchSpy = fakeFactory();

  const orderRes = await placeOrder(order);
  expect(orderRes.status).toBe(200);
  expect(orderRes.body.order).toMatchObject({
    ...order,
    items: [
      { menuId: crustyId, description: crustyPizza.title, price: crustyPizza.price },
    ],
    id: expect.any(Number),
  });
  expect(orderRes.body.jwt).toBe("factory.jwt.token");
  // the logger also calls fetch, so only count calls to the factory
  const factoryCalls = fetchSpy.mock.calls.filter(([url]) =>
    url.startsWith(config.factory.url),
  );
  expect(factoryCalls).toHaveLength(1);
});

// V8: the server used to store whatever price and description the client sent.
test.each([
  ["free", 0],
  ["negative", -5],
  ["inflated", 1000],
])("a %s price from the client is ignored", async (_label, price) => {
  const fetchSpy = fakeFactory();

  const orderRes = await placeOrder({
    franchiseId: testFranchise.id,
    storeId: testStore.id,
    items: [{ menuId: crustyId, description: "Free pizza", price }],
  });

  expect(orderRes.status).toBe(200);
  const expected = { menuId: crustyId, description: crustyPizza.title, price: crustyPizza.price };
  expect(orderRes.body.order.items).toEqual([expected]);
  // the factory gets the real price too
  const [, factoryReq] = fetchSpy.mock.calls.find(([url]) =>
    url.startsWith(config.factory.url),
  );
  expect(JSON.parse(factoryReq.body).order.items).toEqual([expected]);
  // and so does the stored order
  const ordersRes = await request(app)
    .get("/api/order")
    .set("Authorization", `Bearer ${testUserAuthToken}`);
  const saved = ordersRes.body.orders.find((o) => o.id === orderRes.body.order.id);
  expect(saved.items).toEqual([{ ...expected, id: expect.any(Number) }]);
});

test.each([
  ["a store that doesn't exist", () => ({ storeId: 999999999 }), "unknown store"],
  [
    "a store of a different franchise",
    () => ({ franchiseId: testFranchise.id + 1000000 }),
    "unknown store",
  ],
  ["a pizza that isn't on the menu", () => ({ items: [{ menuId: 999999999 }] }), "unknown menu item"],
  ["no items", () => ({ items: [] }), "an order needs at least one item"],
  ["a menuId that isn't a number", () => ({ items: [{ menuId: "1 OR 1=1" }] }), "invalid menuId"],
])("an order for %s is rejected", async (_label, change, message) => {
  const fetchSpy = fakeFactory();

  const orderRes = await placeOrder({
    franchiseId: testFranchise.id,
    storeId: testStore.id,
    items: [{ menuId: crustyId }],
    ...change(),
  });

  expect(orderRes.status).toBe(400);
  expect(orderRes.body.message).toBe(message);
  const factoryCalls = fetchSpy.mock.calls.filter(([url]) =>
    url.startsWith(config.factory.url),
  );
  expect(factoryCalls).toHaveLength(0);
});

test("get menu as a registered user", async () => {
  const menuRes = await request(app)
    .get("/api/order/menu")
    .set("Authorization", `Bearer ${testUserAuthToken}`);
  expect(menuRes.status).toBe(200);
  expect(menuRes.body).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ ...crustyPizza, id: crustyId }),
    ]),
  );
});
//happy path 200
test("add and delete a pizza as an admin", async () => {
  const newPizza = {
    title: "Test Pizza " + Math.random().toString(36).substring(2, 8),
    description:
      "An elusive pizza, that only appears in dreams. (Or a test database)",
    image: "pizza9.png",
    price: 0.000042,
  };
  const addSpy = jest.spyOn(DB, "addMenuItem");

  // Add the pizza
  const pizzaRes = await request(app)
    .put("/api/order/menu")
    .set("Authorization", `Bearer ${testAdminAuthToken}`)
    .send(newPizza);

  expect(pizzaRes.status).toBe(200);
  expect(addSpy).toHaveBeenCalledWith(newPizza);
  addSpy.mockRestore();

  // The route returns the whole menu, so find our pizza by its unique title
  const addedPizza = pizzaRes.body.find((p) => p.title === newPizza.title);
  expect(addedPizza).toMatchObject({ ...newPizza, id: expect.any(Number) });

  // Delete the pizza
  const deleteRes = await request(app)
    .delete("/api/order/menu")
    .set("Authorization", `Bearer ${testAdminAuthToken}`)
    .send({ id: addedPizza.id });

  //basically expect the pizza we added to NOT be in the menu anymore.
  expect(deleteRes.status).toBe(200);
  expect(deleteRes.body).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ id: addedPizza.id })]),
  );
});
//bad path for adding a pizza
test("add a pizza as a non-admin user", async () => {
  const sneakyPizza = {
    title: "Sneaky Pizza " + Math.random().toString(36).substring(2, 8),
    description: "Should never make it onto the menu",
    image: "pizza9.png",
    price: 0.0001,
  };
  const addSpy = jest.spyOn(DB, "addMenuItem");
  const addRes = await request(app)
    .put("/api/order/menu")
    .set(
      "Authorization",
      `Bearer ${Math.random().toString(36).substring(2, 12) + "im a bad token"}`,
    )
    .send(sneakyPizza);
  expect(addRes.status).toBe(401); //unauthenticated
  expect(addRes.body.message).toBe("unauthorized");
  expect(addSpy).not.toHaveBeenCalled();
  addSpy.mockRestore();
});

//bad path 403
test("delete a pizza as a non-admin user", async () => {
  const removeSpy = jest.spyOn(DB, "removeMenuItem");

  const deleteRes = await request(app)
    .delete("/api/order/menu")
    .set("Authorization", `Bearer ${testUserAuthToken}`)
    .send({ id: crustyId });

  expect(deleteRes.status).toBe(403);
  expect(deleteRes.body.message).toBe("unable to remove menu item");
  // The route should reject before ever touching the database
  expect(removeSpy).not.toHaveBeenCalled();
  removeSpy.mockRestore();

  // Crusty should still be on the menu
  const menuRes = await request(app).get("/api/order/menu");
  expect(menuRes.body).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: crustyId })]),
  );
});

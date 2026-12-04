const express = require("express");
const config = require("../config.js");
const { Role, DB } = require("../database/database.js");
const { authRouter } = require("./authRouter.js");
const {
  asyncHandler,
  StatusCodeError,
  parseIntParam,
} = require("../endpointHelper.js");
const { pizzaPurchase, pizzaLatency } = require("../metrics.js");
const logger = require("../logs.js");

const orderRouter = express.Router();

// The factory fails orders bigger than this, but only after a long delay.
// We refuse them up front instead of waiting on the factory.
// TODO: confirm this number against the class instructions.
const MAX_PIZZAS_PER_ORDER = 20;

orderRouter.docs = [
  {
    method: "GET",
    path: "/api/order/menu",
    description: "Get the pizza menu",
    example: `curl localhost:3000/api/order/menu`,
    response: [
      {
        id: 1,
        title: "Veggie",
        image: "pizza1.png",
        price: 0.0038,
        description: "A garden of delight",
      },
    ],
  },
  {
    method: "PUT",
    path: "/api/order/menu",
    requiresAuth: true,
    description: "Add an item to the menu",
    example: `curl -X PUT localhost:3000/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Student", "description": "No topping, no sauce, just carbs", "image":"pizza9.png", "price": 0.0001 }'  -H 'Authorization: Bearer tttttt'`,
    response: [
      {
        id: 1,
        title: "Student",
        description: "No topping, no sauce, just carbs",
        image: "pizza9.png",
        price: 0.0001,
      },
    ],
  },
  {
    method: "GET",
    path: "/api/order",
    requiresAuth: true,
    description: "Get the orders for the authenticated user",
    example: `curl -X GET localhost:3000/api/order  -H 'Authorization: Bearer tttttt'`,
    response: {
      dinerId: 4,
      orders: [
        {
          id: 1,
          franchiseId: 1,
          storeId: 1,
          date: "2024-06-05T05:14:40.000Z",
          items: [{ id: 1, menuId: 1, description: "Veggie", price: 0.0038 }],
        },
      ],
      page: 1,
    },
  },
  {
    method: "POST",
    path: "/api/order",
    requiresAuth: true,
    description: "Create a order for the authenticated user",
    example: `curl -X POST localhost:3000/api/order -H 'Content-Type: application/json' -d '{"franchiseId": 1, "storeId":1, "items":[{ "menuId": 1 }]}'  -H 'Authorization: Bearer tttttt'`,
    response: {
      order: {
        franchiseId: 1,
        storeId: 1,
        items: [{ menuId: 1, description: "Veggie", price: 0.0038 }],
        id: 1,
      },
      jwt: "1111111111",
    },
  },
];

// getMenu
orderRouter.get(
  "/menu",
  asyncHandler(async (req, res) => {
    res.send(await DB.getMenu());
  }),
);

// addMenuItem
orderRouter.put(
  "/menu",
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError("unable to add menu item", 403);
    }
    const addMenuItemReq = req.body;
    await DB.addMenuItem(addMenuItemReq);
    res.send(await DB.getMenu());
  }),
);

orderRouter.delete(
  "/menu",
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError("unable to remove menu item", 403);
    }

    const menuItemReq = req.body;
    const r = await DB.removeMenuItem(menuItemReq);
    if (r.ok) {
      res.send(await DB.getMenu());
    } else {
      res.status(404).send({
        message: "unable to remove menu item",
      });
    }
  }),
);

// getOrders
orderRouter.get(
  "/",
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    res.json(await DB.getOrders(req.user, req.query.page));
  }),
);

// Chaos testing: while on, about half of all orders fail on purpose, so the
// error-rate dashboard and alert can be checked in production. Kept in memory,
// so a restart or new deploy turns it off, and with several running copies of
// the service each one has its own switch.
let enableChaos = false;
const CHAOS_FAILURE_RATE = 0.5;

orderRouter.put(
  "/chaos/:state",
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError("unable to change chaos", 403);
    }
    enableChaos = req.params.state === "true";
    logger.log("warn", "chaos", { enableChaos, userId: req.user.id });
    res.json({ chaos: enableChaos });
  }),
);

// Runs after the login check, so only real orders fail, and each failure is
// counted like a factory failure so it shows on the dashboard.
function chaosMonkey(req, res, next) {
  if (enableChaos && Math.random() < CHAOS_FAILURE_RATE) {
    pizzaPurchase(false);
    throw new StatusCodeError("Chaos monkey", 500);
  }
  next();
}

// createOrder
orderRouter.post(
  "/",
  authRouter.authenticateToken,
  chaosMonkey,
  asyncHandler(async (req, res) => {
    const orderReq = req.body ?? {};
    if (!Array.isArray(orderReq.items) || orderReq.items.length === 0) {
      throw new StatusCodeError("an order needs at least one item", 400);
    }

    // Too many pizzas: respond exactly like a factory failure, without
    // calling the factory. Counts as a creation failure, but not toward
    // pizza latency, since no factory round trip happened. Checked before
    // saving anything, so a huge order never reaches the database (V13).
    if (orderReq.items.length > MAX_PIZZAS_PER_ORDER) {
      pizzaPurchase(false);
      return res
        .status(500)
        .send({ message: "Failed to fulfill order at factory" });
    }

    // Only ids are taken from the client. The price and description come
    // from the menu (V8).
    const order = await DB.addDinerOrder(req.user, {
      franchiseId: parseIntParam(orderReq.franchiseId, "franchiseId", { min: 1 }),
      storeId: parseIntParam(orderReq.storeId, "storeId", { min: 1 }),
      items: orderReq.items.map((item) => ({
        menuId: parseIntParam(item?.menuId, "menuId", { min: 1 }),
      })),
    });

    const factoryReq = {
      diner: { id: req.user.id, name: req.user.name, email: req.user.email },
      order,
    };
    let r;
    let j;
    const factoryStart = performance.now();
    try {
      r = await fetch(`${config.factory.url}/api/order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: `Bearer ${config.factory.apiKey}`,
        },
        body: JSON.stringify(factoryReq),
      });
      j = await r.json();
      logger.factoryLogger({ reqBody: factoryReq, resBody: j, statusCode: r.status });
    } catch (e) {
      logger.factoryLogger({ reqBody: factoryReq, statusCode: r?.status, error: e.message });
      pizzaPurchase(false);
      throw e;
    } finally {
      pizzaLatency(performance.now() - factoryStart);
    }

    if (r.ok) {
      pizzaPurchase(true, order);
      res.send({ order, followLinkToEndChaos: j.reportUrl, jwt: j.jwt });
    } else {
      pizzaPurchase(false);
      res.status(500).send({
        message: "Failed to fulfill order at factory",
        followLinkToEndChaos: j.reportUrl,
      });
    }
  }),
);

module.exports = orderRouter;

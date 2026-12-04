// Login metrics: right and wrong passwords count as success and failure, and
// requests the rate limit refuses count as blocked, not as more failures.
// No real database: one account with one password.
const request = require("supertest");
const config = require("../config.js");

jest.mock("../database/database.js", () => {
  const { StatusCodeError } = require("../endpointHelper.js");
  const user = { id: 3, name: "metrics diner", email: "m@test.com", roles: [{ role: "diner" }] };
  return {
    Role: { Diner: "diner", Franchisee: "franchisee", Admin: "admin" },
    DB: {
      getUserIdByEmail: jest.fn(async () => user.id),
      getUser: jest.fn(async (email, password) => {
        if (password !== "the right password") throw new StatusCodeError("unknown user", 404);
        return user;
      }),
      loginUser: jest.fn(async () => {}),
      isLoggedIn: jest.fn(async () => false),
    },
  };
});

const PUSH_INTERVAL_MS = 10000;
let app;
let fetchSpy;

beforeEach(() => {
  // Fake clock to trigger the 10s metrics push; fresh app so counts start at 0
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  jest.resetModules();
  app = require("../service.js");
  fetchSpy = jest.spyOn(global, "fetch").mockImplementation(async () => ({ ok: true }));
});

afterEach(() => {
  fetchSpy.mockRestore();
  jest.useRealTimers();
});

const login = (password) =>
  request(app).put("/api/auth").send({ email: "m@test.com", password });

// The auth_attempts counts in the next push, by status
function authCounts() {
  jest.advanceTimersByTime(PUSH_INTERVAL_MS);
  const push = fetchSpy.mock.calls.filter(([url]) => url === config.metrics.endpointUrl).at(-1);
  const metrics = JSON.parse(push[1].body).resourceMetrics[0].scopeMetrics[0].metrics;
  const counts = {};
  for (const metric of metrics.filter((m) => m.name === "auth_attempts")) {
    const point = metric.sum.dataPoints[0];
    const status = point.attributes.find((a) => a.key === "status").value.stringValue;
    counts[status] = point.asInt;
  }
  return counts;
}

test("logins count as success, failure or blocked", async () => {
  expect((await login("the right password")).status).toBe(200);
  // 10 wrong passwords from one client use up its limit on this account
  for (let i = 0; i < 10; i++) {
    expect((await login("a wrong guess")).status).toBe(404);
  }
  // after that, requests are refused without checking the password
  expect((await login("a wrong guess")).status).toBe(429);
  expect((await login("the right password")).status).toBe(429);

  expect(authCounts()).toEqual({ success: 1, failure: 10, blocked: 2 });
});

test("with no logins, all three are still reported as 0", async () => {
  expect(authCounts()).toEqual({ success: 0, failure: 0, blocked: 0 });
});

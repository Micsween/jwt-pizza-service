const config = require("../config.js");

// .invalid never resolves, so nothing is contacted even if the guard is broken
const url = "http://factory.invalid/api/order";
const realFactoryError = () => fetch(url).then(() => null, (e) => e.message);

let errorInBeforeAll;
beforeAll(async () => {
  errorInBeforeAll = await realFactoryError();
});

test("fetch is blocked in beforeAll", () => {
  expect(errorInBeforeAll).toContain("Unmocked fetch");
});

test("fetch is blocked in a test", async () => {
  expect(await realFactoryError()).toContain("Unmocked fetch");
});

// This is the state fetch is in during afterAll, after setup.js restores mocks
test("fetch is still blocked after mocks are restored", async () => {
  jest.spyOn(global, "fetch").mockResolvedValue({ ok: true });
  expect(await realFactoryError()).toBeNull();

  jest.restoreAllMocks();
  expect(await realFactoryError()).toContain("Unmocked fetch");
});

test("log and metric pushes are accepted without being sent", async () => {
  for (const endpoint of [
    config.logs?.endpointUrl,
    config.metrics?.endpointUrl,
  ].filter(Boolean)) {
    expect(await fetch(endpoint)).toEqual({ ok: true });
  }
});

// Runs before every test file. Blocks all real network calls so tests can
// never reach the JWT Pizza Factory or Grafana, even by accident. A test that
// needs a factory response overrides this with its own jest.spyOn(global, "fetch").
const config = require("../config.js");

// Replaces fetch itself instead of spying on it in beforeEach. A spy would miss
// beforeAll, and restoreAllMocks would bring the real fetch back for afterAll.
global.fetch = async (url) => {
  // Log and metric pushes happen on their own: pretend Grafana accepted them
  // (nothing is actually sent) instead of failing them.
  if (url === config.logs?.endpointUrl || url === config.metrics?.endpointUrl) {
    return { ok: true };
  }
  throw new Error(
    `Unmocked fetch to ${url}. Tests must not call the real factory.`,
  );
};

// Undo every spy (fetch overrides, DB spies) so call counts don't leak between tests
afterEach(() => {
  jest.restoreAllMocks();
});

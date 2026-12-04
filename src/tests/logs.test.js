// Exception logs use the response's status to pick their level, so a client's
// mistake (like a wrong password) doesn't look like a server failure.
const logger = require("../logs.js");
const { StatusCodeError } = require("../endpointHelper.js");

let logSpy;
beforeEach(() => {
  logSpy = jest.spyOn(logger, "log").mockImplementation(() => {});
});
afterEach(() => logSpy.mockRestore());

const req = { method: "PUT", originalUrl: "/api/auth", user: null };
const levelOf = (err) => {
  logger.errorLogger(err, req);
  const [level, type, data] = logSpy.mock.calls.at(-1);
  expect(type).toBe("exception");
  return { level, statusCode: data.statusCode };
};

test("a wrong password (404) is a warning", () => {
  expect(levelOf(new StatusCodeError("unknown user", 404))).toEqual({ level: "warn", statusCode: 404 });
});

test("a bad request body (express sets .status) is a warning", () => {
  const err = Object.assign(new SyntaxError("Unexpected token"), { status: 400 });
  expect(levelOf(err)).toEqual({ level: "warn", statusCode: 400 });
});

test("an unexpected crash is still an error", () => {
  expect(levelOf(new Error("database went away"))).toEqual({ level: "error", statusCode: 500 });
});

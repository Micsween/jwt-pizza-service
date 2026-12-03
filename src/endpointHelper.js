class StatusCodeError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
  }
}

const asyncHandler = (fn) => (req, res, next) => {
  return Promise.resolve(fn(req, res, next)).catch(next);
};

// Turns a query or body value into a whole number, so nothing else can reach
// the SQL text (V7). Rejects anything below min, and caps anything above max (V13).
function parseIntParam(value, name, { min, max } = {}) {
  const number =
    typeof value === "number"
      ? value
      : /^-?\d+$/.test(String(value))
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(number) || (min !== undefined && number < min)) {
    throw new StatusCodeError(`invalid ${name}`, 400);
  }
  return max !== undefined ? Math.min(number, max) : number;
}

module.exports = {
  asyncHandler,
  StatusCodeError,
  parseIntParam,
};

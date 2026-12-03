const express = require("express");
const logger = require("./logs.js");
const { requestTracker } = require("./metrics.js");
const { authRouter, setAuthUser } = require("./routes/authRouter.js");
const orderRouter = require("./routes/orderRouter.js");
const franchiseRouter = require("./routes/franchiseRouter.js");
const userRouter = require("./routes/userRouter.js");
const version = require("./version.json");
const config = require("./config.js");

// Only these sites' pages may call the API from a browser (V19).
const allowedOrigins = new Set(
  config.allowedOrigins ?? [
    "https://pizza.cybertron.click",
    "http://localhost:5173",
  ],
);

const app = express();
// Don't advertise the framework (V12).
app.disable("x-powered-by");
// Behind a load balancer, req.ip is the balancer's address unless the hops to
// trust are set, and the login rate limit would lump every client together.
// Set it to the exact number of proxies (1 for the AWS load balancer), never true.
if (config.trustProxy !== undefined) {
  app.set("trust proxy", config.trustProxy);
}
app.use(express.json());
app.use(setAuthUser);
app.use(logger.httpLogger);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  next();
});
app.use(requestTracker);

const apiRouter = express.Router();
app.use("/api", apiRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/user", userRouter);
apiRouter.use("/order", orderRouter);
apiRouter.use("/franchise", franchiseRouter);

apiRouter.use("/docs", (req, res) => {
  res.json({
    version: version.version,
    endpoints: [
      ...authRouter.docs,
      ...userRouter.docs,
      ...orderRouter.docs,
      ...franchiseRouter.docs,
    ],
    // No config here: it used to reveal the database host (V12).
  });
});

app.get("/", (req, res) => {
  res.json({
    message: "welcome to JWT Pizza",
    version: version.version,
  });
});

app.use("*", (req, res) => {
  res.status(404).json({
    message: "unknown endpoint",
  });
});

// Default error handler for all exceptions and errors.
// Unexpected errors get a generic message: their text and stack can contain
// SQL, file paths and other internals (V12). The full error still gets logged.
app.use((err, req, res, next) => {
  logger.errorLogger(err, req);
  // express.json() marks bad request bodies with a 4xx status
  const statusCode = err.statusCode ?? err.status ?? 500;
  const message = statusCode < 500 ? err.message : "internal server error";
  res.status(statusCode).json({ message });
  next();
});

module.exports = app;

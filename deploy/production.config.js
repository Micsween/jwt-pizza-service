// The production config.js. It holds no secrets itself, so the CI build
// artifact anyone can download doesn't either (V6).
//
// Today the CI deploy job runs this with the repository secrets as environment
// variables and writes the result into the image. To get the secrets out of the
// image too (V17), have ECS pass them in from AWS Secrets Manager instead and
// delete the "Write production config" step from ci.yml.
//
// A missing required variable is an error, so a forgotten secret fails the
// deploy instead of shipping a half configured service.

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

module.exports = {
  jwtSecret: required("JWT_SECRET"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "1d",
  db: {
    connection: {
      host: required("DB_HOSTNAME"),
      user: required("DB_USERNAME"),
      password: required("DB_PASSWORD"),
      database: process.env.DB_NAME || "pizza",
      connectTimeout: 60000,
      // The database is on RDS, so connect over TLS and check the server's
      // certificate against Amazon's RDS certificates (V14).
      // DB_SSL=off turns it off, e.g. if the connection fails after a deploy.
      ssl: process.env.DB_SSL === "off" ? undefined : "Amazon RDS",
    },
    listPerPage: 10,
  },
  factory: {
    url: process.env.FACTORY_URL || "https://pizza-factory.cs329.click",
    apiKey: required("FACTORY_API_KEY"),
  },
  metrics: {
    source: "jwt-pizza-service",
    endpointUrl: required("METRICS_ENDPOINT_URL"),
    accountId: required("METRICS_ACCOUNT_ID"),
    apiKey: required("METRICS_API_KEY"),
  },
  logs: {
    source: "jwt-pizza-service",
    endpointUrl: required("LOGGING_ENDPOINT_URL"),
    accountId: required("LOGGING_ACCOUNT_ID"),
    apiKey: required("LOGGING_API_KEY"),
  },
  // The AWS load balancer is the one proxy in front of the service (V9)
  trustProxy: 1,
  allowedOrigins: (
    process.env.ALLOWED_ORIGINS || "https://pizza.cybertron.click"
  ).split(","),
};

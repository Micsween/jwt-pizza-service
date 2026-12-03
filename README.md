# 🍕 jwt-pizza-service

![Coverage badge](https://pizza-factory.cs329.click/api/badge/msween/jwtpizzaservicecoverage)

Backend service for making JWT pizzas. This service tracks users and franchises and orders pizzas. All order requests are passed to the JWT Pizza Factory where the pizzas are made.

JWTs are used for authentication objects.

## Deployment

In order for the server to work correctly it must be configured by providing a `config.js` file.

```js
module.exports = {
  // Your JWT secret can be any random string you would like. It just needs to be secret.
  jwtSecret: "yourjwtsecrethere",
  db: {
    connection: {
      host: "127.0.0.1",
      user: "root",
      password: "yourpasswordhere",
      database: "pizza",
      connectTimeout: 60000,
      // Optional. "Amazon RDS" turns on TLS and verifies an RDS server's certificate.
      // ssl: "Amazon RDS",
    },
    listPerPage: 10,
  },
  // Optional. How long login tokens last (default "1d").
  // jwtExpiresIn: "1d",
  // Optional. Browser origins allowed to call the API
  // (default: https://pizza.cybertron.click and http://localhost:5173).
  // allowedOrigins: ["https://pizza.yourdomain.com"],
  // Optional. Number of proxies in front of the service, e.g. 1 behind an AWS
  // load balancer. Needed for the login rate limit to see real client IPs.
  // trustProxy: 1,
  // The admin account made the first time the service creates its database.
  // Required for a new database, ignored if the database already exists.
  defaultAdmin: {
    email: "youradminemailhere",
    password: "yourlongrandompasswordhere",
  },
  factory: {
    url: "https://pizza-factory.cs329.click",
    apiKey: "yourapikeyhere",
  },
};
```

### Production (AWS ECS)

The CI build artifact holds no secrets. It ships `deploy/production.config.js`,
which reads them from environment variables. The deploy job fills them in from
the GitHub repository secrets right before building the image:

| Variable | Required | Notes |
| --- | --- | --- |
| `JWT_SECRET` | yes | |
| `DB_HOSTNAME`, `DB_USERNAME`, `DB_PASSWORD` | yes | |
| `DB_NAME` | no | default `pizza` |
| `DB_SSL` | no | TLS to RDS is on by default; `off` turns it off |
| `FACTORY_API_KEY` | yes | |
| `FACTORY_URL` | no | default `https://pizza-factory.cs329.click` |
| `METRICS_ENDPOINT_URL`, `METRICS_ACCOUNT_ID`, `METRICS_API_KEY` | yes | |
| `LOGGING_ENDPOINT_URL`, `LOGGING_ACCOUNT_ID`, `LOGGING_API_KEY` | yes | |
| `ALLOWED_ORIGINS` | no | comma separated, default `https://pizza.cybertron.click` |
| `JWT_EXPIRES_IN` | no | default `1d` |

The GitHub secret for `METRICS_ACCOUNT_ID` is named `METRICS_ACCOUNT_ID_KEY`.
If a required secret is missing, the deploy job fails before anything is deployed.

To create the first admin account from the command line, pass the password
in the environment or type it when asked, never as an argument:

```sh
cd src && node init.js "Admin Name" admin@example.com
```

## Endpoints

You can get the documentation for all endpoints by making the following request.

```sh
curl localhost:3000/api/docs
```

## Development notes

Install the required packages.

```sh
npm install
```

Nodemon is assumed to be installed globally so that you can have hot reloading when debugging.

```sh
npm -g install nodemon
```

## Starting up the container:

docker: the docker command
up: builds the image if it needs to and then starts the container
-d: runs it in detached mode (in the background) so I can still use the terminal.

```sh
docker compose up -d
```

## Taking it down:

```sh
   docker compose down
```

## Cleaning it up:

```sh
   docker compose down -v
```

the `-v` flag stands for volumes. This tells docker to take out the volume that is storing the database info as well.

http://localhost:3000

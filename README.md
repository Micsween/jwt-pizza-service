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
    },
    listPerPage: 10,
  },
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

## Endpoints

You can get the documentation for all endpoints by making the following request.

```sh
curl localhost:3000/api/docs
```

## Development notes

Install the required packages.

```sh
npm install express jsonwebtoken mysql2 bcrypt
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

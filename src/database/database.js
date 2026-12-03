const mysql = require("mysql2/promise");
const bcrypt = require("bcrypt");
const config = require("../config.js");
const { StatusCodeError, parseIntParam } = require("../endpointHelper.js");
const { Role } = require("../model/model.js");
const { passwordProblem } = require("../passwordPolicy.js");
const dbModel = require("./dbModel.js");
const logger = require("../logs.js");

// Thrown for a config problem that must stop the service from starting.
class ConfigError extends Error {}

// Compared against when the email is unknown, so a login takes about as long
// whether or not the account exists (V12).
const DUMMY_HASH = bcrypt.hashSync("no account has this password", 10);

// Pages may never be bigger than this, whatever the client asks for (V7, V13).
const MAX_PAGE_SIZE = 100;

class DB {
  constructor() {
    this.pool = null;
    this.initialized = this.initializeDatabase();
  }

  async getMenu() {
    const connection = await this.getConnection();
    try {
      const rows = await this.query(connection, `SELECT * FROM menu`);
      return rows;
    } finally {
      connection.release();
    }
  }

  async addMenuItem(item) {
    const connection = await this.getConnection();

    try {
      const addResult = await this.query(
        connection,
        `INSERT INTO menu (title, description, image, price) VALUES (?, ?, ?, ?)`,
        [item.title, item.description, item.image, item.price],
      );
      return { ...item, id: addResult.insertId };
    } finally {
      connection.release();
    }
  }

  async removeMenuItem(item) {
    const connection = await this.getConnection();
    try {
      const result = await this.query(
        connection,
        `DELETE FROM menu WHERE id=?`,
        [item.id],
      );
      return { ok: result.affectedRows > 0 };
    } finally {
      connection.release();
    }
  }

  async addUser(user) {
    const connection = await this.getConnection();
    try {
      await this.assertEmailAvailable(connection, user.email);
      const hashedPassword = await bcrypt.hash(user.password, 10);

      const userResult = await this.query(
        connection,
        `INSERT INTO user (name, email, password) VALUES (?, ?, ?)`,
        [user.name, user.email, hashedPassword],
      ).catch(rejectDuplicateEmail);
      const userId = userResult.insertId;
      for (const role of user.roles) {
        switch (role.role) {
          case Role.Franchisee: {
            const franchiseId = await this.getID(
              connection,
              "name",
              role.object,
              "franchise",
            );
            await this.query(
              connection,
              `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`,
              [userId, role.role, franchiseId],
            );
            break;
          }
          default: {
            await this.query(
              connection,
              `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`,
              [userId, role.role, 0],
            );
            break;
          }
        }
      }
      return { ...user, id: userId, password: undefined };
    } finally {
      connection.release();
    }
  }

  async getUser(email, password) {
    const connection = await this.getConnection();
    try {
      const userResult = await this.query(
        connection,
        `SELECT * FROM user WHERE email=?`,
        [email],
      );
      const user = userResult[0];
      // Always run bcrypt, even for an unknown email, so the response time
      // doesn't reveal which emails have accounts. A missing password never matches.
      const matches = await bcrypt.compare(
        password || "",
        user?.password ?? DUMMY_HASH,
      );
      if (!user || !password || !matches) {
        throw new StatusCodeError("unknown user", 404);
      }
      return await this.withRoles(connection, user);
    } finally {
      connection.release();
    }
  }

  // The id of the account MySQL matches this email to, or null. MySQL ignores
  // case and accents here, so other spellings of an email find the same account.
  async getUserIdByEmail(email) {
    const connection = await this.getConnection();
    try {
      const [user] = await this.query(
        connection,
        `SELECT id FROM user WHERE email=? ORDER BY id LIMIT 1`,
        [email],
      );
      return user?.id ?? null;
    } finally {
      connection.release();
    }
  }

  // Whether password is this account's password. Looks the account up by id,
  // so a duplicate email can't make it check a different account.
  async verifyPassword(userId, password) {
    const connection = await this.getConnection();
    try {
      const [user] = await this.query(
        connection,
        `SELECT password FROM user WHERE id=?`,
        [userId],
      );
      return await bcrypt.compare(
        typeof password === "string" ? password : "",
        user?.password ?? DUMMY_HASH,
      ) && !!user;
    } finally {
      connection.release();
    }
  }

  // Doesn't check a password, so only call this for an already authorized request.
  async getUserById(userId) {
    const connection = await this.getConnection();
    try {
      const userResult = await this.query(
        connection,
        `SELECT * FROM user WHERE id=?`,
        [userId],
      );
      const user = userResult[0];
      if (!user) {
        throw new StatusCodeError("unknown user", 404);
      }
      return await this.withRoles(connection, user);
    } finally {
      connection.release();
    }
  }

  async withRoles(connection, user) {
    const roleResult = await this.query(
      connection,
      `SELECT * FROM userRole WHERE userId=?`,
      [user.id],
    );
    const roles = roleResult.map((r) => {
      return { objectId: r.objectId || undefined, role: r.role };
    });

    return { ...user, roles: roles, password: undefined };
  }

  async updateUser(userId, name, email, password) {
    const connection = await this.getConnection();
    try {
      // Values only ever go in as placeholders, never into the SQL text (V4).
      const sets = [];
      const values = [];
      if (password) {
        sets.push("password=?");
        values.push(await bcrypt.hash(password, 10));
      }
      if (email) {
        await this.assertEmailAvailable(connection, email, userId);
        sets.push("email=?");
        values.push(email);
      }
      if (name) {
        sets.push("name=?");
        values.push(name);
      }
      if (sets.length > 0) {
        await this.query(
          connection,
          `UPDATE user SET ${sets.join(", ")} WHERE id=?`,
          [...values, userId],
        ).catch(rejectDuplicateEmail);
      }
      if (password) {
        // A new password ends every existing session (V16).
        await this.query(connection, `DELETE FROM auth WHERE userId=?`, [
          userId,
        ]);
      }
      // Look the user up by id, never by the (client supplied) email (V5).
      return this.getUserById(userId);
    } finally {
      connection.release();
    }
  }

  // The unique index on user.email is what really prevents duplicates. This
  // covers databases that don't have the index yet, and gives a clear error (V5).
  async assertEmailAvailable(connection, email, exceptUserId = 0) {
    const rows = await this.query(
      connection,
      `SELECT id FROM user WHERE email=? AND id<>?`,
      [email, exceptUserId],
    );
    if (rows.length > 0) {
      throw new StatusCodeError("email is already in use", 409);
    }
  }

  async deleteUser(userId) {
    const connection = await this.getConnection();
    try {
      const userResult = await this.query(
        connection,
        `SELECT id FROM user WHERE id=?`,
        [userId],
      );
      if (userResult.length === 0) {
        return false;
      }

      await connection.beginTransaction();
      try {
        await this.query(connection, `DELETE FROM auth WHERE userId=?`, [
          userId,
        ]);
        await this.query(connection, `DELETE FROM userRole WHERE userId=?`, [
          userId,
        ]);
        await this.query(connection, `DELETE FROM user WHERE id=?`, [userId]);
        await connection.commit();
      } catch {
        await connection.rollback();
        return false;
      }
    } finally {
      connection.release();
    }
    return true;
  }

  async getFranchises(authUser, page = 0, limit = 10, nameFilter = "*") {
    // Checked here as well as in the route, because these go into the SQL text.
    page = parseIntParam(page, "page", { min: 0 });
    limit = parseIntParam(limit, "limit", { min: 1, max: MAX_PAGE_SIZE });
    const offset = page * limit;
    nameFilter = toLikePattern(nameFilter);

    const connection = await this.getConnection();
    try {
      let franchises = await this.query(
        connection,
        `SELECT id, name FROM franchise WHERE name LIKE ? LIMIT ${limit + 1} OFFSET ${offset}`,
        [nameFilter],
      );

      const more = franchises.length > limit;
      if (more) {
        franchises = franchises.slice(0, limit);
      }

      for (const franchise of franchises) {
        if (authUser?.isRole(Role.Admin)) {
          await this.getFranchise(franchise);
        } else {
          franchise.stores = await this.query(
            connection,
            `SELECT id, name FROM store WHERE franchiseId=?`,
            [franchise.id],
          );
        }
      }
      return [franchises, more];
    } finally {
      connection.release();
    }
  }

  async getUsers(page = 1, limit = 10, nameFilter = "*") {
    page = parseIntParam(page, "page", { min: 1 });
    limit = parseIntParam(limit, "limit", { min: 1, max: MAX_PAGE_SIZE });
    const offset = this.getOffset(page, limit);
    nameFilter = toLikePattern(nameFilter);

    const connection = await this.getConnection();
    try {
      let users = await this.query(
        connection,
        `SELECT id, name, email FROM user WHERE name LIKE ? ORDER BY id LIMIT ${limit + 1} OFFSET ${offset}`,
        [nameFilter],
      );

      const more = users.length > limit;
      if (more) {
        users = users.slice(0, limit);
      }

      if (users.length > 0) {
        const roleResult = await this.query(
          connection,
          `SELECT userId, role, objectId FROM userRole WHERE userId IN (${users.map(() => "?").join(", ")})`,
          users.map((u) => u.id),
        );
        for (const user of users) {
          user.roles = roleResult
            .filter((r) => r.userId === user.id)
            .map((r) => ({ objectId: r.objectId || undefined, role: r.role }));
        }
      }

      return { users: users, more: more };
    } finally {
      connection.release();
    }
  }

  // expiresAt is when the token stops working, in seconds (the JWT's exp)
  async loginUser(userId, token, expiresAt) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      // Expired sessions are useless, so drop them instead of keeping them
      // forever (N4). Every login does this, so the table stays small.
      await this.query(connection, `DELETE FROM auth WHERE expiresAt < NOW()`);
      // FROM_UNIXTIME and NOW() use the same time zone, so they compare correctly
      await this.query(
        connection,
        `INSERT INTO auth (token, userId, expiresAt) VALUES (?, ?, FROM_UNIXTIME(?)) ON DUPLICATE KEY UPDATE token=token`,
        [token, userId, expiresAt],
      );
    } finally {
      connection.release();
    }
  }

  async isLoggedIn(token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      const authResult = await this.query(
        connection,
        `SELECT userId FROM auth WHERE token=? AND expiresAt > NOW()`,
        [token],
      );
      return authResult.length > 0;
    } finally {
      connection.release();
    }
  }

  async logoutUser(token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      await this.query(connection, `DELETE FROM auth WHERE token=?`, [token]);
    } finally {
      connection.release();
    }
  }

  async getOrders(user, page = 1) {
    page = parseIntParam(page, "page", { min: 1 });
    const connection = await this.getConnection();
    try {
      const offset = this.getOffset(page, config.db.listPerPage);
      const orders = await this.query(
        connection,
        `SELECT id, franchiseId, storeId, date FROM dinerOrder WHERE dinerId=? LIMIT ${offset},${config.db.listPerPage}`,
        [user.id],
      );
      for (const order of orders) {
        let items = await this.query(
          connection,
          `SELECT id, menuId, description, price FROM orderItem WHERE orderId=?`,
          [order.id],
        );
        order.items = items;
      }
      return { dinerId: user.id, orders: orders, page };
    } finally {
      connection.release();
    }
  }

  // The client only says which pizzas it wants. The description and price
  // always come from the menu, never from the request (V8).
  async addDinerOrder(user, order) {
    const connection = await this.getConnection();
    try {
      // Check everything before inserting, so a rejected order leaves nothing behind.
      const [store] = await this.query(
        connection,
        `SELECT id FROM store WHERE id=? AND franchiseId=?`,
        [order.storeId, order.franchiseId],
      );
      if (!store) {
        throw new StatusCodeError("unknown store", 400);
      }

      const items = [];
      for (const item of order.items) {
        const [menuItem] = await this.query(
          connection,
          `SELECT id, title, price FROM menu WHERE id=?`,
          [item.menuId],
        );
        if (!menuItem) {
          throw new StatusCodeError("unknown menu item", 400);
        }
        items.push({
          menuId: menuItem.id,
          description: menuItem.title,
          price: menuItem.price,
        });
      }

      await connection.beginTransaction();
      try {
        const orderResult = await this.query(
          connection,
          `INSERT INTO dinerOrder (dinerId, franchiseId, storeId, date) VALUES (?, ?, ?, now())`,
          [user.id, order.franchiseId, order.storeId],
        );
        const orderId = orderResult.insertId;
        for (const item of items) {
          await this.query(
            connection,
            `INSERT INTO orderItem (orderId, menuId, description, price) VALUES (?, ?, ?, ?)`,
            [orderId, item.menuId, item.description, item.price],
          );
        }
        await connection.commit();
        // Return the looked-up items, so the factory and metrics get real prices.
        return {
          franchiseId: order.franchiseId,
          storeId: order.storeId,
          items,
          id: orderId,
        };
      } catch (e) {
        await connection.rollback();
        throw e;
      }
    } finally {
      connection.release();
    }
  }

  async createFranchise(franchise) {
    const connection = await this.getConnection();
    try {
      for (const admin of franchise.admins) {
        const adminUser = await this.query(
          connection,
          `SELECT id, name FROM user WHERE email=?`,
          [admin.email],
        );
        if (adminUser.length == 0) {
          throw new StatusCodeError(
            `unknown user for franchise admin ${admin.email} provided`,
            404,
          );
        }
        admin.id = adminUser[0].id;
        admin.name = adminUser[0].name;
      }

      const franchiseResult = await this.query(
        connection,
        `INSERT INTO franchise (name) VALUES (?)`,
        [franchise.name],
      );
      franchise.id = franchiseResult.insertId;

      for (const admin of franchise.admins) {
        await this.query(
          connection,
          `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`,
          [admin.id, Role.Franchisee, franchise.id],
        );
      }

      return franchise;
    } finally {
      connection.release();
    }
  }

  async deleteFranchise(franchiseId) {
    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        await this.query(connection, `DELETE FROM store WHERE franchiseId=?`, [
          franchiseId,
        ]);
        // Other roles use objectId 0, so only remove franchisee roles.
        await this.query(
          connection,
          `DELETE FROM userRole WHERE objectId=? AND role=?`,
          [franchiseId, Role.Franchisee],
        );
        await this.query(connection, `DELETE FROM franchise WHERE id=?`, [
          franchiseId,
        ]);
        await connection.commit();
      } catch {
        await connection.rollback();
        throw new StatusCodeError("unable to delete franchise", 500);
      }
    } finally {
      connection.release();
    }
  }

  async getUserFranchises(userId) {
    const connection = await this.getConnection();
    try {
      let franchiseIds = await this.query(
        connection,
        `SELECT objectId FROM userRole WHERE role='franchisee' AND userId=?`,
        [userId],
      );
      if (franchiseIds.length === 0) {
        return [];
      }

      franchiseIds = franchiseIds.map((v) => v.objectId);
      const franchises = await this.query(
        connection,
        `SELECT id, name FROM franchise WHERE id in (${franchiseIds.map(() => "?").join(",")})`,
        franchiseIds,
      );
      for (const franchise of franchises) {
        await this.getFranchise(franchise);
      }
      return franchises;
    } finally {
      connection.release();
    }
  }

  async getFranchise(franchise) {
    const connection = await this.getConnection();
    try {
      franchise.admins = await this.query(
        connection,
        `SELECT u.id, u.name, u.email FROM userRole AS ur JOIN user AS u ON u.id=ur.userId WHERE ur.objectId=? AND ur.role='franchisee'`,
        [franchise.id],
      );

      franchise.stores = await this.query(
        connection,
        `SELECT s.id, s.name, COALESCE(SUM(oi.price), 0) AS totalRevenue FROM dinerOrder AS do JOIN orderItem AS oi ON do.id=oi.orderId RIGHT JOIN store AS s ON s.id=do.storeId WHERE s.franchiseId=? GROUP BY s.id`,
        [franchise.id],
      );

      return franchise;
    } finally {
      connection.release();
    }
  }

  async createStore(franchiseId, store) {
    const connection = await this.getConnection();
    try {
      const insertResult = await this.query(
        connection,
        `INSERT INTO store (franchiseId, name) VALUES (?, ?)`,
        [franchiseId, store.name],
      );
      return { id: insertResult.insertId, franchiseId, name: store.name };
    } finally {
      connection.release();
    }
  }

  async deleteStore(franchiseId, storeId) {
    const connection = await this.getConnection();
    try {
      await this.query(
        connection,
        `DELETE FROM store WHERE franchiseId=? AND id=?`,
        [franchiseId, storeId],
      );
    } finally {
      connection.release();
    }
  }

  getOffset(currentPage = 1, listPerPage) {
    return (currentPage - 1) * listPerPage;
  }

  getTokenSignature(token) {
    const parts = token.split(".");
    if (parts.length > 2) {
      return parts[2];
    }
    return "";
  }

  async query(connection, sql, params) {
    logger.dbLogger(sql);
    const [results] = await connection.execute(sql, params);
    return results;
  }

  async getID(connection, key, value, table) {
    const sql = `SELECT id FROM ${table} WHERE ${key}=?`;
    logger.dbLogger(sql);
    const [rows] = await connection.execute(sql, [value]);
    if (rows.length > 0) {
      return rows[0].id;
    }
    throw new Error("No ID found");
  }

  // Connections come from a pool, so a burst of requests can't open an
  // unlimited number of database connections (V13). Always release() them.
  async getConnection() {
    // Make sure the database is initialized before trying to get a connection.
    await this.initialized;
    if (!this.pool) {
      this.pool = mysql.createPool({
        ...connectionOptions(),
        database: config.db.connection.database,
        connectionLimit: config.db.connection.connectionLimit ?? 10,
      });
    }
    return this.pool.getConnection();
  }

  // Closes the pool's idle connections, so the process can exit (used by tests).
  async close() {
    await this.initialized.catch(() => {});
    if (this.pool) {
      const pool = this.pool;
      this.pool = null;
      await pool.end();
    }
  }

  async initializeDatabase() {
    try {
      const connection = await mysql.createConnection(connectionOptions());
      try {
        const dbExists = await this.checkDatabaseExists(connection);
        console.log(
          dbExists ? "Database exists" : "Database does not exist, creating it",
        );

        // Check this before creating anything. Otherwise a failed first start
        // leaves a database behind, and the next start would skip the admin.
        const initialAdmin = dbExists ? null : this.getInitialAdmin();

        await connection.query(
          `CREATE DATABASE IF NOT EXISTS ${config.db.connection.database}`,
        );
        await connection.query(`USE ${config.db.connection.database}`);

        if (!dbExists) {
          console.log("Successfully created database");
        }

        for (const statement of dbModel.tableCreateStatements) {
          await connection.query(statement);
        }
        await this.makeEmailsUnique(connection);
        await this.addSessionExpiry(connection);

        if (initialAdmin) {
          this.addUser(initialAdmin);
        }
      } finally {
        connection.end();
      }
    } catch (err) {
      if (err instanceof ConfigError) {
        throw err;
      }
      // Never log the whole connection config: it holds the password (V11).
      console.error(
        JSON.stringify({
          message: "Error initializing database",
          exception: err.message,
          host: config.db.connection.host,
          database: config.db.connection.database,
        }),
      );
    }
  }

  // Databases made before N4 was fixed have no expiresAt column in auth. Their
  // sessions are deleted when it's added: tokens from before V16 have no expiry
  // at all, so this is the only way to end them. Everyone logs in again once.
  async addSessionExpiry(connection) {
    const [columns] = await connection.query(
      `SHOW COLUMNS FROM auth LIKE 'expiresAt'`,
    );
    if (columns.length > 0) {
      return;
    }
    await connection.query(`DELETE FROM auth`);
    await connection.query(
      `ALTER TABLE auth ADD COLUMN expiresAt DATETIME NOT NULL, ADD INDEX (expiresAt)`,
    );
    console.log("Added session expiry; existing sessions were logged out");
  }

  // CREATE TABLE IF NOT EXISTS doesn't change a table that already exists,
  // so databases made before V5 was fixed get the unique email index here.
  async makeEmailsUnique(connection) {
    const [indexes] = await connection.query(
      `SHOW INDEX FROM user WHERE Column_name='email' AND Non_unique=0`,
    );
    if (indexes.length > 0) {
      return;
    }
    const [duplicates] = await connection.query(
      `SELECT email, COUNT(*) AS count FROM user GROUP BY email HAVING count > 1`,
    );
    if (duplicates.length > 0) {
      // Merging accounts needs a person to decide which one is real, so keep
      // running without the index. addUser and updateUser still refuse new duplicates.
      console.error(
        JSON.stringify({
          message: `${duplicates.length} email(s) belong to more than one user, so emails aren't unique yet. Remove the duplicate accounts and restart.`,
        }),
      );
      return;
    }
    await connection.query(`ALTER TABLE user ADD UNIQUE INDEX (email)`);
  }

  getInitialAdmin() {
    const { name, email, password } = config.defaultAdmin ?? {};
    if (!email || !password) {
      throw new ConfigError(
        "config.js must set defaultAdmin.email and defaultAdmin.password to create a new database",
      );
    }
    const problem = passwordProblem(password, { email, name });
    if (problem) {
      throw new ConfigError(`defaultAdmin.password in config.js: ${problem}`);
    }
    return {
      name: name || "常用名字",
      email,
      password,
      roles: [{ role: Role.Admin }],
    };
  }

  async checkDatabaseExists(connection) {
    const [rows] = await connection.execute(
      `SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?`,
      [config.db.connection.database],
    );
    return rows.length > 0;
  }
}

function connectionOptions() {
  const { host, port, user, password, connectTimeout, ssl } =
    config.db.connection;
  // ssl is optional. For RDS, set it to "Amazon RDS" to verify the server (V14).
  return { host, port, user, password, connectTimeout, ssl, decimalNumbers: true };
}

// Turns the name filter's * wildcards into SQL LIKE wildcards.
function toLikePattern(nameFilter) {
  if (typeof nameFilter !== "string") {
    throw new StatusCodeError("invalid name filter", 400);
  }
  return nameFilter.replace(/\*/g, "%");
}

function rejectDuplicateEmail(err) {
  if (err.code === "ER_DUP_ENTRY") {
    throw new StatusCodeError("email is already in use", 409);
  }
  throw err;
}

const db = new DB();
module.exports = { Role, DB: db, MAX_PAGE_SIZE };

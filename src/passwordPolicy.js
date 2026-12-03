// Password rules for registering and for changing a password (V9).
//
// Returns null when the password is acceptable, or a short message saying
// what's wrong with it. The message is sent to the client in a 400 response,
// so it must never echo the password back.
//
// Things to keep in mind:
//  - bcrypt only uses the first 72 *bytes* of a password. A longer one isn't
//    stronger, and anything after byte 72 is silently ignored at login.
//    Multi-byte characters (like 常用名字) use 3 bytes each: Buffer.byteLength(password).
//  - The client may send something that isn't a string at all.
function passwordProblem(password) {
  // TODO(V9): decide the rules and return a message when one is broken.
  void password;
  return null;
}

module.exports = { passwordProblem };

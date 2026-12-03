const readline = require('node:readline/promises');
const { Role, DB } = require('./database/database.js');
const { passwordProblem } = require('./passwordPolicy.js');

// The password isn't a command line argument, because other users on the machine
// can see those in the process list, and they stay in shell history (V18).
if (process.argv.length < 4) {
  console.log('Usage: [ADMIN_PASSWORD=<password>] node init.js <name> <email>');
  console.log('Without ADMIN_PASSWORD, the password is asked for.');
  process.exit(1);
}

async function readPassword() {
  if (process.env.ADMIN_PASSWORD) {
    return process.env.ADMIN_PASSWORD;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // Stop echoing what's typed, so the password doesn't show on screen.
  rl._writeToOutput = (text) => {
    if (text.startsWith('Password')) rl.output.write(text);
  };
  const password = await rl.question('Password: ');
  rl.close();
  console.log();
  return password;
}

async function main() {
  const name = process.argv[2];
  const email = process.argv[3];
  const password = await readPassword();
  const problem = passwordProblem(password, { email, name });
  if (problem) {
    console.error(`Not created: ${problem}`);
    process.exit(1);
  }
  const user = { name, email, password, roles: [{ role: Role.Admin }] };
  const r = await DB.addUser(user);
  console.log('created user: ', r);
  process.exit(0);
}

main().catch((e) => {
  console.error('Failed to create user:', e.message);
  process.exit(1);
});

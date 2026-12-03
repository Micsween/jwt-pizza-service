// Password rules for registering and for changing a password (V9, N3), following
// NIST SP 800-63B: require length, block common and guessable passwords, and
// accept any characters. Deliberately no "needs a digit and a symbol" rules
// (people answer them with Password1!) and no forced periodic changes.

// NIST's minimum when a password is the only login factor, as it is here.
const MIN_CHARACTERS = 15;
// bcrypt ignores everything after 72 bytes, so a longer password would only
// look stronger. NIST asks to allow at least 64 characters, which bcrypt can't
// always do: 64 three-byte characters (like 常) is 192 bytes. Fixing that means
// hashing differently and migrating every stored password, so this is a known gap.
const MAX_BYTES = 72;

// Common passwords that are long enough to pass the length rule. They're
// compared after simplify(), so "Password Password!" matches "passwordpassword".
const BLOCKLIST = new Set(
  [
    "passwordpassword",
    "password12345678",
    "1234567890123456",
    "123456789012345",
    "098765432109876",
    "qwertyuiopasdfgh",
    "qwertyuiopasdfghjkl",
    "qwertyuiop123456",
    "1qaz2wsx3edc4rfv",
    "abcdefghijklmnop",
    "abc123abc123abc123",
    "iloveyouiloveyou",
    "letmeinletmeinletmein",
    "welcomewelcomewelcome",
    "trustno1trustno1",
    "correcthorsebatterystaple",
    // This service's own words
    "jwtpizzajwtpizza",
    "pizzapizzapizza",
    "jwtpizzapassword",
    "pizzapassword123",
  ].map(simplify),
);

// Lowercase, without spaces, punctuation or accents, for comparing only.
// The stored password is never changed.
function simplify(text) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

// Returns null when the password is acceptable, or a short message saying
// what's wrong with it. The message goes to the client in a 400 response, so it
// never contains the password. context holds the account's email and name, so
// the password can't just be one of them.
function passwordProblem(password, { email, name } = {}) {
  if (typeof password !== "string") {
    return "password must be text";
  }
  // Characters as people count them: one per Unicode code point, so 常 is 1
  if ([...password].length < MIN_CHARACTERS) {
    return `password must be at least ${MIN_CHARACTERS} characters`;
  }
  if (Buffer.byteLength(password, "utf8") > MAX_BYTES) {
    return `password must be at most ${MAX_BYTES} bytes (about ${MAX_BYTES} letters, fewer with accents or non-Latin characters)`;
  }

  const simple = simplify(password);
  if (BLOCKLIST.has(simple)) {
    return "password is too common";
  }
  // One character over and over, like "aaaaaaaaaaaaaaa" or "!!!!!!!!!!!!!!!!"
  if (new Set(password).size === 1 || new Set(simple).size === 1) {
    return "password is too easy to guess";
  }
  // Built from the account's own details
  const localPart = typeof email === "string" ? simplify(email.split("@")[0]) : "";
  const simpleName = typeof name === "string" ? simplify(name) : "";
  if (
    (localPart.length >= 4 && simple.includes(localPart)) ||
    (simpleName.length >= 4 && simple.includes(simpleName))
  ) {
    return "password can't contain your email or name";
  }
  return null;
}

module.exports = { passwordProblem, MIN_CHARACTERS, MAX_BYTES };

// Checks for the email and name a user gives (N3). Like passwordProblem(), each
// returns null when the value is acceptable, or a message for a 400 response.

// The longest email address the standards allow (RFC 5321)
const MAX_EMAIL_CHARACTERS = 254;
// user.name is VARCHAR(255): anything longer used to fail as a 500 error
const MAX_NAME_CHARACTERS = 255;

// Something, one @, then a domain with a dot in it, and no spaces anywhere.
// Deliberately loose: the only real proof an address works is sending to it,
// and a strict pattern would turn away valid addresses like ü@例え.jp.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function emailProblem(email) {
  if (
    typeof email !== "string" ||
    [...email].length > MAX_EMAIL_CHARACTERS ||
    !EMAIL_PATTERN.test(email)
  ) {
    return "email must be a valid email address";
  }
  return null;
}

function nameProblem(name) {
  if (typeof name !== "string") {
    return "name must be text";
  }
  if (name.trim() === "") {
    return "name can't be empty";
  }
  // Characters as MySQL counts them: one per Unicode code point
  if ([...name].length > MAX_NAME_CHARACTERS) {
    return `name must be at most ${MAX_NAME_CHARACTERS} characters`;
  }
  return null;
}

module.exports = { emailProblem, nameProblem };

// Puts a Google service account key file into .dev.vars for local runs.
// Usage: pnpm dev:key path/to/service-account.json
// The key is written on one line (what .dev.vars needs); other lines are kept.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const file = process.argv[2];
if (!file) {
  console.error("Usage: pnpm dev:key path/to/service-account.json");
  process.exit(1);
}

let key;
try {
  key = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`Can't read ${file} as JSON: ${e.message}`);
  process.exit(1);
}
if (!key.client_email || typeof key.private_key !== "string" || !key.private_key.includes("BEGIN PRIVATE KEY")) {
  console.error("That file is not a Google service account JSON key (it needs client_email and private_key).");
  process.exit(1);
}

const devVars = join(dirname(fileURLToPath(import.meta.url)), "..", ".dev.vars");
const lines = existsSync(devVars)
  ? readFileSync(devVars, "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("GOOGLE_SERVICE_ACCOUNT_JSON="))
  : [];
if (!lines.some((l) => l.startsWith("ADMIN_TOKEN="))) lines.unshift("ADMIN_TOKEN=change-me-local-only");
lines.push(`GOOGLE_SERVICE_ACCOUNT_JSON=${JSON.stringify(key)}`);
writeFileSync(devVars, lines.join("\n") + "\n", { mode: 0o600 });

console.log(`Saved the key for ${key.client_email} to .dev.vars.`);
console.log("Restart `pnpm dev`, then use Test sheet access on the admin page.");

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addTestRecipient } from "../src/services/testRecipientService.js";

// The real test recipients are people's personal numbers and addresses: they live in
// scripts/test-recipients.local.json (git-ignored), a list of { "name", "email", "phone" }.
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "test-recipients.local.json");
if (!fs.existsSync(file)) {
  console.error(`No ${file}: create it with [{ "name": "...", "email": "...", "phone": "+91..." }]`);
  process.exit(1);
}
const SEED: { name: string; email: string; phone: string }[] = JSON.parse(fs.readFileSync(file, "utf8"));

for (const r of SEED) {
  const created = await addTestRecipient(r);
  console.log(`${r.name} <${r.email}> -> ${created ? "added" : "FAILED"}`);
}
process.exit(0);

// Builds these screens to run as the Distributor section of the Niveshaay app:
//   served under /distributor-app, signed in by the app's login, no separate Distributor login.
// Then puts the static files next to the standalone server, which the app starts (see
// apps/api/src/lib/distributorEngine.ts). Run with: npm run build:embedded
// MAIN_APP_URL (default http://localhost:3000) is where "please sign in" sends people.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const env = {
  ...process.env,
  NEXT_PUBLIC_EMBEDDED: "1",
  NEXT_PUBLIC_BASE_PATH: "/distributor-app",
  NEXT_PUBLIC_MAIN_APP_URL: process.env.MAIN_APP_URL ?? "http://localhost:3000",
  NEXT_TELEMETRY_DISABLED: "1",
};
execSync("npx next build", { stdio: "inherit", env });

function findServer(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name === "server.js") return full;
    if (e.isDirectory()) {
      const f = findServer(full);
      if (f) return f;
    }
  }
  return null;
}
const server = findServer(path.join(".next", "standalone"));
if (!server) throw new Error("standalone server.js not found after build");
const target = path.dirname(server);
if (fs.existsSync("public")) fs.cpSync("public", path.join(target, "public"), { recursive: true });
fs.cpSync(path.join(".next", "static"), path.join(target, ".next", "static"), { recursive: true });
console.log(`Embedded build ready: ${server}`);

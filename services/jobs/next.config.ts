import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Served inside the Niveshaay app at /jobs-app (apps/api/src/routes/jobs.ts). Keep in step with
  // src/lib/base-path.ts. Changing it needs a rebuild.
  basePath: "/jobs-app",
  poweredByHeader: false,
  // This folder is its own project inside the Niveshaay repository (which has its own lockfile).
  outputFileTracingRoot: path.resolve("."),
  // Every page here is personal, authenticated data that changes constantly, so the app renders
  // dynamically per request instead of using Cache Components / partial prerendering.
  cacheComponents: false,
  serverExternalPackages: ["@electric-sql/pglite", "postgres", "node-cron", "nodemailer", "unpdf", "mammoth"],
  // Migrations are read from ./drizzle at runtime (first DB access), so ship them with every route on serverless hosts.
  outputFileTracingIncludes: {
    "/**": ["./drizzle/**/*"],
  },
  experimental: {
    // Resume uploads (≤5 MB) and full backup restores (resume files + every job) go through server actions.
    serverActions: { bodySizeLimit: "50mb" },
    // proxy.ts buffers request bodies; past this size it would silently pass a truncated body on.
    proxyClientMaxBodySize: "50mb",
  },
  turbopack: {
    root: path.resolve("."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

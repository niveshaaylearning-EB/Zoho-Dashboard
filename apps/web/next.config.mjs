import path from "node:path";
import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Production image: a self-contained server with only the files it needs (the root Dockerfile).
  // The monorepo root is the tracing root so the shared workspace package is included.
  output: "standalone",
  experimental: {
    outputFileTracingRoot: path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."),
  },
  transpilePackages: ["@crm/shared"],
  // Dev-mode-only: Next's on-demand-entries evicts compiled pages from memory after
  // ~60s of inactivity (default maxInactiveAge); recompiling one on the next request has been
  // racing with the built-in error-page compile on this project, permanently stalling ALL
  // routes on "missing required error components" (findPageComponents(/_error) failing) until
  // a full server restart. Keeping every page warm indefinitely removes the eviction/recompile
  // race entirely. Dev-only setting, has no effect on production builds.
  onDemandEntries: {
    maxInactiveAge: 1000 * 60 * 60 * 24,
    pagesBufferLength: 20,
  },
  // Dev-mode-only: webpack's persistent filesystem cache (.next/cache/webpack) has repeatedly
  // gone stale/corrupted this project, serving 404s for CSS/JS chunks that were just compiled.
  // Documented Next.js workaround — disable it in dev so every recompile builds fresh in
  // memory instead of reusing a possibly-corrupted on-disk cache. Doesn't affect production
  // builds (`next build`), which don't run this dev-only branch.
  webpack: (config, { dev }) => {
    if (dev) {
      config.cache = false;
    }
    return config;
  },
};

export default nextConfig;

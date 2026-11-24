import type { NextConfig } from "next";

// The browser talks to /api on the same origin; Next proxies it to the FastAPI backend.
const backend = process.env.BACKEND_URL ?? "http://localhost:8000";

const nextConfig: NextConfig = {
  output: "standalone",
  // Embedded in the Niveshaay app it's served under a path (e.g. /distributor-app); standalone: "".
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  // Full exports of ~50k prospects take about a minute; the proxy's 30s default would cut them off.
  experimental: { proxyTimeout: 300_000 },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backend}/api/:path*` }];
  },
};

export default nextConfig;

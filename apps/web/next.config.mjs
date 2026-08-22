/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@crm/shared"],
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

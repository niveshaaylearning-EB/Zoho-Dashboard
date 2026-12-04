/**
 * Where the app is served (next.config.ts basePath): /jobs-app inside the Niveshaay app.
 * next/link, router.push and redirect() add it themselves; plain <a href>, <form action> and
 * fetch() don't, so those addresses go through withBase().
 */
export const BASE_PATH = "/jobs-app";

export function withBase(path: string): string {
  return `${BASE_PATH}${path}`;
}

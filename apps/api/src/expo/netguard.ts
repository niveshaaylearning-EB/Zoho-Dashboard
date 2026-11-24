import dns from "node:dns/promises";
import net from "node:net";

/**
 * Keeps Expo's page reader on the public internet. Links people paste (and links found on pages)
 * are fetched by the server, so without this a link could point at the server itself or at other
 * services on its private network (other apps on the same host, cloud metadata, the database's
 * admin tools…). Every address a name resolves to is checked, and redirects are checked again.
 */
export class PrivateAddressError extends Error {}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}
const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // private (Docker networks live here)
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (ipv4ToInt(base) >>> (32 - bits)));
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped
    if (mapped) return isPrivateAddress(mapped[1]);
    return (
      v === "::" ||
      v === "::1" ||
      /^f[cd]/.test(v) || // unique local fc00::/7
      /^fe[89ab]/.test(v) || // link-local fe80::/10
      /^ff/.test(v) || // multicast
      v.startsWith("64:ff9b:") || // NAT64 (can reach IPv4 private ranges)
      v.startsWith("2001:db8:") // documentation
    );
  }
  return true; // not an IP at all: refuse
}

/** Throws PrivateAddressError unless the URL is http(s) on a standard port and every address its
 * host resolves to is public. */
export async function assertPublicUrl(u: URL): Promise<void> {
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new PrivateAddressError("Only web pages can be read");
  if (u.port && !["80", "443"].includes(u.port)) throw new PrivateAddressError("Only standard web ports (80/443) can be read");
  if (u.username || u.password) throw new PrivateAddressError("Links with a username or password can't be read");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new PrivateAddressError("That address is on a private network");
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new PrivateAddressError("That address is on a private network");
}

/** fetch() that checks the address first and follows up to 5 redirects itself, checking each. */
export async function safeFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  let current = new URL(url);
  for (let hop = 0; hop <= 5; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, { ...init, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel();
    current = new URL(location, current);
  }
  throw new Error("Too many redirects");
}

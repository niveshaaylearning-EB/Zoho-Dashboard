"use client";

const TOKEN_KEY = "niv_token";

// Built with NEXT_PUBLIC_EMBEDDED=1 to run as the Distributor section of the Niveshaay app: served
// under NEXT_PUBLIC_BASE_PATH, signed in by the app's own login (its cookie travels with every
// same-origin request; the app checks the section, then forwards to this backend). No token here.
export const EMBEDDED = process.env.NEXT_PUBLIC_EMBEDDED === "1";
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const MAIN_APP_URL = process.env.NEXT_PUBLIC_MAIN_APP_URL ?? "";

/** Sends the whole page (not just this frame) back to the Niveshaay app's login. */
function toLogin() {
  if (typeof window === "undefined") return;
  if (EMBEDDED) (window.top ?? window).location.href = `${MAIN_APP_URL}/login`;
  else if (!window.location.pathname.startsWith("/login")) window.location.href = "/login";
}
const USER_KEY = "niv_user";

export type User = {
  id: number;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  whatsapp_phone?: string | null;
  whatsapp_verified_at?: string | null;
  last_login_at?: string | null;
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

export function setSession(token: string, user: User) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {}
}

function detail(body: unknown): string {
  if (body && typeof body === "object" && "detail" in body) {
    const d = (body as { detail: unknown }).detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) return d.map((x) => (x as { msg?: string }).msg ?? JSON.stringify(x)).join("; ");
    return JSON.stringify(d);
  }
  return "Request failed";
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = EMBEDDED ? null : getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${BASE}/api${path}`, { ...init, headers, body });
  if (res.status === 401) {
    clearSession();
    toLogin();
    throw new ApiError(401, "Session expired");
  }
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, detail(data));
  return data as T;
}

/** Download a protected file (exports, reports) using the bearer token. */
export async function download(path: string, fallbackName: string) {
  const res = await fetch(`${BASE}/api${path}`, EMBEDDED ? {} : { headers: { Authorization: `Bearer ${getToken() ?? ""}` } });
  if (!res.ok) throw new ApiError(res.status, "Download failed");
  const cd = res.headers.get("content-disposition") ?? "";
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

/** A protected picture (e.g. the email signature logo) as a temporary object URL; revoke it when done. */
export async function blobUrl(path: string): Promise<string> {
  const res = await fetch(`${BASE}/api${path}`, EMBEDDED ? {} : { headers: { Authorization: `Bearer ${getToken() ?? ""}` } });
  if (!res.ok) throw new ApiError(res.status, "Could not load the picture");
  return URL.createObjectURL(await res.blob());
}

import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth-token";
import { BASE_PATH } from "@/lib/base-path";
import { hubMode, hubRequestAllowed } from "@/lib/hub-auth";

/**
 * Inside the Niveshaay app (hub mode): every request must come from the app, for the Jobs owner
 * (lib/hub-auth.ts) — anything else is 404, and the password login page doesn't exist.
 * On its own: everything except the login page and cron endpoint (secured by CRON_SECRET) requires a session.
 */
export async function proxy(request: NextRequest) {
  let path = request.nextUrl.pathname;
  if (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`)) path = path.slice(BASE_PATH.length) || "/";
  const isCron = path.startsWith("/api/cron/");
  const isLogin = path === "/login" || path.startsWith("/login/") || path === "/api/auth" || path.startsWith("/api/auth/");

  if (hubMode()) {
    if (isCron) return NextResponse.next(); // checks CRON_SECRET itself; the app never forwards it
    if (!hubRequestAllowed(request.headers)) return new NextResponse("Not found", { status: 404 });
    if (isLogin) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (isCron || isLogin) return NextResponse.next();
  const ok = await verifySession(request.cookies.get(SESSION_COOKIE)?.value).catch(() => false);
  if (ok) return NextResponse.next();
  if (path.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Everything but the built static files: the login and cron pages too, so hub mode covers them.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"],
};

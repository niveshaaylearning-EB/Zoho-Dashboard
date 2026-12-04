import { redirect } from "next/navigation";
import { authConfigured, createSession, isAuthenticated, passwordMatches } from "@/lib/auth";
import { hubMode } from "@/lib/hub-auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BriefcaseBusiness } from "lucide-react";

export const dynamic = "force-dynamic";

const attempts = new Map<string, { n: number; until: number }>();

async function login(formData: FormData) {
  "use server";
  // Inside the Niveshaay app the password login is off (its own sign-in is used instead).
  if (hubMode()) redirect("/");
  const next = String(formData.get("next") || "/");
  const key = "owner";
  const a = attempts.get(key);
  if (a && a.until > Date.now()) redirect(`/login?error=locked`);
  if (!passwordMatches(String(formData.get("password") ?? ""))) {
    const n = (a?.n ?? 0) + 1;
    attempts.set(key, { n, until: n >= 5 ? Date.now() + 5 * 60000 : 0 });
    redirect(`/login?error=invalid${next !== "/" ? `&next=${encodeURIComponent(next)}` : ""}`);
  }
  attempts.delete(key);
  await createSession();
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/");
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (hubMode()) redirect("/");
  const sp = await searchParams;
  if (authConfigured() && (await isAuthenticated())) redirect("/");
  const error = typeof sp.error === "string" ? sp.error : undefined;
  const next = typeof sp.next === "string" ? sp.next : "/";
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <BriefcaseBusiness className="size-5" />
          </div>
          <CardTitle>Career Command Centre</CardTitle>
          <CardDescription>Sign in to your private job-search workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          {!authConfigured() ? (
            <div className="space-y-2 text-sm">
              <p className="font-medium">Login is not configured yet.</p>
              <p className="text-muted-foreground">
                Set <code className="rounded bg-muted px-1">APP_PASSWORD</code> and a 32+ character{" "}
                <code className="rounded bg-muted px-1">SESSION_SECRET</code> in <code>.env.local</code> (or your host&apos;s environment), then restart.
              </p>
            </div>
          ) : (
            <form action={login} className="space-y-4">
              <input type="hidden" name="next" value={next} />
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input id="password" name="password" type="password" autoComplete="current-password" required autoFocus />
              </div>
              {error === "invalid" && <p className="text-sm text-destructive">Incorrect password.</p>}
              {error === "locked" && <p className="text-sm text-destructive">Too many attempts. Try again in 5 minutes.</p>}
              <Button type="submit" className="w-full">
                Sign in
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

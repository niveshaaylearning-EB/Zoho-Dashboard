"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { updateSource } from "@/app/actions/settings";

export type SourceView = {
  key: string;
  name: string;
  kind: string;
  access: string;
  enabled: boolean;
  config: Record<string, unknown>;
  website: string | null;
  notes: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  lastJobsFound: number | null;
  missingEnv: string[];
  envKeys: string[];
};

const ACCESS_LABEL: Record<string, string> = { automated: "Automated", requires_key: "Official API (key)", manual_only: "Manual import only" };

export function SourceCard({ s, monitoredCount }: { s: SourceView; monitoredCount?: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const configured = s.missingEnv.length === 0;
  const save = (patch: { enabled?: boolean; config?: Record<string, unknown> }, msg?: string) =>
    start(async () => {
      const res = await updateSource(s.key, patch);
      if (res.ok) {
        if (msg) toast.success(msg);
        router.refresh();
      } else toast.error(res.error);
    });

  return (
    <Card size="sm" className={cn(!s.enabled && "opacity-80")}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          {s.name}
          <Badge variant={s.access === "automated" ? "secondary" : "outline"} className="text-[10px]">
            {ACCESS_LABEL[s.access] ?? s.access}
          </Badge>
        </CardTitle>
        <CardDescription className="text-xs">{s.notes}</CardDescription>
        <CardAction>
          <Switch checked={s.enabled} disabled={pending} onCheckedChange={(v) => save({ enabled: v }, v ? `${s.name} enabled` : `${s.name} disabled`)} aria-label={`Include ${s.name} in scans`} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {!configured ? (
          <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
            <KeyRound className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
            <div>
              Not configured. Set{" "}
              {s.missingEnv.map((k, i) => (
                <span key={k}>
                  {i > 0 && ", "}
                  <code className="rounded bg-muted px-1">{k}</code>
                </span>
              ))}{" "}
              in the server environment (.env.local or your host&apos;s settings) and restart. Until then this source is skipped — it is not counted as a failure.
              {s.website && (
                <>
                  {" "}
                  <a href={s.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 underline">
                    Get a key <ExternalLink className="size-3" />
                  </a>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="text-muted-foreground">
            {s.envKeys.length > 0 && <span className="text-[var(--success-ink)]">Key configured · </span>}
            {s.lastRunAt ? (
              <>
                Last run {ago(s.lastRunAt)} ·{" "}
                <span className={cn(s.lastStatus === "error" && "text-destructive", s.lastStatus === "partial" && "text-amber-600 dark:text-amber-400")}>{s.lastStatus?.replace(/_/g, " ")}</span>
                {s.lastJobsFound != null && ` · ${s.lastJobsFound} postings read`}
                {s.lastError && <div className={cn("mt-0.5", s.lastStatus === "error" ? "text-destructive" : "")}>{s.lastError}</div>}
              </>
            ) : (
              "Not run yet."
            )}
          </div>
        )}

        {s.key === "company_boards" && (
          <p>
            {monitoredCount ?? 0} monitored compan{monitoredCount === 1 ? "y" : "ies"} with a careers source.{" "}
            <Link href="/companies?view=monitored" className="underline">
              Manage companies
            </Link>
          </p>
        )}
        {(s.key === "adzuna" || s.key === "jooble" || s.key === "serpapi_google_jobs" || s.key === "himalayas") && <ApiConfig s={s} onSave={(config) => save({ config }, "Settings saved")} pending={pending} />}
        {s.key === "rss" && <RssConfig s={s} onSave={(config) => save({ config }, "Feeds saved")} pending={pending} />}
      </CardContent>
    </Card>
  );
}

function ApiConfig({ s, onSave, pending }: { s: SourceView; onSave: (c: Record<string, unknown>) => void; pending: boolean }) {
  const c = s.config;
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const out: Record<string, unknown> = {};
        for (const [k, v] of fd.entries()) {
          const t = String(v).trim();
          out[k] = k === "location" ? t || "India" : Math.max(1, Math.min(k === "resultsPerQuery" ? 50 : 60, Number(t) || 1));
        }
        onSave(out);
      }}
    >
      <NumField name="queriesPerScan" label="Searches per scan" value={c.queriesPerScan} hint="Rotates through your category titles" />
      {s.key === "adzuna" && <NumField name="resultsPerQuery" label="Results per search" value={c.resultsPerQuery} />}
      {s.key === "adzuna" && <NumField name="maxDaysOld" label="Max posting age (days)" value={c.maxDaysOld} />}
      {s.key !== "adzuna" && s.key !== "himalayas" && (
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Location</Label>
          <Input name="location" defaultValue={String(c.location ?? "India")} className="h-7 w-32 text-xs" />
        </div>
      )}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending && <Loader2 className="animate-spin" />} Save
      </Button>
    </form>
  );
}

function NumField({ name, label, value, hint }: { name: string; label: string; value: unknown; hint?: string }) {
  return (
    <div className="space-y-1" title={hint}>
      <Label className="text-[11px] text-muted-foreground">{label}</Label>
      <Input name={name} type="number" min={1} defaultValue={value != null ? String(value) : ""} className="h-7 w-24 text-xs" />
    </div>
  );
}

function RssConfig({ s, onSave, pending }: { s: SourceView; onSave: (c: Record<string, unknown>) => void; pending: boolean }) {
  const [text, setText] = useState(((s.config.feeds as string[] | undefined) ?? []).join("\n"));
  return (
    <div className="space-y-2">
      <Label className="text-[11px] text-muted-foreground">Feed URLs (one per line)</Label>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="https://…/jobs.rss" className="text-xs" />
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          onSave({
            feeds: text
              .split(/\r?\n/)
              .map((x) => x.trim())
              .filter(Boolean),
          })
        }
      >
        {pending && <Loader2 className="animate-spin" />} Save feeds
      </Button>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { startScan } from "@/app/actions/scan";
import { withBase } from "@/lib/base-path";

type RunStatus = {
  id: number;
  status: string;
  jobsFetched: number;
  jobsNew: number;
  duplicatesRemoved: number;
  jobsAnalyzed: number;
  sourcesScanned: number;
  sourcesFailed: number;
  log: string[];
};

export function ScanButton({ size = "sm" }: { size?: "sm" | "default" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [runId, setRunId] = useState<number | null>(null);
  const [progress, setProgress] = useState<string>("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!runId) return;
    const poll = async () => {
      try {
        const res = await fetch(withBase(`/api/scan/status?id=${runId}`), { cache: "no-store" });
        if (!res.ok) return;
        const run: RunStatus = await res.json();
        setProgress(run.log.at(-1)?.replace(/^\d\d:\d\d:\d\d /, "") ?? "Scanning…");
        if (run.status !== "running") {
          if (timer.current) clearInterval(timer.current);
          setRunId(null);
          setProgress("");
          const summary = `${run.jobsNew} new · ${run.duplicatesRemoved} duplicates · ${run.jobsAnalyzed} analysed`;
          if (run.status === "completed" && run.sourcesScanned === 0)
            toast.warning("Nothing was scanned", {
              description: "No job source is set up yet. Open Sources & Scans to add an API key, an RSS feed or a monitored company.",
              action: { label: "Open", onClick: () => router.push("/sources") },
              duration: 12000,
            });
          else if (run.status === "completed") toast.success("Scan complete", { description: summary });
          else if (run.status === "partial") toast.warning(`Scan finished — ${run.sourcesFailed} source(s) failed`, { description: summary });
          else toast.error("Scan failed", { description: "Open Sources & Scans for details." });
          router.refresh();
        }
      } catch {
        /* transient; keep polling */
      }
    };
    timer.current = setInterval(poll, 2500);
    poll();
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [runId, router]);

  const busy = pending || runId != null;
  return (
    <Button
      size={size}
      disabled={busy}
      title={progress || "Search all configured sources now"}
      onClick={() =>
        start(async () => {
          const res = await startScan();
          if (!res.ok) toast.error(res.error);
          else {
            setRunId(res.runId);
            toast.info("Scan started", { description: "Fetching from all configured sources…" });
          }
        })
      }
    >
      {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      <span className="hidden max-w-56 truncate sm:inline">{busy ? progress || "Scanning…" : "Scan Jobs Now"}</span>
    </Button>
  );
}

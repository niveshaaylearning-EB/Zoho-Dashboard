"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formSubmit } from "@/lib/form";
import { rescoreAllJobs, saveScoring } from "@/app/actions/settings";
import { Check, Field, SaveButton, Section } from "./field";

const PARAMS = [
  { key: "experience", label: "Experience match" },
  { key: "skills", label: "Skills match" },
  { key: "industry", label: "Industry match" },
  { key: "responsibilities", label: "Responsibilities match" },
  { key: "salary", label: "Salary suitability" },
  { key: "location", label: "Location / work mode" },
] as const;
const DEFAULTS: Record<string, number> = { experience: 25, skills: 25, industry: 15, responsibilities: 15, salary: 10, location: 10 };

export type ScoringData = {
  weights: Record<string, number>;
  aiEnabled: boolean;
  aiMinRuleScore: number;
  aiMaxJobsPerScan: number;
  aiConfigured: boolean;
  model: string;
};

export function ScoringForm({ data }: { data: ScoringData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [w, setW] = useState<Record<string, string>>(Object.fromEntries(PARAMS.map((p) => [p.key, String(data.weights[p.key] ?? 0)])));
  const total = PARAMS.reduce((s, p) => s + Math.max(0, Number(w[p.key]) || 0), 0);

  const rescore = (ai: boolean) => {
    if (ai && !confirm("Re-analyse every open job with AI? This makes one API call per job (up to your per-scan AI limit) and is billed to your Anthropic account.")) return;
    setBusy(ai ? "ai" : "rules");
    start(async () => {
      const res = await rescoreAllJobs(ai);
      setBusy(null);
      if (res.ok) toast.success(res.message, { duration: 10000 });
      else toast.error(res.error);
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      <form
        className="space-y-4"
        onSubmit={formSubmit((fd) =>
          start(async () => {
            const res = await saveScoring(fd);
            if (res.ok) {
              toast.success(`Scoring saved. ${res.rescored} match score(s) recalculated with the new weights.`);
              router.refresh();
            } else toast.error(res.error);
          }),
        )}
      >
        <Section
          title="Match score weights"
          description="Each job is rated 0–100% on every parameter; the score is the weighted average. Changing weights recalculates all scores instantly, without new AI calls. Weights don't need to add up to 100 — they are normalised."
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {PARAMS.map((p) => {
              const v = Math.max(0, Number(w[p.key]) || 0);
              return (
                <Field key={p.key} label={p.label} hint={total ? `${Math.round((v / total) * 100)}% of the score` : undefined}>
                  <Input name={`w_${p.key}`} type="number" min={0} max={100} value={w[p.key]} onChange={(e) => setW((x) => ({ ...x, [p.key]: e.target.value }))} />
                </Field>
              );
            })}
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="tabular">Total: {total}</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setW(Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, String(v)])))}>
              <RotateCcw /> Reset to 25/25/15/15/10/10
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">Labels: 85–100 Excellent · 70–84 Good · 50–69 Moderate · below 50 Low.</p>
        </Section>

        <Section
          title="AI analysis"
          description={
            data.aiConfigured ? (
              <>
                Model: <code>{data.model}</code>. Jobs are first scored by transparent rules; the most promising are then analysed by AI for a deeper read (missing skills, qualification fit, interview likelihood, recommendation).
              </>
            ) : (
              "ANTHROPIC_API_KEY is not set on the server, so every job is scored by rules only. Add the key to enable AI analysis."
            )
          }
        >
          <Check name="aiEnabled" label="Use AI analysis during scans" defaultChecked={data.aiEnabled} disabled={!data.aiConfigured} />
          {!data.aiConfigured && <input type="hidden" name="aiEnabled" value={data.aiEnabled ? "on" : ""} />}
          <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
            <Field label="Only analyse jobs with rule score ≥" hint="Saves cost by skipping clearly unrelated jobs.">
              <Input name="aiMinRuleScore" type="number" min={0} max={100} defaultValue={data.aiMinRuleScore} />
            </Field>
            <Field label="Max AI analyses per scan" hint="Others keep their rule-based score.">
              <Input name="aiMaxJobsPerScan" type="number" min={0} max={500} defaultValue={data.aiMaxJobsPerScan} />
            </Field>
          </div>
        </Section>
        <SaveButton pending={pending && !busy}>Save scoring</SaveButton>
      </form>

      <Section title="Re-score existing jobs" description="Use after editing your profile or preferences. Rule re-scoring is free and instant; AI re-analysis calls the API.">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={pending} onClick={() => rescore(false)}>
            {busy === "rules" ? <Loader2 className="animate-spin" /> : <RotateCcw />} Re-score all by rules
          </Button>
          <Button variant="outline" size="sm" disabled={pending || !data.aiConfigured} onClick={() => rescore(true)}>
            {busy === "ai" ? <Loader2 className="animate-spin" /> : <Sparkles />} Re-analyse with AI
          </Button>
        </div>
      </Section>
    </div>
  );
}

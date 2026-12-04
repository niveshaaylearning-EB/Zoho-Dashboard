"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formSubmit } from "@/lib/form";
import { formatINR } from "@/lib/parse/salary";
import { saveCategories, savePreferences } from "@/app/actions/settings";
import { Check, Field, SaveButton, Section } from "./field";
import { rescoreToast } from "./profile-form";

export type PrefsData = {
  minMonthlySalary: number;
  idealMonthlyMin: number;
  idealMonthlyMax: number;
  preferredLpaMin: number;
  preferredLpaMax: number;
  highPayingLpa: number;
  experienceMin: number;
  experienceMax: number;
  workModes: string[];
  employmentTypes: string[];
  preferredLocations: string[];
  additionalLocations: string[];
  industries: string[];
  remoteAllIndia: boolean;
  internationalRemote: boolean;
  minScoreToKeep: number;
};

export function PreferencesForm({ prefs }: { prefs: PrefsData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [minMonthly, setMinMonthly] = useState(String(prefs.minMonthlySalary));
  const lpa = (m: string) => (Number(m) > 0 ? ((Number(m) * 12) / 1e5).toFixed(1) : "—");
  return (
    <form
      className="space-y-4"
      onSubmit={formSubmit((fd) =>
        start(async () => {
          const res = await savePreferences(fd);
          if (res.ok) {
            toast.success("Preferences saved", {
              description: "Salary and location fit are part of every score. Re-score existing jobs to apply.",
              action: { label: "Re-score now", onClick: rescoreToast },
              duration: 12000,
            });
            router.refresh();
          } else toast.error(res.error);
        }),
      )}
    >
      <Section title="Salary" description="Used for salary suitability. Jobs without a disclosed salary are never assumed to meet these.">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="Minimum (₹/month)" hint={`≈ ₹${lpa(minMonthly)} LPA`}>
            <Input name="minMonthlySalary" type="number" min={0} step={1000} value={minMonthly} onChange={(e) => setMinMonthly(e.target.value)} />
          </Field>
          <Field label="Ideal from (₹/month)">
            <Input name="idealMonthlyMin" type="number" min={0} step={1000} defaultValue={prefs.idealMonthlyMin} />
          </Field>
          <Field label="Ideal to (₹/month)">
            <Input name="idealMonthlyMax" type="number" min={0} step={1000} defaultValue={prefs.idealMonthlyMax} />
          </Field>
          <Field label="Preferred from (₹ LPA)">
            <Input name="preferredLpaMin" type="number" min={0} step={0.5} defaultValue={prefs.preferredLpaMin} />
          </Field>
          <Field label="Preferred to (₹ LPA)">
            <Input name="preferredLpaMax" type="number" min={0} step={0.5} defaultValue={prefs.preferredLpaMax} />
          </Field>
          <Field label="High-paying from (₹ LPA)" hint="Category F threshold">
            <Input name="highPayingLpa" type="number" min={0} step={0.5} defaultValue={prefs.highPayingLpa} />
          </Field>
        </div>
        <p className="text-[11px] text-muted-foreground">Currently: minimum {formatINR(prefs.minMonthlySalary)}/month, ideal {formatINR(prefs.idealMonthlyMin)}–{formatINR(prefs.idealMonthlyMax)}/month.</p>
      </Section>

      <Section title="Role" description="Experience range you are targeting, work modes and employment types.">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Experience from (years)">
            <Input name="experienceMin" type="number" min={0} max={40} defaultValue={prefs.experienceMin} />
          </Field>
          <Field label="Experience to (years)">
            <Input name="experienceMax" type="number" min={0} max={40} defaultValue={prefs.experienceMax} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Check name="mode_remote" label="Remote" defaultChecked={prefs.workModes.includes("remote")} />
          <Check name="mode_hybrid" label="Hybrid" defaultChecked={prefs.workModes.includes("hybrid")} />
          <Check name="mode_office" label="Office" defaultChecked={prefs.workModes.includes("office")} />
          <span className="w-px bg-border" />
          <Check name="type_full-time" label="Full-time" defaultChecked={prefs.employmentTypes.includes("full-time")} />
          <Check name="type_contract" label="Contract" defaultChecked={prefs.employmentTypes.includes("contract")} />
          <Check name="type_part-time" label="Part-time" defaultChecked={prefs.employmentTypes.includes("part-time")} />
        </div>
      </Section>

      <Section title="Locations and industries" description="One per line.">
        <div className="grid gap-3 lg:grid-cols-3">
          <Field label="Preferred cities">
            <Textarea name="preferredLocations" rows={5} defaultValue={prefs.preferredLocations.join("\n")} />
          </Field>
          <Field label="Additional cities">
            <Textarea name="additionalLocations" rows={5} defaultValue={prefs.additionalLocations.join("\n")} />
          </Field>
          <Field label="Preferred industries">
            <Textarea name="industries" rows={5} defaultValue={prefs.industries.join("\n")} />
          </Field>
        </div>
        <Check name="remoteAllIndia" label="Search remote jobs across all of India" defaultChecked={prefs.remoteAllIndia} />
        <Check
          name="internationalRemote"
          label="Include international remote jobs open to applicants in India"
          defaultChecked={prefs.internationalRemote}
          hint="Remote roles at employers abroad that accept people living in India (worldwide, APAC or Asia), from Himalayas, We Work Remotely, Jobicy and the international companies you monitor. Roles limited to other countries are never kept. Turning this off skips those boards in scans."
        />
      </Section>

      <Section title="Relevance filter" description="Scanned jobs scoring below this (rule-based score) are not stored, so the database isn't flooded with unrelated roles. Imported and manually added jobs are always kept.">
        <Field label="Minimum score to keep (0–90)" className="max-w-xs">
          <Input name="minScoreToKeep" type="number" min={0} max={90} defaultValue={prefs.minScoreToKeep} />
        </Field>
      </Section>

      <SaveButton pending={pending}>Save preferences</SaveButton>
    </form>
  );
}

/* ------------------------------- Categories -------------------------------- */

export type CategoryData = { key: string; name: string; titles: string[]; minLpa: number | null; enabled: boolean };
type CatRow = { key: string; name: string; titles: string; minLpa: string; enabled: boolean };

export function CategoriesEditor({ categories }: { categories: CategoryData[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [rows, setRows] = useState<CatRow[]>(
    categories.map((c) => ({ key: c.key, name: c.name, titles: c.titles.join("\n"), minLpa: c.minLpa != null ? String(c.minLpa) : "", enabled: c.enabled })),
  );
  const update = (i: number, patch: Partial<CatRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setRows((r) => {
      const n = [...r];
      const t = i + d;
      if (t < 0 || t >= n.length) return r;
      [n[i], n[t]] = [n[t], n[i]];
      return n;
    });

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Each category&apos;s job titles become search queries for the API sources, and jobs are tagged with the category they fit best. A minimum salary marks a premium category (like F: ₹15 LPA+) — those jobs are shown only when they also match your profile reasonably well.
      </p>
      {rows.map((r, i) => (
        <div key={i} className="grid gap-2 rounded-lg border p-3 lg:grid-cols-[220px_1fr_140px_auto]">
          <div className="space-y-2">
            <Input value={r.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="Category name" aria-label="Category name" />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={r.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} className="size-4 accent-primary" /> Search this category
            </label>
          </div>
          <Textarea value={r.titles} onChange={(e) => update(i, { titles: e.target.value })} rows={4} placeholder="Job titles, one per line" aria-label="Job titles" className="text-xs" />
          <Field label="Min salary (₹ LPA)">
            <Input value={r.minLpa} onChange={(e) => update(i, { minLpa: e.target.value })} type="number" min={0} step={0.5} placeholder="none" />
          </Field>
          <div className="flex gap-0.5 lg:flex-col">
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Delete category"
              onClick={() => {
                if (confirm(`Delete category “${r.name}”?`)) setRows((x) => x.filter((_, j) => j !== i));
              }}
            >
              <Trash2 />
            </Button>
          </div>
        </div>
      ))}
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setRows((x) => [...x, { key: "", name: "", titles: "", minLpa: "", enabled: true }])}>
          <Plus /> Add category
        </Button>
        <Button
          size="sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const payload = rows.map((r) => ({
                key: r.key,
                name: r.name,
                titles: r.titles.split(/\r?\n/),
                minLpa: r.minLpa ? Number(r.minLpa) : null,
                enabled: r.enabled,
              }));
              if (payload.some((p) => !p.name.trim())) return void toast.error("Every category needs a name.");
              const res = await saveCategories(payload);
              if (res.ok) {
                toast.success("Categories saved", { description: "New titles are used from the next scan." });
                router.refresh();
              } else toast.error(res.error);
            })
          }
        >
          Save categories
        </Button>
      </div>
    </div>
  );
}

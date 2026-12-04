"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formSubmit } from "@/lib/form";
import { rescoreAllJobs, saveProfile } from "@/app/actions/settings";
import { Check, Field, SaveButton, Section } from "./field";

export type ProfileData = {
  fullName: string;
  headline: string;
  email: string;
  phone: string;
  currentLocation: string;
  experienceYears: number;
  education: string;
  summary: string;
  workHistory: { title: string; company: string; period?: string; highlights?: string[] }[];
  skills: string[];
  certifications: string[];
  industries: string[];
  noticePeriod: string;
  openToRelocation: boolean;
  currentCtcLpa: number | null;
};

type Row = { title: string; company: string; period: string; highlights: string };

export function rescoreToast() {
  toast.promise(
    rescoreAllJobs(false).then((r) => {
      if (!r.ok) throw new Error(r.error);
      return r.message;
    }),
    { loading: "Re-scoring jobs…", success: (m: string) => m, error: (e: Error) => e.message },
  );
}

export function ProfileForm({ profile }: { profile: ProfileData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [rows, setRows] = useState<Row[]>(
    profile.workHistory.map((w) => ({ title: w.title, company: w.company, period: w.period ?? "", highlights: (w.highlights ?? []).join("\n") })),
  );
  const update = (i: number, patch: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setRows((r) => {
      const n = [...r];
      const t = i + d;
      if (t < 0 || t >= n.length) return r;
      [n[i], n[t]] = [n[t], n[i]];
      return n;
    });

  return (
    <form
      className="space-y-4"
      onSubmit={formSubmit((fd) =>
        start(async () => {
          fd.set("workHistory", JSON.stringify(rows.map((r) => ({ title: r.title, company: r.company, period: r.period, highlights: r.highlights.split(/\r?\n/) }))));
          const res = await saveProfile(fd);
          if (res.ok) {
            toast.success("Profile saved", {
              description: "Match scores use your profile. Re-score existing jobs to apply the changes.",
              action: { label: "Re-score now", onClick: rescoreToast },
              duration: 12000,
            });
            router.refresh();
          } else toast.error(res.error);
        }),
      )}
    >
      <Section title="About you" description="Used for matching and as the only source of facts for tailored resumes and cover letters.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Full name">
            <Input name="fullName" defaultValue={profile.fullName} />
          </Field>
          <Field label="Email (for documents)">
            <Input name="email" type="email" defaultValue={profile.email} />
          </Field>
          <Field label="Phone (for documents)">
            <Input name="phone" type="tel" defaultValue={profile.phone} />
          </Field>
          <Field label="Headline" className="sm:col-span-2">
            <Input name="headline" defaultValue={profile.headline} />
          </Field>
          <Field label="Current location">
            <Input name="currentLocation" defaultValue={profile.currentLocation} placeholder="e.g. Surat, Gujarat" />
          </Field>
          <Field label="Total experience (years)">
            <Input name="experienceYears" type="number" step="0.5" min={0} max={50} defaultValue={profile.experienceYears} required />
          </Field>
          <Field label="Education">
            <Input name="education" defaultValue={profile.education} />
          </Field>
          <Field label="Current CTC (₹ LPA, private)">
            <Input name="currentCtcLpa" type="number" step="0.1" min={0} defaultValue={profile.currentCtcLpa ?? ""} />
          </Field>
          <Field label="Notice period">
            <Input name="noticePeriod" defaultValue={profile.noticePeriod} placeholder="e.g. 30 days" />
          </Field>
          <div className="flex items-end pb-1">
            <Check name="openToRelocation" label="Open to relocation" defaultChecked={profile.openToRelocation} />
          </div>
        </div>
        <Field label="Professional summary">
          <Textarea name="summary" rows={4} defaultValue={profile.summary} />
        </Field>
      </Section>

      <Section title="Skills, certifications and industries" description="One per line. These drive skill matching and the missing-skills analysis.">
        <div className="grid gap-3 lg:grid-cols-3">
          <Field label={`Core skills (${profile.skills.length})`}>
            <Textarea name="skills" rows={12} defaultValue={profile.skills.join("\n")} />
          </Field>
          <Field label="Certifications">
            <Textarea name="certifications" rows={12} defaultValue={profile.certifications.join("\n")} />
          </Field>
          <Field label="Industries you've worked in">
            <Textarea name="industries" rows={12} defaultValue={profile.industries.join("\n")} />
          </Field>
        </div>
      </Section>

      <Section title="Work history" description="Most recent first. Highlights are optional, one per line — only add what you actually did; the AI never invents experience.">
        <div className="space-y-3">
          {rows.map((r, i) => (
            <div key={i} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_1fr_160px_auto]">
              <Input value={r.title} onChange={(e) => update(i, { title: e.target.value })} placeholder="Job title" aria-label="Job title" />
              <Input value={r.company} onChange={(e) => update(i, { company: e.target.value })} placeholder="Company" aria-label="Company" />
              <Input value={r.period} onChange={(e) => update(i, { period: e.target.value })} placeholder="e.g. 2022 – Present" aria-label="Period" />
              <div className="flex gap-0.5">
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown />
                </Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Remove role" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                  <Trash2 />
                </Button>
              </div>
              <Textarea
                value={r.highlights}
                onChange={(e) => update(i, { highlights: e.target.value })}
                rows={3}
                placeholder="Achievements and responsibilities, one per line"
                className="sm:col-span-4"
                aria-label="Highlights"
              />
            </div>
          ))}
          <Button type="button" size="sm" variant="outline" onClick={() => setRows((x) => [...x, { title: "", company: "", period: "", highlights: "" }])}>
            <Plus /> Add role
          </Button>
        </div>
      </Section>

      <SaveButton pending={pending}>Save profile</SaveButton>
    </form>
  );
}

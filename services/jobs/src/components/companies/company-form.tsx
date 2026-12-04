"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FlaskConical, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { formSubmit } from "@/lib/form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { saveCompany, testCompanySource } from "@/app/actions/companies";

export type CompanyFormValues = {
  id?: number;
  name: string;
  industry: string | null;
  website: string | null;
  careersUrl: string | null;
  atsType: string | null;
  atsSlug: string | null;
  headquarters: string | null;
  employeeCount: string | null;
  profile: string | null;
  notes: string | null;
  isPreferred: boolean;
  isMonitored: boolean;
  isInternational?: boolean;
};

const ATS_HELP: Record<string, string> = {
  greenhouse: "Board token — the part after boards.greenhouse.io/ (e.g. “acme”).",
  lever: "Company slug — the part after jobs.lever.co/.",
  ashby: "Job board name — the part after jobs.ashbyhq.com/.",
  smartrecruiters: "Company identifier — the part after careers.smartrecruiters.com/.",
  oracle:
    "Uses the careers URL above: the Oracle career site address, ending in /hcmUI/CandidateExperience/en/sites/<site>. Each scan reads the newest postings plus searches for a few of your target titles.",
  careerpage: "Uses the careers URL below. Works only if the page publishes schema.org JobPosting data; robots.txt is respected.",
};

export function CompanyForm({ initial, onSaved }: { initial?: CompanyFormValues; onSaved?: (id: number) => void }) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  const [testing, setTesting] = useState(false);
  const [ats, setAts] = useState(initial?.atsType ?? "");

  return (
    <form
      ref={formRef}
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={formSubmit((fd) =>
        start(async () => {
          const res = await saveCompany(fd);
          if (res.ok) {
            toast.success("Company saved");
            onSaved?.(res.id);
            router.refresh();
          } else toast.error(res.error);
        }))}
    >
      {initial?.id && <input type="hidden" name="id" value={initial.id} />}
      <Field label="Company name">
        <Input name="name" defaultValue={initial?.name} required />
      </Field>
      <Field label="Industry">
        <Input name="industry" defaultValue={initial?.industry ?? ""} placeholder="e.g. Wealth Management" />
      </Field>
      <Field label="Website">
        <Input name="website" type="url" defaultValue={initial?.website ?? ""} placeholder="https://" />
      </Field>
      <Field label="Careers page URL">
        <Input name="careersUrl" type="url" defaultValue={initial?.careersUrl ?? ""} placeholder="https://" />
      </Field>
      <Field label="Headquarters">
        <Input name="headquarters" defaultValue={initial?.headquarters ?? ""} />
      </Field>
      <Field label="Employee count">
        <Input name="employeeCount" defaultValue={initial?.employeeCount ?? ""} placeholder="e.g. 1,000–5,000" />
      </Field>

      <fieldset className="space-y-2 rounded-md border p-3 sm:col-span-2">
        <legend className="px-1 text-xs font-medium">Automatic monitoring (optional)</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Careers source">
            <NativeSelect name="atsType" value={ats} onChange={(e) => setAts(e.target.value)}>
              <option value="">Not set</option>
              <option value="greenhouse">Greenhouse (public job board API)</option>
              <option value="lever">Lever (public postings API)</option>
              <option value="ashby">Ashby (public job board API)</option>
              <option value="smartrecruiters">SmartRecruiters (public postings API)</option>
              <option value="oracle">Oracle Recruiting Cloud (public career site API)</option>
              <option value="careerpage">Careers page (structured data)</option>
            </NativeSelect>
          </Field>
          {ats && ats !== "careerpage" && ats !== "oracle" && (
            <Field label="Board id">
              <Input name="atsSlug" defaultValue={initial?.atsSlug ?? ""} required />
            </Field>
          )}
        </div>
        {ats && <p className="text-[11px] text-muted-foreground">{ATS_HELP[ats]}</p>}
        <p className="text-[11px] text-muted-foreground">
          Only enter a board you have confirmed exists — use “Test source” to check. Many Indian employers use their own portals or Naukri/LinkedIn, which cannot be monitored automatically; add their jobs by URL instead.
        </p>
        <div className="flex flex-wrap items-center gap-4 pt-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="isMonitored" defaultChecked={initial?.isMonitored} className="size-4 accent-primary" /> Monitor this company in every scan
          </label>
          <label className="flex items-center gap-2 text-sm" title="Its board lists roles worldwide: keep only roles in India, or remote roles open to applicants in India.">
            <input type="checkbox" name="isInternational" defaultChecked={initial?.isInternational} className="size-4 accent-primary" /> International employer (keep only roles in India or remote roles open to India)
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={testing || !ats}
            onClick={async () => {
              if (!formRef.current) return;
              setTesting(true);
              const res = await testCompanySource(new FormData(formRef.current));
              setTesting(false);
              if (res.ok) toast.success(res.message, { duration: 8000 });
              else toast.error(res.error, { duration: 8000 });
            }}
          >
            {testing ? <Loader2 className="animate-spin" /> : <FlaskConical />} Test source
          </Button>
        </div>
      </fieldset>

      <div className="sm:col-span-2">
        <Field label="Company profile">
          <Textarea name="profile" rows={3} defaultValue={initial?.profile ?? ""} placeholder="What they do, business lines, culture — from your own research." />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Notes">
          <Textarea name="notes" rows={3} defaultValue={initial?.notes ?? ""} placeholder="Contacts, referrals, interview feedback…" />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="isPreferred" defaultChecked={initial?.isPreferred ?? true} className="size-4 accent-primary" /> Target company (boosts alerts for its openings)
      </label>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending && <Loader2 className="animate-spin" />} {initial?.id ? "Save company" : "Add company"}
        </Button>
      </div>
    </form>
  );
}

export function AddCompanyButton() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus /> Add company
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add company</DialogTitle>
          <DialogDescription>Add a target employer. Set a careers source to have its openings checked in every scan.</DialogDescription>
        </DialogHeader>
        <CompanyForm onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

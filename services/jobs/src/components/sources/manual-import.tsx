"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, FileSpreadsheet, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { formSubmit } from "@/lib/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ImportJobDialog } from "@/components/jobs/import-dialog";
import { addManualJob, importJobsCsv } from "@/app/actions/jobs";

const CSV_TEMPLATE =
  "title,company,url,location,salary,experience,work_mode,employment_type,posted_at,description\n" +
  '"Operations Manager","Example Wealth Pvt Ltd","https://example.com/careers/123","Mumbai","₹12-15 LPA","5-8 years","hybrid","full-time","2026-12-01","Paste the job description here"\n';

export function ManualImport() {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ManualAddCard />
      <div className="space-y-4">
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Import from a link</CardTitle>
            <CardDescription className="text-xs">
              For LinkedIn, Naukri, Indeed, Foundit, Glassdoor and other portals that can&apos;t be scanned automatically. Paste the posting URL; if the page can&apos;t be read, paste the description and the AI extracts the details. Nothing is fetched behind a login.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ImportJobDialog />
          </CardContent>
        </Card>
        <CsvCard />
      </div>
    </div>
  );
}

function ManualAddCard() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">Add a job manually</CardTitle>
        <CardDescription className="text-xs">Every job needs its real posting URL. Leave salary empty if it isn&apos;t stated — it is never guessed.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-2.5 sm:grid-cols-2"
          onSubmit={formSubmit((fd, form) =>
            start(async () => {
              const res = await addManualJob(fd);
              if (res.ok) {
                toast.success(res.message);
                form.reset();
                if (res.jobId) router.push(`/jobs/${res.jobId}`);
              } else toast.error(res.error);
            }))}
        >
          <F label="Job title *">
            <Input name="title" required />
          </F>
          <F label="Company *">
            <Input name="company" required />
          </F>
          <div className="sm:col-span-2">
            <F label="Posting URL *">
              <Input name="url" type="url" required placeholder="https://" />
            </F>
          </div>
          <F label="Location">
            <Input name="location" placeholder="e.g. Ahmedabad, Gujarat" />
          </F>
          <F label="Salary (as written)">
            <Input name="salary" placeholder="e.g. ₹10–14 LPA" />
          </F>
          <F label="Experience required">
            <Input name="experience" placeholder="e.g. 5–8 years" />
          </F>
          <F label="Posted on">
            <Input name="postedAt" type="date" />
          </F>
          <F label="Work mode">
            <NativeSelect name="workMode" defaultValue="">
              <option value="">Not stated</option>
              <option value="office">Office</option>
              <option value="hybrid">Hybrid</option>
              <option value="remote">Remote</option>
            </NativeSelect>
          </F>
          <F label="Employment type">
            <NativeSelect name="employmentType" defaultValue="full-time">
              <option value="full-time">Full-time</option>
              <option value="contract">Contract</option>
              <option value="part-time">Part-time</option>
            </NativeSelect>
          </F>
          <div className="sm:col-span-2">
            <F label="Job description">
              <Textarea name="description" rows={6} placeholder="Paste the full description for accurate matching." />
            </F>
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <Plus />} Add job
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function CsvCard() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">Import a CSV</CardTitle>
        <CardDescription className="text-xs">
          Columns: <code>title</code>, <code>company</code>, <code>url</code> (required), plus optional location, salary, experience, work_mode, employment_type, posted_at, description. Duplicates are detected automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={formSubmit((fd, form) =>
            start(async () => {
              const res = await importJobsCsv(fd);
              if (res.ok) {
                toast.success(res.message, { duration: 10000 });
                form.reset();
                router.refresh();
              } else toast.error(res.error);
            }))}
        >
          <Input name="file" type="file" accept=".csv,text/csv" required className="max-w-xs" aria-label="CSV file" />
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} Import CSV
          </Button>
        </form>
        <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(CSV_TEMPLATE)}`} download="jobs-template.csv" className="inline-flex items-center gap-1 text-xs underline">
          <Download className="size-3" /> Download template
        </a>
      </CardContent>
    </Card>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

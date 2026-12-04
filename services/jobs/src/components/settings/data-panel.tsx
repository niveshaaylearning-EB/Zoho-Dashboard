"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formSubmit } from "@/lib/form";
import { restoreFromBackup } from "@/app/actions/settings";
import { Field, Section } from "./field";
import { withBase } from "@/lib/base-path";

export function DataPanel({ counts }: { counts: { jobs: number; applications: number; resumes: number } }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirmText, setConfirmText] = useState("");
  return (
    <div className="space-y-4">
      <Section title="Export" description="CSV files open in Excel or Google Sheets. The jobs export on Discover Jobs follows your current filters.">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" render={<a href={withBase("/api/export/jobs.csv")} />}>
            <Download /> All jobs (CSV, {counts.jobs})
          </Button>
          <Button variant="outline" size="sm" render={<a href={withBase("/api/export/applications.csv")} />}>
            <Download /> Applications (CSV, {counts.applications})
          </Button>
        </div>
      </Section>

      <Section
        title="Backup"
        description="One JSON file with everything: profile, settings, companies, jobs and match analyses, applications, interviews, resumes (including the files) and generated documents. It contains personal data — keep it somewhere private."
      >
        <Button size="sm" render={<a href={withBase("/api/export/backup.json")} />}>
          <Download /> Download full backup
        </Button>
      </Section>

      <Section title="Restore from backup" description="Replaces ALL current data with the backup's contents. The file is fully checked first and the restore runs as one transaction — if anything fails, nothing changes. Download a fresh backup before restoring.">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={formSubmit((fd, form) =>
            start(async () => {
              const res = await restoreFromBackup(fd);
              if (res.ok) {
                toast.success(res.message, { duration: 12000 });
                form.reset();
                setConfirmText("");
                router.refresh();
              } else toast.error(res.error, { duration: 12000 });
            }),
          )}
        >
          <Field label="Backup file (.json)">
            <Input name="file" type="file" accept=".json,application/json" required className="max-w-xs" />
          </Field>
          <Field label="Type REPLACE to confirm">
            <Input name="confirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} className="w-32" autoComplete="off" />
          </Field>
          <Button type="submit" variant="destructive" disabled={pending || confirmText !== "REPLACE"}>
            {pending ? <Loader2 className="animate-spin" /> : <Upload />} Restore
          </Button>
        </form>
      </Section>
    </div>
  );
}

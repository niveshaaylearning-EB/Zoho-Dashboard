import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/stat-tile";
import { Button } from "@/components/ui/button";
import { JobsBrowser } from "@/components/jobs/jobs-browser";
import { ImportJobDialog } from "@/components/jobs/import-dialog";

export const metadata = { title: "Discover Jobs" };

export default async function DiscoverPage({ searchParams }: PageProps<"/jobs">) {
  return (
    <>
      <PageHeader
        title="Discover Jobs"
        description="Every job found by scans and imports. Each listing links to its original posting."
        actions={
          <>
            <ImportJobDialog />
            <Button variant="outline" render={<Link href="/sources#manual" />}>
              <Plus /> Add manually / CSV
            </Button>
          </>
        }
      />
      <JobsBrowser base="/jobs" searchParams={await searchParams} />
    </>
  );
}

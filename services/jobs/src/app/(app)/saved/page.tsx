import { PageHeader } from "@/components/stat-tile";
import { JobsBrowser } from "@/components/jobs/jobs-browser";

export const metadata = { title: "Saved Jobs" };

export default async function SavedPage({ searchParams }: PageProps<"/saved">) {
  return (
    <>
      <PageHeader title="Saved Jobs" description="Jobs you bookmarked, including closed ones." />
      <JobsBrowser
        base="/saved"
        searchParams={await searchParams}
        preset={{ view: "saved", status: "all" }}
        hide={["view"]}
        emptyTitle="No saved jobs"
        emptyHint="Use the bookmark icon on any job to save it here."
      />
    </>
  );
}

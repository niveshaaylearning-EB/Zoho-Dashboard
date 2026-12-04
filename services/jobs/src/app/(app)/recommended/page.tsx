import { PageHeader } from "@/components/stat-tile";
import { JobsBrowser } from "@/components/jobs/jobs-browser";

export const metadata = { title: "Recommended Jobs" };

export default async function RecommendedPage({ searchParams }: PageProps<"/recommended">) {
  return (
    <>
      <PageHeader
        title="Recommended Jobs"
        description="Open roles scoring 70%+ against your profile, freshest and best-matched first. Rejected jobs are hidden."
      />
      <JobsBrowser
        base="/recommended"
        searchParams={await searchParams}
        preset={{ minScore: "70", status: "open" }}
        emptyTitle="No recommendations yet"
        emptyHint="Recommendations appear once scanned jobs score 70% or more. Run a scan, or lower the threshold with the match filter."
      />
    </>
  );
}

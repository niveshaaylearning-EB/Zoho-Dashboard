"use client";

import { Suspense } from "react";
import { EventExplorer } from "@/components/expoExplorer";

export default function Page() {
  return (
    <Suspense>
      <EventExplorer product="distribution" title="Distributor Opportunities" description="Events with IFAs, MFDs, advisors and wealth partners — ranked by the distribution score." />
    </Suspense>
  );
}

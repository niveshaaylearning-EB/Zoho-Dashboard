"use client";

import { Suspense } from "react";
import { EventExplorer } from "@/components/expoExplorer";

export default function Page() {
  return (
    <Suspense>
      <EventExplorer product="aif" title="AIF Opportunities" description="Events with HNIs, UHNIs, family offices and wealth managers — ranked by the AIF score." />
    </Suspense>
  );
}

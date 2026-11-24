"use client";

import { Suspense } from "react";
import { EventExplorer } from "@/components/expoExplorer";

export default function EventsPage() {
  return (
    <Suspense>
      <EventExplorer title="Event Explorer" description="Every event found so far — filter by place, date, audience, score, verification and status." />
    </Suspense>
  );
}

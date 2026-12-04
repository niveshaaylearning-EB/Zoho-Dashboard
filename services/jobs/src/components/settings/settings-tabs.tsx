"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Tabs whose selection is mirrored into ?tab= without a server round-trip (so unsaved edits survive). */
export function SettingsTabs({ initial, tabs }: { initial: string; tabs: { key: string; label: string; content: React.ReactNode }[] }) {
  const [tab, setTab] = useState(tabs.some((t) => t.key === initial) ? initial : tabs[0].key);
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        const key = String(v);
        setTab(key);
        const url = new URL(window.location.href);
        url.searchParams.set("tab", key);
        window.history.replaceState(null, "", url);
      }}
    >
      <TabsList className="h-auto flex-wrap justify-start">
        {tabs.map((t) => (
          <TabsTrigger key={t.key} value={t.key} className="flex-none px-2.5">
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((t) => (
        <TabsContent key={t.key} value={t.key} keepMounted className="pt-2 data-[hidden]:hidden">
          {t.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}

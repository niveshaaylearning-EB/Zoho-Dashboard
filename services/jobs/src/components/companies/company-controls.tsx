"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Radar, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { deleteCompany, setCompanyFlag } from "@/app/actions/companies";
import { scanCompanyNow } from "@/app/actions/scan";

export function PreferredToggle({ id, value }: { id: number; value: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      aria-label={value ? "Remove from target companies" : "Mark as target company"}
      aria-pressed={value}
      title={value ? "Target company" : "Mark as target company"}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await setCompanyFlag(id, "isPreferred", !value);
          if (!res.ok) toast.error(res.error);
          router.refresh();
        })
      }
      className="rounded p-0.5 hover:bg-muted"
    >
      <Star className={cn("size-4", value ? "fill-amber-400 text-amber-500" : "text-muted-foreground")} />
    </button>
  );
}

export function MonitorSwitch({ id, value, configured }: { id: number; value: boolean; configured: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Switch
      size="sm"
      checked={value}
      disabled={pending || (!configured && !value)}
      aria-label="Monitor careers page"
      title={configured ? "Check this company's openings in every scan" : "Set a careers source on the company page first"}
      onCheckedChange={(checked) =>
        start(async () => {
          const res = await setCompanyFlag(id, "isMonitored", checked);
          if (!res.ok) toast.error(res.error);
          router.refresh();
        })
      }
    />
  );
}

export function CompanyScanButton({ id, configured }: { id: number; configured: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending || !configured}
      title={configured ? undefined : "Set a careers source first"}
      onClick={() =>
        start(async () => {
          const res = await scanCompanyNow(id);
          if (res.ok) toast.success("Checking this company's openings — results appear in a minute.");
          else toast.error(res.error);
          router.refresh();
        })
      }
    >
      {pending ? <Loader2 className="animate-spin" /> : <Radar />} Scan openings now
    </Button>
  );
}

export function DeleteCompanyButton({ id, name }: { id: number; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      className="text-destructive"
      disabled={pending}
      onClick={() => {
        if (!confirm(`Delete ${name}? Its jobs are kept but unlinked.`)) return;
        start(async () => {
          const res = await deleteCompany(id);
          if (res.ok) router.push("/companies");
          else toast.error(res.error);
        });
      }}
    >
      <Trash2 /> Delete
    </Button>
  );
}

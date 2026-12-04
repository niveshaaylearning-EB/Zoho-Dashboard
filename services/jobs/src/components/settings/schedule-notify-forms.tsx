"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formSubmit } from "@/lib/form";
import { saveNotificationPrefs, saveSchedule, testChannel } from "@/app/actions/settings";
import { Check, Field, SaveButton, Section } from "./field";

export type ScheduleData = {
  schedulerEnabled: boolean;
  scanTimes: string[];
  timezone: string;
  mode: "internal-running" | "internal-stopped" | "vercel" | "external";
  cronReady: boolean;
};

export function ScheduleForm({ data }: { data: ScheduleData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [times, setTimes] = useState<string[]>(data.scanTimes.length ? data.scanTimes : ["08:00"]);
  return (
    <form
      className="space-y-4"
      onSubmit={formSubmit((fd) =>
        start(async () => {
          fd.set("scanTimes", times.filter(Boolean).join("\n"));
          const res = await saveSchedule(fd);
          if (res.ok) {
            toast.success("Schedule saved");
            router.refresh();
          } else toast.error(res.error);
        }),
      )}
    >
      <Section title="Automatic scans" description="Scans run at these local times. “Scan Jobs Now” works any time.">
        <Check name="schedulerEnabled" label="Run scheduled scans" defaultChecked={data.schedulerEnabled} />
        <div className="space-y-2">
          {times.map((t, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input type="time" value={t} onChange={(e) => setTimes((x) => x.map((y, j) => (j === i ? e.target.value : y)))} className="w-32" aria-label={`Scan time ${i + 1}`} />
              <Button type="button" size="icon-sm" variant="ghost" aria-label="Remove time" onClick={() => setTimes((x) => x.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button type="button" size="sm" variant="outline" onClick={() => setTimes((x) => [...x, "12:00"])}>
            <Plus /> Add time
          </Button>
        </div>
        <Field label="Timezone (IANA name)" className="max-w-xs">
          <Input name="timezone" defaultValue={data.timezone} />
        </Field>
      </Section>
      <Section title="How scans are triggered on this server">
        {data.mode === "internal-running" && (
          <p className="text-xs">
            The built-in scheduler is running inside this server process and checks the time every minute. Keep the app running (e.g. <code>npm run start</code> as a service) for scheduled scans to happen. A slot missed while the computer
            was off or asleep runs once if the server is back within 2 hours; later than that it is skipped.
          </p>
        )}
        {data.mode === "internal-stopped" && <p className="text-xs text-amber-700 dark:text-amber-400">The built-in scheduler hasn&apos;t started in this process. Restart the server; it starts on boot.</p>}
        {data.mode === "vercel" && (
          <p className="text-xs">
            On Vercel, scans are started by the three cron jobs in <code>vercel.json</code> at 02:30, 07:30 and 13:30 UTC (08:00, 13:00 and 19:00 IST). The times above do not move them: after changing a time here, edit{" "}
            <code>vercel.json</code> to match and redeploy. On the Hobby plan each job runs once a day and can fire up to 59 minutes after its time; Pro runs them on the minute. Turning off &ldquo;Run scheduled scans&rdquo; makes those calls do
            nothing. {data.cronReady ? "CRON_SECRET is set." : <span className="text-destructive">CRON_SECRET is not set — every cron call will be refused.</span>}
          </p>
        )}
        {data.mode === "external" && (
          <div className="space-y-1 text-xs">
            <p>The built-in scheduler is turned off (ENABLE_INTERNAL_SCHEDULER=false), so scans must be triggered externally. Configure a cron service to call:</p>
            <pre className="overflow-x-auto rounded bg-muted p-2 font-mono text-[11px]">curl -H &quot;Authorization: Bearer $CRON_SECRET&quot; https://YOUR-APP/api/cron/scan</pre>
            <p>
              at each scan time (UTC equivalents for IST: 02:30, 07:30, 13:30). {data.cronReady ? "CRON_SECRET is set." : <span className="text-destructive">CRON_SECRET is not set — the endpoint will refuse every call.</span>}
            </p>
          </div>
        )}
      </Section>
      <SaveButton pending={pending}>Save schedule</SaveButton>
    </form>
  );
}

export type NotifyData = {
  prefs: {
    email: boolean;
    telegram: boolean;
    whatsapp: boolean;
    highMatchThreshold: number;
    highSalaryLpa: number;
    notifyRemote: boolean;
    notifyPreferredCompany: boolean;
    notifyFollowUps: boolean;
    notifyInterviews: boolean;
    interviewLeadHours: number;
  };
  configured: { email: boolean; telegram: boolean; whatsapp: boolean };
};

const CHANNEL_ENV: Record<string, string> = {
  email: "SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, NOTIFY_EMAIL_TO",
  telegram: "TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID",
  whatsapp: "TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM, WHATSAPP_TO",
};

export function NotificationsForm({ data }: { data: NotifyData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [testing, setTesting] = useState<string | null>(null);
  const p = data.prefs;
  return (
    <form
      className="space-y-4"
      onSubmit={formSubmit((fd) =>
        start(async () => {
          const res = await saveNotificationPrefs(fd);
          if (res.ok) {
            toast.success("Notification settings saved");
            router.refresh();
          } else toast.error(res.error);
        }),
      )}
    >
      <Section title="Channels" description="Dashboard notifications are always on. External channels need credentials in the server environment.">
        <div className="space-y-3">
          {(["email", "telegram", "whatsapp"] as const).map((ch) => (
            <div key={ch} className="flex flex-wrap items-start gap-3">
              <div className="min-w-56 flex-1">
                <Check
                  name={ch}
                  label={ch === "whatsapp" ? "WhatsApp (via Twilio)" : ch[0].toUpperCase() + ch.slice(1)}
                  defaultChecked={p[ch]}
                  disabled={!data.configured[ch]}
                  hint={data.configured[ch] ? "Configured" : `Not configured — set ${CHANNEL_ENV[ch]}`}
                />
                {!data.configured[ch] && p[ch] && <input type="hidden" name={ch} value="on" />}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!data.configured[ch] || testing !== null}
                onClick={async () => {
                  setTesting(ch);
                  const res = await testChannel(ch);
                  setTesting(null);
                  if (res.ok) toast.success(`Test ${ch} sent`);
                  else toast.error(res.error, { duration: 10000 });
                }}
              >
                <Send /> {testing === ch ? "Sending…" : "Send test"}
              </Button>
            </div>
          ))}
        </div>
      </Section>
      <Section title="What to alert on" description="Each job triggers at most one alert, the first rule it meets in this order.">
        <div className="grid gap-3 sm:grid-cols-3 lg:max-w-2xl">
          <Field label="High match score ≥">
            <Input name="highMatchThreshold" type="number" min={50} max={100} defaultValue={p.highMatchThreshold} />
          </Field>
          <Field label="Advertised salary ≥ (₹ LPA)" hint="Needs a match score of at least 50">
            <Input name="highSalaryLpa" type="number" min={1} step={0.5} defaultValue={p.highSalaryLpa} />
          </Field>
          <Field label="Interview reminder (hours before)">
            <Input name="interviewLeadHours" type="number" min={1} max={168} defaultValue={p.interviewLeadHours} />
          </Field>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:max-w-2xl">
          <Check name="notifyPreferredCompany" label="New opening at a target company (score ≥ 60)" defaultChecked={p.notifyPreferredCompany} />
          <Check name="notifyRemote" label="New remote job that matches (score ≥ 70)" defaultChecked={p.notifyRemote} />
          <Check name="notifyFollowUps" label="Follow-up reminders" defaultChecked={p.notifyFollowUps} />
          <Check name="notifyInterviews" label="Interview reminders" defaultChecked={p.notifyInterviews} />
        </div>
      </Section>
      <SaveButton pending={pending}>Save notifications</SaveButton>
    </form>
  );
}

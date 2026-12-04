import { sql } from "drizzle-orm";
import { CircleCheck, CircleMinus } from "lucide-react";
import { dbDriver, getDb, schema } from "@/db";
import { AI_MODEL, aiConfigured } from "@/lib/ai/client";
import { authConfigured } from "@/lib/auth";
import { hubMode } from "@/lib/hub-auth";
import { channelStatus } from "@/lib/notify";
import { internalSchedulerWanted, schedulerState } from "@/lib/scheduler";
import { getCategories, getPrefs, getProfile } from "@/lib/settings";
import { PageHeader } from "@/components/stat-tile";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { ProfileForm } from "@/components/settings/profile-form";
import { CategoriesEditor, PreferencesForm } from "@/components/settings/preferences-form";
import { ScoringForm } from "@/components/settings/scoring-form";
import { NotificationsForm, ScheduleForm } from "@/components/settings/schedule-notify-forms";
import { DataPanel } from "@/components/settings/data-panel";
import { Section } from "@/components/settings/field";

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const sp = await searchParams;
  const [profile, prefs, categories] = await Promise.all([getProfile(), getPrefs(), getCategories()]);
  const db = await getDb();
  const [counts] = await db
    .select({
      jobs: sql<number>`(select count(*)::int from jobs)`,
      applications: sql<number>`(select count(*)::int from applications)`,
      resumes: sql<number>`(select count(*)::int from resumes)`,
    })
    .from(schema.candidateProfile)
    .limit(1);
  const ch = channelStatus();
  const env = (k: string) => Boolean(process.env[k]);
  const cronReady = Boolean(process.env.CRON_SECRET && process.env.CRON_SECRET.length >= 16);
  const internal = internalSchedulerWanted();

  const integrations: { name: string; ok: boolean; detail: string }[] = [
    { name: "Database", ok: true, detail: dbDriver() === "postgres" ? "PostgreSQL via DATABASE_URL" : "Embedded PGlite (local file storage). Set DATABASE_URL for Supabase/Postgres." },
    hubMode()
      ? { name: "Login protection", ok: true, detail: "Niveshaay sign-in · private to you: every other account, admins included, is refused" }
      : { name: "Login protection", ok: authConfigured(), detail: authConfigured() ? "APP_PASSWORD and SESSION_SECRET set" : "Set APP_PASSWORD and SESSION_SECRET (32+ characters)" },
    { name: "AI analysis (Anthropic)", ok: aiConfigured(), detail: aiConfigured() ? `ANTHROPIC_API_KEY set · model ${AI_MODEL}` : "Set ANTHROPIC_API_KEY — until then matching is rule-based and document generation is unavailable" },
    { name: "Adzuna API", ok: env("ADZUNA_APP_ID") && env("ADZUNA_APP_KEY"), detail: "ADZUNA_APP_ID, ADZUNA_APP_KEY (free at developer.adzuna.com)" },
    { name: "Jooble API", ok: env("JOOBLE_API_KEY"), detail: "JOOBLE_API_KEY (request at jooble.org/api/about)" },
    { name: "Google Jobs via SerpApi", ok: env("SERPAPI_API_KEY"), detail: "SERPAPI_API_KEY (paid; serpapi.com)" },
    { name: "Email (SMTP)", ok: ch.email, detail: "SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, NOTIFY_EMAIL_TO" },
    { name: "Telegram", ok: ch.telegram, detail: "TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID" },
    { name: "WhatsApp (Twilio)", ok: ch.whatsapp, detail: "TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM, WHATSAPP_TO" },
    {
      name: "Scheduler",
      ok: internal ? schedulerState.started : cronReady,
      detail: internal ? (schedulerState.started ? "Built-in scheduler running" : "Built-in scheduler not started — restart the server") : cronReady ? "External cron via /api/cron/scan (CRON_SECRET set)" : "Set CRON_SECRET and configure an external cron",
    },
    { name: "Public app URL (links in alerts)", ok: env("APP_URL"), detail: env("APP_URL") ? "APP_URL set" : "Set APP_URL so links in email/Telegram/WhatsApp alerts open your app" },
  ];

  return (
    <>
      <PageHeader title="Settings" description="Your profile, search preferences, scoring, schedule, alerts and data." />
      <SettingsTabs
        initial={typeof sp.tab === "string" ? sp.tab : "profile"}
        tabs={[
          {
            key: "profile",
            label: "Profile",
            content: (
              <ProfileForm
                profile={{
                  fullName: profile.fullName,
                  headline: profile.headline,
                  email: profile.email,
                  phone: profile.phone,
                  currentLocation: profile.currentLocation,
                  experienceYears: profile.experienceYears,
                  education: profile.education,
                  summary: profile.summary,
                  workHistory: profile.workHistory,
                  skills: profile.skills,
                  certifications: profile.certifications,
                  industries: profile.industries,
                  noticePeriod: profile.noticePeriod,
                  openToRelocation: profile.openToRelocation,
                  currentCtcLpa: profile.currentCtcLpa,
                }}
              />
            ),
          },
          {
            key: "preferences",
            label: "Search preferences",
            content: (
              <PreferencesForm
                prefs={{
                  minMonthlySalary: prefs.minMonthlySalary,
                  idealMonthlyMin: prefs.idealMonthlyMin,
                  idealMonthlyMax: prefs.idealMonthlyMax,
                  preferredLpaMin: prefs.preferredLpaMin,
                  preferredLpaMax: prefs.preferredLpaMax,
                  highPayingLpa: prefs.highPayingLpa,
                  experienceMin: prefs.experienceMin,
                  experienceMax: prefs.experienceMax,
                  workModes: prefs.workModes,
                  employmentTypes: prefs.employmentTypes,
                  preferredLocations: prefs.preferredLocations,
                  additionalLocations: prefs.additionalLocations,
                  industries: prefs.industries,
                  remoteAllIndia: prefs.remoteAllIndia,
                  internationalRemote: prefs.internationalRemote,
                  minScoreToKeep: prefs.minScoreToKeep,
                }}
              />
            ),
          },
          {
            key: "categories",
            label: "Job categories",
            content: <CategoriesEditor categories={categories.map((c) => ({ key: c.key, name: c.name, titles: c.titles, minLpa: c.minLpa, enabled: c.enabled }))} />,
          },
          {
            key: "scoring",
            label: "Scoring & AI",
            content: (
              <ScoringForm
                data={{
                  weights: prefs.scoringWeights,
                  aiEnabled: prefs.aiEnabled,
                  aiMinRuleScore: prefs.aiMinRuleScore,
                  aiMaxJobsPerScan: prefs.aiMaxJobsPerScan,
                  aiConfigured: aiConfigured(),
                  model: AI_MODEL,
                }}
              />
            ),
          },
          {
            key: "schedule",
            label: "Schedule",
            content: (
              <ScheduleForm
                data={{
                  schedulerEnabled: prefs.schedulerEnabled,
                  scanTimes: prefs.scanTimes,
                  timezone: prefs.timezone,
                  mode: internal ? (schedulerState.started ? "internal-running" : "internal-stopped") : process.env.VERCEL ? "vercel" : "external",
                  cronReady,
                }}
              />
            ),
          },
          {
            key: "notifications",
            label: "Notifications",
            content: <NotificationsForm data={{ prefs: prefs.notificationPrefs, configured: ch }} />,
          },
          { key: "data", label: "Data & backup", content: <DataPanel counts={counts ?? { jobs: 0, applications: 0, resumes: 0 }} /> },
          {
            key: "integrations",
            label: "Integrations",
            content: (
              <Section title="Integration status" description="Read from the server environment (.env.local or your host's settings). Values are never shown here or sent to the browser.">
                <ul className="divide-y text-sm">
                  {integrations.map((i) => (
                    <li key={i.name} className="flex items-start gap-3 py-2">
                      {i.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-[var(--success-ink)]" aria-label="Configured" /> : <CircleMinus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Not configured" />}
                      <div>
                        <div className="font-medium">{i.name}</div>
                        <div className="text-xs text-muted-foreground">{i.detail}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              </Section>
            ),
          },
        ]}
      />
    </>
  );
}

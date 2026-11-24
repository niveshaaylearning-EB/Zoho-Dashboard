"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, Field, PageHeader, Section, StepBar } from "@/components/ui";
import { PORTFOLIOS, type Channel } from "@crm/shared";
import { nowInTimezone } from "@/lib/time";

const CHANNEL_OPTIONS: Channel[] = ["EMAIL", "WHATSAPP"];

// useSearchParams() opts the page into client-side rendering unless wrapped in Suspense — required
// for `next build` to prerender this route at all (dev mode doesn't enforce this, which is why it
// only ever surfaced as a build failure, never in day-to-day dev use).
export default function NewCommunicationPage() {
  return (
    <Suspense fallback={null}>
      <NewCommunicationForm />
    </Suspense>
  );
}

function NewCommunicationForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Homepage tiles for each communication type link here with these pre-filled, e.g.
  // /communications/new?type=Day%202%20Rebalance&portfolioCode=MAKE_IN_INDIA — saves retyping
  // the type by hand (and the typos that come with it) every time.
  const [form, setForm] = useState({
    communicationType: searchParams.get("type") ?? "Rebalance",
    portfolioCode: searchParams.get("portfolioCode") ?? "GREEN_ENERGY",
    communicationDate: "",
    sendDate: "",
    sendTime: "09:00",
    timezone: "Asia/Kolkata",
    sendNow: false,
    channels: ["EMAIL"] as Channel[],
  });

  // Only the original Rebalance template actually uses {{rebalance_date}}/_short/_long -- Day 2
  // Rebalance (and any future type that doesn't need a rebalance-effective-date) has no use for
  // this field. Asking for it anyway, with a hint claiming it drives the email, was actively
  // misleading. Hide it and just mirror sendDate into the still-required DB column instead.
  const usesRebalanceDate = form.communicationType === "Rebalance";

  function toggleChannel(channel: Channel) {
    setForm((f) => ({
      ...f,
      channels: f.channels.includes(channel) ? f.channels.filter((c) => c !== channel) : [...f.channels, channel],
    }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const { date: nowDate, time: nowTime } = form.sendNow ? nowInTimezone(form.timezone) : { date: form.sendDate, time: form.sendTime };
      const { job } = await api.post<{ job: { id: string } }>("/api/communications", {
        communicationType: form.communicationType,
        portfolioCode: form.portfolioCode,
        communicationDate: usesRebalanceDate ? form.communicationDate : nowDate,
        sendDate: nowDate,
        sendTime: nowTime,
        timezone: form.timezone,
        sendNow: form.sendNow,
        channels: form.channels,
        clientSelection: { mode: "ALL_ELIGIBLE" },
      });
      router.push(`/audience?job=${job.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create communication");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <StepBar step={1} />
        <PageHeader
          title="Create communication"
          description="Set the basics. Next you'll pick who receives it, then the content."
        />

        <form onSubmit={onSubmit}>
          <Section>
            <div className="grid grid-cols-2 gap-5">
              <Field label="Communication type">
                <input
                  className="field-input"
                  value={form.communicationType}
                  onChange={(e) => setForm((f) => ({ ...f, communicationType: e.target.value }))}
                  required
                />
              </Field>
              <Field label="Portfolio code">
                <select
                  className="field-input"
                  value={form.portfolioCode}
                  onChange={(e) => setForm((f) => ({ ...f, portfolioCode: e.target.value }))}
                  required
                >
                  {PORTFOLIOS.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              {usesRebalanceDate && (
                <Field
                  label="Communication date"
                  hint="This is the rebalance date — it auto-fills both date formats in the email template."
                >
                  <input
                    type="date"
                    className="field-input"
                    value={form.communicationDate}
                    onChange={(e) => setForm((f) => ({ ...f, communicationDate: e.target.value }))}
                    required
                  />
                </Field>
              )}
              <Field label="Send date">
                <input
                  type="date"
                  className="field-input"
                  value={form.sendDate}
                  onChange={(e) => setForm((f) => ({ ...f, sendDate: e.target.value }))}
                  disabled={form.sendNow}
                  required={!form.sendNow}
                />
              </Field>
              <Field label="Send time">
                <input
                  type="time"
                  className="field-input"
                  value={form.sendTime}
                  onChange={(e) => setForm((f) => ({ ...f, sendTime: e.target.value }))}
                  disabled={form.sendNow}
                  required={!form.sendNow}
                />
              </Field>
              <Field label="Timezone">
                <input
                  className="field-input"
                  value={form.timezone}
                  onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}
                  required
                />
              </Field>
            </div>

            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm text-ink-700">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={form.sendNow}
                onChange={(e) => setForm((f) => ({ ...f, sendNow: e.target.checked }))}
              />
              <span>
                Send as soon as it's approved, instead of scheduling
                <span className="block text-xs text-ink-400">
                  Skips picking a send date/time — once you've gone through Audience, Content and Approval, the final
                  action sends it right away.
                </span>
              </span>
            </label>
          </Section>

          <Section title="Channels">
            <div className="flex gap-5">
              {CHANNEL_OPTIONS.map((c) => (
                <label
                  key={c}
                  className={`flex cursor-pointer items-center gap-2 rounded-md border px-3.5 py-2 text-sm transition-colors ${
                    form.channels.includes(c) ? "border-accent-500 bg-accent-500 text-on-accent" : "border-ink-200 text-ink-600 hover:border-ink-300"
                  }`}
                  onClick={(e) => {
                    e.preventDefault();
                    toggleChannel(c);
                  }}
                >
                  <input type="checkbox" checked={form.channels.includes(c)} readOnly className="hidden" />
                  {c === "EMAIL" ? "Email" : "WhatsApp"}
                </label>
              ))}
            </div>
          </Section>

          {error && <Banner>{error}</Banner>}

          <div className="pt-2">
            <Button type="submit" variant="primary" size="md" busy={submitting} disabled={form.channels.length === 0}>
              Save &amp; continue to Audience →
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}

"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, Field, PageHeader, Section, StatTile } from "@/components/ui";
import type { AuthUser } from "@/lib/types";

// Meet & Greet: our client meet-and-greet events — where and when, what each cost, how many
// registered, how many came, and what came of it. Server: apps/api/src/routes/meetGreet.ts.

type Status = "PLANNED" | "COMPLETED" | "CANCELLED";
interface CostLine {
  label: string;
  amount: number;
}
interface MgEvent {
  id: string;
  name: string;
  city: string;
  venue: string | null;
  eventDate: string;
  status: Status;
  registrations: number | null;
  attendees: number | null;
  leads: number | null;
  conversions: number | null;
  costs: CostLine[];
  hosts: string | null;
  notes: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

const STATUS_LABEL: Record<Status, string> = { PLANNED: "Planned", COMPLETED: "Completed", CANCELLED: "Cancelled" };
const STATUS_TONE: Record<Status, string> = {
  PLANNED: "bg-cobalt-500 text-white",
  COMPLETED: "bg-emerald-600 text-white",
  CANCELLED: "bg-ink-200 text-ink-700",
};
// The usual cost heads, offered on every new event; any can be renamed, removed or added to.
const COST_HEADS = ["Venue", "Food & beverages", "Promotion & ads", "Travel & stay", "Printing & gifts"];

interface FormState {
  name: string;
  city: string;
  venue: string;
  eventDate: string;
  status: Status;
  registrations: string;
  attendees: string;
  leads: string;
  conversions: string;
  costs: { label: string; amount: string }[];
  hosts: string;
  notes: string;
}

const emptyForm = (): FormState => ({
  name: "",
  city: "",
  venue: "",
  eventDate: "",
  status: "COMPLETED",
  registrations: "",
  attendees: "",
  leads: "",
  conversions: "",
  costs: COST_HEADS.map((label) => ({ label, amount: "" })),
  hosts: "",
  notes: "",
});

const formOf = (e: MgEvent): FormState => ({
  name: e.name,
  city: e.city,
  venue: e.venue ?? "",
  eventDate: e.eventDate,
  status: e.status,
  registrations: e.registrations?.toString() ?? "",
  attendees: e.attendees?.toString() ?? "",
  leads: e.leads?.toString() ?? "",
  conversions: e.conversions?.toString() ?? "",
  costs: e.costs.length ? e.costs.map((c) => ({ label: c.label, amount: String(c.amount) })) : COST_HEADS.map((label) => ({ label, amount: "" })),
  hosts: e.hosts ?? "",
  notes: e.notes ?? "",
});

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const num = (n: number) => n.toLocaleString("en-IN");
const pct = (n: number) => `${Math.round(n * 100)}%`;
const fmtDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const totalOf = (costs: CostLine[]) => costs.reduce((s, c) => s + c.amount, 0);
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a != null && b ? a / b : null);
const countOrNull = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.round(Number(v))));
const amountOf = (v: string) => {
  const n = Number(v.replace(/[,₹\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const dash = <span className="text-ink-400">—</span>;

type SortKey = "date" | "cost" | "registrations" | "attendees" | "showUp" | "perVisitor";

export default function MeetGreetPage() {
  const [events, setEvents] = useState<MgEvent[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // null: form closed; "new": adding; otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [open, setOpen] = useState<string | null>(null);
  const [year, setYear] = useState("ALL");
  const [city, setCity] = useState("ALL");
  const [status, setStatus] = useState<"ALL" | Status>("ALL");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "date", desc: true });

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ events: MgEvent[] }>("/api/meet-greet");
      setEvents(data.events);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load the events");
    }
  }, []);

  useEffect(() => {
    void load();
    // Only who can change events sees the buttons; the server checks again on every change.
    api
      .get<{ user: AuthUser }>("/api/auth/me")
      .then((d) => setCanEdit(d.user.role === "ADMIN" || d.user.role === "CREATOR"))
      .catch(() => setCanEdit(false));
  }, [load]);

  const years = useMemo(() => [...new Set((events ?? []).map((e) => e.eventDate.slice(0, 4)))].sort().reverse(), [events]);
  const cities = useMemo(() => [...new Set((events ?? []).map((e) => e.city))].sort((a, b) => a.localeCompare(b)), [events]);

  const filtered = useMemo(
    () =>
      (events ?? []).filter(
        (e) => (year === "ALL" || e.eventDate.startsWith(year)) && (city === "ALL" || e.city === city) && (status === "ALL" || e.status === status),
      ),
    [events, year, city, status],
  );

  const shown = useMemo(() => {
    const value = (e: MgEvent): number | string | null => {
      switch (sort.key) {
        case "date":
          return e.eventDate;
        case "cost":
          return totalOf(e.costs);
        case "registrations":
          return e.registrations;
        case "attendees":
          return e.attendees;
        case "showUp":
          return ratio(e.attendees, e.registrations);
        case "perVisitor":
          return ratio(totalOf(e.costs), e.attendees);
      }
    };
    return [...filtered].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      // Blanks always last, whichever way the column is sorted.
      if (va == null) return vb == null ? 0 : 1;
      if (vb == null) return -1;
      const c = va < vb ? -1 : va > vb ? 1 : 0;
      return sort.desc ? -c : c;
    });
  }, [filtered, sort]);

  // Totals over the completed events in view: a planned event's costs are a budget, not spend.
  const kpi = useMemo(() => {
    const done = filtered.filter((e) => e.status === "COMPLETED");
    const spend = done.reduce((s, e) => s + totalOf(e.costs), 0);
    const registrations = done.reduce((s, e) => s + (e.registrations ?? 0), 0);
    const attendees = done.reduce((s, e) => s + (e.attendees ?? 0), 0);
    const conversions = done.reduce((s, e) => s + (e.conversions ?? 0), 0);
    const both = done.filter((e) => e.registrations && e.attendees != null);
    const showUp = ratio(
      both.reduce((s, e) => s + (e.attendees ?? 0), 0),
      both.reduce((s, e) => s + (e.registrations ?? 0), 0),
    );
    const withVisitors = done.filter((e) => e.attendees);
    const perVisitor = ratio(
      withVisitors.reduce((s, e) => s + totalOf(e.costs), 0),
      withVisitors.reduce((s, e) => s + (e.attendees ?? 0), 0),
    );
    const perConversion = conversions ? spend / conversions : null;
    const planned = filtered.filter((e) => e.status === "PLANNED").length;
    return { held: done.length, planned, spend, registrations, attendees, conversions, showUp, perVisitor, perConversion };
  }, [filtered]);

  const byCity = useMemo(() => {
    const m = new Map<string, { events: number; spend: number; registrations: number; attendees: number }>();
    for (const e of filtered) {
      if (e.status !== "COMPLETED") continue;
      const r = m.get(e.city) ?? { events: 0, spend: 0, registrations: 0, attendees: 0 };
      r.events++;
      r.spend += totalOf(e.costs);
      r.registrations += e.registrations ?? 0;
      r.attendees += e.attendees ?? 0;
      m.set(e.city, r);
    }
    return [...m.entries()].sort((a, b) => b[1].attendees - a[1].attendees);
  }, [filtered]);

  function startAdd() {
    setForm(emptyForm());
    setEditing("new");
    setNotice(null);
    setError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function startEdit(e: MgEvent) {
    setForm(formOf(e));
    setEditing(e.id);
    setNotice(null);
    setError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const formCosts = form.costs.map((c) => ({ label: c.label.trim() || "Other", amount: amountOf(c.amount) })).filter((c) => c.amount > 0);
  const formTotal = totalOf(formCosts);
  const formReady = form.name.trim() && form.city.trim() && form.eventDate;

  async function save() {
    if (!formReady || !editing) return;
    setBusy("save");
    setError(null);
    const body = {
      name: form.name,
      city: form.city,
      venue: form.venue,
      eventDate: form.eventDate,
      status: form.status,
      registrations: countOrNull(form.registrations),
      attendees: countOrNull(form.attendees),
      leads: countOrNull(form.leads),
      conversions: countOrNull(form.conversions),
      costs: formCosts,
      hosts: form.hosts,
      notes: form.notes,
    };
    try {
      if (editing === "new") await api.post("/api/meet-greet", body);
      else await api.put(`/api/meet-greet/${editing}`, body);
      setNotice(editing === "new" ? `Added “${form.name.trim()}”.` : `Saved “${form.name.trim()}”.`);
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the event");
    } finally {
      setBusy(null);
    }
  }

  async function remove(e: MgEvent) {
    if (!window.confirm(`Delete “${e.name}” (${fmtDay(e.eventDate)})? This can't be undone.`)) return;
    setBusy(`del-${e.id}`);
    setError(null);
    try {
      await api.delete(`/api/meet-greet/${e.id}`);
      setNotice(`Deleted “${e.name}”.`);
      if (editing === e.id) setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not delete the event");
    } finally {
      setBusy(null);
    }
  }

  const setField = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setCost = (i: number, patch: Partial<{ label: string; amount: string }>) =>
    setForm((f) => ({ ...f, costs: f.costs.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));

  const sortHead = (k: SortKey, label: string, right = true) => {
    const active = sort.key === k;
    return (
      <th key={k} className={`py-2 pr-3 font-medium ${right ? "text-right" : ""}`}>
        <button
          type="button"
          className={`whitespace-nowrap hover:text-ink-800 ${active ? "text-ink-800" : ""}`}
          onClick={() => setSort((s) => ({ key: k, desc: s.key === k ? !s.desc : true }))}
        >
          {label}
          {active ? (sort.desc ? " ↓" : " ↑") : ""}
        </button>
      </th>
    );
  };

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-6xl">
        <PageHeader
          title="Meet & Greet"
          description="Our client meet-and-greet events: where and when each was held, what it cost, how many registered, how many actually came, and what came of it."
          actions={
            canEdit && editing === null ? (
              <Button variant="primary" size="md" onClick={startAdd}>
                Add event
              </Button>
            ) : undefined
          }
        />

        {error && <Banner>{error}</Banner>}
        {notice && <Banner tone="success">{notice}</Banner>}

        {editing !== null && (
          <Section title={editing === "new" ? "New event" : "Edit event"}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <Field label="Event name">
                  <input className="field-input" placeholder="e.g. Surat Investor Meet & Greet" value={form.name} onChange={(e) => setField("name", e.target.value)} />
                </Field>
              </div>
              <Field label="City">
                <input className="field-input" list="mg-cities" value={form.city} onChange={(e) => setField("city", e.target.value)} />
                <datalist id="mg-cities">
                  {cities.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </Field>
              <Field label="Date">
                <input type="date" className="field-input" value={form.eventDate} onChange={(e) => setField("eventDate", e.target.value)} />
              </Field>
              <div className="sm:col-span-2">
                <Field label="Venue (optional)">
                  <input className="field-input" placeholder="Hotel or hall, area" value={form.venue} onChange={(e) => setField("venue", e.target.value)} />
                </Field>
              </div>
              <Field label="Status">
                <select className="field-input" value={form.status} onChange={(e) => setField("status", e.target.value as Status)}>
                  {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Hosted by (optional)">
                <input className="field-input" placeholder="Speakers and team present" value={form.hosts} onChange={(e) => setField("hosts", e.target.value)} />
              </Field>
              <Field label="Registrations">
                <input className="field-input" inputMode="numeric" value={form.registrations} onChange={(e) => setField("registrations", e.target.value.replace(/\D/g, ""))} />
              </Field>
              <Field label="Actual visitors">
                <input className="field-input" inputMode="numeric" value={form.attendees} onChange={(e) => setField("attendees", e.target.value.replace(/\D/g, ""))} />
              </Field>
              <Field label="Leads (optional)" hint="Asked to be followed up">
                <input className="field-input" inputMode="numeric" value={form.leads} onChange={(e) => setField("leads", e.target.value.replace(/\D/g, ""))} />
              </Field>
              <Field label="Conversions (optional)" hint="Subscribed because of the event">
                <input className="field-input" inputMode="numeric" value={form.conversions} onChange={(e) => setField("conversions", e.target.value.replace(/\D/g, ""))} />
              </Field>
            </div>

            <p className="field-label mb-2 mt-6">Costs (₹)</p>
            <div className="max-w-xl space-y-2">
              {form.costs.map((c, i) => (
                <div key={i} className="flex gap-2">
                  <input className="field-input flex-1" placeholder="Cost head" value={c.label} onChange={(e) => setCost(i, { label: e.target.value })} />
                  <input
                    className="field-input w-36 text-right"
                    inputMode="decimal"
                    placeholder="0"
                    value={c.amount}
                    onChange={(e) => setCost(i, { amount: e.target.value.replace(/[^\d.,]/g, "") })}
                  />
                  <Button variant="ghost" title="Remove this line" onClick={() => setForm((f) => ({ ...f, costs: f.costs.filter((_, j) => j !== i) }))}>
                    ✕
                  </Button>
                </div>
              ))}
              <Button onClick={() => setForm((f) => ({ ...f, costs: [...f.costs, { label: "", amount: "" }] }))}>Add a cost line</Button>
            </div>
            <p className="mt-3 text-[13px] text-ink-600">
              Total <strong className="text-ink-900">{inr(formTotal)}</strong>
              {countOrNull(form.attendees) ? <> · {inr(formTotal / countOrNull(form.attendees)!)} per visitor</> : null}
              {countOrNull(form.registrations) && countOrNull(form.attendees) != null ? (
                <> · {pct(countOrNull(form.attendees)! / countOrNull(form.registrations)!)} of registrations came</>
              ) : null}
            </p>

            <div className="mt-4 max-w-3xl">
              <Field label="Notes (optional)">
                <textarea className="field-input min-h-[5rem]" placeholder="What went well, what to change next time" value={form.notes} onChange={(e) => setField("notes", e.target.value)} />
              </Field>
            </div>
            <div className="mt-4 flex gap-2">
              <Button variant="primary" busy={busy === "save"} disabled={!formReady} onClick={save}>
                {editing === "new" ? "Add event" : "Save changes"}
              </Button>
              <Button onClick={() => setEditing(null)}>Cancel</Button>
              {!formReady && <span className="self-center text-xs text-ink-400">Give the event name, city and date.</span>}
            </div>
          </Section>
        )}

        {events === null ? (
          <EmptyState>Loading…</EmptyState>
        ) : events.length === 0 ? (
          <Section>
            <EmptyState>No events yet.{canEdit ? " Use “Add event” to record the first one." : ""}</EmptyState>
          </Section>
        ) : (
          <>
            <div className="mb-6 flex flex-wrap items-end gap-3">
              <Field label="Year">
                <select className="field-input w-32" value={year} onChange={(e) => setYear(e.target.value)}>
                  <option value="ALL">All years</option>
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="City">
                <select className="field-input w-44" value={city} onChange={(e) => setCity(e.target.value)}>
                  <option value="ALL">All cities</option>
                  {cities.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Status">
                <select className="field-input w-36" value={status} onChange={(e) => setStatus(e.target.value as "ALL" | Status)}>
                  <option value="ALL">All</option>
                  {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="mb-2 grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatTile label={`Events held${kpi.planned ? ` · ${kpi.planned} planned` : ""}`} value={num(kpi.held)} />
              <StatTile label="Total spend" value={inr(kpi.spend)} />
              <StatTile label="Registrations" value={num(kpi.registrations)} />
              <StatTile label="Actual visitors" value={num(kpi.attendees)} />
              <StatTile label="Show-up rate" value={kpi.showUp == null ? "—" : pct(kpi.showUp)} />
              <StatTile label="Cost per visitor" value={kpi.perVisitor == null ? "—" : inr(kpi.perVisitor)} />
              <StatTile label="Conversions" value={num(kpi.conversions)} />
              <StatTile label="Cost per conversion" value={kpi.perConversion == null ? "—" : inr(kpi.perConversion)} />
            </div>
            <p className="mb-8 text-xs text-ink-400">Figures above count completed events only; a planned event&apos;s costs are its budget.</p>

            <Section title={`Events (${shown.length})`}>
              {shown.length === 0 ? (
                <EmptyState>No event matches these filters.</EmptyState>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-ink-150 text-xs text-ink-400">
                      <tr>
                        {sortHead("date", "Date", false)}
                        <th className="py-2 pr-3 font-medium">Event</th>
                        <th className="py-2 pr-3 font-medium">Status</th>
                        {sortHead("registrations", "Registered")}
                        {sortHead("attendees", "Visitors")}
                        {sortHead("showUp", "Show-up")}
                        {sortHead("cost", "Total cost")}
                        {sortHead("perVisitor", "Per visitor")}
                        <th className="py-2 pr-3 text-right font-medium">Leads</th>
                        <th className="py-2 pr-3 text-right font-medium">Converted</th>
                        <th className="py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ink-150">
                      {shown.map((e) => {
                        const total = totalOf(e.costs);
                        const showUp = ratio(e.attendees, e.registrations);
                        const perVisitor = ratio(total, e.attendees);
                        const isOpen = open === e.id;
                        return (
                          <Fragment key={e.id}>
                            <tr className="cursor-pointer align-top hover:bg-ink-50" onClick={() => setOpen(isOpen ? null : e.id)}>
                              <td className="whitespace-nowrap py-2.5 pr-3 text-ink-600">{fmtDay(e.eventDate)}</td>
                              <td className="py-2.5 pr-3">
                                <span className="font-medium text-ink-900">{e.name}</span>
                                <span className="block text-xs text-ink-400">{[e.venue, e.city].filter(Boolean).join(" · ")}</span>
                              </td>
                              <td className="py-2.5 pr-3">
                                <span className={`inline-block whitespace-nowrap px-2 py-0.5 text-xs font-medium ${STATUS_TONE[e.status]}`}>{STATUS_LABEL[e.status]}</span>
                              </td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{e.registrations == null ? dash : num(e.registrations)}</td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{e.attendees == null ? dash : num(e.attendees)}</td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{showUp == null ? dash : pct(showUp)}</td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{total ? inr(total) : dash}</td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{perVisitor == null ? dash : inr(perVisitor)}</td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{e.leads == null ? dash : num(e.leads)}</td>
                              <td className="py-2.5 pr-3 text-right tabular-nums">{e.conversions == null ? dash : num(e.conversions)}</td>
                              <td className="whitespace-nowrap py-2.5 text-right" onClick={(ev) => ev.stopPropagation()}>
                                {canEdit && (
                                  <div className="flex justify-end gap-2">
                                    <Button onClick={() => startEdit(e)}>Edit</Button>
                                    <Button variant="danger" busy={busy === `del-${e.id}`} onClick={() => remove(e)}>
                                      Delete
                                    </Button>
                                  </div>
                                )}
                              </td>
                            </tr>
                            {isOpen && (
                              <tr>
                                <td colSpan={11} className="bg-ink-50 px-4 py-4">
                                  <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
                                    <div>
                                      <p className="field-label mb-1">Cost breakdown</p>
                                      {e.costs.length === 0 ? (
                                        <p className="text-ink-400">No costs recorded.</p>
                                      ) : (
                                        <table className="w-full text-[13px]">
                                          <tbody>
                                            {e.costs.map((c, i) => (
                                              <tr key={i}>
                                                <td className="py-0.5 pr-3 text-ink-600">{c.label}</td>
                                                <td className="py-0.5 text-right tabular-nums">{inr(c.amount)}</td>
                                              </tr>
                                            ))}
                                            <tr className="border-t border-ink-150 font-medium">
                                              <td className="py-1 pr-3">Total</td>
                                              <td className="py-1 text-right tabular-nums">{inr(total)}</td>
                                            </tr>
                                          </tbody>
                                        </table>
                                      )}
                                    </div>
                                    <div className="space-y-2 text-[13px] text-ink-600">
                                      {e.registrations ? <p>Cost per registration: {inr(total / e.registrations)}</p> : null}
                                      {e.conversions ? <p>Cost per conversion: {inr(total / e.conversions)}</p> : null}
                                      {e.hosts && <p>Hosted by: {e.hosts}</p>}
                                      <p className="text-xs text-ink-400">
                                        Last changed by {e.updatedBy || e.createdBy || "—"},{" "}
                                        {new Date(e.updatedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                                      </p>
                                    </div>
                                    <div className="text-[13px]">
                                      <p className="field-label mb-1">Notes</p>
                                      <p className="whitespace-pre-wrap text-ink-600">{e.notes || "—"}</p>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            {byCity.length > 1 && (
              <Section title="By city (completed events)">
                <div className="overflow-x-auto">
                  <table className="w-full max-w-3xl text-left text-[13px]">
                    <thead className="border-b border-ink-150 text-xs text-ink-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">City</th>
                        <th className="py-2 pr-3 text-right font-medium">Events</th>
                        <th className="py-2 pr-3 text-right font-medium">Registered</th>
                        <th className="py-2 pr-3 text-right font-medium">Visitors</th>
                        <th className="py-2 pr-3 text-right font-medium">Show-up</th>
                        <th className="py-2 pr-3 text-right font-medium">Spend</th>
                        <th className="py-2 text-right font-medium">Per visitor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ink-150">
                      {byCity.map(([c, r]) => (
                        <tr key={c}>
                          <td className="py-2 pr-3 text-ink-900">{c}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{num(r.events)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{num(r.registrations)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{num(r.attendees)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{r.registrations ? pct(r.attendees / r.registrations) : "—"}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{inr(r.spend)}</td>
                          <td className="py-2 text-right tabular-nums">{r.attendees ? inr(r.spend / r.attendees) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

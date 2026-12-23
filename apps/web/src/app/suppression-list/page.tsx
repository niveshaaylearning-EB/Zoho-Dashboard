"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, Field, PageHeader, Section, StatTile } from "@/components/ui";

type OptOut = "EMAIL" | "WHATSAPP" | "BOTH";

interface Entry {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  optOut: OptOut;
  note: string | null;
  addedBy: string | null;
  zohoStatus: "PENDING" | "DONE" | "FAILED" | null;
  zohoNote: string | null;
  zohoSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ZohoOutcome {
  at: string;
  what: string;
  status: "DONE" | "FAILED";
  note: string;
}

interface BulkResult {
  added: number;
  updated: number;
  skipped: { row: number; reason: string }[];
}

const OPT_OUT_CHOICES: { value: OptOut; label: string; hint: string }[] = [
  { value: "BOTH", label: "Both", hint: "No emails, no WhatsApp; left out of exports" },
  { value: "EMAIL", label: "Email only", hint: "No emails; WhatsApp still goes; email blank in exports" },
  { value: "WHATSAPP", label: "WhatsApp only", hint: "No WhatsApp; emails still go; mobile blank in exports" },
];
const OPT_OUT_LABEL: Record<OptOut, string> = { BOTH: "Email + WhatsApp", EMAIL: "Email", WHATSAPP: "WhatsApp" };
const OPT_OUT_TONE: Record<OptOut, string> = {
  BOTH: "bg-terra-500 text-on-terra",
  EMAIL: "bg-cobalt-500 text-white",
  WHATSAPP: "bg-emerald-600 text-white",
};

const EMPTY_FORM = { name: "", email: "", phone: "", optOut: "BOTH" as OptOut, note: "" };

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtPhone = (p: string | null) => (p ? `+91 ${p.slice(0, 5)} ${p.slice(5)}` : "");

function OptOutPicker({ value, onChange, name }: { value: OptOut; onChange: (v: OptOut) => void; name: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {OPT_OUT_CHOICES.map((c) => (
        <label
          key={c.value}
          className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-[13px] ${
            value === c.value ? "border-ink-900 bg-ink-50" : "border-ink-150 hover:bg-ink-50"
          }`}
        >
          <input type="radio" name={name} className="mt-0.5" checked={value === c.value} onChange={() => onChange(c.value)} />
          <span>
            <span className="block font-medium text-ink-800">{c.label}</span>
            <span className="block text-xs text-ink-400">{c.hint}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function ZohoCell({ entry, busy, onRetry }: { entry: Entry; busy: boolean; onRetry: () => void }) {
  if (entry.zohoStatus === "PENDING") return <span className="text-ink-500">Updating Zoho…</span>;
  if (entry.zohoStatus === "FAILED") {
    return (
      <span className="block">
        <span className="font-medium text-terra-600">Zoho update failed</span>
        {entry.zohoNote && <span className="block break-words text-ink-400">{entry.zohoNote}</span>}
        <Button busy={busy} onClick={onRetry} className="mt-1">
          Retry
        </Button>
      </span>
    );
  }
  if (entry.zohoStatus === "DONE") {
    return (
      <span className="block text-ink-500" title={entry.zohoSyncedAt ? `Updated ${fmtDate(entry.zohoSyncedAt)}` : undefined}>
        {entry.zohoNote || "Zoho updated"}
      </span>
    );
  }
  return <span className="text-ink-400">—</span>;
}

export default function SuppressionListPage() {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_FORM);
  const [search, setSearch] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [bulkOptOut, setBulkOptOut] = useState<OptOut>("BOTH");
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const [zoho, setZoho] = useState<{ pending: number; recent: ZohoOutcome[] }>({ pending: 0, recent: [] });
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ entries: Entry[]; zoho?: { pending: number; recent: ZohoOutcome[] } }>("/api/suppression-list");
      setEntries(data.entries);
      if (data.zoho) setZoho(data.zoho);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load the suppression list");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // While Zoho is being updated, check back every few seconds.
  const zohoBusy = zoho.pending > 0 || (entries ?? []).some((e) => e.zohoStatus === "PENDING");
  useEffect(() => {
    if (!zohoBusy) return;
    const t = setTimeout(load, 4000);
    return () => clearTimeout(t);
  }, [zohoBusy, entries, zoho, load]);

  const say = (msg: string) => {
    setError(null);
    setNotice(msg);
  };
  const fail = (err: unknown, fallback: string) => {
    setNotice(null);
    setError(err instanceof ApiError ? err.message : fallback);
  };

  async function addOne() {
    setBusy("add");
    try {
      const res = await api.post<{ created: boolean }>("/api/suppression-list", {
        name: form.name,
        email: form.email,
        phone: form.phone,
        optOut: form.optOut,
        note: form.note,
      });
      say(res.created ? "Added to the suppression list." : "This client was already on the list — updated with your choice.");
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      fail(err, "Couldn't add this client");
    } finally {
      setBusy(null);
    }
  }

  async function uploadMany() {
    if (!file) return;
    setBusy("bulk");
    setBulkResult(null);
    try {
      const fd = new FormData();
      fd.append("optOut", bulkOptOut);
      fd.append("file", file);
      const res = await api.postFormData<BulkResult>("/api/suppression-list/bulk", fd);
      setBulkResult(res);
      say(`${res.added} added, ${res.updated} already on the list and updated${res.skipped.length ? `, ${res.skipped.length} ${res.skipped.length === 1 ? "row" : "rows"} skipped` : ""}.`);
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      await load();
    } catch (err) {
      fail(err, "Couldn't read that file");
    } finally {
      setBusy(null);
    }
  }

  function startEdit(e: Entry) {
    setEditingId(e.id);
    setEditForm({ name: e.name ?? "", email: e.email ?? "", phone: e.phone ?? "", optOut: e.optOut, note: e.note ?? "" });
  }

  async function saveEdit() {
    if (!editingId) return;
    setBusy("edit");
    try {
      await api.patch(`/api/suppression-list/${editingId}`, editForm);
      setEditingId(null);
      say("Saved.");
      await load();
    } catch (err) {
      fail(err, "Couldn't save the changes");
    } finally {
      setBusy(null);
    }
  }

  async function retryZoho(e: Entry) {
    setBusy(`zoho-${e.id}`);
    try {
      await api.post(`/api/suppression-list/${e.id}/zoho-sync`, {});
      say("Updating Zoho again…");
      await load();
    } catch (err) {
      fail(err, "Couldn't start the Zoho update");
    } finally {
      setBusy(null);
    }
  }

  async function remove(e: Entry) {
    const who = e.name || e.email || fmtPhone(e.phone);
    if (
      !window.confirm(
        `Take ${who} off the suppression list?\n\nFrom now on they get emails and WhatsApp again and are included in exports. ` +
          "The dashboard puts them back on their basket lists in Zoho; if Zoho refuses (it may want them to re-subscribe themselves), that's shown under Recent Zoho updates.",
      )
    )
      return;
    setBusy(`remove-${e.id}`);
    try {
      await api.delete(`/api/suppression-list/${e.id}`);
      say(`${who} is off the suppression list.`);
      await load();
    } catch (err) {
      fail(err, "Couldn't remove this entry");
    } finally {
      setBusy(null);
    }
  }

  const counts = useMemo(() => {
    const c = { total: 0, BOTH: 0, EMAIL: 0, WHATSAPP: 0 };
    for (const e of entries ?? []) {
      c.total++;
      c[e.optOut]++;
    }
    return c;
  }, [entries]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    if (!q) return entries ?? [];
    return (entries ?? []).filter(
      (e) =>
        (e.name ?? "").toLowerCase().includes(q) ||
        (e.email ?? "").includes(q) ||
        (digits.length >= 3 && (e.phone ?? "").includes(digits.slice(-10))),
    );
  }, [entries, search]);

  const canAdd = !!(form.email.trim() || form.phone.trim());

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-4xl">
        <PageHeader
          title="Suppression List"
          description="Clients who asked us not to contact them. Until they are taken off this list, whatever their status: basket emails and WhatsApp (real and test sends) don't go to them, they're unsubscribed from the basket lists in Zoho if they opted out of email, and every subscriber export leaves them out — or leaves out just their email or just their mobile, if that's all they opted out of."
          actions={
            <Link href="/subscriber-export" className="text-xs font-medium text-ink-500 hover:text-ink-900">
              Go to Export Subscribers →
            </Link>
          }
        />

        {error && <Banner>{error}</Banner>}
        {notice && <Banner tone="success">{notice}</Banner>}

        <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile label="On the list" value={entries ? counts.total : "…"} />
          <StatTile label="Opted out of both" value={entries ? counts.BOTH : "…"} />
          <StatTile label="Email only" value={entries ? counts.EMAIL : "…"} />
          <StatTile label="WhatsApp only" value={entries ? counts.WHATSAPP : "…"} />
        </div>

        <Section title="Add one client">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Name">
              <input className="field-input" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </Field>
            <Field label="Email">
              <input className="field-input" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
            </Field>
            <Field label="Mobile" hint="10 digits; +91 is fine">
              <input className="field-input" inputMode="tel" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} />
            </Field>
          </div>
          <div className="mt-4">
            <p className="field-label mb-2">Opt out of</p>
            <OptOutPicker name="add-opt-out" value={form.optOut} onChange={(v) => setForm((f) => ({ ...f, optOut: v }))} />
          </div>
          <div className="mt-4 max-w-xl">
            <Field label="Note (optional)" hint="e.g. asked on call, 23 Dec">
              <input className="field-input" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
            </Field>
          </div>
          <div className="mt-4">
            <Button variant="primary" busy={busy === "add"} disabled={!canAdd} onClick={addOne}>
              Add to suppression list
            </Button>
            {!canAdd && <span className="ml-3 text-xs text-ink-400">Give an email or a mobile number (or both).</span>}
          </div>
        </Section>

        <Section title="Add many at once">
          <p className="mb-3 text-[13px] text-ink-600">
            Upload an Excel or CSV file with columns <strong>Name</strong>, <strong>Email</strong> and <strong>Mobile</strong>. An optional{" "}
            <strong>Opt out</strong> column (email / whatsapp / both) sets each row&apos;s choice; rows without it use the choice below.
            Clients already on the list are updated.
          </p>
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="mb-4 block text-[13px]"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <p className="field-label mb-2">Opt out of (for rows without their own)</p>
          <OptOutPicker name="bulk-opt-out" value={bulkOptOut} onChange={setBulkOptOut} />
          <div className="mt-4">
            <Button variant="primary" busy={busy === "bulk"} disabled={!file} onClick={uploadMany}>
              Upload list
            </Button>
          </div>
          {bulkResult && bulkResult.skipped.length > 0 && (
            <div className="mt-4 max-h-48 overflow-auto border border-ink-150 p-3 text-xs text-ink-600">
              <p className="mb-1 font-medium text-ink-800">Skipped rows</p>
              {bulkResult.skipped.map((s) => (
                <p key={s.row}>
                  Row {s.row}: {s.reason}
                </p>
              ))}
            </div>
          )}
        </Section>

        <Section
          title={`On the list${entries ? ` (${entries.length})` : ""}`}
          action={
            <input
              className="field-input w-56"
              placeholder="Search name, email or mobile"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          }
        >
          {entries === null ? (
            <EmptyState>Loading…</EmptyState>
          ) : entries.length === 0 ? (
            <EmptyState>No one is on the suppression list.</EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState>No entry matches “{search}”.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-ink-150 text-xs text-ink-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">Email</th>
                    <th className="py-2 pr-3 font-medium">Mobile</th>
                    <th className="py-2 pr-3 font-medium">Opted out of</th>
                    <th className="py-2 pr-3 font-medium">Added</th>
                    <th className="py-2 pr-3 font-medium">Zoho</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-150">
                  {shown.map((e) =>
                    editingId === e.id ? (
                      <tr key={e.id}>
                        <td colSpan={7} className="py-3">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <input className="field-input" placeholder="Name" value={editForm.name} onChange={(ev) => setEditForm((f) => ({ ...f, name: ev.target.value }))} />
                            <input className="field-input" placeholder="Email" value={editForm.email} onChange={(ev) => setEditForm((f) => ({ ...f, email: ev.target.value }))} />
                            <input className="field-input" placeholder="Mobile" value={editForm.phone} onChange={(ev) => setEditForm((f) => ({ ...f, phone: ev.target.value }))} />
                          </div>
                          <div className="mt-2">
                            <OptOutPicker name={`edit-${e.id}`} value={editForm.optOut} onChange={(v) => setEditForm((f) => ({ ...f, optOut: v }))} />
                          </div>
                          <input className="field-input mt-2 max-w-xl" placeholder="Note" value={editForm.note} onChange={(ev) => setEditForm((f) => ({ ...f, note: ev.target.value }))} />
                          <div className="mt-2 flex gap-2">
                            <Button variant="primary" busy={busy === "edit"} disabled={!editForm.email.trim() && !editForm.phone.trim()} onClick={saveEdit}>
                              Save
                            </Button>
                            <Button onClick={() => setEditingId(null)}>Cancel</Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <tr key={e.id} className="align-top">
                        <td className="py-2.5 pr-3 text-ink-800">
                          {e.name || <span className="text-ink-400">—</span>}
                          {e.note && <span className="block text-xs text-ink-400">{e.note}</span>}
                        </td>
                        <td className="py-2.5 pr-3 text-ink-600">{e.email || <span className="text-ink-400">—</span>}</td>
                        <td className="py-2.5 pr-3 whitespace-nowrap text-ink-600">{e.phone ? fmtPhone(e.phone) : <span className="text-ink-400">—</span>}</td>
                        <td className="py-2.5 pr-3">
                          <span className={`inline-block whitespace-nowrap px-2 py-0.5 text-xs font-medium ${OPT_OUT_TONE[e.optOut]}`}>{OPT_OUT_LABEL[e.optOut]}</span>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap text-xs text-ink-400">
                          {fmtDate(e.updatedAt)}
                          {e.addedBy && <span className="block">by {e.addedBy}</span>}
                        </td>
                        <td className="max-w-[14rem] py-2.5 pr-3 text-xs">
                          <ZohoCell entry={e} busy={busy === `zoho-${e.id}`} onRetry={() => retryZoho(e)} />
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <div className="flex justify-end gap-2">
                            <Button onClick={() => startEdit(e)}>Edit</Button>
                            <Button variant="danger" busy={busy === `remove-${e.id}`} onClick={() => remove(e)}>
                              Remove
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        {zoho.recent.length > 0 && (
          <Section title="Recent Zoho updates">
            <ul className="divide-y divide-ink-150 text-[13px]">
              {zoho.recent.map((r, i) => (
                <li key={`${r.at}-${i}`} className="py-2">
                  <span className={r.status === "FAILED" ? "font-medium text-terra-600" : "font-medium text-ink-800"}>{r.what}</span>
                  <span className="ml-2 text-xs text-ink-400">{fmtDate(r.at)}</span>
                  <span className="block text-xs text-ink-500">{r.note}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </main>
    </div>
  );
}

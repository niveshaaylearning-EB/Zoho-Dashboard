"use client";

import { useEffect, useState } from "react";
import { SECTIONS } from "@crm/shared";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, Field, PageHeader, Section } from "@/components/ui";

interface ManagedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  whatsappPhone: string | null;
  phoneVerifiedAt: string | null;
  sections: string[];
  createdAt: string;
  approvedAt: string | null;
}

// The roles the admin can give — never ADMIN, so the admin stays the only one who approves access.
const ROLES = [
  { value: "VIEWER", label: "Viewer — reports only" },
  { value: "CREATOR", label: "Creator — creates and edits communications" },
  { value: "APPROVER", label: "Approver — approves, schedules and sends" },
];

// Tick boxes for the home-page sections a person may open. What's saved is checked again on the
// server (only known sections, at least one), and every section's API enforces it.
function SectionPicker({ value, disabled, onChange }: { value: string[]; disabled?: boolean; onChange: (next: string[]) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {SECTIONS.map((s) => (
        <label key={s.key} className="flex items-center gap-1.5 text-xs text-ink-700">
          <input
            type="checkbox"
            className="h-3.5 w-3.5"
            checked={value.includes(s.key)}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? [...value, s.key] : value.filter((k) => k !== s.key))}
          />
          {s.label}
        </label>
      ))}
    </div>
  );
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
}

export default function AccessRequestsPage() {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [roleChoice, setRoleChoice] = useState<Record<string, string>>({});
  // Sections ticked for a pending request — none by default, so access is always a deliberate choice.
  const [sectionChoice, setSectionChoice] = useState<Record<string, string[]>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // "Give access directly" form — for people the admin lets in without a request.
  const emptyNew = { name: "", email: "", phone: "", role: "VIEWER", sections: [] as string[] };
  const [newUser, setNewUser] = useState(emptyNew);
  const [adding, setAdding] = useState(false);
  // Inline "Edit number" for someone who already has access.
  const [editingPhone, setEditingPhone] = useState<{ id: string; phone: string } | null>(null);

  async function addDirectly() {
    setAdding(true);
    setError(null);
    setNotice(null);
    try {
      await api.post("/api/access-requests/add", newUser);
      setNotice(`${newUser.name} can now sign in with ${newUser.email.trim().toLowerCase()} — they've been emailed a link.`);
      setNewUser(emptyNew);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work — try again");
    } finally {
      setAdding(false);
    }
  }

  async function load() {
    const data = await api.get<{ users: ManagedUser[]; adminEmail: string }>("/api/access-requests");
    setUsers(data.users);
    setAdminEmail(data.adminEmail);
  }

  useEffect(() => {
    load().catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load access requests"));
  }, []);

  async function act(id: string, path: string, body?: unknown): Promise<boolean> {
    setBusyId(id);
    setError(null);
    try {
      await api.post(`/api/access-requests/${id}/${path}`, body);
      await load();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work — try again");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  const pending = users?.filter((u) => u.status === "PENDING") ?? [];
  const approved = users?.filter((u) => u.status === "APPROVED") ?? [];
  const rejected = users?.filter((u) => u.status === "REJECTED") ?? [];

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-4xl">
        <PageHeader
          title="Access requests"
          description="People can request access themselves and wait for your approval, or you can give someone access directly. Either way, choose which sections they can open and what they can do."
        />

        {error && <Banner>{error}</Banner>}
        {notice && <Banner tone="success">{notice}</Banner>}

        <Section title="Give access directly">
          <p className="mb-4 text-xs text-ink-500">
            For someone who hasn&apos;t requested access. They can sign in straight away with their email; the login code goes to their email and this WhatsApp number.
          </p>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              addDirectly();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Full name">
                <input className="field-input" value={newUser.name} onChange={(e) => setNewUser((u) => ({ ...u, name: e.target.value }))} autoComplete="off" />
              </Field>
              <Field label="Work email">
                <input className="field-input" type="email" placeholder="name@niveshaay.com" value={newUser.email} onChange={(e) => setNewUser((u) => ({ ...u, email: e.target.value }))} autoComplete="off" />
              </Field>
              <Field label="WhatsApp number">
                <input className="field-input" type="tel" placeholder="98765 43210" value={newUser.phone} onChange={(e) => setNewUser((u) => ({ ...u, phone: e.target.value }))} autoComplete="off" />
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SectionPicker value={newUser.sections} onChange={(next) => setNewUser((u) => ({ ...u, sections: next }))} />
              <div className="flex items-center gap-2">
                <select className="field-input w-auto" value={newUser.role} onChange={(e) => setNewUser((u) => ({ ...u, role: e.target.value }))}>
                  {ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <Button
                  variant="primary"
                  type="submit"
                  busy={adding}
                  disabled={!newUser.name.trim() || !newUser.email.trim() || !newUser.phone.trim() || !newUser.sections.length}
                  title={newUser.sections.length ? undefined : "Tick at least one section first"}
                >
                  Give access
                </Button>
              </div>
            </div>
          </form>
        </Section>

        <Section title={`Waiting for approval${pending.length ? ` (${pending.length})` : ""}`}>
          {users && pending.length === 0 ? (
            <EmptyState>No pending requests.</EmptyState>
          ) : (
            <div className="flex flex-col gap-3">
              {pending.map((u) => (
                <div key={u.id} className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-col gap-2">
                    <div>
                      <p className="text-sm font-semibold text-ink-950">{u.name}</p>
                      <p className="text-xs text-ink-500">
                        {u.email} · WhatsApp {u.whatsappPhone ?? "—"} · requested {formatDate(u.createdAt)}
                      </p>
                    </div>
                    <SectionPicker value={sectionChoice[u.id] ?? []} onChange={(next) => setSectionChoice((c) => ({ ...c, [u.id]: next }))} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      className="field-input w-auto"
                      value={roleChoice[u.id] ?? "VIEWER"}
                      onChange={(e) => setRoleChoice((c) => ({ ...c, [u.id]: e.target.value }))}
                    >
                      {ROLES.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="primary"
                      busy={busyId === u.id}
                      disabled={!(sectionChoice[u.id]?.length)}
                      title={sectionChoice[u.id]?.length ? undefined : "Tick at least one section first"}
                      onClick={() => act(u.id, "approve", { role: roleChoice[u.id] ?? "VIEWER", sections: sectionChoice[u.id] })}
                    >
                      Approve
                    </Button>
                    <Button variant="danger" disabled={busyId === u.id} onClick={() => act(u.id, "reject")}>
                      Reject
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title="Has access">
          <div className="flex flex-col gap-2">
            {approved.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 py-2 last:border-0">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink-900">
                    {u.name}
                    {u.email === adminEmail && <span className="ml-2 text-xs font-normal text-ink-400">(you · admin)</span>}
                  </p>
                  <p className="text-xs text-ink-500">
                    {u.email} · WhatsApp {u.whatsappPhone ?? "not added yet"}
                    {u.whatsappPhone && !u.phoneVerifiedAt && (
                      <span className="ml-1 text-gold-600" title="Codes go to this number only after they confirm it once, after signing in">
                        (not confirmed yet)
                      </span>
                    )}
                    {u.email !== adminEmail && editingPhone?.id !== u.id && (
                      <button type="button" className="ml-2 text-accent-600 hover:underline" onClick={() => setEditingPhone({ id: u.id, phone: u.whatsappPhone ?? "" })}>
                        Edit number
                      </button>
                    )}
                  </p>
                  {editingPhone?.id === u.id && (
                    <form
                      className="mt-1.5 flex items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        act(u.id, "phone", { phone: editingPhone.phone }).then((ok) => ok && setEditingPhone(null));
                      }}
                    >
                      <input
                        type="tel"
                        className="field-input w-48 py-1"
                        value={editingPhone.phone}
                        onChange={(e) => setEditingPhone({ id: u.id, phone: e.target.value })}
                        placeholder="98765 43210"
                        autoFocus
                      />
                      <Button type="submit" busy={busyId === u.id} disabled={!editingPhone.phone.trim()}>
                        Save
                      </Button>
                      <Button type="button" variant="ghost" onClick={() => setEditingPhone(null)}>
                        Cancel
                      </Button>
                      <span className="text-xs text-ink-400">They&apos;ll confirm it with a WhatsApp code after signing in.</span>
                    </form>
                  )}
                  {u.email === adminEmail ? (
                    <p className="mt-1 text-xs text-ink-400">All sections</p>
                  ) : (
                    <div className="mt-1.5">
                      <SectionPicker
                        value={u.sections}
                        disabled={busyId === u.id}
                        onChange={(next) => (next.length ? act(u.id, "sections", { sections: next }) : setError("Everyone needs at least one section — use Remove access instead."))}
                      />
                    </div>
                  )}
                </div>
                {u.email !== adminEmail && (
                  <div className="flex items-center gap-2">
                    <select
                      className="field-input w-auto"
                      value={u.role}
                      disabled={busyId === u.id}
                      onChange={(e) => act(u.id, "role", { role: e.target.value })}
                    >
                      {ROLES.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    <Button variant="ghost" disabled={busyId === u.id} onClick={() => act(u.id, "reject")}>
                      Remove access
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </Section>

        {rejected.length > 0 && (
          <Section title="Rejected or removed">
            <div className="flex flex-col gap-2">
              {rejected.map((u) => (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-1.5">
                  <p className="text-xs text-ink-500">
                    {u.name} · {u.email}
                  </p>
                  <Button disabled={busyId === u.id} onClick={() => act(u.id, "approve", { role: u.role === "ADMIN" ? "VIEWER" : u.role, sections: u.sections.length ? u.sections : ["COMMUNICATION"] })}>
                    Give access again
                  </Button>
                </div>
              ))}
            </div>
          </Section>
        )}
      </main>
    </div>
  );
}

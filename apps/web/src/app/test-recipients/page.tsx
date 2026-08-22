"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, Field, PageHeader, Section } from "@/components/ui";

interface TestRecipient {
  id: string;
  name: string;
  email: string;
  phone: string;
}

const EMPTY_FORM = { name: "", email: "", phone: "" };

export default function TestRecipientsPage() {
  const [recipients, setRecipients] = useState<TestRecipient[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [addForm, setAddForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_FORM);

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ recipients: TestRecipient[] }>("/api/test-recipients");
      setRecipients(data.recipients);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load test recipients");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function addRecipient() {
    setBusy("add");
    setError(null);
    try {
      await api.post("/api/test-recipients", addForm);
      setAddForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to add test recipient");
    } finally {
      setBusy(null);
    }
  }

  function startEdit(r: TestRecipient) {
    setEditingId(r.id);
    setEditForm({ name: r.name, email: r.email, phone: r.phone });
  }

  async function saveEdit() {
    if (!editingId) return;
    setBusy("edit");
    setError(null);
    try {
      await api.patch(`/api/test-recipients/${editingId}`, editForm);
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save changes");
    } finally {
      setBusy(null);
    }
  }

  async function removeRecipient(id: string) {
    if (!window.confirm("Remove this test recipient?")) return;
    setBusy(`remove-${id}`);
    setError(null);
    try {
      await api.delete(`/api/test-recipients/${id}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to remove test recipient");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader
          title="Test Recipients"
          description="The people you can send a real test to before sending to actual clients."
        />

        {error && <Banner>{error}</Banner>}

        <Section title="Add someone">
          <div className="grid max-w-xl grid-cols-3 gap-3">
            <Field label="Name">
              <input className="field-input" value={addForm.name} onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))} />
            </Field>
            <Field label="Email">
              <input className="field-input" value={addForm.email} onChange={(e) => setAddForm((f) => ({ ...f, email: e.target.value }))} />
            </Field>
            <Field label="Phone">
              <input className="field-input" value={addForm.phone} onChange={(e) => setAddForm((f) => ({ ...f, phone: e.target.value }))} />
            </Field>
          </div>
          <div className="mt-3">
            <Button busy={busy === "add"} disabled={!addForm.name || !addForm.email || !addForm.phone} onClick={addRecipient}>
              Add
            </Button>
          </div>
        </Section>

        <Section title="Current test recipients">
          {recipients === null ? (
            <EmptyState>Loading…</EmptyState>
          ) : recipients.length === 0 ? (
            <EmptyState>No test recipients yet.</EmptyState>
          ) : (
            <div className="divide-y divide-ink-150 border-t border-ink-150">
              {recipients.map((r) =>
                editingId === r.id ? (
                  <div key={r.id} className="flex items-center gap-3 py-2.5">
                    <input className="field-input" value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} />
                    <input className="field-input" value={editForm.email} onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))} />
                    <input className="field-input" value={editForm.phone} onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))} />
                    <Button busy={busy === "edit"} onClick={saveEdit}>
                      Save
                    </Button>
                    <Button onClick={() => setEditingId(null)}>Cancel</Button>
                  </div>
                ) : (
                  <div key={r.id} className="flex items-center justify-between py-2.5 text-[13px]">
                    <div className="flex items-center gap-3">
                      <span className="text-ink-700">{r.name}</span>
                      <span className="text-xs text-ink-400">{r.email}</span>
                      <span className="text-xs text-ink-400">{r.phone}</span>
                    </div>
                    <div className="flex gap-2">
                      <Button onClick={() => startEdit(r)}>Edit</Button>
                      <Button variant="danger" busy={busy === `remove-${r.id}`} onClick={() => removeRecipient(r.id)}>
                        Remove
                      </Button>
                    </div>
                  </div>
                ),
              )}
            </div>
          )}
        </Section>
      </main>
    </div>
  );
}

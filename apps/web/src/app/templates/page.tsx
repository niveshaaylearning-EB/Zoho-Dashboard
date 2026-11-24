"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, PageHeader } from "@/components/ui";
import type { CommunicationTemplate, TemplateFolder } from "@/lib/types";
import type { Channel } from "@crm/shared";

const UNCATEGORIZED = "__uncategorized__";
const ALL = "__all__";

export default function TemplatesPage() {
  const router = useRouter();
  const [channel, setChannel] = useState<Channel>("EMAIL");
  const [folders, setFolders] = useState<TemplateFolder[]>([]);
  const [templates, setTemplates] = useState<CommunicationTemplate[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string>(ALL);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);

  const loadFolders = useCallback(async () => {
    try {
      const data = await api.get<{ folders: TemplateFolder[] }>(`/api/templates/folders?channel=${channel}`);
      setFolders(data.folders);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return router.push("/login");
      setError(err instanceof ApiError ? err.message : "Failed to load folders");
    }
  }, [channel, router]);

  const loadTemplates = useCallback(async () => {
    try {
      let url = `/api/templates?channel=${channel}&includeInactive=true`;
      if (selectedFolder === UNCATEGORIZED) {
        // No server-side "no folder" filter — fetch all and filter client-side.
      } else if (selectedFolder !== ALL) {
        url += `&folderId=${selectedFolder}`;
      }
      const data = await api.get<{ templates: CommunicationTemplate[] }>(url);
      const templates = selectedFolder === UNCATEGORIZED ? data.templates.filter((t) => !t.folderId) : data.templates;
      setTemplates(templates);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load templates");
    }
  }, [channel, selectedFolder]);

  useEffect(() => {
    setSelectedFolder(ALL);
  }, [channel]);

  useEffect(() => {
    loadFolders();
  }, [loadFolders]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  async function createFolder() {
    if (!newFolderName.trim()) return;
    try {
      await api.post("/api/templates/folders", { name: newFolderName.trim(), channel });
      setNewFolderName("");
      await loadFolders();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create folder");
    }
  }

  async function renameFolder(id: string) {
    if (!renameValue.trim()) return;
    try {
      await api.patch(`/api/templates/folders/${id}`, { name: renameValue.trim() });
      setRenamingFolderId(null);
      await loadFolders();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to rename folder");
    }
  }

  async function syncFromZoho() {
    setSyncing(true);
    setError(null);
    setSyncResult(null);
    try {
      const result = await api.post<{
        created: number;
        updated: number;
        unchanged: number;
        skippedNoContent: number;
        skippedError: number;
        total: number;
      }>("/api/templates/sync-from-zoho");
      setSyncResult(
        `Synced ${result.total} templates: ${result.created} new, ${result.updated} updated, ` +
          `${result.unchanged} unchanged, ${result.skippedNoContent} skipped (no content configured), ` +
          `${result.skippedError} skipped (load error).`,
      );
      await loadFolders();
      await loadTemplates();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  }

  async function deleteFolder(id: string) {
    if (!confirm("Delete this folder? Templates inside will become uncategorized, not deleted.")) return;
    try {
      await api.delete(`/api/templates/folders/${id}`);
      if (selectedFolder === id) setSelectedFolder(ALL);
      await loadFolders();
      await loadTemplates();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to delete folder");
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-6xl">
        <PageHeader
          title="Template library"
          actions={
            <div className="flex items-center gap-3">
              {channel === "EMAIL" && (
                <Button
                  busy={syncing}
                  onClick={syncFromZoho}
                  title="Requires a logged-in Zoho browser session — run start-zoho-browser.bat first"
                >
                  Sync from Zoho
                </Button>
              )}
              <div className="flex rounded-md border border-ink-200 bg-surface p-0.5 text-xs">
                {(["EMAIL", "WHATSAPP"] as Channel[]).map((c) => (
                  <button
                    key={c}
                    onClick={() => setChannel(c)}
                    className={`rounded px-3 py-1.5 font-medium transition-colors ${
                      channel === c ? "bg-accent-500 text-on-accent" : "text-ink-500 hover:text-ink-900"
                    }`}
                  >
                    {c === "EMAIL" ? "Email" : "WhatsApp"}
                  </button>
                ))}
              </div>
            </div>
          }
        />

        {syncResult && <Banner tone="success">{syncResult}</Banner>}
        {error && <Banner>{error}</Banner>}

        <div className="grid grid-cols-[220px_1fr] gap-8">
          <aside className="space-y-2">
            <FolderRow
              label="All templates"
              active={selectedFolder === ALL}
              onClick={() => setSelectedFolder(ALL)}
            />
            <FolderRow
              label="Uncategorized"
              active={selectedFolder === UNCATEGORIZED}
              onClick={() => setSelectedFolder(UNCATEGORIZED)}
            />
            <div className="my-2 border-t border-ink-150" />
            {folders.map((f) =>
              renamingFolderId === f.id ? (
                <div key={f.id} className="flex gap-1">
                  <input
                    autoFocus
                    className="field-input text-sm"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && renameFolder(f.id)}
                  />
                  <button onClick={() => renameFolder(f.id)} className="text-xs text-accent-600">
                    Save
                  </button>
                </div>
              ) : (
                <FolderRow
                  key={f.id}
                  label={`${f.name} (${f.templateCount})`}
                  active={selectedFolder === f.id}
                  onClick={() => setSelectedFolder(f.id)}
                  onRename={() => {
                    setRenamingFolderId(f.id);
                    setRenameValue(f.name);
                  }}
                  onDelete={() => deleteFolder(f.id)}
                />
              ),
            )}
            <div className="flex gap-1 pt-2">
              <input
                className="field-input text-sm"
                placeholder="New folder"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && createFolder()}
              />
              <Button onClick={createFolder}>+</Button>
            </div>
          </aside>

          <section>
            <div className="mb-4 flex justify-end">
              <Button variant="primary" size="md" onClick={() => setCreatingTemplate(true)}>
                New template
              </Button>
            </div>

            {creatingTemplate && (
              <TemplateForm
                channel={channel}
                folders={folders}
                defaultFolderId={selectedFolder !== ALL && selectedFolder !== UNCATEGORIZED ? selectedFolder : undefined}
                onCancel={() => setCreatingTemplate(false)}
                onSaved={async () => {
                  setCreatingTemplate(false);
                  await loadFolders();
                  await loadTemplates();
                }}
              />
            )}

            <div className="space-y-3">
              {templates.map((t) =>
                editingTemplateId === t.id ? (
                  <TemplateForm
                    key={t.id}
                    channel={channel}
                    folders={folders}
                    existing={t}
                    onCancel={() => setEditingTemplateId(null)}
                    onSaved={async () => {
                      setEditingTemplateId(null);
                      await loadFolders();
                      await loadTemplates();
                    }}
                  />
                ) : (
                  <div key={t.id} className="border-b border-ink-150 py-3.5 first:pt-0 last:border-b-0">
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="text-sm font-medium text-ink-900">
                          {t.templateCode}{" "}
                          {!t.isActive && (
                            <span className="ml-2 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-500">
                              inactive
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-400">
                          {t.portfolioCode ?? "no portfolio"} {t.subject ? `· ${t.subject}` : ""}
                        </p>
                      </div>
                      <div className="flex gap-3 text-xs font-medium">
                        <button onClick={() => setEditingTemplateId(t.id)} className="text-ink-500 hover:text-ink-900">
                          Edit
                        </button>
                        {t.isActive && (
                          <button
                            onClick={async () => {
                              await api.delete(`/api/templates/${t.id}`);
                              await loadTemplates();
                            }}
                            className="text-ink-400 hover:text-red-600"
                          >
                            Deactivate
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-2 max-h-12 overflow-hidden text-xs text-ink-400">{t.content}</p>
                  </div>
                ),
              )}
              {templates.length === 0 && !creatingTemplate && (
                <p className="py-10 text-center text-sm text-ink-400">No templates here yet.</p>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}

function FolderRow({
  label,
  active,
  onClick,
  onRename,
  onDelete,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  onRename?: () => void;
  onDelete?: () => void;
}) {
  return (
    <div
      className={`group flex items-center justify-between rounded-md px-3 py-1.5 text-[13px] transition-colors ${
        active ? "bg-ink-100 text-ink-950 font-medium" : "text-ink-500 hover:bg-ink-50 hover:text-ink-900"
      }`}
    >
      <button onClick={onClick} className="flex-1 text-left">
        {label}
      </button>
      {onRename && (
        <button onClick={onRename} className="ml-1 text-xs text-ink-400 opacity-0 group-hover:opacity-100 hover:text-ink-900">
          ✎
        </button>
      )}
      {onDelete && (
        <button onClick={onDelete} className="ml-1 text-xs text-ink-400 opacity-0 group-hover:opacity-100 hover:text-red-600">
          ✕
        </button>
      )}
    </div>
  );
}

function TemplateForm({
  channel,
  folders,
  existing,
  defaultFolderId,
  onCancel,
  onSaved,
}: {
  channel: Channel;
  folders: TemplateFolder[];
  existing?: CommunicationTemplate;
  defaultFolderId?: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [templateCode, setTemplateCode] = useState(existing?.templateCode ?? "");
  const [portfolioCode, setPortfolioCode] = useState(existing?.portfolioCode ?? "");
  const [folderId, setFolderId] = useState(existing?.folderId ?? defaultFolderId ?? "");
  const [subject, setSubject] = useState(existing?.subject ?? "");
  const [content, setContent] = useState(existing?.content ?? "");
  const [whatsappJourneyKey, setWhatsappJourneyKey] = useState(existing?.whatsappJourneyKey ?? "");
  const [whatsappTriggerKey, setWhatsappTriggerKey] = useState(existing?.whatsappTriggerKey ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      if (existing) {
        await api.patch(`/api/templates/${existing.id}`, {
          portfolioCode: portfolioCode || undefined,
          folderId: folderId || null,
          subject: channel === "EMAIL" ? subject : undefined,
          content,
          whatsappJourneyKey: channel === "WHATSAPP" ? whatsappJourneyKey || undefined : undefined,
          whatsappTriggerKey: channel === "WHATSAPP" ? whatsappTriggerKey || undefined : undefined,
        });
      } else {
        await api.post("/api/templates", {
          templateCode,
          channel,
          portfolioCode: portfolioCode || undefined,
          folderId: folderId || undefined,
          subject: channel === "EMAIL" ? subject : undefined,
          content,
          whatsappJourneyKey: channel === "WHATSAPP" ? whatsappJourneyKey || undefined : undefined,
          whatsappTriggerKey: channel === "WHATSAPP" ? whatsappTriggerKey || undefined : undefined,
        });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save template");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card mb-5 space-y-4 p-5">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="field-label">Template code</label>
          <input
            className="field-input"
            value={templateCode}
            disabled={Boolean(existing)}
            onChange={(e) => setTemplateCode(e.target.value.toUpperCase())}
          />
        </div>
        <div>
          <label className="field-label">Portfolio code</label>
          <input className="field-input" value={portfolioCode} onChange={(e) => setPortfolioCode(e.target.value)} />
        </div>
        <div>
          <label className="field-label">Folder</label>
          <select className="field-input" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
            <option value="">Uncategorized</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>
        {channel === "EMAIL" && (
          <div>
            <label className="field-label">Subject</label>
            <input className="field-input" value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
        )}
      </div>

      {channel === "WHATSAPP" && (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="field-label">Zoho Journey key</label>
            <input className="field-input" value={whatsappJourneyKey} onChange={(e) => setWhatsappJourneyKey(e.target.value)} />
          </div>
          <div>
            <label className="field-label">Zoho Trigger key</label>
            <input className="field-input" value={whatsappTriggerKey} onChange={(e) => setWhatsappTriggerKey(e.target.value)} />
          </div>
        </div>
      )}

      <div>
        <label className="field-label">
          Content {channel === "EMAIL" ? "(HTML, {{variables}} supported)" : "(text, {{variables}} supported)"}
        </label>
        <textarea className="field-input h-32 font-mono text-xs" value={content} onChange={(e) => setContent(e.target.value)} />
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="flex gap-2">
        <Button variant="primary" busy={saving} onClick={save}>
          Save
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

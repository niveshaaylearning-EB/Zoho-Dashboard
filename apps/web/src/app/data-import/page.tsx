"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, PageHeader, Section } from "@/components/ui";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

interface ImportStatus {
  enabled: boolean;
  problems: string[];
  available: boolean;
  busy: boolean;
  files: string[];
}

interface ImportResult {
  users: number;
  clients: number;
  communications: number;
  emailTrackerFiles: number;
  distributorFiles: number;
}

// One-time move of all data onto a new server (see DEPLOYMENT.md). The server decides whether it's
// allowed (admin only, DATA_IMPORT_ENABLED, empty server) — this page only explains and uploads.
export default function DataImportPage() {
  const [status, setStatus] = useState<ImportStatus | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [phase, setPhase] = useState<"idle" | "uploading" | "loading" | "done">("idle");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<ImportStatus>("/api/data-import")
      .then(setStatus)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't check the import status"));
  }, []);

  const names = new Set(files.map((f) => f.name));
  const missing = status?.files.filter((f) => !names.has(f)) ?? [];

  function upload() {
    setError(null);
    setPhase("uploading");
    setProgress(0);
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    // XHR (not fetch) for upload progress on the ~80 MB of files.
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}/api/data-import`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
      if (e.loaded === e.total) setPhase("loading");
    };
    xhr.onload = () => {
      let body: { error?: string; imported?: ImportResult } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && body.imported) {
        setResult(body.imported);
        setPhase("done");
      } else {
        setError(body.error ?? `Import failed (${xhr.status})`);
        setPhase("idle");
      }
    };
    xhr.onerror = () => {
      setError("The connection dropped during the import. Check the server logs before trying again.");
      setPhase("idle");
    };
    xhr.send(form);
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader
          title="Import data"
          description="One-time move of everything from Jay's PC onto this server: the main database, the Email tracker and the Distributor."
        />

        {error && <Banner>{error}</Banner>}

        {phase === "done" && result ? (
          <Section title="Import complete">
            <div className="flex flex-col gap-3 text-sm text-ink-700">
              <p>
                Loaded <strong>{result.users}</strong> users, <strong>{result.clients.toLocaleString("en-IN")}</strong> clients and{" "}
                <strong>{result.communications}</strong> communications, plus the Email tracker ({result.emailTrackerFiles} files) and the
                Distributor ({result.distributorFiles} files). Both engines are starting.
              </p>
              <p>The database was replaced, so everyone — you included — needs to sign in again.</p>
              <p className="text-ink-500">
                Next: ask Arjun to remove DATA_IMPORT_ENABLED from the server settings, and delete the migration folder from your PC.
              </p>
              <div>
                <Button variant="primary" onClick={() => (window.location.href = "/login")}>
                  Sign in again
                </Button>
              </div>
            </div>
          </Section>
        ) : status && !status.available ? (
          <Section title="Not available">
            <p className="text-sm text-ink-600">
              {!status.enabled
                ? "Import is switched off on this server. It's only switched on (DATA_IMPORT_ENABLED=true) for the one-time move at go-live."
                : status.busy
                  ? "An import is already running."
                  : `This server already has data, so importing could overwrite it: ${status.problems.join("; ")}.`}
            </p>
          </Section>
        ) : status ? (
          <Section title="Upload the migration folder">
            <div className="flex flex-col gap-4">
              <p className="text-sm text-ink-600">
                On your PC: stop the app, run <code className="rounded bg-ink-100 px-1">node scripts/export-data-for-server.mjs</code> in{" "}
                <code className="rounded bg-ink-100 px-1">D:\Zoho</code>, then choose all 4 files from <code className="rounded bg-ink-100 px-1">D:\Zoho\migration</code>.
              </p>
              <input
                type="file"
                multiple
                accept=".gz,.txt"
                disabled={phase !== "idle"}
                onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
                className="text-sm"
              />
              <ul className="text-sm">
                {status.files.map((f) => (
                  <li key={f} className={names.has(f) ? "text-green-700" : "text-ink-400"}>
                    {names.has(f) ? "✓" : "○"} {f}
                  </li>
                ))}
              </ul>
              {phase === "uploading" && <p className="text-sm text-ink-600">Uploading… {progress}%</p>}
              {phase === "loading" && <p className="text-sm text-ink-600">Checking and loading the data — this takes a few minutes. Keep this page open.</p>}
              <div>
                <Button variant="primary" disabled={missing.length > 0 || phase !== "idle"} busy={phase !== "idle"} onClick={upload}>
                  Import
                </Button>
              </div>
            </div>
          </Section>
        ) : null}
      </main>
    </div>
  );
}

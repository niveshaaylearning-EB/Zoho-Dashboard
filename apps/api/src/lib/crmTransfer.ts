import http from "node:http";
import { env } from "../config/env.js";
import type { ClientStatus } from "../whatsapp/clientStatus.js";

/**
 * "Transfer to Jay" from the WhatsApp and Email sections: the chat or e-mail thread becomes a CRM lead
 * of Jay (the dashboard's admin). The CRM engine takes it on 127.0.0.1 only, with its secret and no
 * signed-in user (services/crm/backend/whatsapp_transfer.py).
 */
export const CRM_UNAVAILABLE = "The CRM is starting up or unavailable — try again in a minute.";

export type CrmReply = { status: number; body: { detail?: string; created?: boolean; client_id?: number; handled_by?: string | null } };

export function postToCrm(path: string, payload: unknown): Promise<CrmReply> {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: env.CRM_API_PORT,
        method: "POST",
        path,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "X-Internal-Secret": env.CRM_SECRET },
        timeout: 20_000,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (raw += c.length + raw.length > 100_000 ? "" : c));
        res.on("end", () => {
          let parsed = {};
          try {
            parsed = JSON.parse(raw || "{}");
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 502, body: parsed });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("CRM: timeout")));
    req.on("error", reject);
    req.end(body);
  });
}

/** One line on the person's standing in the client file, for the lead's journey note. */
export function statusLine(s: ClientStatus | null | undefined): string {
  if (!s) return "";
  const names = (st: string) => s.baskets.filter((b) => b.state === st).map((b) => b.basket).join(", ");
  if (s.kind === "active") return `active in ${names("active")}`;
  if (s.kind === "past") return `past client (${names("past")}), last active ${s.baskets.find((b) => b.state === "past")?.until ?? "unknown"}`;
  if (s.kind === "requested") return `requested access (${names("requested")}), never subscribed`;
  return "not in the client file";
}

/** What the person who pressed the button is told once the CRM has the lead. */
export function transferDoneMessage(r: CrmReply, what: "chat" | "email"): string {
  return r.body.created
    ? "Transferred: it's now Jay's lead in the CRM."
    : `The CRM already has this person as ${r.body.handled_by ? `${r.body.handled_by}'s` : "a"} lead: the ${what} was added to that lead's journey.`;
}

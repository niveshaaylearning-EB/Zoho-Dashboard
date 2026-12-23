// Inside the Niveshaay dashboard: /business-app/api is forwarded to the
// Business analysis engine by the dashboard's API, which signs people in (its
// login cookie) and checks the Business analysis section on every request. No
// token of our own, and nothing about the user is kept in the browser.
export const API_BASE = '/business-app/api';

// Signed out (401) or the section taken away (403): tell the dashboard page
// around this frame, which sends the person to sign in, or home
// (apps/web/src/app/business-analysis/page.tsx). Nothing else is sent.
export function reportAuth(status) {
  if (typeof window !== 'undefined' && window.parent !== window) {
    window.parent.postMessage({ type: 'niveshaay-business-auth', status }, '*');
  }
}

async function request(method, path, body, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new Error('Cannot reach the server. Check the connection and try again.');
  } finally {
    clearTimeout(timer);
  }

  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;

  // The dashboard's own sign-in / section check answers with { error }; the
  // engine answers with { detail }. Only the former means signed out / no access.
  if ((res.status === 401 || res.status === 403) && !data.detail) reportAuth(res.status);

  let msg = `Request failed (${res.status})`;
  if (typeof data.detail === 'string') msg = data.detail;
  else if (Array.isArray(data.detail) && data.detail.length > 0) msg = (data.detail[0].msg || '').replace(/^Value error,\s*/i, '') || msg;
  else if (typeof data.error === 'string') msg = data.error;
  throw new Error(msg);
}

export const api = {
  getMe:            ()                  => request('GET',  '/me'),
  // ── Assistant (admin-only) ────────────────────────────────────────────────
  assistantStatus:  ()                  => request('GET',  '/assistant/status', undefined, 10000),
  // Several data lookups can run per question, so allow plenty of time
  assistantAsk:     (question, history) => request('POST', '/assistant/ask', { question, history }, 150000),
  // ── Audit ─────────────────────────────────────────────────────────────────
  getAuditLogs:     (page = 1, limit = 100, action) =>
    request('GET', `/audit/logs?page=${page}&limit=${limit}${action ? `&action=${encodeURIComponent(action)}` : ''}`),
};

import axios from 'axios';

// Inside the Niveshaay dashboard: /crm-app/api is forwarded to the CRM backend by the dashboard's
// API, which signs people in (its login cookie) and checks the CRM section. No token of our own.
const api = axios.create({ baseURL: '/crm-app/api', headers: { 'Content-Type': 'application/json' }, withCredentials: true });

// Signed out (401) or the CRM section taken away (403): tell the dashboard page around this frame,
// which sends the person to sign in, or home (apps/web/src/app/crm/page.tsx). Nothing else is sent.
api.interceptors.response.use(
    (response) => response,
    (error) => {
        const s = error?.response?.status;
        if ((s === 401 || s === 403) && typeof window !== 'undefined' && window.parent !== window) {
            window.parent.postMessage({ type: 'niveshaay-crm-auth', status: s }, '*');
        }
        return Promise.reject(error);
    }
);

// Shared reads: two screens asking for the same thing at the same moment get one request, and a read
// fired early at start-up (prefetch, below) is handed to the first screen that asks within 10 seconds.
// Anything asked for later is always fetched fresh.
const shared = new Map();   // key -> { p, settled, left: prefetched reads not yet picked up, at }
const keyOf = (url, params) => url + '?' + Object.entries(params || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${String(v)}`).sort().join('&');
const sharedGet = (url, params) => {
    const k = keyOf(url, params);
    const hit = shared.get(k);
    if (hit && (!hit.settled || (hit.left > 0 && Date.now() - hit.at < 10000))) {
        hit.left -= 1;
        if (hit.settled && hit.left <= 0) shared.delete(k);
        return hit.p;
    }
    const entry = { p: api.get(url, { params }), settled: false, left: 0, at: Date.now() };
    shared.set(k, entry);
    const done = () => { entry.settled = true; entry.at = Date.now(); if (entry.left <= 0 && shared.get(k) === entry) shared.delete(k); };
    entry.p.then(done, done);
    return entry.p;
};
// Start a read now, for the screen that is about to ask for it (main.jsx: the Leads page's data goes out
// together with the sign-in check instead of after it). Only reads every CRM user may make.
// `readers`: how many screens will pick this read up (the tile counts feed both the Leads page and the
// badges in the top bar).
export const prefetch = (url, params, readers = 1) => {
    const k = keyOf(url, params);
    if (shared.has(k)) return;
    const entry = { p: api.get(url, { params }), settled: false, left: readers, at: Date.now() };
    entry.p.catch(() => {});
    shared.set(k, entry);
    const done = () => { entry.settled = true; entry.at = Date.now(); };
    entry.p.then(done, done);
};

// Who is signed in: loaded once before the screens render (main.jsx).
let me = null;
export const loadMe = () => api.get('/auth/me').then((r) => { me = r.data; return me; });
export const currentUser = () => me;
export const isAdmin = (u) => (u?.role || '') === 'admin';
export const isManager = (u) => ['admin', 'rm'].includes(u?.role || '');

// Full handler name of a signed-in user ("yugal.rathi@…" -> "Yugal Rathi"), same rule as the backend.
export const displayName = (u) => {
    if (!u) return '';
    if (u.handler_name) return u.handler_name;
    const local = (u.email_id || '').split('@')[0];
    const parts = local.split(/[._]+/).filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => /^[a-z]+$/i.test(p))) return parts.map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');
    return u.name || local;
};

// ---- auth (sign-in itself is the dashboard's) ----
export const getMe = () => api.get('/auth/me');

// ---- team members (lead-sharing picker); who is on the team is set on the dashboard's Access requests ----
export const getTeamUsers = () => api.get('/auth/users');

// ---- prospective leads ----
export const getProspectiveClients = (params) => sharedGet('/prospects', params);
export const getProspectiveSummary = () => sharedGet('/prospects/summary');
export const getProspectiveInsights = (params) => sharedGet('/prospects/insights', params);
export const getProspectiveOptions = () => api.get('/prospects/options');
export const getProspectiveStates = () => sharedGet('/prospects/states');
export const getProspectiveCities = () => sharedGet('/prospects/cities');
export const getProspectiveHandlers = () => sharedGet('/prospects/handlers');
export const getProspectiveReferences = () => sharedGet('/prospects/references');
export const uploadProspectiveClients = (formData) => api.post('/prospects/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
});
export const createProspectiveClient = (data) => api.post('/prospects', data);
export const updateProspectiveClient = (id, data) => api.patch(`/prospects/${id}`, data);
export const getProspectiveReminders = () => api.get('/prospects/reminders');
export const deleteProspectiveClient = (id) => api.delete(`/prospects/${id}`);
export const deleteProspectiveClientsBulk = (ids) => api.post('/prospects/delete-bulk', { ids });
// Final action on a lead: 'confirm' (closed, on the Confirmed page) or 'not_interested' (greyed out).
export const closeProspectiveClient = (id, decision, note, extra) => api.post(`/prospects/${id}/close`, { decision, note: note || null, ...(extra || {}) });
// Who the Transfer to AIF e-mail goes to (saved list; admins can change it).
export const getAifEmails = () => api.get('/settings/aif-emails');
export const saveAifEmails = (emails) => api.put('/settings/aif-emails', { emails });
// Reopen a Not Interested lead (the client came back): adds a 'Revived' journey entry.
// Tick off a follow-up set when the lead was confirmed / marked not interested (the lead stays closed).
export const markFollowUpDone = (id, entryId, note) => api.post(`/prospects/${id}/journey/${entryId}/done`, { note: note || null });
export const reviveProspectiveClient = (id, note) => closeProspectiveClient(id, 'revive', note);

// ---- lead sharing (owner -> teammate, view only) ----
export const getProspectiveAccess = () => api.get('/prospects/access');
export const grantProspectiveAccess = (granteeEmail) => api.post('/prospects/access', { grantee_email: granteeEmail });
export const revokeProspectiveAccess = (granteeEmail) => api.delete(`/prospects/access/${encodeURIComponent(granteeEmail)}`);

// ---- the AIF link (leads passed between this CRM and the AIF team's CRM) ----
export const getPartnerConfig = () => api.get('/partner/config');
export const getPartnerReceived = (params) => api.get('/partner/received', { params });
export const getPartnerTransferred = (params) => api.get('/partner/transferred', { params });
export const assignPartnerLead = (rowId, email) => api.post(`/partner/received/${rowId}/assign`, { email });
export const retryPartnerTransfer = (rowId) => api.post(`/partner/transferred/${rowId}/retry`);

// ---- website leads (Zoho Forms submissions) ----
export const getWebsiteLeadsSummary = () => api.get('/website-leads/summary');
export const getWebsiteLeadsCounts = (formId) => api.get('/website-leads/counts', { params: { form_id: formId || undefined } });
export const getWebsiteLeads = (params) => api.get('/website-leads', { params });
export const getWebsiteLeadForms = () => api.get('/website-leads/forms');
export const getWebsiteLead = (id) => api.get(`/website-leads/${id}`);
export const getWebsiteLeadsAnalytics = (days) => api.get('/website-leads/analytics', { params: { days } });
export const assignWebsiteLead = (id, body) => api.post(`/website-leads/${id}/assign`, body);
export const ignoreWebsiteLead = (id) => api.post(`/website-leads/${id}/ignore`);
export const restoreWebsiteLead = (id) => api.post(`/website-leads/${id}/restore`);
// Past entries of one form from its Zoho Forms export (admin).
export const importWebsiteLeads = (file, form, formName) => {
    const fd = new FormData(); fd.append('file', file); fd.append('form', form); fd.append('form_name', formName);
    return api.post('/website-leads/import', fd, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300000 });
};

// ---- follow-up reminder numbers (WhatsApp via the Evolution API) ----
export const getReminderNumbers = () => api.get('/reminders/numbers');
export const addReminderNumber = (phone, label) => api.post('/reminders/numbers', { phone, label: label || null });
export const removeReminderNumber = (id) => api.delete(`/reminders/numbers/${id}`);
export const testReminderNumber = (id) => api.post(`/reminders/numbers/${id}/test`);

// ---- journey ----
export const getProspectiveJourney = (clientId) => api.get(`/prospects/${clientId}/journey`);
export const addProspectiveJourneyEntry = (clientId, data) => api.post(`/prospects/${clientId}/journey`, data);
export const getProspectiveJourneySlots = (date) => api.get('/prospects/journey/slots', { params: { date } });
export const deleteProspectiveJourneyEntry = (entryId) => api.delete(`/prospects/journey/${entryId}`);

// ---- physical meetings ----
export const getMeetings = (params) => api.get('/meetings', { params });
export const getMeetingLocations = () => api.get('/meetings/locations');

// ---- analytics ----
export const getAnalyticsSummary = (months = 12) => api.get('/analytics/summary', { params: { months } });

// ---- did confirmed leads really subscribe? (checked against the subscriber file uploaded in Communication) ----
export const getSubscriberCheckSummary = () => api.get('/subscriber-check/summary');
export const runSubscriberCheck = () => api.post('/subscriber-check/run');
// Business from confirmed leads (Plan Amount from the Business analysis file): Jay only; 404 for anyone else.
export const getLeadBusiness = () => api.get('/lead-business');

// ---- WhatsApp lead intake (RMs text leads in from their phone) ----
export const getIntakeStatus = () => api.get('/intake/status');

// ---- Excel exports: the server builds the formatted file, the browser just saves it ----
const errorDetail = async (e) => {
    const data = e?.response?.data;
    if (data instanceof Blob) { try { return JSON.parse(await data.text())?.detail; } catch { return null; } }
    return data?.detail;
};
const download = async (path, params, fallbackName) => {
    let res;
    try { res = await api.get(path, { params, responseType: 'blob' }); }
    catch (e) { throw new Error((await errorDetail(e)) || 'The export could not be created.'); }
    const m = /filename="?([^";]+)"?/.exec(res.headers?.['content-disposition'] || '');
    const name = m ? m[1] : fallbackName;
    const url = URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return name;
};
export const exportProspects = (params) => download('/prospects/export', params, 'Niveshaay-CRM-Leads.xlsx');
export const exportMeetings = (params) => download('/meetings/export', params, 'Niveshaay-CRM-Meetings.xlsx');
export const exportAnalytics = (months) => download('/analytics/export', { months }, 'Niveshaay-CRM-Analytics.xlsx');
export const exportWebsiteLeads = (params) => download('/website-leads/export', params, 'Niveshaay-CRM-Website-Leads.xlsx');
export const exportLead = (clientId) => download(`/prospects/${clientId}/export`, undefined, 'Niveshaay-CRM-Lead.xlsx');
// The morning plan (today's follow-ups, overdue ones, investments due this week) as the PDF the 9 AM WhatsApp carries.
export const downloadDailyPlan = () => download('/reminders/daily-plan.pdf', undefined, 'Niveshaay-plan.pdf');
export const sendDailyPlanTest = () => api.post('/reminders/daily-plan/test');

export default api;

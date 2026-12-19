import React, { useEffect, useState } from 'react';
import { FileUp, Loader2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { SingleSelect } from './ui/single-select';
import { getWebsiteLeadForms, importWebsiteLeads } from '../services/api';

const OTHER = '__other__';
const slugOf = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/**
 * Admin: bring in a form's past entries from its Zoho Forms export (Excel / CSV), one form per file.
 * Each entry goes the same way as a live one: dated when it was submitted, assigned on arrival (or added
 * to the matching lead); entries already here are skipped.
 */
export default function WebsiteImport({ open, onClose, onDone }) {
    const [forms, setForms] = useState([]);
    const [pick, setPick] = useState('');
    const [otherName, setOtherName] = useState('');
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [result, setResult] = useState(null);

    useEffect(() => {
        if (open) getWebsiteLeadForms().then((r) => setForms(r.data?.forms || [])).catch(() => {});
    }, [open]);

    const known = forms.find((f) => f.form_id === pick);
    const formId = pick === OTHER ? slugOf(otherName) : pick;
    const formName = pick === OTHER ? otherName.trim() : (known?.form_name || '');
    const ready = !busy && file && formId && formName;

    const reset = () => { setPick(''); setOtherName(''); setFile(null); setErr(''); setResult(null); };
    const close = () => { if (busy) return; reset(); onClose(); };

    const run = async () => {
        if (!ready) return;
        setBusy(true); setErr(''); setResult(null);
        try {
            const r = await importWebsiteLeads(file, formId, formName);
            setResult(r.data); onDone && onDone();
        } catch (e) { setErr(e?.response?.data?.detail || e.message || 'The import failed.'); }
        finally { setBusy(false); }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !o && close()}>
            <DialogContent className="max-w-lg">
                <DialogHeader><DialogTitle>Import past entries</DialogTitle></DialogHeader>
                <div className="space-y-3 text-sm">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        In Zoho Forms open the form, go to <b>All Entries</b>, select all and <b>Export</b> as Excel (or CSV). One form per file.
                        Each entry is dated when it was submitted and handled like a new one: it becomes your lead, or is added to the lead we
                        already have for that person. Entries already here are skipped, so importing the same file twice is safe.
                    </p>
                    <div>
                        <label className="mb-1 block text-xs text-slate-500">Which form is this export from? <span className="text-red-500">*</span></label>
                        <SingleSelect value={pick} onValueChange={(v) => { setPick(v === 'all' ? '' : v); setResult(null); }} placeholder="Pick the form"
                            className="h-9 w-full" popoverClassName="w-[300px]"
                            options={[...forms.map((f) => ({ value: f.form_id, label: f.form_name })), { value: OTHER, label: 'Another form…' }]} />
                        {pick === OTHER && (
                            <div className="mt-2">
                                <Input value={otherName} maxLength={200} onChange={(e) => setOtherName(e.target.value)} placeholder="The form's name, e.g. Download Report" className="h-9" />
                                {formId && <p className="mt-1 text-[11px] text-slate-400">Filed as <code>{formId}</code>. Use the same id in this form's webhook URL (form={formId}).</p>}
                            </div>
                        )}
                    </div>
                    <div>
                        <label className="mb-1 block text-xs text-slate-500">Export file (.xlsx, .xls or .csv, up to 5 MB) <span className="text-red-500">*</span></label>
                        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { setFile(e.target.files?.[0] || null); setResult(null); }}
                            className="block w-full text-xs file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-medium dark:file:border-slate-700 dark:file:bg-slate-900" />
                    </div>
                    {err && <p className="rounded-md bg-red-50 p-2 text-xs font-medium text-red-600 dark:bg-red-900/20">{err}</p>}
                    {result && (
                        <div className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-slate-700 dark:border-emerald-900/40 dark:bg-emerald-900/10 dark:text-slate-200">
                            <p className="font-semibold text-emerald-700 dark:text-emerald-300">Done: {result.rows} entr{result.rows === 1 ? 'y' : 'ies'} in the file.</p>
                            <p>{result.added} imported — {result.assigned} became new leads, {result.merged} added to an existing lead{result.left_new ? `, ${result.left_new} left under New` : ''}.</p>
                            <p>{result.duplicates} were already here (skipped).</p>
                            {result.skipped?.length > 0 && (
                                <p className="text-amber-700 dark:text-amber-400">Not imported: {result.skipped.map((s) => `row ${s.row} (${s.reason})`).join(', ')}</p>
                            )}
                        </div>
                    )}
                    <div className="flex justify-end gap-2 pt-1">
                        <Button variant="outline" size="sm" onClick={close} disabled={busy}>{result ? 'Close' : 'Cancel'}</Button>
                        <Button size="sm" onClick={run} disabled={!ready} className="bg-indigo-600 text-white hover:bg-indigo-500">
                            {busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Importing…</> : <><FileUp className="mr-1 h-4 w-4" />Import</>}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

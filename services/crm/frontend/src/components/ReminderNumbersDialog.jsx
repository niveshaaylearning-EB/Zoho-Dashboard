import React, { useEffect, useState } from 'react';
import { BellPlus, Send, X } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { addReminderNumber, getReminderNumbers, removeReminderNumber, testReminderNumber } from '../services/api';

// The signed-in user's WhatsApp numbers for follow-up reminders (sent through the Evolution API).
export default function ReminderNumbersDialog({ open, onOpenChange }) {
    const [info, setInfo] = useState({ numbers: [], whatsapp_configured: true, enabled: true, lead_minutes: 30 });
    const [phone, setPhone] = useState('');
    const [label, setLabel] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const load = async () => {
        try { setInfo((await getReminderNumbers()).data); } catch (e) { setError(e?.response?.data?.detail || 'Could not load your numbers.'); }
    };

    useEffect(() => { if (open) { setError(''); setNotice(''); setPhone(''); setLabel(''); load(); } }, [open]);

    const run = async (fn) => {
        setBusy(true); setError(''); setNotice('');
        try { const res = await fn(); setNotice(res?.data?.message || ''); await load(); }
        catch (e) { setError(e?.response?.data?.detail || 'Something went wrong.'); }
        finally { setBusy(false); }
    };

    const add = () => run(async () => { const r = await addReminderNumber(phone, label); setPhone(''); setLabel(''); return r; });

    return (
        <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
            <DialogContent className="max-w-md" aria-describedby={undefined}>
                <DialogHeader><DialogTitle className="flex items-center gap-2"><BellPlus className="h-4 w-4 text-indigo-500" />Follow-up Reminders</DialogTitle></DialogHeader>
                <p className="text-xs text-muted-foreground -mt-1">
                    These WhatsApp numbers get a reminder {info.lead_minutes} minutes before each follow-up on your leads
                    (leads you own or that are handled by you). Add as many numbers as you like.
                </p>
                {!info.whatsapp_configured && (
                    <p className="text-xs rounded-md bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300 px-2 py-1.5">
                        WhatsApp sending is not configured on the server yet (Evolution API settings), so no reminders go out.
                    </p>
                )}
                {!info.enabled && (
                    <p className="text-xs rounded-md bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300 px-2 py-1.5">
                        Reminders are switched off on the server.
                    </p>
                )}
                {error && <p className="text-sm text-red-600">{error}</p>}
                {notice && <p className="text-sm text-emerald-600">{notice}</p>}
                <div className="flex items-end gap-2">
                    <div className="flex-1 space-y-1">
                        <label className="text-xs text-muted-foreground block">WhatsApp number</label>
                        <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98xxxxxxxx" className="h-9" inputMode="tel" />
                    </div>
                    <div className="w-28 space-y-1">
                        <label className="text-xs text-muted-foreground block">Label <span className="opacity-70">(optional)</span></label>
                        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Personal" className="h-9" />
                    </div>
                    <Button size="sm" disabled={busy || !phone.trim()} onClick={add} className="bg-indigo-600 hover:bg-indigo-500 text-white h-9">Add</Button>
                </div>
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {info.numbers.length === 0 ? <p className="text-sm text-muted-foreground p-1">No numbers yet. Add one to start getting reminders.</p> : info.numbers.map((n) => (
                        <div key={n.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2">
                            <div className="min-w-0">
                                <div className="text-sm font-medium">+{n.phone}</div>
                                {n.label && <div className="text-xs text-muted-foreground truncate">{n.label}</div>}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                                <button onClick={() => run(() => testReminderNumber(n.id))} disabled={busy}
                                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/30" title="Send a test message">
                                    <Send className="h-3.5 w-3.5" />Test
                                </button>
                                <button onClick={() => run(() => removeReminderNumber(n.id))} disabled={busy} className="p-1 text-slate-400 hover:text-red-500" title="Remove number">
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}

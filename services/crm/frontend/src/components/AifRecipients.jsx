import React, { useEffect, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { getAifEmails } from '../services/api';

const EMAIL_RE = /^[^@\s,;<>"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * Inside the "Transfer to AIF" box: an optional reason for the AIF team, and who gets the e-mail with the
 * lead's details. The saved addresses are listed ticked; untick any, or add another (company addresses only)
 * for this transfer. An admin can also save the picked addresses as the list for future transfers.
 * Reports { reason, emails, save, ready } through onChange.
 */
const REASON_MAX = 1000;

export default function AifRecipients({ onChange }) {
    const [info, setInfo] = useState(null);      // { emails, domain, max, can_save }
    const [loadErr, setLoadErr] = useState('');
    const [options, setOptions] = useState([]);  // every address shown (saved first, then added)
    const [picked, setPicked] = useState([]);
    const [typed, setTyped] = useState('');
    const [typedErr, setTypedErr] = useState('');
    const [save, setSave] = useState(false);
    const [reason, setReason] = useState('');

    useEffect(() => {
        let alive = true;
        getAifEmails()
            .then((r) => { if (!alive) return; setInfo(r.data); setOptions(r.data.emails || []); setPicked(r.data.emails || []); })
            .catch((e) => { if (alive) setLoadErr(e?.response?.data?.detail || 'Could not load the saved addresses.'); });
        return () => { alive = false; };
    }, []);

    const saved = useMemo(() => info?.emails || [], [info]);
    const differs = picked.length !== saved.length || picked.some((e) => !saved.includes(e));

    useEffect(() => {
        onChange && onChange({ reason: reason.trim(), emails: picked, save: !!(save && differs && info?.can_save), ready: !!info && picked.length > 0 });
    }, [reason, picked, save, differs, info]); // eslint-disable-line react-hooks/exhaustive-deps

    const toggle = (e) => setPicked((p) => (p.includes(e) ? p.filter((x) => x !== e) : [...p, e]));

    const add = () => {
        const e = typed.trim().toLowerCase();
        if (!e) return;
        if (!EMAIL_RE.test(e)) return setTypedErr('That is not a valid e-mail address.');
        if (info?.domain && !e.endsWith(`@${info.domain}`)) return setTypedErr(`Only @${info.domain} addresses can be used.`);
        if (!options.includes(e) && options.length >= (info?.max || 10)) return setTypedErr(`At most ${info?.max || 10} addresses.`);
        setOptions((o) => (o.includes(e) ? o : [...o, e]));
        setPicked((p) => (p.includes(e) ? p : [...p, e]));
        setTyped(''); setTypedErr('');
    };
    const removeAdded = (e) => { setOptions((o) => o.filter((x) => x !== e)); setPicked((p) => p.filter((x) => x !== e)); };

    if (loadErr) return <p className="mt-3 text-xs font-semibold text-red-600">{loadErr}</p>;
    if (!info) return <p className="mt-3 text-xs text-slate-400">Loading the AIF team's addresses…</p>;

    return (
        <div className="mt-3 space-y-2 rounded-xl border border-slate-200 p-3 text-left dark:border-slate-800">
            <label htmlFor="aif-reason" className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Reason for the AIF team <span className="font-medium normal-case tracking-normal text-slate-400">(optional)</span>
            </label>
            <textarea id="aif-reason" rows={3} value={reason} maxLength={REASON_MAX} onChange={(ev) => setReason(ev.target.value)}
                placeholder="e.g. Wants to invest ₹1 crore+, AIF suits better"
                className="w-full resize-y rounded-md border border-slate-300 bg-transparent px-2.5 py-1.5 text-[13px] text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 dark:border-slate-700 dark:text-slate-200" />
            {reason.length > REASON_MAX - 100 && <p className="text-[11px] text-slate-400">{REASON_MAX - reason.length} characters left</p>}
            <p className="pt-1 text-xs font-bold uppercase tracking-wider text-slate-500">E-mail the lead's details to</p>
            <div className="space-y-1.5">
                {options.map((e) => (
                    <div key={e} className="flex items-center gap-2 text-[13px] text-slate-700 dark:text-slate-200">
                        <label className="flex flex-1 cursor-pointer items-center gap-2">
                            <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={picked.includes(e)} onChange={() => toggle(e)} />
                            <span className="break-all">{e}</span>
                            {!saved.includes(e) && <span className="rounded bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800">added</span>}
                        </label>
                        {!saved.includes(e) && (
                            <button type="button" onClick={() => removeAdded(e)} className="text-slate-400 hover:text-red-600" title="Remove" aria-label={`Remove ${e}`}>
                                <X className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                ))}
                {!options.length && <p className="text-xs text-slate-400">No saved addresses yet: add one below.</p>}
            </div>
            <div className="flex gap-2">
                <Input value={typed} onChange={(ev) => { setTyped(ev.target.value); setTypedErr(''); }} maxLength={200}
                    onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } }}
                    placeholder={`Add another address${info.domain ? ` (@${info.domain})` : ''}`} className="h-8 text-[13px]" />
                <Button type="button" size="sm" variant="outline" onClick={add} disabled={!typed.trim()} className="h-8"><Plus className="mr-1 h-3.5 w-3.5" />Add</Button>
            </div>
            {typedErr && <p className="text-xs font-semibold text-red-600">{typedErr}</p>}
            {!picked.length && <p className="text-xs font-semibold text-red-600">Tick or add at least one address.</p>}
            <p className="text-[11px] text-slate-400">You are copied, and replies come to you.</p>
            {info.can_save && differs && picked.length > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-slate-700 dark:text-slate-200">
                    <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={save} onChange={(ev) => setSave(ev.target.checked)} />
                    Save these addresses as the list for future transfers
                </label>
            )}
        </div>
    );
}

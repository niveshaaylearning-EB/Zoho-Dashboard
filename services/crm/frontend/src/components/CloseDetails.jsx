import React, { useEffect, useState } from 'react';
import { Input } from './ui/input';

const NOTE_MAX = 2000;
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/**
 * Inside the "Confirm" / "Not interested" box: an optional description (kept on the lead's journey) and an
 * optional date to follow up again. A follow-up date shows as the lead's next follow-up, in Due today /
 * Overdue and in the daily plan, until it is marked done in the lead's window; nothing is sent to the prospect.
 * Reports { note, followUp, ready } through onChange.
 */
export default function CloseDetails({ decision, onChange }) {
    const [note, setNote] = useState('');
    const [followUp, setFollowUp] = useState('');
    const dateOk = !followUp || followUp >= todayStr();

    useEffect(() => {
        onChange && onChange({ note: note.trim(), followUp: followUp || null, ready: dateOk });
    }, [note, followUp, dateOk]); // eslint-disable-line react-hooks/exhaustive-deps

    const placeholder = decision === 'confirm'
        ? 'e.g. Onboarding on Monday, wants Green Energy and IPO Basket'
        : 'e.g. Already invested elsewhere; open to talk again after March';

    return (
        <div className="mt-3 space-y-2 rounded-xl border border-slate-200 p-3 text-left dark:border-slate-800">
            <label htmlFor="close-note" className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Description <span className="font-medium normal-case tracking-normal text-slate-400">(optional)</span>
            </label>
            <textarea id="close-note" rows={3} value={note} maxLength={NOTE_MAX} onChange={(ev) => setNote(ev.target.value)} placeholder={placeholder}
                className="w-full resize-y rounded-md border border-slate-300 bg-transparent px-2.5 py-1.5 text-[13px] text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 dark:border-slate-700 dark:text-slate-200" />
            {note.length > NOTE_MAX - 100 && <p className="text-[11px] text-slate-400">{NOTE_MAX - note.length} characters left</p>}
            <label htmlFor="close-followup" className="block pt-1 text-xs font-bold uppercase tracking-wider text-slate-500">
                Next follow-up <span className="font-medium normal-case tracking-normal text-slate-400">(optional)</span>
            </label>
            <div className="flex items-center gap-2">
                <Input id="close-followup" type="date" min={todayStr()} value={followUp} onChange={(ev) => setFollowUp(ev.target.value)} className="h-8 w-44 text-[13px]" />
                {followUp && <button type="button" onClick={() => setFollowUp('')} className="text-xs text-slate-400 hover:text-slate-700 hover:underline">Clear</button>}
            </div>
            {!dateOk && <p className="text-xs font-semibold text-red-600">Pick today or a later date.</p>}
            <p className="text-[11px] text-slate-400">
                {followUp ? 'You will see it in Due today / Overdue and in your daily plan until you mark it done in the lead\'s window. Nothing is sent to the prospect.'
                    : 'Leave empty if no follow-up is needed.'}
            </p>
        </div>
    );
}

import React, { useEffect, useState } from 'react';
import { Check, Copy, MessageCircle, Sparkles, Users } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { getIntakeStatus } from '../services/api';
import { cn } from '../lib/utils';

// How a team member adds a lead from their own phone: WhatsApp the CRM's number, in plain words or
// with the template. Admins also see which colleagues' numbers are on file.
const PICKS = ['Name', '10-digit mobile', 'Category 2 / 3 / Both', 'Small HNI · Ultra HNI · Family Office · Affluent',
    'Hot / Warm / Cold', 'City', 'Background (runs a… / works at…)', 'E-mail', 'The rest becomes the notes'];

const CopyBtn = (props) => (
    <Button size="sm" variant="outline" onClick={props.onClick} className="absolute right-2 top-2 h-7 text-xs">
        {props.done ? <><Check className="mr-1 h-3 w-3" />Copied</> : <><Copy className="mr-1 h-3 w-3" />Copy</>}
    </Button>
);

export default function WhatsAppIntakeDialog({ open, onOpenChange }) {
    const [info, setInfo] = useState(null);
    const [err, setErr] = useState('');
    const [copied, setCopied] = useState('');
    const [style, setStyle] = useState('natural');

    useEffect(() => {
        if (!open) return;
        setErr(''); setCopied('');
        getIntakeStatus().then((r) => setInfo(r.data)).catch((e) => setErr(e?.response?.data?.detail || 'Could not load the WhatsApp lead settings.'));
    }, [open]);

    const copy = (key, text) => {
        navigator.clipboard?.writeText(text || '');
        setCopied(key); setTimeout(() => setCopied(''), 1500);
    };
    const number = info?.intake_number ? String(info.intake_number).replace(/\D/g, '') : '';
    const waLink = number ? `https://wa.me/${number}` : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg" aria-describedby={undefined}>
                <DialogHeader><DialogTitle className="flex items-center gap-2"><MessageCircle className="h-4 w-4 text-emerald-500" />Add a lead from WhatsApp</DialogTitle></DialogHeader>
                <p className="-mt-1 text-sm text-muted-foreground">
                    No laptop needed. From your own phone, WhatsApp the CRM's number the way you would tell a colleague about the lead.
                    It is created under your name, with your notes on its journey, and you get a confirmation back on WhatsApp.
                </p>
                {err && <p className="text-sm text-red-600">{err}</p>}
                {info && (
                    <div className="space-y-3">
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
                            <div className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">Send to</div>
                            {number ? (
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold">+{number}</span>
                                    {waLink && <a href={waLink} target="_blank" rel="noreferrer" className="text-xs font-medium text-emerald-600 hover:underline">Open in WhatsApp</a>}
                                </div>
                            ) : <span className="text-amber-700">The CRM's WhatsApp number is not set yet (EVOLUTION_INTAKE_NUMBER). Ask IT.</span>}
                        </div>

                        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                            {[['natural', 'Just write it'], ['template', 'Use the template']].map((v) => (
                                <button key={v[0]} onClick={() => setStyle(v[0])}
                                    className={cn('rounded-md px-3 py-1.5 font-medium transition-colors', style === v[0] ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-800 dark:text-indigo-300' : 'text-slate-500 hover:text-slate-700')}>
                                    {v[1]}
                                </button>
                            ))}
                        </div>

                        {style === 'natural' ? (
                            <div className="space-y-2">
                                <div className="relative">
                                    <div className="rounded-2xl rounded-tl-sm border border-emerald-200 bg-emerald-50 p-3 pr-20 text-sm leading-relaxed text-slate-800 dark:border-emerald-900/40 dark:bg-emerald-900/15 dark:text-slate-100">
                                        {info.free_example}
                                    </div>
                                    <CopyBtn done={copied === 'free'} onClick={() => copy('free', info.free_example)} />
                                </div>
                                <div className="flex flex-wrap gap-1">
                                    {PICKS.map((p) => <span key={p} className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">{p}</span>)}
                                </div>
                                <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-indigo-400" />
                                    Any order, any wording. If the name is missing the CRM asks you for it; if the number already belongs to a lead, your message is added to that lead as a note.
                                </p>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                <div className="relative">
                                    <pre className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-3 pr-20 font-mono text-xs leading-relaxed dark:border-slate-800 dark:bg-slate-950">{info.template}</pre>
                                    <CopyBtn done={copied === 'tpl'} onClick={() => copy('tpl', info.template)} />
                                </div>
                                <p className="text-xs text-muted-foreground">Only Name and Phone are needed; the other lines are optional and can be in any order, or all on one line separated by commas.</p>
                            </div>
                        )}

                        <div className="rounded-md bg-slate-50 p-2.5 text-xs dark:bg-slate-900">
                            {info.my_phone_known
                                ? <>Messages from <span className="font-medium">+{info.my_phone}</span> (your number on file) are added under your name.</>
                                : <span className="text-amber-700">Your mobile number is not on file, so your messages would be ignored. Add your WhatsApp number under <b>Reminders</b> or ask an admin to update your profile.</span>}
                        </div>

                        {Array.isArray(info.senders) && (
                            <div className="rounded-lg border border-slate-200 dark:border-slate-800">
                                <div className="flex items-center gap-1.5 border-b border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:text-slate-300">
                                    <Users className="h-3.5 w-3.5" />Who can send leads
                                    <span className="ml-auto font-normal text-muted-foreground">{info.senders.filter((s) => s.phone).length} of {info.senders.length} numbers on file</span>
                                </div>
                                <ul className="thin-scroll max-h-40 divide-y divide-slate-100 overflow-y-auto text-xs dark:divide-slate-800">
                                    {info.senders.map((s) => (
                                        <li key={s.email} className="flex items-center justify-between gap-2 px-3 py-1.5">
                                            <span className="truncate"><span className="font-medium">{s.name}</span> <span className="text-muted-foreground">· {s.role === 'rm' ? 'RM' : s.role}</span></span>
                                            {s.phone ? <span className="shrink-0 tabular-nums text-slate-600 dark:text-slate-300">+{s.phone}</span>
                                                : <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">no number on file</span>}
                                        </li>
                                    ))}
                                </ul>
                                <p className="px-3 py-2 text-[11px] text-muted-foreground">Numbers come from each person's confirmed WhatsApp number on the dashboard (Profile) or the number they saved under Reminders.</p>
                            </div>
                        )}

                        {info.configured ? (
                            <p className="text-[11px] text-muted-foreground">
                                {info.poll_seconds > 0
                                    ? `The CRM checks the number every ${info.poll_seconds} seconds, so expect the confirmation within about half a minute.`
                                    : 'Messages reach the CRM instantly; expect the confirmation within a few seconds.'}
                            </p>
                        ) : (
                            <p className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                                WhatsApp intake is not switched on on the server yet{!info.whatsapp_configured ? ' (Evolution API not configured)' : ' (no webhook secret and polling off)'}.
                            </p>
                        )}
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

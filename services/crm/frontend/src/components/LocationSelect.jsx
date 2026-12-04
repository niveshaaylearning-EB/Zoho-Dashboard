import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, MapPin, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { cn } from '../lib/utils';

// Searchable single-value picker for long lists (Indian states / cities). A value that is not in the
// list can still be used by typing it and choosing "Use …", so an unusual town never blocks the RM.
export default function LocationSelect({ value, onChange, options, placeholder = 'Select', className, allowCustom = true, disabled }) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const list = useMemo(() => {
        const s = q.trim().toLowerCase();
        const base = s ? options.filter((o) => o.toLowerCase().includes(s)) : options;
        return base.slice(0, 80);
    }, [options, q]);
    const typed = q.trim();
    const canUseTyped = allowCustom && typed && !options.some((o) => o.toLowerCase() === typed.toLowerCase());

    const pick = (v) => { onChange(v); setOpen(false); setQ(''); };

    return (
        <Popover open={open && !disabled} onOpenChange={(o) => { setOpen(o); if (!o) setQ(''); }}>
            <PopoverTrigger asChild>
                <button type="button" disabled={disabled}
                    className={cn('flex h-10 w-full items-center justify-between rounded-md border border-input bg-background px-3 text-sm',
                        'hover:bg-accent/40 disabled:opacity-50', !value && 'text-muted-foreground', className)}>
                    <span className="flex items-center gap-1.5 truncate"><MapPin className="h-3.5 w-3.5 shrink-0 opacity-50" />{value || placeholder}</span>
                    <span className="flex items-center gap-1">
                        {value && !disabled && (
                            <X className="h-3.5 w-3.5 opacity-50 hover:opacity-100" onClick={(e) => { e.stopPropagation(); onChange(''); }} />
                        )}
                        <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                    </span>
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-[260px] p-0" align="start">
                <div className="border-b p-2">
                    <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type to search…"
                        onKeyDown={(e) => { if (e.key === 'Enter' && (list[0] || canUseTyped)) pick(canUseTyped && !list.length ? typed : list[0]); }}
                        className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm outline-none focus:border-indigo-500" />
                </div>
                <div className="max-h-64 overflow-y-auto p-1">
                    {canUseTyped && (
                        <div onClick={() => pick(typed)} className="cursor-pointer rounded-sm px-2 py-1.5 text-sm text-indigo-600 hover:bg-accent">Use “{typed}”</div>
                    )}
                    {list.length === 0 && !canUseTyped && <div className="px-2 py-2 text-sm text-muted-foreground">No match</div>}
                    {list.map((o) => (
                        <div key={o} onClick={() => pick(o)}
                            className={cn('flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent', o === value && 'bg-accent/60')}>
                            <span className="w-3.5">{o === value && <Check className="h-3.5 w-3.5" />}</span><span className="truncate">{o}</span>
                        </div>
                    ))}
                    {options.length > 80 && list.length >= 80 && <div className="px-2 py-1 text-[11px] text-muted-foreground">Type to narrow the list…</div>}
                </div>
            </PopoverContent>
        </Popover>
    );
}

import React from 'react';
import { Check } from 'lucide-react';
import { BASKET_OPTIONS, joinBaskets, splitBaskets } from '../lib/prospectiveOptions';
import { cn } from '../lib/utils';

// Niveshaay equity baskets a lead is interested in: tick as many as apply. The value is the stored
// text ("Green Energy, IPO Basket"); onChange gets the same form back.
export default function BasketPicker({ value, onChange, small = false }) {
    const picked = splitBaskets(value);
    const toggle = (b) => onChange(joinBaskets(picked.includes(b) ? picked.filter((x) => x !== b) : [...picked, b]));
    return (
        <div className="flex flex-wrap gap-1.5">
            {BASKET_OPTIONS.map((b) => {
                const on = picked.includes(b);
                return (
                    <button key={b} type="button" onClick={() => toggle(b)} aria-pressed={on}
                        className={cn('inline-flex items-center gap-1 rounded-md border font-medium transition-colors', small ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs',
                            on ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300')}>
                        {on && <Check className="h-3 w-3" />}{b}
                    </button>
                );
            })}
        </div>
    );
}

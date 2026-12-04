import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '../../lib/utils';

// Small bottom-right toasts, so the pages stay free of inline notice bars.
//   const toast = useToast(); toast.success('Lead added'); toast.error('Failed'); toast.info('…')
const ToastContext = createContext(null);

const STYLES = {
    success: { icon: CheckCircle2, cls: 'border-emerald-200 bg-white text-emerald-800 dark:border-emerald-900/50 dark:bg-slate-900 dark:text-emerald-300', bar: 'bg-emerald-500' },
    error: { icon: AlertCircle, cls: 'border-red-200 bg-white text-red-700 dark:border-red-900/50 dark:bg-slate-900 dark:text-red-300', bar: 'bg-red-500' },
    info: { icon: Info, cls: 'border-indigo-200 bg-white text-slate-700 dark:border-indigo-900/50 dark:bg-slate-900 dark:text-slate-200', bar: 'bg-indigo-500' },
};

export function ToastProvider({ children }) {
    const [items, setItems] = useState([]);
    const idRef = useRef(0);

    const remove = useCallback((id) => setItems((p) => p.filter((t) => t.id !== id)), []);
    const push = useCallback((kind, message, ttl = 5000) => {
        const id = ++idRef.current;
        setItems((p) => [...p.slice(-3), { id, kind, message }]);
        if (ttl) setTimeout(() => remove(id), ttl);
        return id;
    }, [remove]);

    const api = useMemo(() => ({
        success: (m, ttl) => push('success', m, ttl),
        error: (m, ttl) => push('error', m, ttl ?? 7000),
        info: (m, ttl) => push('info', m, ttl),
    }), [push]);

    return (
        <ToastContext.Provider value={api}>
            {children}
            <div className="pointer-events-none fixed bottom-4 right-4 z-[200] flex w-[min(92vw,380px)] flex-col gap-2">
                {items.map((t) => {
                    const S = STYLES[t.kind] || STYLES.info;
                    const Icon = S.icon;
                    return (
                        <div key={t.id} className={cn('pointer-events-auto relative flex items-start gap-2.5 overflow-hidden rounded-xl border px-3.5 py-3 text-sm shadow-soft animate-in fade-in slide-in-from-bottom-2', S.cls)}>
                            <span className={cn('absolute left-0 top-0 h-full w-1', S.bar)} />
                            <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                            <div className="flex-1 leading-snug">{t.message}</div>
                            <button onClick={() => remove(t.id)} className="rounded p-0.5 opacity-60 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
                        </div>
                    );
                })}
            </div>
        </ToastContext.Provider>
    );
}

export function useToast() {
    const ctx = useContext(ToastContext);
    // Outside the provider (tests), fall back to console so nothing crashes.
    return ctx || { success: (m) => console.log(m), error: (m) => console.error(m), info: (m) => console.log(m) };
}

// Apply / persist the colour theme on <html>. The pre-paint script in index.html reads the same key.
export function useTheme() {
    const [dark, setDark] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
    useEffect(() => {
        document.documentElement.classList.toggle('dark', dark);
        try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* ignore */ }
    }, [dark]);
    return [dark, () => setDark((d) => !d)];
}

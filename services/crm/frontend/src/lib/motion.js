import { useEffect, useRef, useState } from 'react';

// Small helpers for the charts and animated numbers. Every animation is skipped for people who
// asked their system for reduced motion.
export const prefersReducedMotion = () =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// A number that counts up (or down) to its new value with an ease-out, ~0.7s.
export function useCountUp(target, ms = 700) {
    const [shown, setShown] = useState(0);
    const current = useRef(0);
    useEffect(() => {
        if (target === null || target === undefined) return undefined;
        const from = current.current;
        if (prefersReducedMotion() || from === target) { current.current = target; setShown(target); return undefined; }
        let raf;
        const t0 = performance.now();
        const step = (now) => {
            const p = Math.min(1, (now - t0) / ms);
            const v = Math.round(from + (target - from) * (1 - (1 - p) ** 3));
            current.current = v;
            setShown(v);
            if (p < 1) raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [target, ms]);
    return target === null || target === undefined ? null : shown;
}

export const CountUp = ({ value, placeholder = '–', format }) => {
    const v = useCountUp(value);
    if (v === null) return placeholder;
    return format ? format(v) : v;
};

// true while the page is in dark mode (the <html> "dark" class), following the theme switch live.
export function useDarkMode() {
    const read = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
    const [dark, setDark] = useState(read);
    useEffect(() => {
        const obs = new MutationObserver(() => setDark(read()));
        obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        return () => obs.disconnect();
    }, []);
    return dark;
}

// false on the first paint, true right after: lets a bar grow from 0 to its width with a CSS transition.
export function useMounted() {
    const [on, setOn] = useState(false);
    useEffect(() => { const r = requestAnimationFrame(() => setOn(true)); return () => cancelAnimationFrame(r); }, []);
    return on;
}

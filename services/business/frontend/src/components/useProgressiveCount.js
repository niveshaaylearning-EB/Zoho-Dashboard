import { useEffect, useState, startTransition } from 'react';

// How many rows of a long table to draw right now. Starts with the first
// `first` rows and adds `step` more whenever the browser is idle, until all
// `total` are drawn — so a table of thousands of rows ends up exactly as
// before, but no single step blocks the page (scrolling, clicks, typing).
export default function useProgressiveCount(total, first = 150, step = 400) {
  const [count, setCount] = useState(() => Math.min(total, first));
  useEffect(() => { setCount(Math.min(total, first)); }, [total, first]);
  useEffect(() => {
    if (count >= total) return undefined;
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 16));
    const cancel = window.cancelIdleCallback || clearTimeout;
    const id = idle(() => startTransition(() => setCount(c => Math.min(total, c + step))));
    return () => cancel(id);
  }, [count, total, step]);
  return Math.min(count, total);
}

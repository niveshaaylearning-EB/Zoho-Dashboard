// Asks the engine worker a question about the whole dataset (engine/worker.js
// QUERIES) and keeps the answer for the life of that dataset, so a tab that
// needs it again — or another tab — gets it instantly.
import { useEffect, useState } from 'react';
import { engine } from './client';

const answers = new Map();   // `${version}|${name}|${args}` → value
const inflight = new Map();  // same key → promise

function keyOf(name, args, version) {
  return `${version}|${name}|${JSON.stringify(args ?? null)}`;
}

export function askEngine(name, args, version) {
  const key = keyOf(name, args, version);
  if (answers.has(key)) return Promise.resolve(answers.get(key));
  if (!inflight.has(key)) {
    // Answers from an older dataset are never needed again.
    for (const k of answers.keys()) if (!k.startsWith(`${version}|`)) answers.delete(k);
    inflight.set(key, engine.query(name, args).then(v => {
      answers.set(key, v);
      inflight.delete(key);
      return v;
    }, err => { inflight.delete(key); throw err; }));
  }
  return inflight.get(key);
}

// The answer, or undefined until it has arrived.
export function useEngineQuery(name, args, version, enabled = true) {
  const key = keyOf(name, args, version);
  const [state, setState] = useState(() => ({ key, value: answers.get(key) }));
  useEffect(() => {
    if (!enabled) return undefined;
    if (answers.has(key)) { setState(s => (s.key === key && s.value === answers.get(key) ? s : { key, value: answers.get(key) })); return undefined; }
    let live = true;
    askEngine(name, args, version).then(v => { if (live) setState({ key, value: v }); }).catch(() => {});
    return () => { live = false; };
  }, [key, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state.value : answers.get(key);
}

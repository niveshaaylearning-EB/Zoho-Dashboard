export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export function fail(err: unknown): { ok: false; error: string } {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "Something went wrong.";
  return { ok: false, error: msg };
}

export const str = (v: FormDataEntryValue | null | undefined) => (typeof v === "string" ? v.trim() : "");
export const optStr = (v: FormDataEntryValue | null | undefined) => {
  const s = str(v);
  return s ? s : null;
};
export const optNum = (v: FormDataEntryValue | null | undefined) => {
  const s = str(v);
  if (!s) return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
};
export const optDate = (v: FormDataEntryValue | null | undefined) => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
};
export const lines = (v: FormDataEntryValue | null | undefined) =>
  str(v)
    .split(/\r?\n|,(?![^(]*\))/)
    .map((s) => s.trim())
    .filter(Boolean);

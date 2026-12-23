// Fast, identical stand-ins for Date#toLocaleDateString and Number#toLocaleString.
//
// Those two build a brand-new Intl formatter on EVERY call (tens of
// microseconds each), which adds up to whole seconds when a table formats tens
// of thousands of dates or amounts. These keep one formatter per locale +
// options and reuse it. The text is exactly the same: per the ECMA-402 spec
// both methods are defined as "make an Intl formatter with these arguments,
// then format".

const dateFormats = new Map();
const numberFormats = new Map();
const DATE_FIELDS = ['weekday', 'year', 'month', 'day'];

// === d.toLocaleDateString(locale, options)
export function dateText(d, locale, options) {
  if (!(d instanceof Date)) return Date.prototype.toLocaleDateString.call(d, locale, options);
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  const key = `${locale}|${options ? JSON.stringify(options) : ''}`;
  let f = dateFormats.get(key);
  if (!f) {
    const o = { ...(options || {}) };
    // toLocaleDateString's defaults: with no date field and no dateStyle,
    // show numeric year, month and day.
    if (!DATE_FIELDS.some(k => o[k] !== undefined) && o.dateStyle === undefined && o.timeStyle === undefined) {
      o.year = 'numeric'; o.month = 'numeric'; o.day = 'numeric';
    }
    f = new Intl.DateTimeFormat(locale, o);
    dateFormats.set(key, f);
  }
  return f.format(d);
}

// === n.toLocaleString(locale, options) for a number n
export function numberText(n, locale, options) {
  if (typeof n !== 'number') return Number.prototype.toLocaleString.call(n, locale, options);
  const key = `${locale}|${options ? JSON.stringify(options) : ''}`;
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, f);
  }
  return f.format(n);
}

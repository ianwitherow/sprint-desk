/**
 * Finds a date in a note ("Create PR on 1/11/27", "follow up Friday", "tomorrow at 2pm") to offer as its reminder.
 * Returns { at: Date, text } for the first one that's still to come, or null. Dates read the US way (month first).
 * Without a time it's `morning`; "end of day" and "end of week" are `later` ("HH:MM", Settings > Notifications).
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
// Full weekday names, or the short ones that aren't everyday words (no "sat", "sun").
const WEEKDAY = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues?|wed|thu(?:rs?)?|fri)\\.?';
const DAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
// A month/day without a year counts only after one of these, so "1/2 done" isn't read as January 2.
const CUE = '(?:on|by|due|before|until|till|after|from|starting|thru|through|deadline|eta|target|launch|release|go-?live)';
const TIME = '(?:\\s*(?:at|@)?\\s*(?:(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)|(\\d{1,2}):(\\d{2})|(noon|midday)))?';
const NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const hhmm = (s) => s.split(':').map(Number);
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** A real calendar day (no February 30), or null. */
function calendar(y, m, d) {
  const out = new Date(y, m - 1, d);
  return out.getFullYear() === y && out.getMonth() === m - 1 && out.getDate() === d ? out : null;
}

/** The time a match names, as [hours, minutes], or null. Groups start at `i`: h, m, ampm, H, M, noon. */
function timeOf(g, i) {
  if (g[i + 5]) return [12, 0];
  if (g[i]) {
    let h = Number(g[i]) % 12;
    if (/^p/i.test(g[i + 2])) h += 12;
    return h < 24 && Number(g[i + 1] || 0) < 60 ? [h, Number(g[i + 1] || 0)] : null;
  }
  if (g[i + 3]) {
    const h = Number(g[i + 3]);
    const m = Number(g[i + 4]);
    return h < 24 && m < 60 ? [h, m] : null;
  }
  return null;
}

export function findDate(text, { morning = '09:00', later = '17:00' } = {}, now = new Date()) {
  if (!text) return null;
  const today = dayStart(now);
  const found = [];
  // Each rule: a pattern, and how its match becomes { day, time? , end? } (end: the day's end, for EOD/EOW).
  const rules = [
    [`\\b(\\d{4})-(\\d{1,2})-(\\d{1,2})\\b${TIME}`, (g) => ({ day: calendar(+g[1], +g[2], +g[3]), t: 4 })],
    [`\\b(\\d{1,2})/(\\d{1,2})/(\\d{4}|\\d{2})\\b${TIME}`, (g) => ({ day: calendar(g[3].length === 2 ? 2000 + +g[3] : +g[3], +g[1], +g[2]), t: 4 })],
    [`\\b${CUE}\\s+(\\d{1,2})/(\\d{1,2})\\b(?!/)${TIME}`, (g) => ({ day: nextYearly(+g[1], +g[2]), t: 3 })],
    [`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?${TIME}`, (g) => ({ day: byName(g[1], +g[2], g[3]), t: 4 })],
    [`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+(\\d{4}))?${TIME}`, (g) => ({ day: byName(g[2], +g[1], g[3]), t: 4 })],
    [`\\b(today|tonight|tomorrow|tmrw)\\b${TIME}`, (g) => ({ day: /^tom|^tmr/i.test(g[1]) ? addDays(today, 1) : today, t: 2, end: /^tonight$/i.test(g[1]) })],
    [`\\b(eod|end of (?:the )?day)\\b`, () => ({ day: today, end: true })],
    [`\\b(eow|end of (?:the )?week)\\b`, () => ({ day: addDays(today, (5 - today.getDay() + 7) % 7), end: true })],
    [`\\bnext week\\b`, () => ({ day: addDays(today, ((1 - today.getDay() + 7) % 7) || 7) })],
    // "last Friday" is gone, not to come.
    [`(?<!\\blast\\s{1,3})\\b(?:(?:this|next|on|by)\\s+)?${WEEKDAY}\\b${TIME}`, (g) => ({ day: addDays(today, (DAY_INDEX[g[1].slice(0, 3).toLowerCase()] - today.getDay() + 7) % 7), t: 2, weekly: true })],
    [`\\bin\\s+(\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(minute|min|hour|hr|day|week|month)s?\\b`, (g) => ({ exact: inAWhile(g[1], g[2]) })],
  ];
  function nextYearly(m, d) {
    const thisYear = calendar(today.getFullYear(), m, d);
    return thisYear && thisYear < addDays(today, -1) ? calendar(today.getFullYear() + 1, m, d) : thisYear;
  }
  function byName(name, d, year) {
    const m = MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
    return year ? calendar(+year, m, d) : nextYearly(m, d);
  }
  function inAWhile(n, unit) {
    const k = /^\d+$/.test(n) ? +n : NUMBERS[n.toLowerCase()];
    const u = unit.toLowerCase();
    if (u.startsWith('min')) return new Date(now.getTime() + k * 60000);
    if (u.startsWith('h')) return new Date(now.getTime() + k * 3600000);
    const day = u === 'week' ? addDays(today, 7 * k) : u === 'month' ? new Date(today.getFullYear(), today.getMonth() + k, today.getDate()) : addDays(today, k);
    return atClock(day, hhmm(morning));
  }
  for (const [src, read] of rules) {
    const re = new RegExp(src, 'gi');
    for (const g of text.matchAll(re)) {
      const r = read(g);
      let at = r.exact || null;
      if (!at) {
        if (!r.day) continue;
        const time = r.t != null ? timeOf(g, r.t) : null;
        at = atClock(r.day, time || hhmm(r.end ? later : morning));
        // Today's morning gone: later today instead; a weekday whose time has gone: the same day next week.
        if (at <= now && !time && !r.end && r.day.getTime() === today.getTime()) at = atClock(r.day, hhmm(later));
        if (at <= now && r.weekly) at = atClock(addDays(r.day, 7), time || hhmm(morning));
      }
      if (at > now) found.push({ at, text: g[0].trim(), index: g.index });
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => a.index - b.index || b.text.length - a.text.length);
  return { at: found[0].at, text: found[0].text };
}

function atClock(day, [h, m]) {
  const d = new Date(day);
  d.setHours(h, m, 0, 0);
  return d;
}

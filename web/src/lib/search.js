// Word-by-word search with typo tolerance, for lists filtered as you type (the Activity page).

const WORD = /[\p{L}\p{N}]+/gu;

/** Whether a and b are at most `max` edits apart (insert, delete, change, or swap two letters side by side). */
function close(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  let before = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (before && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
      best = Math.min(best, cur[j]);
    }
    if (best > max) return false;
    before = prev;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/**
 * A search as separate words, each found anywhere in the text and in any order, so "custom reports" finds "custom
 * month-end reports". A word is found as typed, or as a word of the text (or the start of one) a typo away: one typo
 * for 5 to 7 letters, two from 8, none for shorter words (too many near misses). A number matches the start of one
 * in the text, as typed, and a # before it is dropped. Returns a function of a text that gives what each word matched in it (for highlighting), or null when a
 * word isn't there; or null itself for an empty search.
 */
export function wordSearch(query) {
  // "#20478" finds the item number wherever it shows, with or without the #.
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^#(?=\d)/, ''))
    .filter(Boolean);
  if (!words.length) return null;
  return (text) => {
    const t = text.toLowerCase();
    let tokens = null;
    const hits = [];
    for (const w of words) {
      // A number (an id, a PR, "sprint 4") matches the start of a number in the text, so "4" isn't found in "11:24"
      // and "2050" is still found in "20502" while typing it. Never with a typo: one off is a different item.
      if (/^\d+$/.test(w)) {
        if (!(tokens ??= t.match(WORD) || []).some((tw) => tw.startsWith(w))) return null;
        hits.push(w);
        continue;
      }
      if (t.includes(w)) {
        hits.push(w);
        continue;
      }
      const max = w.length >= 8 ? 2 : w.length >= 5 ? 1 : 0;
      if (!max) return null;
      tokens ??= t.match(WORD) || [];
      const near = tokens.find((tw) => close(w, tw, max) || (tw.length > w.length && close(w, tw.slice(0, w.length), max)));
      if (!near) return null;
      hits.push(near);
    }
    return hits;
  };
}

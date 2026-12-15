// Work item tags. Azure DevOps keeps them in System.Tags as one string, "Monday; Hotfix", and matches them ignoring case.

/** System.Tags as a list. */
export const splitTags = (value) =>
  value
    ? String(value)
        .split(';')
        .map((t) => t.trim())
        .filter(Boolean)
    : [];

export const joinTags = (list) => list.join('; ');

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Tags as given (by a person or Claude), cleaned: trimmed, no semicolons, no repeats (case ignored), sensible length. */
export function cleanTags(list) {
  const out = [];
  for (const raw of list || []) {
    const t = String(raw).replace(/;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (t && !out.some((x) => same(x, t))) out.push(t);
  }
  return out;
}

/** Tags spelled as the project already spells them (`known`: its tag names), so "monday" becomes "Monday". */
export const spellLike = (tags, known = []) => tags.map((t) => known.find((k) => same(k, t)) || t);

/**
 * An item's tags after a change: `set` replaces them all, `add` merges in, `remove` takes out (case ignored). A tag the
 * item already has keeps its spelling, and a new one takes the project's (`known`).
 */
export function changeTags(current, { set, add, remove } = {}, known = []) {
  const keep = (t) => current.find((x) => same(x, t)) || spellLike([t], known)[0];
  let out = set ? cleanTags(set).map(keep) : [...current];
  for (const t of cleanTags(add)) if (!out.some((x) => same(x, t))) out.push(keep(t));
  const gone = cleanTags(remove);
  out = out.filter((t) => !gone.some((g) => same(g, t)));
  return out;
}

/** Whether two tag lists hold the same tags, in any order and case. */
export const sameTags = (a, b) => a.length === b.length && a.every((t) => b.some((x) => same(x, t)));

import { useEffect } from 'react';

/**
 * Marks every match of `terms` (lowercase strings; ones under 2 letters are left out, or they'd mark nearly every
 * word) in the text under `ref`, using the CSS Custom Highlight API, so the rows render as they are: nothing is wrapped
 * or re-rendered. Repaints as the content under `ref` changes. Styled with ::highlight(<name>) in index.css. A match
 * split across elements isn't marked; browsers without the API mark nothing.
 */
export function useHighlight(ref, terms, name = 'search') {
  const key = terms.filter((t) => t.length >= 2).join('\n');
  useEffect(() => {
    const el = ref.current;
    if (!el || !key || typeof CSS === 'undefined' || !CSS.highlights) return;
    const list = key.split('\n');
    const paint = () => {
      const ranges = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.nodeValue.toLowerCase();
        for (const q of list)
          for (let i = text.indexOf(q); i !== -1; i = text.indexOf(q, i + q.length)) {
            const r = new Range();
            r.setStart(n, i);
            r.setEnd(n, i + q.length);
            ranges.push(r);
          }
      }
      if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
      else CSS.highlights.delete(name);
    };
    paint();
    const watch = new MutationObserver(paint);
    watch.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      watch.disconnect();
      CSS.highlights.delete(name);
    };
  }, [ref, key, name]);
}

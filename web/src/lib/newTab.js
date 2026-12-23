/**
 * Opening work items in a new browser tab from anything that opens one in the app: middle-click, Ctrl+click
 * (Cmd+click) and Ctrl+Shift+click behave as they do on a link. An element opts in with {...opensItem(id)}.
 */

/** The page a new tab opens: the item on its own, full screen. */
export const itemUrl = (id) => `${location.origin}/?full#item=${id}`;

export const openInNewTab = (id) => window.open(itemUrl(id), '_blank', 'noopener');

/**
 * Marks an element that opens the item on click. ctrl: false leaves Ctrl+click to the element (the tree checks rows
 * with it); middle-click still opens a tab.
 */
export const opensItem = (id, { ctrl = true } = {}) => (id ? { 'data-open-item': id, 'data-open-ctrl': ctrl ? undefined : 'off' } : {});

const INTERACTIVE = 'a[href],button,input,textarea,select,[role=menuitem],[role=checkbox],[contenteditable="true"]';

/** The marked element a click is for, or null when it landed on a control of its own inside one (a pin or a checkbox). */
function target(e) {
  const el = e.target.closest?.('[data-open-item]');
  if (!el) return null;
  const inner = e.target.closest(INTERACTIVE);
  return inner && inner !== el && el.contains(inner) ? null : el;
}

/**
 * Follows a real link with the click's own keys, so the browser picks the tab as it would for a link: Chrome opens a
 * background tab only from a script click made while the user's own background-tab click is being handled.
 */
function follow(id, keys) {
  const a = document.createElement('a');
  a.href = itemUrl(id);
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true, view: window, ...keys }));
  a.remove();
}

const stop = (e) => {
  e.preventDefault();
  e.stopImmediatePropagation();
};

/** Installs the document-level handlers, ahead of React's, so a new-tab click never also opens the item in place. */
export function installNewTabLinks() {
  // Middle-press would start autoscroll.
  document.addEventListener('mousedown', (e) => e.button === 1 && target(e) && e.preventDefault(), true);
  document.addEventListener(
    'auxclick',
    (e) => {
      const el = e.button === 1 && target(e);
      if (!el) return;
      stop(e);
      follow(el.dataset.openItem, { ctrlKey: true, shiftKey: e.shiftKey });
    },
    true,
  );
  document.addEventListener(
    'click',
    (e) => {
      if (e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const el = target(e);
      if (!el || el.dataset.openCtrl === 'off') return;
      stop(e);
      follow(el.dataset.openItem, { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
    },
    true,
  );
}

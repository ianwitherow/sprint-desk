import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster, toast } from 'sonner';
import { App } from './App.jsx';
import { CrashGuard } from './components/CrashScreen.jsx';
import './index.css';
import { redoAction, undoAction } from './lib/undo.js';
import { installNewTabLinks } from './lib/newTab.js';

installNewTabLinks();

// Ctrl+Z (Cmd+Z) undoes the newest action and Ctrl+Shift+Z or Ctrl+Y redoes, unless focus is in a text field.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  const redo = (k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey);
  if (!redo && !(k === 'z' && !e.shiftKey)) return;
  if (document.activeElement?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  e.preventDefault();
  redo ? redoAction() : undoAction();
});

// Any request the server answers with 401 means the PAT is missing or was rejected; App shows the token prompt.
// A token that works but lacks a scope gets a 403 scope_missing instead: say so once per scope, not on every refetch.
const scopeWarned = new Set();
const onError = (err) => {
  if (err?.status === 401) window.dispatchEvent(new CustomEvent('ado:auth', { detail: err.code }));
  if (err?.code === 'scope_missing' && !scopeWarned.has(err.message)) {
    scopeWarned.add(err.message);
    toast.error('Your token is missing a scope', { description: err.message, duration: 15000 });
  }
};

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: (n, err) => err?.status !== 401 && err?.code !== 'scope_missing' && n < 1 } },
});

// Coming back to the tab (or the window) reloads what's on screen, so changes made meanwhile show straight away: in Azure
// DevOps (the sprint in view, the open card, pinned items outside the sprint) and by Claude or another tab (the Desk,
// the timer, sessions, the timesheet). Only queries in use refetch.
{
  let awaySince = null;
  let last = 0;
  const away = () => (awaySince ??= Date.now());
  const back = () => {
    const was = awaySince;
    awaySince = null;
    if (!was || Date.now() - was < 2000 || Date.now() - last < 5000) return;
    last = Date.now();
    for (const key of ['sprint', 'workitem', 'items', 'focus', 'timer', 'sessions', 'timesheet', 'entries']) queryClient.invalidateQueries({ queryKey: [key] });
  };
  document.addEventListener('visibilitychange', () => (document.hidden ? away() : back()));
  window.addEventListener('blur', away);
  window.addEventListener('focus', back);
}

// Dropping a file outside a drop target would otherwise navigate the tab to the file.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// Clicking a toast (anywhere but its own buttons, like Undo) dismisses it, so it never sits on top of something you're
// reaching for. It presses the toast's close button, which is kept hidden, so the toast leaves the usual way. A toast
// that names a work item (#1234, the first in its title, else in the rest) opens that item's card as well. An element
// marked data-open-item says which instead, or with no number that none does (an item just deleted).
const itemIn = (el) => Number(el?.textContent.match(/#(\d+)\b/)?.[1]) || null;
document.addEventListener('click', (e) => {
  const toastEl = e.target instanceof Element ? e.target.closest('[data-sonner-toast]') : null;
  if (!toastEl || e.target.closest('button, a')) return;
  const marked = toastEl.querySelector('[data-open-item]');
  const id = marked ? Number(marked.dataset.openItem) : itemIn(toastEl.querySelector('[data-title]')) || itemIn(toastEl);
  if (id) window.dispatchEvent(new CustomEvent('sd:open-item', { detail: id }));
  toastEl.querySelector('[data-close-button]')?.click();
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <CrashGuard>
        <App />
      </CrashGuard>
      <Toaster
        position="bottom-center"
        // Above a phone's bottom tab bar.
        mobileOffset={{ bottom: 'calc(72px + env(safe-area-inset-bottom))' }}
        closeButton
        toastOptions={{
          classNames: {
            toast: 'glass-panel !text-ink !border-line-strong !rounded-xl !font-sans cursor-pointer',
            closeButton: '!hidden',
            description: '!text-ink-3 !font-mono !text-[11.5px]',
          },
        }}
      />
    </QueryClientProvider>
  </StrictMode>,
);

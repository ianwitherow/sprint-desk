import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Toaster, toast } from 'sonner';
import { App } from './App.jsx';
import './index.css';
import { redoAction, undoAction } from './lib/undo.js';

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

// Dropping a file outside a drop target would otherwise navigate the tab to the file.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// Clicking a toast (anywhere but its own buttons, like Undo) dismisses it, so it never sits on top of something you're
// reaching for. It presses the toast's close button, which is kept hidden, so the toast leaves the usual way.
document.addEventListener('click', (e) => {
  const toastEl = e.target instanceof Element ? e.target.closest('[data-sonner-toast]') : null;
  if (!toastEl || e.target.closest('button, a')) return;
  toastEl.querySelector('[data-close-button]')?.click();
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delayDuration={500} skipDelayDuration={150}>
        <App />
        <Toaster
          position="bottom-center"
          closeButton
          toastOptions={{
            classNames: {
              toast: 'glass-panel !text-ink !border-line-strong !rounded-xl !font-sans cursor-pointer',
              closeButton: '!hidden',
              description: '!text-ink-3 !font-mono !text-[11.5px]',
            },
          }}
        />
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
);

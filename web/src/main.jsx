import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Toaster } from 'sonner';
import { App } from './App.jsx';
import './index.css';

// Ctrl+Z (Cmd+Z) runs the Undo on the newest toast that offers one, unless focus is in a text field.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
  const el = document.activeElement;
  if (el?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const undo = [...document.querySelectorAll('[data-sonner-toast]')]
    .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
    .map((t) => [...t.querySelectorAll('[data-button]')].find((btn) => btn.textContent.trim() === 'Undo'))
    .find(Boolean);
  if (!undo) return;
  e.preventDefault();
  undo.click();
});

// Any request the server answers with 401 means the PAT is missing or was rejected; App shows the token prompt.
const onError = (err) => err?.status === 401 && window.dispatchEvent(new CustomEvent('ado:auth', { detail: err.code }));

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: (n, err) => err?.status !== 401 && n < 1 } },
});

// Dropping a file outside a drop target would otherwise navigate the tab to the file.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delayDuration={500} skipDelayDuration={150}>
        <App />
        <Toaster
          position="bottom-center"
          toastOptions={{
            classNames: {
              toast: '!bg-raised !text-ink !border-line-strong !rounded-xl !font-sans !shadow-2xl',
              description: '!text-ink-3 !font-mono !text-[11.5px]',
            },
          }}
        />
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
);

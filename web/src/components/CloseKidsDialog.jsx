import { useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check } from 'lucide-react';
import { closeKidsAsk, finishItems } from '../lib/api.js';
import { Button, TypeIcon, useLinger, CloseX } from './ui.jsx';

const SHOWN = 8;

/**
 * After a parent is finished with work still open under it (offerCloseKids): offers to finish that work too, each item
 * in its type's finished state, as one undoable step.
 */
export function CloseKidsDialog() {
  const qc = useQueryClient();
  const live = useSyncExternalStore(closeKidsAsk.subscribe, closeKidsAsk.get);
  // Still shown while it animates out.
  const ask = useLinger(live);
  const close = () => closeKidsAsk.set(null);
  const open = ask?.open || [];
  const one = ask?.parents.length === 1 ? ask.parents[0] : null;
  return (
    <Dialog.Root open={!!live} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          // Closes only the dialog: the app's Escape would close the card behind it too.
          onEscapeKeyDown={(e) => e.stopPropagation()}
          className="fixed top-1/2 left-1/2 z-[76] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="font-display text-[22px] font-medium">Close what's under {one ? 'it' : 'them'}?</Dialog.Title>
          <p className="mt-2 text-[13px] text-ink-2">
            {one ? `#${one.id} is ${one.state}` : `${ask?.parents.length} items are finished`}, but {open.length === 1 ? 'this is' : `these ${open.length} are`} still open.
          </p>
          <ul className="mt-3 space-y-1.5">
            {open.slice(0, SHOWN).map(({ item, to }) => (
              <li key={item.id} className="flex min-w-0 items-baseline gap-1.5 text-[13.5px] text-ink">
                <span className="flex h-[1lh] shrink-0 items-center self-start">
                  <TypeIcon type={item.type} size={11} />
                </span>
                <span className="shrink-0 font-mono text-[12px] text-ink-3">#{item.id}</span>
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className="inline-flex shrink-0 items-baseline gap-1 text-[12px] text-ink-3">
                  {item.state}
                  <ArrowRight size={11} className="self-center" />
                  {to}
                </span>
              </li>
            ))}
            {open.length > SHOWN && <li className="text-[12.5px] text-ink-3">and {open.length - SHOWN} more</li>}
          </ul>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Leave open
            </Button>
            <Button
              variant="primary"
              autoFocus
              onClick={() => {
                close();
                finishItems(qc, open);
              }}
            >
              <Check size={13} /> {open.length === 1 ? 'Close it' : `Close all ${open.length}`}
            </Button>
          </div>
          {/* Last, so opening focuses the dialog's own first control rather than this. */}
          <CloseX onClick={close} className="absolute top-6 right-4" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

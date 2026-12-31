import { useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Trash2 } from 'lucide-react';
import { Button, TypeIcon, useLinger, CloseX } from './ui.jsx';

// One dialog for the whole app, opened from wherever Delete is offered (right-click menus, the bulk bar, the Delete key).
let asking = null;
const subs = new Set();
const set = (v) => ((asking = v), subs.forEach((f) => f()));
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Asks before deleting these items. After the menu that asked has closed, so the two don't fight over focus. */
export function askDelete(items) {
  const list = (items || []).filter((i) => i?.id);
  if (list.length) setTimeout(() => set(list), 0);
}

/** Whether the dialog is open, so app-wide shortcuts leave the keys to it. */
export const deleteAsking = () => !!asking;

const SHOWN = 6;

/** onDelete(items): runs once confirmed. */
export function DeleteDialog({ onDelete }) {
  const asked = useSyncExternalStore(subscribe, () => asking);
  // Still shown while it animates out.
  const items = useLinger(asked);
  const close = () => set(null);
  const ids = new Set((items || []).map((i) => i.id));
  // Children that aren't being deleted too: they stay, without a parent.
  const kids = new Set((items || []).flatMap((i) => i.childIds || i.children?.map((c) => c.id) || []).filter((id) => !ids.has(id)));
  const one = items?.length === 1 ? items[0] : null;
  return (
    <Dialog.Root open={!!asked} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          // Closes only the dialog: the app's Escape would close the card behind it too.
          onEscapeKeyDown={(e) => e.stopPropagation()}
          className="fixed top-1/2 left-1/2 z-[76] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="font-display text-[22px] font-medium">{one ? `Delete #${one.id}?` : `Delete ${items?.length} items?`}</Dialog.Title>
          <ul className="mt-3 space-y-1.5">
            {(items || []).slice(0, SHOWN).map((i) => (
              <li key={i.id} className="flex min-w-0 items-baseline gap-1.5 text-[13.5px] text-ink">
                <span className="flex h-[1lh] shrink-0 items-center self-start">
                  <TypeIcon type={i.type} size={11} />
                </span>
                {!one && <span className="shrink-0 font-mono text-[12px] text-ink-3">#{i.id}</span>}
                <span className="min-w-0 truncate">{i.title}</span>
              </li>
            ))}
            {items?.length > SHOWN && <li className="text-[12.5px] text-ink-3">and {items.length - SHOWN} more</li>}
          </ul>
          <p className="mt-3 text-[12.5px] text-ink-2">
            {one ? 'It goes' : 'They go'} to the Recycle Bin in Azure DevOps.
            {kids.size > 0 && ` ${kids.size === 1 ? '1 item' : `${kids.size} items`} under ${one ? 'it' : 'them'} will have no parent.`}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" autoFocus onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                close();
                onDelete(items);
              }}
            >
              <Trash2 size={13} /> Delete
            </Button>
          </div>
          {/* Last, so opening focuses the dialog's own first control rather than this. */}
          <CloseX onClick={close} className="absolute top-6 right-4" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

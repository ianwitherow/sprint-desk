import * as Dialog from '@radix-ui/react-dialog';
import { answerPanel, useDoubleEscape, usePanelAsking } from '../lib/unsaved.js';
import { cx } from '../lib/util.js';
import { Button, CloseX } from './ui.jsx';

/** In place of a form's footer, when it would close with something typed in it (lib/unsaved.js useLeaveGuard). */
export function DiscardBar({ onKeep, onDiscard, className }) {
  return (
    <div role="alertdialog" aria-label="Discard what you typed?" className={cx('flex items-center gap-2 border-t border-line', className)}>
      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">Discard what you typed?</span>
      <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onKeep}>
        Keep editing
      </Button>
      <Button type="button" variant="danger" size="sm" className="shrink-0" autoFocus onClick={onDiscard}>
        Discard
      </Button>
    </div>
  );
}

/** Asked when the item panel would close or show another item while one of its editors has unsaved text. */
export function UnsavedPrompt() {
  const open = usePanelAsking();
  const twice = useDoubleEscape(() => answerPanel(true));
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && answerPanel(false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/30 data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          // Esc answers here, not in the app behind it: a double press discards, one alone does nothing.
          onEscapeKeyDown={(e) => (e.stopPropagation(), e.preventDefault(), twice())}
          className="fixed top-1/2 left-1/2 z-[91] w-[min(380px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="font-display text-[21px] font-medium">Discard what you typed?</Dialog.Title>
          <p className="mt-2 text-[13px] text-ink-2">This item has an edit that isn't saved.</p>
          <div className="mt-5 flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => answerPanel(false)}>
              Keep editing
            </Button>
            <Button variant="danger" autoFocus onClick={() => answerPanel(true)}>
              Discard
            </Button>
          </div>
          {/* Last, so opening focuses the dialog's own first control rather than this. */}
          <CloseX onClick={() => answerPanel(false)} className="absolute top-6 right-4" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

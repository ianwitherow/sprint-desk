import { CircleCheck } from 'lucide-react';
import { useChangeState } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { finishState } from '../lib/workflow.js';
import { Tip, useApp } from './ui.jsx';

const PILL = 'inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-ok-soft px-1.5 font-mono text-[11px] leading-none tabular-nums text-ok';

/**
 * On an open parent with everything under it finished (readyToClose): how many are done, and a click moves it to its
 * finished state (Settings > Workflow), undoably. ready: its readyToClose entry, or nothing.
 */
export function ReadyMark({ item, ready, className }) {
  const { types, config, readOnly } = useApp();
  const changeState = useChangeState();
  if (!ready) return null;
  const to = finishState(config, types, item.type);
  const body = (
    <>
      <CircleCheck size={11} className="shrink-0" />
      {/* JetBrains Mono's digits sit high in their line box; this centres them on the icon. */}
      <span className="relative top-px">
        {ready.done}/{ready.done} done
      </span>
    </>
  );
  if (!to || readOnly) return <span className={cx(PILL, className)}>{body}</span>;
  return (
    <Tip content={`Move to ${to}`}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          changeState(item, to);
        }}
        className={cx(PILL, 'transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-ok', className)}
      >
        {body}
      </button>
    </Tip>
  );
}

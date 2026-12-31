import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { CalendarDays, Ellipsis, Inbox, Layers, Lock, Moon, Plus, Rocket, Search, Settings, Sun, Users } from 'lucide-react';
import { useIsMobile } from '../lib/media.js';
import { cx, fmtDate, sprintRels } from '../lib/util.js';
import { IconButton, Tip, Truncate } from './ui.jsx';
import { Picker } from './Picker.jsx';
import { MOD_KEY, shortcut } from '../lib/keys.js';

/** The mark and wordmark. `narrow`: the wordmark goes when the window is narrow, leaving the mark (the top bar). */
export function Brand({ onClick, compact, narrow }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      {...(onClick && { type: 'button', onClick, 'aria-label': 'Sprint Desk: go to Focus' })}
      className={cx('flex items-center gap-2.5 pr-2', onClick && 'rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-accent/40')}
    >
      <span className="relative flex size-8 items-center justify-center rounded-[10px] bg-ink text-bg shadow-[inset_0_-2px_0_rgba(0,0,0,0.25)]">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" strokeWidth="2.4" strokeLinecap="round">
          <path d="M5 18V6" stroke="currentColor" />
          <path d="M9 18V10" stroke="currentColor" opacity="0.65" />
          <path d="M13 18v-5" stroke="currentColor" opacity="0.4" />
          <circle cx="18.5" cy="16.5" r="2.2" fill="var(--accent)" stroke="none" />
        </svg>
      </span>
      {!compact && <span className={cx('font-display text-[19px] font-semibold italic tracking-[-0.01em] whitespace-nowrap text-ink', narrow && 'max-[1680px]:hidden')}>Sprint Desk</span>}
    </Tag>
  );
}

export function TopBar({ teams, team, onTeam, iterations, iterationId, onIteration, onPalette, onNewItem, dark, onTheme, onSettings, updateDot, onHome, readOnly, onReadOnly, timerPill, personPicker, onReleaseNote, viewToggle, feedButton, dropZones }) {
  const mobile = useIsMobile();
  const dated = iterations.filter((i) => i.startDate);
  const undated = iterations.filter((i) => !i.startDate && i.timeFrame !== 'backlog' && i.timeFrame !== 'everything');
  const backlog = iterations.find((i) => i.timeFrame === 'backlog');
  const everything = iterations.find((i) => i.timeFrame === 'everything');
  const current = iterations.find((i) => i.id === iterationId);
  const rels = sprintRels(iterations);
  // Badges for the sprints either side of now; older and later ones go without, so long histories stay quiet.
  const badge = (rel) =>
    rel === 'current' ? (
      <span className="rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-accent-ink">current</span>
    ) : rel === 'previous' || rel === 'next' ? (
      <span className="rounded-full bg-sunken px-2 py-0.5 text-[10.5px] font-medium text-ink-3">{rel}</span>
    ) : null;
  const iterItem = (i) => ({
    value: i.id,
    label: i.name,
    keywords: [i.path, rels.get(i.id)].filter(Boolean),
    hint: i.startDate ? `${fmtDate(i.startDate)} - ${fmtDate(i.finishDate)}` : i.path,
    right: badge(rels.get(i.id)),
  });
  const rel = current && rels.get(current.id);
  const teamPicker = (
    <Picker
      value={team}
      onSelect={onTeam}
      width={300}
      placeholder="Search teams..."
      variant="inline"
      triggerClassName={mobile ? 'w-full' : 'max-w-[220px]'}
      trigger={
        <span className="flex min-w-0 items-center gap-1.5">
          <Users size={14} className="shrink-0 text-ink-3" />
          <Truncate>{team || 'Team'}</Truncate>
        </span>
      }
      groups={[{ heading: 'Teams', items: teams.map((t) => ({ value: t.name, label: t.name, hint: t.mine ? 'Member' : null })) }]}
    />
  );
  const sprintPicker = (
    <Picker
      value={iterationId}
      onSelect={onIteration}
      width={340}
      placeholder="Search sprints..."
      variant="inline"
      triggerClassName={mobile ? 'max-w-full px-1.5' : 'max-w-[280px]'}
      trigger={
        <span className="flex min-w-0 items-center gap-1.5">
          {current?.timeFrame === 'backlog' ? (
            <Inbox size={14} className="shrink-0 text-ink-3" />
          ) : current?.timeFrame === 'everything' ? (
            <Layers size={14} className="shrink-0 text-ink-3" />
          ) : (
            <CalendarDays size={14} className="shrink-0 text-ink-3" />
          )}
          <Truncate>{current?.name || 'Sprint'}</Truncate>
          {current?.startDate && current.timeFrame && !mobile && (
            <span
              className={cx(
                // Under 1440px the sprint's name gets the room instead.
                'shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-medium max-[1440px]:hidden',
                current.timeFrame === 'current' ? 'bg-accent-soft text-accent-text' : 'bg-sunken text-ink-3',
              )}
            >
              {rel === 'future' ? 'upcoming' : rel}
            </span>
          )}
        </span>
      }
      groups={[
        ...(backlog || everything
          ? [
              {
                heading: 'Open work',
                items: [
                  everything && { value: everything.id, label: everything.name, hint: 'Every sprint and the backlog' },
                  backlog && { value: backlog.id, label: backlog.name, hint: 'Not in any sprint' },
                ].filter(Boolean),
              },
            ]
          : []),
        { heading: 'Sprints', items: dated.slice().reverse().map(iterItem) },
        { heading: 'Other iterations', items: undated.map(iterItem) },
      ]}
    />
  );

  if (mobile) {
    return (
      <header className="relative z-10 border-b border-line/70 bg-panel/70 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="flex h-14 min-w-0 items-center gap-1 pr-2 pl-3">
          <Brand onClick={onHome} compact />
          <span data-sprint-picker className="relative flex min-w-0 flex-1">
            {sprintPicker}
          </span>
          {timerPill}
          {onNewItem && (
            <IconButton label="New work item" onClick={onNewItem}>
              <Plus size={18} />
            </IconButton>
          )}
          <IconButton label="Search" onClick={onPalette}>
            <Search size={18} />
          </IconButton>
          {feedButton}
          <MoreMenu teamPicker={teamPicker} personPicker={personPicker} readOnly={readOnly} onReadOnly={onReadOnly} onReleaseNote={onReleaseNote} dark={dark} onTheme={onTheme} onSettings={onSettings} updateDot={updateDot} />
        </div>
      </header>
    );
  }

  return (
    <header className="relative z-10 flex min-w-0 flex-nowrap items-center gap-3 border-b border-line/70 bg-panel/60 px-5 py-2.5 backdrop-blur-md">
      <Brand onClick={onHome} narrow />
      <div className="mx-1 h-6 w-px bg-line" />
      {teamPicker}
      <span className="-mx-1.5 text-ink-3/60">/</span>
      <span data-sprint-picker className="relative flex min-w-0 shrink">
      {sprintPicker}
      {dropZones}
      </span>
      {personPicker && <span className="-mx-1.5 text-ink-3/60">/</span>}
      {personPicker}
      <div className="flex-1" />
      {/* The token can see work items but not change them: says so once, here, instead of on every control. */}
      {readOnly && (
        <Tip content="Your token can't change work items, so editing is hidden. Click to see its scopes.">
          <button
            type="button"
            onClick={onReadOnly}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-line bg-sunken px-2.5 text-[12px] font-medium text-ink-3 transition-colors hover:border-line-strong hover:text-ink"
          >
            <Lock size={12} /> Read only
          </button>
        </Tip>
      )}
      {timerPill}
      <Tip content={`Search (${shortcut('K')})`} icon>
      <button
        type="button"
        onClick={onPalette}
        aria-label={`Search (${shortcut('K')})`}
        className="group flex h-9 w-9 max-w-full shrink-0 items-center justify-center gap-2.5 rounded-lg border border-line bg-raised/70 min-[1800px]:shrink text-[13px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink-2 min-[1800px]:w-[280px] min-[1800px]:justify-start min-[1800px]:px-3"
      >
        <Search size={15} className="shrink-0" />
        <Truncate className="hidden flex-1 text-left min-[1800px]:inline">Jump to item, sprint, repo...</Truncate>
        <kbd className="hidden min-[1800px]:inline">{MOD_KEY}</kbd>
        <kbd className="-ml-1.5 hidden min-[1800px]:inline">K</kbd>
      </button>
      </Tip>
      {onNewItem && (
        <Tip content="New work item (C)" icon>
          <button
            type="button"
            onClick={onNewItem}
            aria-label="New work item (C)"
            className="-ml-1.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-raised/70 text-ink-3 transition-colors hover:border-line-strong hover:text-ink-2"
          >
            <Plus size={16} />
          </button>
        </Tip>
      )}
      {viewToggle}
      {feedButton}
      {/* Inline when there's room; under 1280px the release note, theme and settings share a menu. */}
      {onReleaseNote && (
        <IconButton label="Production release note" onClick={onReleaseNote} className="max-xl:hidden">
          <Rocket size={17} />
        </IconButton>
      )}
      <IconButton label={dark ? 'Light mode' : 'Dark mode'} onClick={onTheme} className="max-xl:hidden">
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </IconButton>
      <IconButton label={updateDot ? 'Settings (an update is available)' : 'Settings'} onClick={onSettings} className="relative max-xl:hidden">
        <Settings size={17} />
        {updateDot && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent ring-2 ring-panel" />}
      </IconButton>
      <div className="flex shrink-0 xl:hidden">
        <MoreMenu desktop onReleaseNote={onReleaseNote} dark={dark} onTheme={onTheme} onSettings={onSettings} updateDot={updateDot} />
      </div>
    </header>
  );
}

/**
 * The overflow menu. On a phone: what the desktop top bar shows inline (team, whose work, theme, release note,
 * settings). On a narrow desktop window (`desktop`): theme, release note and settings.
 */
function MoreMenu({ teamPicker, personPicker, readOnly, onReadOnly, onReleaseNote, dark, onTheme, onSettings, updateDot, desktop }) {
  const [open, setOpen] = useState(false);
  const run = (fn) => () => (setOpen(false), fn());
  const row = desktop
    ? 'flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-ink hover:bg-hover'
    : 'flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[14.5px] text-ink active:bg-hover';
  const icon = desktop ? 15 : 17;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label={updateDot ? 'More (an update is available)' : 'More'} className="relative">
          <Ellipsis size={18} />
          {updateDot && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent ring-2 ring-panel" />}
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className={cx(
            'z-[60] rounded-2xl border border-line-strong bg-raised p-1.5 shadow-2xl shadow-black/25 data-[state=open]:animate-rise',
            desktop ? 'w-[230px]' : 'w-[min(300px,calc(100vw-16px))]',
          )}
        >
          {teamPicker && (
            <>
              <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Team</div>
              <div className="flex px-1">{teamPicker}</div>
            </>
          )}
          {personPicker && (
            <>
              <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-ink-3 uppercase">Showing work for</div>
              <div className="flex px-1 [&>button]:w-full [&>button]:max-w-none">{personPicker}</div>
            </>
          )}
          {(teamPicker || personPicker) && <div className="mx-2 my-1.5 h-px bg-line" />}
          {readOnly && (
            <button type="button" className={row} onClick={run(onReadOnly)}>
              <Lock size={icon} className="text-ink-3" /> Read only token
            </button>
          )}
          {onReleaseNote && (
            <button type="button" className={row} onClick={run(onReleaseNote)}>
              <Rocket size={icon} className="text-ink-3" /> Production release note
            </button>
          )}
          <button type="button" className={row} onClick={run(onTheme)}>
            {dark ? <Sun size={icon} className="text-ink-3" /> : <Moon size={icon} className="text-ink-3" />}
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
          <button type="button" className={row} onClick={run(onSettings)}>
            <Settings size={icon} className="text-ink-3" /> Settings
            {updateDot && <span className="ml-auto text-[11.5px] font-medium text-accent-text">Update</span>}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

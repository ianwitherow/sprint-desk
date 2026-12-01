import { CalendarDays, Moon, Rocket, Search, Settings, Sun, Users } from 'lucide-react';
import { fmtDate } from '../lib/util.js';
import { IconButton } from './ui.jsx';
import { Picker } from './Picker.jsx';

export function Brand() {
  return (
    <div className="flex items-center gap-2.5 pr-2">
      <span className="relative flex size-8 items-center justify-center rounded-[10px] bg-ink text-bg shadow-[inset_0_-2px_0_rgba(0,0,0,0.25)]">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" strokeWidth="2.4" strokeLinecap="round">
          <path d="M5 18V6" stroke="currentColor" />
          <path d="M9 18V10" stroke="currentColor" opacity="0.65" />
          <path d="M13 18v-5" stroke="currentColor" opacity="0.4" />
          <circle cx="18.5" cy="16.5" r="2.2" fill="var(--accent)" stroke="none" />
        </svg>
      </span>
      <span className="font-display text-[19px] font-semibold italic tracking-[-0.01em] text-ink">Sprint Desk</span>
    </div>
  );
}

export function TopBar({ teams, team, onTeam, iterations, iterationId, onIteration, onPalette, dark, onTheme, onSettings, timerPill, personPicker, onReleaseNote }) {
  const dated = iterations.filter((i) => i.startDate);
  const undated = iterations.filter((i) => !i.startDate);
  const current = iterations.find((i) => i.id === iterationId);
  const iterItem = (i) => ({
    value: i.id,
    label: i.name,
    keywords: [i.path],
    hint: i.startDate ? `${fmtDate(i.startDate)} - ${fmtDate(i.finishDate)}` : i.path,
    right: i.timeFrame === 'current' ? <span className="rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-accent-ink">current</span> : null,
  });

  return (
    <header className="relative z-10 flex flex-wrap items-center gap-3 border-b border-line/70 bg-panel/60 px-5 py-2.5 backdrop-blur-md">
      <Brand />
      <div className="mx-1 h-6 w-px bg-line" />
      <Picker
        value={team}
        onSelect={onTeam}
        width={300}
        placeholder="Search teams..."
        triggerClassName="w-[190px]"
        trigger={
          <span className="flex items-center gap-2">
            <Users size={14} className="text-ink-3" />
            <span className="truncate">{team || 'Team'}</span>
          </span>
        }
        groups={[{ heading: 'Teams', items: teams.map((t) => ({ value: t.name, label: t.name, hint: t.mine ? 'Member' : null })) }]}
      />
      <Picker
        value={iterationId}
        onSelect={onIteration}
        width={340}
        placeholder="Search sprints..."
        triggerClassName="w-[230px]"
        trigger={
          <span className="flex items-center gap-2">
            <CalendarDays size={14} className="text-ink-3" />
            <span className="truncate">{current?.name || 'Sprint'}</span>
          </span>
        }
        groups={[
          { heading: 'Sprints', items: dated.slice().reverse().map(iterItem) },
          { heading: 'Other iterations', items: undated.map(iterItem) },
        ]}
      />
      {personPicker}
      <div className="flex-1" />
      {timerPill}
      <button
        type="button"
        onClick={onPalette}
        className="group flex h-9 w-[320px] max-w-full items-center gap-2.5 rounded-lg border border-line bg-raised/70 px-3 text-[13px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink-2"
      >
        <Search size={15} />
        <span className="flex-1 text-left">Jump to item, sprint, repo...</span>
        <kbd>Ctrl</kbd>
        <kbd className="-ml-1.5">K</kbd>
      </button>
      <IconButton label="Production release note" onClick={onReleaseNote}>
        <Rocket size={17} />
      </IconButton>
      <IconButton label={dark ? 'Light mode' : 'Dark mode'} onClick={onTheme}>
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </IconButton>
      <IconButton label="Settings" onClick={onSettings}>
        <Settings size={17} />
      </IconButton>
    </header>
  );
}

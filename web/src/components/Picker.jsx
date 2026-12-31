import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cx } from '../lib/util.js';
import { Truncate } from './ui.jsx';

/**
 * Filterable dropdown. groups: [{ heading, items: [{ value, label, hint, keywords, icon }] }]
 * renderAction(item, highlighted) renders an optional trailing control (e.g. a favorite star).
 * onKeyAction(e, highlightedValue) lets the caller bind extra shortcuts while the list is open.
 * isSelected: which rows get the check mark, when it's more than the one matching value (several picked at once).
 * filter: cmdk's (value, search, keywords) => score, in place of its loose default (letters in order, anywhere).
 * variant: 'field' (a bordered box), 'inline' (a label that opens it) or 'bare' (no box: triggerClassName styles it).
 * onOpen: called as it opens.
 */
export function Picker({ value, groups, onSelect, trigger, placeholder = 'Search...', width = 360, footer, renderAction, onKeyAction, triggerClassName, align = 'start', variant = 'field', isSelected, filter, onOpen, chevron = true }) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState('');
  // Opening starts on the current choice, scrolled to, as a select does.
  const onOpenChange = (o) => {
    if (o) setHighlighted(value && groups.some((g) => g.items.some((i) => i.value === value)) ? value : '');
    setOpen(o);
    if (o) onOpen?.();
  };
  const inline = variant === 'inline';
  const bare = variant === 'bare';
  // An inline picker with nothing else to pick is just a label.
  if (inline && groups.reduce((n, g) => n + g.items.length, 0) <= 1) {
    return <span className={cx('inline-flex h-8 min-w-0 items-center px-2 text-[13.5px] font-medium text-ink', triggerClassName)}>{trigger}</span>;
  }
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cx(
            bare
              ? 'group inline-flex min-w-0 items-center gap-1 text-left transition-colors'
              : inline
              ? 'group inline-flex h-8 min-w-0 items-center gap-1 rounded-lg px-2 text-left text-[13.5px] font-medium text-ink transition-colors hover:bg-hover data-[state=open]:bg-hover'
              : 'group inline-flex h-9 min-w-0 items-center gap-2 rounded-lg border border-line bg-raised/70 px-3 text-left text-[13px] transition-colors hover:border-line-strong data-[state=open]:border-accent-text/50',
            triggerClassName,
          )}
        >
          <span className={cx("min-w-0 flex-1", !inline && "truncate")}>{trigger}</span>
          {chevron && (
            <ChevronDown
              size={bare ? 12 : inline ? 13 : 15}
              className={cx('shrink-0 text-ink-3 transition-[transform,opacity] group-data-[state=open]:rotate-180', (inline || bare) && 'opacity-50 group-hover:opacity-100 group-data-[state=open]:opacity-100')}
            />
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={6}
          collisionPadding={8}
          style={{ width }}
          className="z-[80] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <PickerList
            value={value}
            groups={groups}
            onSelect={(v) => (onSelect(v), setOpen(false))}
            placeholder={placeholder}
            footer={footer}
            renderAction={renderAction}
            onKeyAction={onKeyAction}
            isSelected={isSelected}
            filter={filter}
            highlighted={highlighted}
            onHighlight={setHighlighted}
            // Fits the room Radix finds on its side, so the search box isn't pushed off a short window.
            maxHeight={`min(420px, 60vh, calc(var(--radix-popover-content-available-height) - ${footer ? 90 : 50}px))`}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The search box and list of a Picker, on its own: for a dialog that shows the list straight away. Picker's props, plus
 * the highlighted row (`highlighted`, `onHighlight`) and the list's `maxHeight`.
 */
export function PickerList({ value, groups, onSelect, placeholder = 'Search...', footer, renderAction, onKeyAction, isSelected, filter, highlighted, onHighlight, maxHeight = 'min(420px, 60vh)' }) {
  return (
    <Command value={highlighted} onValueChange={onHighlight} filter={filter} loop>
      <div className="flex items-center gap-2 border-b border-line px-3">
        <Search size={15} className="text-ink-3" />
        <Command.Input
          autoFocus
          placeholder={placeholder}
          onKeyDown={(e) => onKeyAction?.(e, highlighted)}
          className="h-11 w-full bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-3"
        />
      </div>
      <Command.List style={{ maxHeight }} className="overflow-y-auto overscroll-contain p-1.5">
        <Command.Empty>No matches.</Command.Empty>
        {groups.map((g) =>
          g.items.length ? (
            <Command.Group key={g.heading} heading={g.heading}>
              {g.items.map((item) => (
                <Command.Item
                  key={item.value}
                  value={item.value}
                  keywords={[item.label, ...(item.keywords || [])]}
                  onSelect={() => onSelect(item.value)}
                  className="group/item flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
                >
                  {item.icon}
                  <span className="min-w-0 flex-1">
                    <Truncate className="block text-ink">{item.label}</Truncate>
                    {item.hint && <Truncate className="block text-[11.5px] text-ink-3">{item.hint}</Truncate>}
                  </span>
                  {item.right && <span className="shrink-0 text-[11.5px] text-ink-3">{item.right}</span>}
                  {renderAction?.(item, highlighted === item.value)}
                  <Check size={14} className={cx('shrink-0 text-accent-text', (isSelected ? isSelected(item) : item.value === value) ? 'opacity-100' : 'opacity-0')} />
                </Command.Item>
              ))}
            </Command.Group>
          ) : null,
        )}
      </Command.List>
      {footer && <div className="border-t border-line px-3 py-2 text-[11.5px] text-ink-3">{footer}</div>}
    </Command>
  );
}

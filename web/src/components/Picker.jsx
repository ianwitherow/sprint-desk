import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cx } from '../lib/util.js';

/**
 * Filterable dropdown. groups: [{ heading, items: [{ value, label, hint, keywords, icon }] }]
 * renderAction(item, highlighted) renders an optional trailing control (e.g. a favorite star).
 * onKeyAction(e, highlightedValue) lets the caller bind extra shortcuts while the list is open.
 */
export function Picker({ value, groups, onSelect, trigger, placeholder = 'Search...', width = 360, footer, renderAction, onKeyAction, triggerClassName, align = 'start' }) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState('');
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cx(
            'group inline-flex h-9 min-w-0 items-center gap-2 rounded-lg border border-line bg-raised/70 px-3 text-left text-[13px] transition-colors hover:border-line-strong data-[state=open]:border-accent-text/50',
            triggerClassName,
          )}
        >
          <span className="min-w-0 flex-1 truncate">{trigger}</span>
          <ChevronDown size={15} className="shrink-0 text-ink-3 transition-transform group-data-[state=open]:rotate-180" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={6}
          style={{ width }}
          className="z-[80] overflow-hidden rounded-xl border border-line-strong bg-raised shadow-2xl shadow-black/25 data-[state=open]:animate-rise"
        >
          <Command value={highlighted} onValueChange={setHighlighted} loop>
            <div className="flex items-center gap-2 border-b border-line px-3">
              <Search size={15} className="text-ink-3" />
              <Command.Input
                autoFocus
                placeholder={placeholder}
                onKeyDown={(e) => onKeyAction?.(e, highlighted)}
                className="h-11 w-full bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-3"
              />
            </div>
            <Command.List className="max-h-[min(420px,60vh)] overflow-y-auto overscroll-contain p-1.5">
              <Command.Empty>No matches.</Command.Empty>
              {groups.map((g) =>
                g.items.length ? (
                  <Command.Group key={g.heading} heading={g.heading}>
                    {g.items.map((item) => (
                      <Command.Item
                        key={item.value}
                        value={item.value}
                        keywords={[item.label, ...(item.keywords || [])]}
                        onSelect={() => {
                          onSelect(item.value);
                          setOpen(false);
                        }}
                        className="group/item flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
                      >
                        {item.icon}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ink">{item.label}</span>
                          {item.hint && <span className="block truncate text-[11.5px] text-ink-3">{item.hint}</span>}
                        </span>
                        {item.right && <span className="shrink-0 text-[11.5px] text-ink-3">{item.right}</span>}
                        {renderAction?.(item, highlighted === item.value)}
                        <Check size={14} className={cx('shrink-0 text-accent-text', item.value === value ? 'opacity-100' : 'opacity-0')} />
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null,
              )}
            </Command.List>
            {footer && <div className="border-t border-line px-3 py-2 text-[11.5px] text-ink-3">{footer}</div>}
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

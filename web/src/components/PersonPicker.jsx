import { CircleDashed, Users } from 'lucide-react';
import { displayName, firstName } from '../lib/util.js';
import { Avatar, Truncate } from './ui.jsx';
import { Picker } from './Picker.jsx';

/** Top-bar scope switch: you, a teammate, unassigned work, or everyone. */
export function PersonPicker({ me, people, value, onChange, onManage }) {
  const person = (p, label) => ({
    value: p.id,
    label: label || displayName(p.displayName),
    hint: p.uniqueName || null,
    keywords: [p.displayName, p.uniqueName || ''],
    icon: <Avatar person={p} size={22} ring={false} />,
  });
  const current = value === 'all' ? 'Everyone' : value === 'unassigned' ? 'Unassigned' : value === me?.id || value === 'me' ? firstName(me?.displayName) || 'Me' : displayName(people.find((p) => p.id === value)?.displayName) || firstName(me?.displayName) || 'Me';
  const currentPerson = value === 'me' || value === me?.id ? me : people.find((p) => p.id === value);
  const teammates = people.filter((p) => p.id !== me?.id);
  return (
    <Picker
      value={value === 'me' ? me?.id : value}
      onSelect={(v) => onChange(v === me?.id ? 'me' : v)}
      width={320}
      placeholder="Search people..."
      variant="inline"
      triggerClassName="max-w-[220px]"
      trigger={
        <span className="flex min-w-0 items-center gap-1.5">
          {currentPerson ? (
            <Avatar person={currentPerson} size={20} ring={false} />
          ) : value === 'all' ? (
            <Users size={14} className="text-ink-3" />
          ) : (
            <CircleDashed size={14} className="text-ink-3" />
          )}
          <Truncate>{current}</Truncate>
        </span>
      }
      groups={[
        { heading: 'You', items: me ? [person(me, `${displayName(me.displayName)} (you)`)] : [] },
        { heading: 'My team', items: teammates.map((p) => person(p)) },
        {
          heading: 'Views',
          items: [
            { value: 'all', label: 'Everyone', hint: 'All work in the sprint', icon: <Users size={16} className="mx-[3px] text-ink-3" /> },
            { value: 'unassigned', label: 'Unassigned', hint: 'Work nobody has picked up', icon: <CircleDashed size={16} className="mx-[3px] text-ink-3" /> },
          ],
        },
      ]}
      footer={
        <button type="button" onClick={onManage} className="text-left hover:text-ink hover:underline">
          {teammates.length ? 'Edit your team in Settings' : 'Add the people you work with in Settings → My team'}
        </button>
      }
    />
  );
}

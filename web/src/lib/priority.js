// Priority, for teams that use it (Settings > Workflow > Use Priority): 1 urgent to 4 nice to have.

export const PRIORITIES = [
  { value: 1, label: 'Urgent' },
  { value: 2, label: 'Normal' },
  { value: 3, label: 'Can wait' },
  { value: 4, label: 'Nice to have' },
];

export const priorityLabel = (p) => PRIORITIES.find((x) => x.value === p)?.label || '';

/** Whether an item is priority 4, or sits under one (a nice-to-have story takes its tasks with it). */
export function isNiceToHave(item, byId) {
  for (let cur = item, n = 0; cur && n < 12; cur = byId.get(cur.parentId), n++) if (cur.priority === 4) return true;
  return false;
}

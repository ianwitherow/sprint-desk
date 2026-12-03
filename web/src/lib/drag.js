// Dragging work items between the tree, the sprint pane, the Now/Next lanes, Focus and item links.

export const DRAG_TYPE = 'application/x-sprint-desk-item';

/** Starts a drag of a work item. `from` is where it came from: 'tree', 'pane', 'now', 'next', 'focus' or 'link'. */
/** `ids` (optional) is every item travelling together when several checked rows are dragged; `id` is the row grabbed. */
export function dragItem(e, id, from, ids) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ id, from, ...(ids?.length > 1 ? { ids } : {}) }));
  // Drop targets can only read type names during dragover, so the source and the grabbed item travel in them too.
  e.dataTransfer.setData(`${DRAG_TYPE}-from-${from}`, '');
  e.dataTransfer.setData(`${DRAG_TYPE}-id-${id}`, '');
  e.dataTransfer.effectAllowed = 'move';
}
export const isItemDrag = (e) => e.dataTransfer.types.includes(DRAG_TYPE);
export const isDragFrom = (e, from) => e.dataTransfer.types.includes(`${DRAG_TYPE}-from-${from}`);
/** The grabbed item's id, readable during dragover (unlike the drag's data). */
export function dragIdOf(e) {
  const t = [...e.dataTransfer.types].find((x) => x.startsWith(`${DRAG_TYPE}-id-`));
  return t ? Number(t.slice(DRAG_TYPE.length + 4)) || null : null;
}
export function readDrag(e) {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
  } catch {
    return null;
  }
}

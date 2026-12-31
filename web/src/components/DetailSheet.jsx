import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, CloudUpload, Copy, Download, ExternalLink, Eye, EyeOff, File, FileText, Folder, GitBranch, GripVertical, Hash, Hourglass, Link2, ListTree, Loader2, Maximize2, MessageSquare, Minimize2, MoreHorizontal, Paperclip, Pin, PinOff, Presentation, RefreshCw, Sheet, SquareArrowOutUpRight, X } from 'lucide-react';
import { useAttach, useOnTest, useStages, useWorkItem } from '../lib/api.js';
import { branchName, copyText, cx, displayName, fmtSize, load, pastedFiles, sanitize, save, timeAgo } from '../lib/util.js';
import { useStable } from '../lib/stable.js';
import { openInNewTab, opensItem } from '../lib/newTab.js';
import { InPanel } from '../lib/unsaved.js';
import { REPRO_STEPS, isDone, mainTextOf } from '../lib/workitems.js';
import { Avatar, Button, CopyId, Empty, IconButton, SectionLabel, Skeleton, Tip, Truncate, TypeIcon, useApp } from './ui.jsx';
import { attachmentFile, fileIcon, imageFile, openPreview, previewClick } from './Preview.jsx';
import { AssigneeMenu, ItemContextMenu } from './ItemContextMenu.jsx';
import { dragItem } from '../lib/drag.js';
import { IterationMenu, MenuItem, MenuPopover } from './IterationMenu.jsx';
import { ParentField } from './ParentPicker.jsx';
import { PriorityMenu } from './Priority.jsx';
import { PointsMenu, takesPoints } from './Points.jsx';
import { StateAction, StateMenu } from './StateMenu.jsx';
import { SessionsSection } from './Sessions.jsx';
import { OnTest, PrList, StageBadge } from './PullRequests.jsx';
import { shippingOf, tracksStages } from '../lib/stages.js';
import { ItemWork } from './WorkLog.jsx';
import { DescriptionEditor, EditDescriptionButton, EditableTitle, descriptionHtml } from './EditText.jsx';
import { LogHours, TimerButton } from './Time.jsx';
import { ItemActivity } from './ItemActivity.jsx';
import { fmtHM, fmtHours, itemKey, useWeekTotals } from '../lib/time.js';
import { useIsMobile } from '../lib/media.js';

const KIND = {
  document: { icon: FileText, color: '#4285f4', label: 'Google Doc' },
  spreadsheet: { icon: Sheet, color: '#0f9d58', label: 'Google Sheet' },
  presentation: { icon: Presentation, color: '#f4b400', label: 'Google Slides' },
  form: { icon: FileText, color: '#7248b9', label: 'Google Form' },
  folder: { icon: Folder, color: '#8a8f98', label: 'Drive folder' },
  file: { icon: File, color: '#8a8f98', label: 'Drive file' },
};

function useDropTarget(onFile, disabled) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const handlers = disabled
    ? {}
    : {
        onDragEnter: (e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          depth.current++;
          setOver(true);
        },
        onDragOver: (e) => e.dataTransfer.types.includes('Files') && e.preventDefault(),
        onDragLeave: () => {
          depth.current = Math.max(0, depth.current - 1);
          if (!depth.current) setOver(false);
        },
        onDrop: (e) => {
          e.preventDefault();
          depth.current = 0;
          setOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onFile(f);
        },
      };
  return [over, handlers];
}

function useUpload(itemId, extra) {
  const attach = useAttach();
  const [busy, setBusy] = useState(null);
  const upload = (file) => {
    setBusy(file.name);
    attach.mutate(
      { id: itemId, file, ...extra },
      {
        onSuccess: () => toast.success(`Attached ${file.name}`, { description: `Added to work item #${itemId} in Azure DevOps` }),
        onError: (e) => toast.error('Upload failed', { description: e.message }),
        onSettled: () => setBusy(null),
      },
    );
  };
  return [busy, upload];
}

function FilePickButton({ onFile, children, variant = 'default' }) {
  const input = useRef(null);
  return (
    <>
      <Button variant={variant} size="sm" onClick={() => input.current.click()}>
        {children}
      </Button>
      <input ref={input} type="file" hidden onChange={(e) => e.target.files?.[0] && (onFile(e.target.files[0]), (e.target.value = ''))} />
    </>
  );
}

function DriveCard({ link, itemId }) {
  const [busy, upload] = useUpload(itemId, { driveId: link.fileId, driveUrl: link.url });
  const canAttach = link.kind !== 'folder' && !useApp().readOnly;
  const [over, drop] = useDropTarget(upload, !canAttach || !!busy);
  const kind = KIND[link.kind] || KIND.file;
  const Icon = kind.icon;
  const attached = link.attachments.length > 0;

  return (
    <div
      {...drop}
      className={cx(
        'relative overflow-hidden rounded-xl border p-4 transition-all',
        over ? 'scale-[1.01] border-accent-text bg-accent-soft' : attached ? 'border-ok/35 bg-ok-soft/40' : 'border-line bg-raised',
      )}
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ background: `color-mix(in srgb, ${kind.color} 16%, transparent)`, color: kind.color }}>
          <Icon size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-ink">{link.label || `Untitled ${kind.label}`}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-3">
            <span>{kind.label}</span>·<span>from {link.sources.join(', ')}</span>·
            <a href={link.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent-text hover:underline">
              Open in Drive <ExternalLink size={11} />
            </a>
          </div>
        </div>
        {canAttach && (
          <span className={cx('flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold', attached ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn')}>
            {attached ? <Check size={12} strokeWidth={3} /> : <Paperclip size={12} />}
            {attached ? 'Attached' : 'Needs a copy'}
          </span>
        )}
      </div>

      {attached && (
        <ul className="mt-3 space-y-1 border-t border-ok/20 pt-3">
          {link.attachments.map((a, i, all) => {
            const files = all.map(attachmentFile);
            return (
              <li key={a.url} className="group/file flex items-center gap-2 text-[13px]">
                <Check size={14} className="shrink-0 text-ok" />
                <Truncate as="a" href={files[i].download} onClick={(e) => previewClick(e, files, i)} className="min-w-0 text-ink hover:text-accent-text">{a.name}</Truncate>
                <span className="text-[11.5px] text-ink-3">{fmtSize(a.size)}</span>
                <DownloadButton file={files[i]} />
              </li>
            );
          })}
        </ul>
      )}

      {canAttach && (
        <div className={cx('mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t pt-3', attached ? 'border-ok/20' : 'border-line')}>
          {link.exports.length > 0 && (
            <div className="flex shrink-0 items-center gap-2">
              <Step n={1} />
              <span className="text-[12px] font-medium text-ink-2">Download</span>
              {link.exports.map((x) => (
                <Tip key={x.label} content="Downloads through your browser's Google login">
                  <Button size="sm" href={x.url}>
                    <Download size={13} /> {x.label}
                  </Button>
                </Tip>
              ))}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <Step n={link.exports.length ? 2 : 1} />
            {busy ? (
              <span className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <Loader2 size={14} className="animate-spin" /> Uploading {busy}...
              </span>
            ) : (
              <>
                <span className="text-[12px] font-medium text-ink-2">{attached ? 'Replace' : 'Attach'}</span>
                <FilePickButton onFile={upload} variant={attached ? 'default' : 'primary'}>
                  <CloudUpload size={13} /> Choose file
                </FilePickButton>
                <span className="text-[11.5px] text-ink-3">or drop it on this card</span>
              </>
            )}
          </div>
        </div>
      )}

      <AnimatePresence>
        {over && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none absolute inset-0 flex items-center justify-center bg-accent-soft/90 text-[14px] font-semibold text-accent-text"
          >
            <CloudUpload size={18} className="mr-2" /> Drop to attach to #{itemId}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Repro Steps worth showing: not a repeat of the description, and not a placeholder ("." where the process requires the field). */
function hasRepro(item) {
  const html = item.reproSteps || '';
  if (!html.trim() || html.trim() === (item.description || '').trim()) return false;
  return hasText(html);
}

/** Rich text with something in it: words or a picture, not a placeholder ("."). */
function hasText(html) {
  const text = String(html || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ');
  return /[\p{L}\p{N}]/u.test(text) || /<img/i.test(html || '');
}

/** A file row's download button, shown on hover: skips the preview. */
function DownloadButton({ file }) {
  return (
    <Tip content="Download" icon>
      <a
        href={file.download}
        download={file.name}
        aria-label={`Download ${file.name}`}
        className="flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-3 opacity-0 transition-opacity group-hover/file:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100"
      >
        <Download size={14} />
      </a>
    </Tip>
  );
}

function Step({ n }) {
  return <span className="flex size-5 items-center justify-center rounded-full border border-line-strong font-mono text-[10.5px] font-semibold text-ink-2">{n}</span>;
}

function Section({ title, count, children, right, className }) {
  return (
    <section className={cx('mt-8', className)}>
      <SectionLabel right={right} baseline className="mb-3">
        {title}
        {count != null && <span className="rounded-full bg-sunken px-1.5 py-px font-mono text-[10.5px] tracking-normal text-ink-2">{count}</span>}
      </SectionLabel>
      {children}
    </section>
  );
}

function Attachments({ item }) {
  const { readOnly } = useApp();
  const [busy, upload] = useUpload(item.id, {});
  const [over, drop] = useDropTarget(upload, !!busy || readOnly);
  const ref = useRef(null);
  // Pasting a file (a screenshot, say) on the card attaches it, unless it goes into a text field: the description
  // takes a pasted picture itself. Only on the card, or with nothing focused, so a paste elsewhere on the page doesn't
  // upload to this item.
  const onPaste = useStable((e) => {
    const t = e.target;
    if (readOnly || t.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (t !== document.body && !ref.current?.closest('aside')?.contains(t)) return;
    const files = pastedFiles(e);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(upload);
  });
  useEffect(() => {
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [onPaste]);
  const others = item.attachments.filter((a) => !a.driveFileId);
  const files = others.map(attachmentFile);
  // A read-only token can't attach: the files there are, or nothing.
  if (readOnly && !others.length) return null;
  return (
    <Section title="Attachments" count={others.length || null}>
      {others.length > 0 && (
        <ul className="mb-3 divide-y divide-line overflow-hidden rounded-xl border border-line">
          {others.map((a, i) => {
            const Icon = fileIcon(a.name);
            // Click previews anything the browser can show (images, PDFs, video, text); the rest downloads.
            return (
              <li key={a.url} className="group/file flex items-center gap-3 bg-raised py-1 pr-1.5 pl-3 text-[13px]">
                <Icon size={14} className="shrink-0 text-ink-3" />
                <Truncate as="a" href={files[i].download} onClick={(e) => previewClick(e, files, i)} className="min-w-0 flex-1 hover:text-accent-text">{a.name}</Truncate>
                <span className="text-[11.5px] text-ink-3">{fmtSize(a.size)}</span>
                <DownloadButton file={files[i]} />
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && (
      <div
        ref={ref}
        {...drop}
        className={cx(
          'flex items-center justify-center gap-3 rounded-xl border-[1.5px] border-dashed px-4 py-4 text-[12.5px] transition-colors',
          over ? 'border-accent-text bg-accent-soft text-accent-text' : 'border-line-strong text-ink-3',
        )}
      >
        {busy ? (
          <>
            <Loader2 size={15} className="animate-spin" /> Uploading {busy}...
          </>
        ) : (
          <>
            <CloudUpload size={16} /> Drop or paste a file to attach it, or
            <FilePickButton onFile={upload}>Choose file</FilePickButton>
          </>
        )}
      </div>
      )}
    </Section>
  );
}

function Body({ item, onOpen }) {
  const { config, types, focusLane, focusInherited, pin, unpin, sessionsIdx, dev, readOnly, time } = useApp();
  // The item whose description is being edited (so moving to another item leaves editing).
  const [editingDesc, setEditingDesc] = useState(null);
  // Its form keeps the text in Repro Steps (a Bug, usually): that's the section to edit.
  const reproMain = mainTextOf(types, item.type) === REPRO_STEPS;
  // Description stays offered where the form has it too; where it doesn't, it shows only when it has text.
  const showDesc = !reproMain || !!item.description || !!types?.[item.type]?.texts?.includes('System.Description');
  // How far its work has gone (Settings > Shipping), for the pill by its number and the pull requests' chips.
  const stages = useStages(tracksStages(config) ? [item.id] : []).data?.[item.id];
  // The test environments its work is on right now, with links to them.
  const onTest = useOnTest(shippingOf(config).tests?.length ? [item.id] : []).data?.[item.id];
  const [hideDoneKids, setHideDoneKids] = useState(() => load('childrenHideDone', false));
  const doneKids = item.children.filter((c) => isDone(types, c)).length;
  const shownKids = hideDoneKids ? item.children.filter((c) => !isDone(types, c)) : item.children;
  // Work item references in the text (#1234) open here; Ctrl/Cmd/Shift-click or middle-click keep the browser's new tab.
  const openRef = (e) => {
    // An image in a description or comment opens the preview, with every image on the item to step through.
    const img = e.target.closest?.('.rich img');
    if (img && e.button === 0) {
      const root = e.currentTarget.closest('.paper-scroll') || e.currentTarget;
      const imgs = [...root.querySelectorAll('.rich img')];
      e.preventDefault();
      openPreview(imgs.map(imageFile), imgs.indexOf(img));
      return;
    }
    const a = e.target.closest('a[data-wi]');
    if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    onOpen(Number(a.dataset.wi));
  };
  const lane = focusLane?.get(item.id);
  const cover = !lane ? focusInherited?.get(item.id) : null;
  const weekTotals = useWeekTotals();
  const rowMeta = (i) => ({ kind: 'item', id: i.id, title: i.title, type: i.type });
  const openChildren = item.children.filter((c) => !/^(done|closed|removed|cancelled)$/i.test(c.state));
  const logTargets = [
    { key: itemKey(item.id), label: `${item.title} (#${item.id})`, title: item.title, meta: rowMeta(item) },
    ...openChildren.map((c) => ({ key: itemKey(c.id), label: `  ${c.title} (#${c.id})`, title: c.title, meta: rowMeta(c) })),
  ];
  const familyHours = logTargets.reduce((a, t) => a + (weekTotals.get(t.key) || 0), 0);
  const branch = branchName(config, item);
  const [copyOpen, setCopyOpen] = useState(false);
  const [laneOpen, setLaneOpen] = useState(false);
  const copy = async (text, label) => {
    try {
      await copyText(text);
      toast.success(`Copied ${label}`, { description: text });
    } catch {
      toast.error('Clipboard unavailable');
    }
  };
  const meta = [
    [
      'State',
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <StateMenu item={item} showChevron />
        <StateAction item={item} />
      </span>,
    ],
    ['Assigned', <AssigneeMenu item={item} />],
    ['Iteration', <IterationMenu item={item} />],
    ['Parent', <ParentField item={item} />],
    item.effort != null && ['Effort', item.effort],
    item.remainingWork != null && ['Remaining', `${item.remainingWork}h`],
    // Only for teams that use Priority (Settings > Board); otherwise it's a default nobody chose.
    config?.usePriority && item.priority != null && ['Priority', <PriorityMenu item={item} />],
    config?.useStoryPoints && takesPoints(item) && ['Story points', <PointsMenu item={item} />],
    item.createdDate && ['Created', <Tip content={`${new Date(item.createdDate).toLocaleString()}${item.createdBy ? ` by ${displayName(item.createdBy)}` : ''}`}><span>{timeAgo(item.createdDate)}{item.createdBy && ` · ${displayName(item.createdBy).split(' ')[0]}`}</span></Tip>],
    ['Updated', <Tip content={new Date(item.changedDate).toLocaleString()}><span>{timeAgo(item.changedDate)} · {displayName(item.changedBy).split(' ')[0]}</span></Tip>],
  ].filter(Boolean);
  const unattached = item.driveLinks.filter((l) => !l.attachments.length && l.kind !== 'folder').length;

  return (
    <>
      {/* Right-click gives the item's menu, as on a row. */}
      <ItemContextMenu item={item}>
      <div className="flex items-center gap-1 text-[12px] font-medium text-ink-3">
        {/* The handle for dragging the item out (onto Now, Next, a sprint), so the title stays selectable. */}
        <Tip content="Drag onto Now, Next or a sprint">
          <span
            draggable
            onDragStart={(e) => dragItem(e, item.id, 'link')}
            className="group/drag -ml-1.5 inline-flex cursor-grab items-center gap-1.5 rounded-md py-0.5 pr-1 pl-1.5 hover:bg-hover active:cursor-grabbing"
          >
            <TypeIcon type={item.type} size={12} />
            <span>{item.type}</span>
            <GripVertical size={12} className="opacity-0 transition-opacity group-hover/drag:opacity-100" />
          </span>
        </Tip>
        <CopyId id={item.id} />
        {/* Where its work has got to, at the far end: a status, not part of its number. */}
        <span className="ml-auto flex min-w-0 items-center gap-1.5 pl-3">
          <StageBadge stages={stages} />
          <OnTest hits={onTest} />
        </span>
      </div>
      </ItemContextMenu>
      <EditableTitle key={item.id} item={item} />
      {item.tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {item.tags.map((t) => (
            <span key={t} className="rounded-md bg-sunken px-2 py-0.5 text-[11.5px] text-ink-2">{t}</span>
          ))}
        </div>
      )}

      <dl className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-6 gap-y-4 rounded-xl border border-line bg-raised/60 p-4">
        {meta.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">{k}</dt>
            <dd className="mt-1 flex min-w-0 items-center text-[13px] text-ink">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" href={item.url}>
          Open in Azure DevOps <ExternalLink size={13} />
        </Button>
        <MenuPopover
          open={copyOpen}
          onOpenChange={setCopyOpen}
          heading="Copy"
          trigger={
            <Button>
              <Copy size={13} /> Copy <ChevronDown size={13} className="-mr-0.5 text-ink-3" />
            </Button>
          }
        >
          {dev && (
            <MenuItem icon={<GitBranch size={15} className="shrink-0 text-ink-3" />} hint={branch} onClick={() => (setCopyOpen(false), copy(branch, 'branch name'))}>
              Branch name
            </MenuItem>
          )}
          <MenuItem icon={<Hash size={15} className="shrink-0 text-ink-3" />} hint={`#${item.id} ${item.title}`} onClick={() => (setCopyOpen(false), copy(`#${item.id} ${item.title}`, 'reference'))}>
            Number and title
          </MenuItem>
          <MenuItem icon={<Link2 size={15} className="shrink-0 text-ink-3" />} hint="Azure DevOps link" onClick={() => (setCopyOpen(false), copy(item.url, 'link'))}>
            Link
          </MenuItem>
        </MenuPopover>
        {cover ? (
          <Tip content="Pinning a parent covers everything under it">
            <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dashed border-line-strong px-3 text-[12.5px] text-ink-3">
              <Pin size={13} /> Covered by pinned #{cover.root}
            </span>
          </Tip>
        ) : lane ? (
          // Pinned: one control that says which lane, with the item menu's own lane actions in its menu.
          <MenuPopover
            open={laneOpen}
            onOpenChange={setLaneOpen}
            heading={lane === 'now' ? 'Now' : 'Next'}
            trigger={
              <Button className="!border-accent-text/50 !bg-accent-soft !text-accent-text">
                {lane === 'now' ? <Pin size={13} /> : <Hourglass size={13} />} {lane === 'now' ? 'Now' : 'Next'} <ChevronDown size={13} className="-mr-0.5" />
              </Button>
            }
          >
            {lane === 'now' ? (
              <MenuItem icon={<Hourglass size={15} className="shrink-0 text-ink-3" />} onClick={() => (setLaneOpen(false), pin(item.id, 'next'))}>
                Add to Next
              </MenuItem>
            ) : (
              <MenuItem icon={<Pin size={15} className="shrink-0 text-ink-3" />} onClick={() => (setLaneOpen(false), pin(item.id, 'now'))}>
                Pin to Now
              </MenuItem>
            )}
            <MenuItem icon={<PinOff size={15} className="shrink-0 text-ink-3" />} onClick={() => (setLaneOpen(false), unpin(item.id))}>
              Unpin from {lane === 'now' ? 'Now' : 'Next'}
            </MenuItem>
          </MenuPopover>
        ) : (
          // Split: the button pins to Now, its arrow adds the item to Next instead.
          <span className="inline-flex">
            <Tip content="Only visible to you">
              <Button onClick={() => pin(item.id, 'now')} className="relative rounded-r-none hover:z-[1]">
                <Pin size={13} /> Pin to Now
              </Button>
            </Tip>
            <MenuPopover
              open={laneOpen}
              onOpenChange={setLaneOpen}
              align="end"
              trigger={
                <Button aria-label="More pin options" className="relative -ml-px rounded-l-none !px-1.5 hover:z-[1]">
                  <ChevronDown size={13} />
                </Button>
              }
            >
              <MenuItem icon={<Hourglass size={15} className="shrink-0 text-ink-3" />} onClick={() => (setLaneOpen(false), pin(item.id, 'next'))}>
                Add to Next
              </MenuItem>
            </MenuPopover>
          </span>
        )}
        {time && (
          <span className="flex items-center gap-1 rounded-lg border border-line-strong bg-raised px-1">
            <TimerButton rowKey={itemKey(item.id)} meta={rowMeta(item)} />
            <LogHours targets={logTargets} weekHours={familyHours}>
              <button type="button" className="h-7 rounded-md px-2 font-mono text-[12px] text-ink-2 hover:bg-hover hover:text-ink">
                {familyHours ? `${fmtHM(familyHours)} this week` : 'Log time'}
              </button>
            </LogHours>
          </span>
        )}
      </div>

      {/* Notes, branches and the work log are developer features (Settings > Developer). */}
      {dev && <ItemWork item={item} />}

      {dev && item.prIds?.length > 0 && (
        <Section title="Pull requests" count={item.prIds.length}>
          <PrList ids={item.prIds} stages={stages} />
        </Section>
      )}

      <SessionsSection entries={sessionsIdx?.get(item.id)} itemId={item.id} />

      {item.driveLinks.length > 0 && (
        <Section
          title="Google Drive files"
          count={item.driveLinks.length}
          right={unattached ? <span className="text-[11.5px] text-warn">{unattached === 1 ? '1 file still needs' : `${unattached} files still need`} a copy attached for Claude to read</span> : <span className="text-[11.5px] text-ok">All attached</span>}
        >
          <div className="space-y-3">
            {item.driveLinks.map((l) => (
              <DriveCard key={l.fileId} link={l} itemId={item.id} />
            ))}
          </div>
        </Section>
      )}

      {/* Where the type's form in Azure DevOps keeps its text: Repro Steps first on a Bug that shows that (with the
          description too when it has one), else the description. */}
      {reproMain && (
        <Section title="Repro steps" className="group/desc" right={editingDesc !== `${item.id}|repro` && <EditDescriptionButton label="Edit repro steps" onClick={() => setEditingDesc(`${item.id}|repro`)} />}>
          {editingDesc === `${item.id}|repro` ? (
            <DescriptionEditor item={item} repro onDone={() => setEditingDesc(null)} />
          ) : hasText(item.reproSteps) ? (
            <div className="rich text-[14px]" onClick={openRef} dangerouslySetInnerHTML={{ __html: descriptionHtml(item, true) }} />
          ) : readOnly ? (
            <p className="text-ink-3 italic">No repro steps.</p>
          ) : (
            <button type="button" onClick={() => setEditingDesc(`${item.id}|repro`)} className="text-ink-3 italic hover:text-ink hover:underline">
              Add repro steps
            </button>
          )}
        </Section>
      )}
      {(showDesc || editingDesc === item.id) && (
      <Section title="Description" className="group/desc" right={editingDesc !== item.id && <EditDescriptionButton onClick={() => setEditingDesc(item.id)} />}>
        {editingDesc === item.id ? (
          <DescriptionEditor item={item} onDone={() => setEditingDesc(null)} />
        ) : item.description ? (
          <div className="rich text-[14px]" onClick={openRef} dangerouslySetInnerHTML={{ __html: descriptionHtml(item) }} />
        ) : readOnly ? (
          <p className="text-ink-3 italic">No description.</p>
        ) : (
          <button type="button" onClick={() => setEditingDesc(item.id)} className="text-ink-3 italic hover:text-ink hover:underline">
            Add a description
          </button>
        )}
      </Section>
      )}
      {item.acceptanceCriteria && (
        <Section title="Acceptance criteria">
          <div className="rich rounded-xl border-l-[3px] border-accent bg-raised/60 py-3 pr-4 pl-4 text-[14px]" onClick={openRef} dangerouslySetInnerHTML={{ __html: sanitize(item.acceptanceCriteria, { refs: true }) }} />
        </Section>
      )}
      {/* Skipped when it only repeats the description, or holds a placeholder ("." where the process requires the field). */}
      {!reproMain && hasRepro(item) && (
        <Section title="Repro steps">
          <div className="rich text-[14px]" onClick={openRef} dangerouslySetInnerHTML={{ __html: sanitize(item.reproSteps, { refs: true }) }} />
        </Section>
      )}

      {item.children.length > 0 && (
        <Section
          title="Children"
          count={item.children.length}
          right={
            doneKids > 0 && (
              <button
                type="button"
                onClick={() => setHideDoneKids((v) => (save('childrenHideDone', !v), !v))}
                className="inline-flex items-baseline gap-1 text-[12px] font-medium text-ink-3 hover:text-ink"
              >
                {hideDoneKids ? <Eye size={13} className="self-center" /> : <EyeOff size={13} className="self-center" />}
                {hideDoneKids ? `Show ${doneKids} done` : 'Hide done'}
              </button>
            )
          }
        >
          {shownKids.length ? (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
            {shownKids.map((c) => (
              <ItemContextMenu key={c.id} item={c}>
              <li className="grid grid-cols-[minmax(0,1fr)_150px_24px] items-center gap-3 bg-raised pr-3 text-[13px] hover:bg-hover">
                <button type="button" {...opensItem(c.id)} onClick={() => onOpen(c.id)} className="grid min-w-0 grid-cols-[22px_64px_minmax(0,1fr)] items-center gap-3 py-2 pl-3 text-left">
                  <TypeIcon type={c.type} size={11} />
                  <span className="wi-id font-mono text-[11.5px] text-ink-2">{c.id}</span>
                  <Truncate className="">{c.title}</Truncate>
                </button>
                <StateMenu item={c} className="max-w-full" />
                <Avatar person={c.assignedTo} size={22} />
              </li>
              </ItemContextMenu>
            ))}
          </ul>
          ) : (
            <div className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-ink-3">All done.</div>
          )}
        </Section>
      )}

      <Attachments item={item} />

      <Section title="Discussion" count={item.comments.length}>
        {item.comments.length ? (
          <ol className="space-y-5">
            {item.comments.map((c) => (
              <li key={c.id} className="grid grid-cols-[28px_minmax(0,1fr)] gap-3">
                <Avatar person={{ displayName: c.author }} size={28} ring={false} />
                <div className="min-w-0">
                  <div className="text-[12.5px]">
                    <span className="font-semibold text-ink">{displayName(c.author)}</span>
                    <Tip content={new Date(c.date).toLocaleString()}>
                      <span className="ml-2 text-ink-3">{timeAgo(c.date)}</span>
                    </Tip>
                  </div>
                  <div className="rich mt-1 text-[13.5px]" onClick={openRef} dangerouslySetInnerHTML={{ __html: sanitize(c.html, { refs: true }) }} />
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="flex items-center gap-2 text-ink-3"><MessageSquare size={14} /> No comments yet.</p>
        )}
      </Section>

      <ItemActivity item={item} />
    </>
  );
}

/** "Back to #12 Title", for the card's Back and Forward. */
const trailLabel = (verb, id, title) => `${verb} #${id}${title ? ` ${title.length > 60 ? `${title.slice(0, 60)}...` : title}` : ''}`;

const SHEET_SPRING = { type: 'spring', stiffness: 420, damping: 38 };

export function DetailSheet({ id, onClose, onOpen, full, onToggleFull, trail }) {
  const q = useWorkItem(id);
  const item = q.data;
  const { showInTree } = useApp();
  // Deleted in Azure DevOps while it was open: it's already out of the lists (useWorkItem), so the card goes too.
  const gone = q.isError && q.error?.status === 404 && !!item;
  useEffect(() => {
    if (!gone) return;
    toast(`#${id} was deleted in Azure DevOps`, { description: item.title });
    onClose();
  }, [gone]);
  // A phone gets the item full screen, rising from the bottom, with just the nearest parent in its header.
  const mobile = useIsMobile();
  const ancestors = mobile ? item?.ancestors.slice(-1) : item?.ancestors;
  // Full screen and back: the panel's box grows or shrinks (a layout animation, which scales it), while what's inside
  // (the header's two ends, the item) only slides to its new place at its new size, so nothing is stretched or shows the
  // full-screen margins squeezed into the card. Corners and shadow ease with it.
  const whole = full || mobile;
  const frame = { borderRadius: whole ? 0 : 16, boxShadow: `0 24px 80px -12px rgba(0,0,0,${whole ? 0 : 0.45})` };
  return (
    <AnimatePresence>
      {id && (
        <motion.aside
          key="sheet"
          initial={mobile ? { y: 40, opacity: 0, ...frame } : { x: 40, opacity: 0, ...frame }}
          animate={mobile ? { y: 0, opacity: 1, ...frame } : { x: 0, opacity: 1, ...frame }}
          exit={mobile ? { y: 40, opacity: 0 } : { x: 40, opacity: 0 }}
          transition={SHEET_SPRING}
          aria-label="Work item details"
          layout
          className={cx(
            'paper fixed z-40 flex flex-col overflow-hidden border-line-strong bg-panel',
            whole ? 'inset-0 border-0 pt-[env(safe-area-inset-top)]' : 'top-[64px] right-3 bottom-3 w-[min(760px,calc(100vw-24px))] border',
          )}
        >
          <div className="flex items-center gap-2 border-b border-line bg-panel/95 px-4 py-2.5 backdrop-blur max-md:gap-1 max-md:pr-2 max-md:pl-3">
            {/* Only once you've opened more than one item from here. */}
            {trail && (
              <motion.span layout="position" transition={SHEET_SPRING} className="-ml-1.5 flex shrink-0 items-center">
                <IconButton label={trail.back ? trailLabel('Back to', trail.back, trail.titleOf(trail.back)) : 'Back'} onClick={() => trail.go(-1)} disabled={!trail.back} className="disabled:pointer-events-none disabled:opacity-35">
                  <ArrowLeft size={15} />
                </IconButton>
                <IconButton label={trail.forward ? trailLabel('Forward to', trail.forward, trail.titleOf(trail.forward)) : 'Forward'} onClick={() => trail.go(1)} disabled={!trail.forward} className="disabled:pointer-events-none disabled:opacity-35">
                  <ArrowRight size={15} />
                </IconButton>
                <span className="mx-1 h-5 w-px bg-line" />
              </motion.span>
            )}
            <motion.nav layout="position" transition={SHEET_SPRING} aria-label="Parents" className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[12.5px]">
              {ancestors?.map((a, i) => (
                <span key={a.id} className="flex min-w-0 items-center gap-1">
                  {i > 0 && <ChevronRight size={13} className="shrink-0 text-ink-3" />}
                  {/* Like any item link: right-click for its menu, drag onto Now, Next or a sprint. */}
                  <ItemContextMenu item={a}>
                    <button
                      type="button"
                      draggable
                      onDragStart={(e) => dragItem(e, a.id, 'link')}
                      {...opensItem(a.id)}
                      onClick={() => onOpen(a.id)}
                      className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <TypeIcon type={a.type} size={10} />
                      <Truncate className="max-w-[220px]">{a.title}</Truncate>
                    </button>
                  </ItemContextMenu>
                </span>
              ))}
            </motion.nav>
            <motion.span layout="position" transition={SHEET_SPRING} className="flex shrink-0 items-center gap-2 max-md:gap-1">
            <IconButton label="Refresh" onClick={() => q.refetch()} disabled={q.isFetching}>
              <RefreshCw size={15} className={cx(q.isFetching && 'animate-spin')} />
            </IconButton>
            {item && (
              <ItemContextMenu item={item}>
                <IconButton
                  label="More actions"
                  // Opens the right-click menu under the button, so the panel has every item action.
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    e.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom + 4 }));
                  }}
                >
                  <MoreHorizontal size={16} />
                </IconButton>
              </ItemContextMenu>
            )}
            {/* Item actions above (refresh, the menu), then where to see it: the tree, full screen, a tab of its own. */}
            {showInTree && (
              <IconButton label="View in tree (Shift+T)" onClick={() => showInTree(id)}>
                <ListTree size={16} />
              </IconButton>
            )}
            {!mobile && (
              <>
                <IconButton label={full ? 'Exit full screen (f)' : 'Full screen (f)'} onClick={onToggleFull}>
                  {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </IconButton>
                <IconButton label="Open in new tab" onClick={() => openInNewTab(id)}>
                  <SquareArrowOutUpRight size={15} />
                </IconButton>
                <span className="mx-1 h-5 w-px bg-line" />
              </>
            )}
            <IconButton label="Close (Esc)" onClick={onClose} className="max-md:size-10">
              <X size={mobile ? 20 : 17} />
            </IconButton>
            </motion.span>
          </div>
          <motion.div layoutScroll className={cx('paper-scroll min-h-0 flex-1 overflow-y-auto pt-6 pb-16 max-md:px-4 max-md:pt-5 max-md:pb-[calc(48px+env(safe-area-inset-bottom))]', full ? 'px-[max(28px,calc((100vw-960px)/2))]' : 'px-7')}>
            {q.isLoading ? (
              <div className="space-y-4">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-8 w-4/5" />
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-40 w-full" />
              </div>
            ) : q.isError ? (
              <Empty title={`Couldn't load #${id}`}>{q.error.message}</Empty>
            ) : (
              <motion.div key={item.id} layout="position" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, layout: SHEET_SPRING }}>
                {/* Its editors' drafts hold the panel open (lib/unsaved.js). */}
                <InPanel.Provider value={true}>
                  <Body item={item} onOpen={onOpen} />
                </InPanel.Provider>
              </motion.div>
            )}
          </motion.div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

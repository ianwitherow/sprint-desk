// Files previewed in the app: images, PDFs, video, audio and text, with arrows between them and Download. Opened from
// anywhere with openPreview(files, index); <PreviewHost /> (mounted once in App) shows it.
import { useEffect, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Film, Image as ImageIcon, Music, Paperclip, X } from 'lucide-react';
import { attachmentUrl } from '../lib/api.js';
import { cx } from '../lib/util.js';
import { Tip, useLinger } from './ui.jsx';

const KINDS = {
  image: /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i,
  pdf: /\.pdf$/i,
  video: /\.(mp4|webm|m4v|mov|ogv)$/i,
  audio: /\.(mp3|wav|m4a|aac|oga|ogg|flac)$/i,
  text: /\.(txt|log|csv|tsv|json|md|xml|ya?ml|sql|ini|cfg|config|conf|cs|js|jsx|ts|tsx|css|html?|ps1|sh|bat|py|diff|patch)$/i,
};
/** What a file name can be previewed as, or null (Word, Excel, zip...: those download). */
export const previewKind = (name) => Object.keys(KINDS).find((k) => KINDS[k].test(name || '')) || null;
const KIND_ICON = { image: ImageIcon, pdf: FileText, video: Film, audio: Music, text: FileText };
export const fileIcon = (name) => KIND_ICON[previewKind(name)] || Paperclip;

/** An Azure DevOps attachment ({ url, name }) as a preview entry: shown inline, downloaded under its own name. */
export const attachmentFile = (a) => ({ name: a.name, kind: previewKind(a.name), src: attachmentUrl(a.url), download: attachmentUrl(a.url, a.name) });

/** An <img> in a description or comment as a preview entry. Its src is already the app's attachment proxy for ADO images. */
export function imageFile(img) {
  const src = img.getAttribute('src') || '';
  let ado = null;
  let name = '';
  try {
    const u = new URL(src, location.origin);
    if (u.pathname === '/api/attachment') ado = u.searchParams.get('url');
    name = (ado && new URL(ado).searchParams.get('fileName')) || '';
  } catch {
    // A src that isn't a URL keeps the defaults.
  }
  name ||= img.getAttribute('alt') || 'image.png';
  return { name, kind: 'image', src, download: ado ? attachmentUrl(ado, name) : src };
}

let state = null;
const subs = new Set();
const set = (s) => {
  state = s;
  subs.forEach((f) => f());
};
const subscribe = (f) => (subs.add(f), () => subs.delete(f));

/** Opens the preview on files[index]. Files that can't be previewed are left out of the arrows. */
export function openPreview(files, index = 0) {
  const shown = files.filter((f) => f.kind);
  if (!shown.length) return;
  set({ files: shown, index: Math.max(0, shown.indexOf(files[index])) });
}

/** A click on a file: preview it when it can be, else let the link download it. */
export function previewClick(e, files, index) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || !files[index]?.kind) return;
  e.preventDefault();
  e.stopPropagation();
  openPreview(files, index);
}

const bar = 'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-white/85 transition-colors hover:bg-white/10 hover:text-white';

export function PreviewHost() {
  const live = useSyncExternalStore(subscribe, () => state);
  // Still shown while it animates out; the arrow keys stop as soon as it closes.
  const s = useLinger(live);
  const file = s?.files[s.index];
  const many = s?.files.length > 1;
  const step = (d) => s && set({ ...s, index: (s.index + d + s.files.length) % s.files.length });

  useEffect(() => {
    if (!live || !many) return;
    // Captured first, so the views' own arrow-key shortcuts don't also act.
    const onKey = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.target.closest?.('pre, video, audio')) return;
      e.preventDefault();
      e.stopPropagation();
      step(e.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [live, s, many]);

  return (
    <Dialog.Root open={!!live} onOpenChange={(o) => !o && set(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[85] bg-black/85 backdrop-blur-sm data-[state=closed]:animate-fade-out" />
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-[86] flex flex-col outline-none data-[state=closed]:animate-sink">
          {file && (
            <>
              <div className="flex shrink-0 items-center gap-2 px-4 py-3 text-white">
                <Dialog.Title className="min-w-0 truncate text-[14px] font-medium">{file.name}</Dialog.Title>
                {many && <span className="shrink-0 font-mono text-[12px] text-white/50 tabular-nums">{s.index + 1} of {s.files.length}</span>}
                <span className="flex-1" />
                <a href={file.download} download={file.name} className={bar}>
                  <Download size={15} /> Download
                </a>
                <Tip content="Open in new tab" icon>
                  <a href={file.src} target="_blank" rel="noopener noreferrer" aria-label="Open in new tab" className={cx(bar, 'px-2.5')}>
                    <ExternalLink size={15} />
                  </a>
                </Tip>
                <Dialog.Close aria-label="Close" className={cx(bar, 'px-2.5')}>
                  <X size={17} />
                </Dialog.Close>
              </div>
              {/* Clicking the dark space around the file closes the preview. */}
              <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-4 sm:px-16" onClick={(e) => e.target === e.currentTarget && set(null)}>
                <Body key={`${s.index}:${file.src}`} file={file} close={() => set(null)} />
                {many && (
                  <>
                    <button type="button" aria-label="Previous" onClick={() => step(-1)} className="absolute top-1/2 left-3 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20">
                      <ChevronLeft size={20} />
                    </button>
                    <button type="button" aria-label="Next" onClick={() => step(1)} className="absolute top-1/2 right-3 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20">
                      <ChevronRight size={20} />
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const TEXT_LIMIT = 2 * 1024 * 1024;

function Body({ file, close }) {
  const [zoom, setZoom] = useState(false);
  const [blob, setBlob] = useState(null);
  const [text, setText] = useState(null);
  const [error, setError] = useState(null);

  // A PDF is fetched and shown from a local copy typed as PDF: the attachment's own response is locked down (no
  // scripts, no plugins) so a file can't act as a page of this app, and that would also block the browser's PDF
  // viewer. Text is fetched and shown as text, so even an HTML file only ever shows its source.
  useEffect(() => {
    if (file.kind !== 'pdf' && file.kind !== 'text') return;
    let url = null;
    let live = true;
    fetch(file.src)
      .then((r) => {
        if (!r.ok) throw new Error(`Couldn't load it (${r.status})`);
        return file.kind === 'pdf' ? r.arrayBuffer() : r.blob();
      })
      .then(async (data) => {
        if (!live) return;
        if (file.kind === 'pdf') {
          url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
          setBlob(url);
        } else {
          const t = await data.slice(0, TEXT_LIMIT).text();
          if (live) setText(data.size > TEXT_LIMIT ? `${t}\n\n... (the rest is in the download)` : t);
        }
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.src, file.kind]);

  if (error) return <div className="text-[14px] text-white/80">{error}. Download it instead.</div>;
  if (file.kind === 'image') {
    // Fits the screen; click for full size (and scroll around it), click again to fit.
    return (
      <div className={cx('max-h-full max-w-full', zoom ? 'overflow-auto' : 'flex items-center justify-center overflow-hidden')} onClick={(e) => e.target === e.currentTarget && close()}>
        <img
          src={file.src}
          alt={file.name}
          onClick={() => setZoom((z) => !z)}
          className={cx('rounded-md bg-white/5 shadow-2xl', zoom ? 'max-w-none cursor-zoom-out' : 'max-h-[calc(100vh-88px)] max-w-full cursor-zoom-in object-contain')}
        />
      </div>
    );
  }
  if (file.kind === 'pdf') return blob ? <iframe src={blob} title={file.name} className="h-full w-full max-w-5xl rounded-md bg-white" /> : <Loading />;
  if (file.kind === 'video') return <video src={file.src} controls autoPlay className="max-h-full max-w-full rounded-md" />;
  if (file.kind === 'audio') return <audio src={file.src} controls autoPlay className="w-[min(480px,100%)]" />;
  if (file.kind === 'text')
    return text == null ? <Loading /> : <pre className="h-full w-full max-w-5xl overflow-auto rounded-md bg-panel p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink">{text}</pre>;
  return null;
}

const Loading = () => <div className="text-[13px] text-white/60">Loading...</div>;

import { useState } from 'react';
import { toast } from 'sonner';
import { uploadImage } from './api.js';
import { pastedFiles } from './util.js';

const IMAGE = /^image\//;

/**
 * Pictures pasted or dropped into a Markdown textarea (`ref`, whose text `setText` sets). Each goes in where the cursor
 * is, on a line of its own, as "Uploading..." until Azure DevOps has it, then as an image pointing at the upload (saved
 * as an <img>, as pasting into Azure DevOps' own editor does). The upload sits in the project's attachments, so the
 * item needn't exist yet. `after(el)` runs once the text is in, to resize the box.
 * Returns [uploading, handlers]: how many are still on their way (saving should wait), and props for the textarea.
 */
export function useImagePaste(ref, setText, after) {
  const [uploading, setUploading] = useState(0);
  const add = (files) => {
    const el = ref.current;
    if (!el) return;
    const [start, end] = [el.selectionStart, el.selectionEnd];
    const jobs = files.map((file) => ({ file, tag: `![Uploading ${file.name}...]()` }));
    const v = el.value;
    const text = (start > 0 && v[start - 1] !== '\n' ? '\n' : '') + jobs.map((j) => j.tag).join('\n') + (end < v.length && v[end] !== '\n' ? '\n' : '');
    setText((d) => d.slice(0, start) + text + d.slice(end));
    requestAnimationFrame(() => {
      el.setSelectionRange(start + text.length, start + text.length);
      after?.(el);
    });
    for (const { file, tag } of jobs) {
      setUploading((n) => n + 1);
      const alt = file.name.replace(/\.\w+$/, '').replace(/[[\]]/g, '');
      uploadImage(file)
        .then(
          (up) => setText((d) => d.replace(tag, () => `![${alt}](${up.url.replace(/[ ()]/g, encodeURIComponent)})`)),
          (e) => {
            setText((d) => d.replace(tag, ''));
            toast.error(`Couldn't upload ${file.name}`, { description: e.message });
          },
        )
        .finally(() => setUploading((n) => n - 1));
    }
  };
  const handlers = {
    onPaste: (e) => {
      const files = pastedFiles(e, IMAGE);
      if (!files.length) return;
      e.preventDefault();
      add(files);
    },
    onDragOver: (e) => e.dataTransfer.types.includes('Files') && e.preventDefault(),
    onDrop: (e) => {
      const files = [...e.dataTransfer.files].filter((f) => IMAGE.test(f.type));
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      add(files);
    },
  };
  return [uploading, handlers];
}

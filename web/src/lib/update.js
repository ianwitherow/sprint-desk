import { toast } from 'sonner';

// Telling a page that's been open across an update to reload. The server sends the build it serves with every answer
// (server.js buildId); this page knows its own from its script's hashed name. There's none in development.
const mine = document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src')?.match(/index-([\w-]+)\.js/)?.[1] || null;
let newer = null;

/** Notes the build an answer came from: a different one means Sprint Desk was updated, so offer a reload (once per build). */
export function noteBuild(id) {
  if (!mine || !id || id === mine || id === newer) return;
  newer = id;
  toast('Sprint Desk was updated', { id: 'update', duration: Infinity, action: { label: 'Reload', onClick: () => location.reload() } });
}

/** Whether a newer build is being served than this page runs. */
export const updateReady = () => !!newer;

/** This page's build, for crash details. */
export const thisBuild = () => mine || 'development';

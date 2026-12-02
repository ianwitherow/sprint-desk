import { useEffect, useState } from 'react';

/** Preview swatches only; the real palettes live in index.css under [data-scheme]. */
export const SCHEMES = [
  { id: 'ember', name: 'Ember', blurb: 'Warm umber, signal orange', light: ['#f5efe8', '#fcf8f3', '#ff6b2c'], dark: ['#100c0a', '#18120f', '#ff7a3d'] },
  { id: 'graphite', name: 'Graphite', blurb: 'Pure monochrome, no accent hue', light: ['#f2f2f1', '#fafafa', '#111111'], dark: ['#0b0b0b', '#131313', '#f2f2f2'] },
  { id: 'chartreuse', name: 'Chartreuse', blurb: 'Graphite and paper, electric lime', light: ['#f3efe6', '#fbf9f4', '#c9ef3f'], dark: ['#0c0e11', '#13161b', '#d4f25a'] },
  { id: 'tide', name: 'Tide', blurb: 'Deep slate, sea-glass cyan', light: ['#edf2f5', '#f7fafc', '#0ea5b7'], dark: ['#0a1016', '#0f1720', '#3fd6e6'] },
  { id: 'orchid', name: 'Orchid', blurb: 'Dusk plum, hot pink', light: ['#f5eff3', '#fcf8fb', '#d9468f'], dark: ['#110b10', '#191118', '#ff6fb5'] },
  { id: 'parchment', name: 'Parchment', blurb: 'Warm grey paper, serif type, sealing wax', light: ['#e4e1da', '#eeebe5', '#8b2e1f'], dark: ['#161514', '#1d1c1a', '#d9734f'] },
];

/** Background texture for any scheme. "fibers" is generated in CSS; the rest are PNGs in web/public/textures. */
export const TEXTURES = [
  { id: 'none', name: 'None' },
  { id: 'fibers', name: 'Fibers' },
  { id: 'cream-pixels', name: 'Cream pixels' },
  { id: 'cross-scratches', name: 'Cross scratches' },
  { id: 'brushed-alum', name: 'Brushed' },
  { id: 'brushed-alum-dark', name: 'Brushed, dark' },
  { id: 'dark-stripes-light', name: 'Stripes' },
  { id: 'ag-square', name: 'Ag square' },
];

const MODES = ['system', 'light', 'dark'];

/** Textures read strongest on light backgrounds; dark mode starts much fainter. Remembered per texture and mode. */
// Matches the inline script in index.html, which applies the theme before the app loads.
export const DEFAULT_TEXTURE = 'cream-pixels';
export const DEFAULT_STRENGTH = { light: 100, dark: 20 };
function strengthOf(strengths, texture, mode) {
  const v = Number(strengths?.[texture]?.[mode]);
  return v >= 10 && v <= 100 ? v : DEFAULT_STRENGTH[mode];
}

/** Same mark as the top bar logo: three falling bars and an accent dot. */
export function faviconSvg(accent) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#14171c"/><g stroke="#edebe4" stroke-width="3.2" stroke-linecap="round"><path d="M8 24V8"/><path d="M13.5 24V13" opacity=".65"/><path d="M19 24v-6" opacity=".4"/></g><circle cx="24.5" cy="21.5" r="3.2" fill="${accent}"/></svg>`;
}

function setFavicon(accent) {
  const link = document.querySelector('link[rel="icon"]');
  if (link) link.href = `data:image/svg+xml,${encodeURIComponent(faviconSvg(accent))}`;
}

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function initialPrefs() {
  const legacy = read('sd:theme');
  const mode = read('sd:mode') || (legacy === 'dark' || legacy === 'light' ? legacy : 'system');
  const scheme = read('sd:scheme');
  // Textures promoted from "added" to built-in keep the user's choice and strengths.
  const PROMOTED = { 'custom:ag-square': 'ag-square' };
  let texture = read('sd:texture');
  if (PROMOTED[texture]) texture = PROMOTED[texture];
  const textureUrl = read('sd:textureUrl');
  let strengths = {};
  try {
    strengths = JSON.parse(read('sd:textureStrengths') || '{}') || {};
  } catch {}
  for (const [from, to] of Object.entries(PROMOTED)) if (strengths[from] && !strengths[to]) strengths[to] = strengths[from];
  return {
    textureStrengths: strengths,
    texture: TEXTURES.some((t) => t.id === texture) || (texture?.startsWith('custom:') && textureUrl) ? texture : DEFAULT_TEXTURE,
    textureUrl: textureUrl || '',
    mode: MODES.includes(mode) ? mode : 'system',
    scheme: SCHEMES.some((s) => s.id === scheme) ? scheme : 'ember',
  };
}

const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function useThemePrefs() {
  const [prefs, setPrefs] = useState(initialPrefs);
  const [systemDark, setSystemDark] = useState(() => media().matches);

  useEffect(() => {
    const mq = media();
    const onChange = (e) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const dark = prefs.mode === 'dark' || (prefs.mode === 'system' && systemDark);

  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle('dark', dark);
    el.dataset.scheme = prefs.scheme;
    // Added textures aren't in the stylesheet, so their image is set directly.
    const custom = prefs.texture.startsWith('custom:');
    el.dataset.texture = custom ? 'custom' : prefs.texture;
    if (custom) el.style.setProperty('--paper-tex', `url("${prefs.textureUrl}")`);
    else el.style.removeProperty('--paper-tex');
    el.style.setProperty('--texture-strength', `${strengthOf(prefs.textureStrengths, prefs.texture, dark ? 'dark' : 'light')}%`);
    const scheme = SCHEMES.find((s) => s.id === prefs.scheme) || SCHEMES[0];
    // The tile is always dark, so use each scheme's dark-mode accent.
    setFavicon(scheme.dark[2]);
    write('sd:mode', prefs.mode);
    write('sd:scheme', prefs.scheme);
    write('sd:texture', prefs.texture);
    write('sd:textureUrl', prefs.textureUrl);
    write('sd:textureStrengths', JSON.stringify(prefs.textureStrengths));
  }, [dark, prefs]);

  return {
    ...prefs,
    dark,
    setMode: (mode) => setPrefs((p) => ({ ...p, mode })),
    setScheme: (scheme) => setPrefs((p) => ({ ...p, scheme })),
    setTexture: (texture, textureUrl = '') => setPrefs((p) => ({ ...p, texture, textureUrl })),
    strengthFor: (mode) => strengthOf(prefs.textureStrengths, prefs.texture, mode),
    setTextureStrength: (mode, value) =>
      setPrefs((p) => ({ ...p, textureStrengths: { ...p.textureStrengths, [p.texture]: { ...p.textureStrengths[p.texture], [mode]: value } } })),
    toggleDark: () => setPrefs((p) => ({ ...p, mode: dark ? 'light' : 'dark' })),
  };
}

// Shortcut hints in the platform's terms: Ctrl and Alt on Windows and Linux, Cmd (⌘) and Option (⌥) on a Mac.
// The handlers accept Ctrl or Cmd either way; this only changes what the hints say.

const platform = (typeof navigator !== 'undefined' && (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent)) || '';
export const IS_MAC = /mac|iphone|ipad|ipod/i.test(platform);

/** The modifier key as a <kbd> label: "⌘" or "Ctrl". */
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl';

/** A shortcut in text, e.g. shortcut('K') is "⌘K" on a Mac and "Ctrl+K" elsewhere. */
export const shortcut = (key) => (IS_MAC ? `⌘${key}` : `Ctrl+${key}`);

/** "Option-click" on a Mac, "Alt+click" elsewhere. */
export const altClick = IS_MAC ? 'Option-click' : 'Alt+click';

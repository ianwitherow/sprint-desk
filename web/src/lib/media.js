import { useSyncExternalStore } from 'react';

// Phones: below Tailwind's md breakpoint, so `max-md:` classes and this hook always agree.
const mql = window.matchMedia('(max-width: 767.98px)');
const subscribe = (cb) => (mql.addEventListener('change', cb), () => mql.removeEventListener('change', cb));
export const isMobileNow = () => mql.matches;

/** True on a phone-sized screen, for layouts that differ in structure rather than just in classes. */
export function useIsMobile() {
  return useSyncExternalStore(subscribe, isMobileNow);
}

// The top bar's view tabs are icons under 1440px wide, as max-[1440px]: classes are (width < 1440px).
const narrowMql = window.matchMedia('(max-width: 1439.98px)');
const subscribeNarrow = (cb) => (narrowMql.addEventListener('change', cb), () => narrowMql.removeEventListener('change', cb));

/** True while the top bar shows its view tabs as icons (their names move into tooltips). */
export function useNarrowTabs() {
  return useSyncExternalStore(subscribeNarrow, () => narrowMql.matches);
}

import { useSyncExternalStore } from 'react';

// Phones: below Tailwind's md breakpoint, so `max-md:` classes and this hook always agree.
const mql = window.matchMedia('(max-width: 767.98px)');
const subscribe = (cb) => (mql.addEventListener('change', cb), () => mql.removeEventListener('change', cb));
export const isMobileNow = () => mql.matches;

/** True on a phone-sized screen, for layouts that differ in structure rather than just in classes. */
export function useIsMobile() {
  return useSyncExternalStore(subscribe, isMobileNow);
}

import { useCallback, useRef } from 'react';

/**
 * A function that keeps its identity across renders and always calls the latest `fn` (null stays null). For handlers
 * passed to many memoized rows or put in a shared context: a new function each render re-renders every one of them.
 */
export function useStable(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  const stable = useCallback((...args) => ref.current?.(...args), []);
  return fn ? stable : fn;
}

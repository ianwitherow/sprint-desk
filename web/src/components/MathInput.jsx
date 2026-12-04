import { forwardRef, useRef } from 'react';
import { cleanMath, evalMath, isExpression } from '../lib/math.js';

// Not "(": with the value selected it replaces it and starts a bracketed sum, since "20(" would be NaN.
const OPERATORS = ['+', '-', '*', '/', 'x'];

/**
 * A number field that does sums, like YNAB's: focusing selects the value, and typing an operator while it's
 * selected appends to it ("20" then "+" reads "20+") instead of replacing it. Enter or leaving the field
 * works the sum out and shows the result. Read the value with evalMath, since a form can submit on Enter
 * before the worked-out text renders.
 */
export const MathInput = forwardRef(function MathInput({ value, onValue, onFocus, onKeyDown, onBlur, ...props }, ref) {
  const own = useRef(null);
  const setRef = (node) => {
    own.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };
  const resolve = () => {
    if (!isExpression(value)) return;
    const n = evalMath(value);
    // EPSILON nudges halves that float error leaves just short (1.005) up to the next cent.
    if (Number.isFinite(n)) onValue(String((Math.sign(n) * Math.round(Math.abs(n) * 100 * (1 + Number.EPSILON))) / 100));
  };
  return (
    <input
      ref={setRef}
      inputMode="decimal"
      autoComplete="off"
      {...props}
      value={value}
      onChange={(e) => onValue(cleanMath(e.target.value))}
      onFocus={(e) => {
        e.target.select();
        onFocus?.(e);
      }}
      onKeyDown={(e) => {
        const el = e.currentTarget;
        // Shortcuts (Ctrl+X to cut, Ctrl+- to zoom out) are left to the browser.
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
        if (plain && OPERATORS.includes(e.key) && el.value && el.selectionStart === 0 && el.selectionEnd === el.value.length) {
          e.preventDefault();
          const next = el.value + e.key;
          onValue(next);
          requestAnimationFrame(() => own.current?.setSelectionRange(next.length, next.length));
          return;
        }
        if (e.key === 'Enter') resolve();
        onKeyDown?.(e);
      }}
      onBlur={(e) => {
        resolve();
        onBlur?.(e);
      }}
    />
  );
});

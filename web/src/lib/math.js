// Arithmetic for number fields: "20+5", "8-1.5", "3*2.5", "(2+1)/2". x and × also multiply.

const OPERATOR = /[+\-*/x×÷()]/i;

/** Keeps only what can appear in an expression. */
export const cleanMath = (text) => String(text ?? '').replace(/[^\d.+\-*/()x×÷ ]/gi, '');

/** True when the text is a sum rather than a plain number (a leading minus alone doesn't count). */
export const isExpression = (text) => OPERATOR.test(String(text ?? '').trim().replace(/^-/, ''));

/**
 * The value of the text: a number, 0 when it's empty (like Number('')), or NaN when it doesn't parse.
 * A trailing operator is ignored, so "20+" is 20, and unclosed brackets are closed at the end.
 */
export function evalMath(text) {
  const s = String(text ?? '')
    .replace(/\s+/g, '')
    .replace(/[x×]/gi, '*')
    .replace(/÷/g, '/')
    .replace(/[+\-*/]+$/, '');
  if (!s) return 0;
  let i = 0;
  const factor = () => {
    if (s[i] === '-') return i++, -factor();
    if (s[i] === '+') return i++, factor();
    if (s[i] === '(') {
      i++;
      const v = expr();
      if (s[i] === ')') i++;
      return v;
    }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) throw new Error('number expected');
    i += m[0].length;
    return Number(m[0]);
  };
  const term = () => {
    let v = factor();
    while (s[i] === '*' || s[i] === '/') v = s[i++] === '*' ? v * factor() : v / factor();
    return v;
  };
  const expr = () => {
    let v = term();
    while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + term() : v - term();
    return v;
  };
  try {
    const v = expr();
    return i === s.length && Number.isFinite(v) ? v : NaN;
  } catch {
    return NaN;
  }
}

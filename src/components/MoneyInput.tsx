/**
 * Amount input that groups thousands while you type: 200000 → 200,000,
 * 16829.42 → 16,829.42. Keeps the cursor in place as commas appear.
 * The value is the formatted text; use parseMoney() to read the number.
 */
import { useLayoutEffect, useRef, type InputHTMLAttributes } from 'react';

/** Format raw typing: digits, one decimal point, max 2 decimals, grouped. */
export function groupMoney(raw: string): string {
  let s = raw.replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  const [int, dec] = s.split('.');
  const intClean = int.replace(/^0+(?=\d)/, '');
  const grouped = intClean.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return dec !== undefined ? `${grouped || '0'}.${dec}` : grouped;
}

/** Number → editable text ("200,000" or "16,829.42"); null → "". */
export function moneyText(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '';
  const fixed = Math.round(n * 100) / 100;
  return groupMoney(Number.isInteger(fixed) ? String(fixed) : fixed.toFixed(2));
}

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string;
  onChange: (formatted: string) => void;
};

export function MoneyInput({ value, onChange, ...rest }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null); // significant chars (digits/dot) left of the cursor

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || caret.current === null || document.activeElement !== el) return;
    let seen = 0;
    let pos = 0;
    while (pos < value.length && seen < caret.current) {
      if (/[\d.]/.test(value[pos])) seen++;
      pos++;
    }
    el.setSelectionRange(pos, pos);
    caret.current = null;
  }, [value]);

  return (
    <input
      {...rest}
      ref={ref}
      inputMode="decimal"
      autoComplete="off"
      value={value}
      onChange={(e) => {
        const raw = e.target.value;
        const at = e.target.selectionStart ?? raw.length;
        caret.current = raw.slice(0, at).replace(/[^\d.]/g, '').length;
        onChange(groupMoney(raw));
      }}
    />
  );
}

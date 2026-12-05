/**
 * A box to paste formatted text into (from Word, Google Docs, a web page).
 * Keeps paragraphs, headings, lists, tables and bold/italic/underline; drops
 * the rest. Saves on blur.
 */
import { useEffect, useRef, useState } from 'react';
import { Bold, Italic, Underline, List, ListOrdered, Eraser } from 'lucide-react';
import { sanitizeHtml } from '../lib/rich';

export function RichPaste({
  value,
  onCommit,
  disabled,
  placeholder,
  minHeight = 220,
}: {
  value: string | null;
  onCommit: (html: string) => void | Promise<unknown>;
  disabled?: boolean;
  placeholder?: string;
  minHeight?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [empty, setEmpty] = useState(!value);

  useEffect(() => {
    if (!focused && ref.current && ref.current.innerHTML !== (value ?? '')) {
      ref.current.innerHTML = value ?? '';
      setEmpty(!value);
    }
  }, [value, focused]);

  const commit = () => {
    setFocused(false);
    const html = sanitizeHtml(ref.current?.innerHTML ?? '');
    if (ref.current && ref.current.innerHTML !== html) ref.current.innerHTML = html;
    setEmpty(!html);
    if (html !== (value ?? '')) onCommit(html);
  };

  const cmd = (c: string) => {
    ref.current?.focus();
    document.execCommand(c);
  };

  return (
    <div className={`rounded-md border ${focused ? 'border-brand ring-2 ring-brand/20' : 'border-slate-300'} ${disabled ? 'bg-slate-50' : 'bg-white'}`}>
      {!disabled && (
        <div className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1">
          {(
            [
              ['bold', Bold, 'Bold'],
              ['italic', Italic, 'Italic'],
              ['underline', Underline, 'Underline'],
              ['insertUnorderedList', List, 'Bullets'],
              ['insertOrderedList', ListOrdered, 'Numbering'],
              ['removeFormat', Eraser, 'Clear formatting'],
            ] as const
          ).map(([c, Icon, t]) => (
            <button
              key={c}
              type="button"
              title={t}
              onMouseDown={(e) => {
                e.preventDefault();
                cmd(c);
              }}
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <Icon size={14} />
            </button>
          ))}
          <span className="ml-auto pr-1 text-[11px] text-slate-400">Paste from Word keeps tables and bold text</span>
        </div>
      )}
      <div className="relative">
        {empty && !focused && <div className="pointer-events-none absolute left-3 top-2 text-sm text-slate-400">{placeholder}</div>}
        <div
          ref={ref}
          contentEditable={!disabled}
          suppressContentEditableWarning
          onFocus={() => setFocused(true)}
          onBlur={commit}
          onInput={() => setEmpty(!(ref.current?.textContent ?? '').trim() && !ref.current?.querySelector('table'))}
          onPaste={(e) => {
            const html = e.clipboardData.getData('text/html');
            if (!html) return; // plain text: let the browser insert it
            e.preventDefault();
            document.execCommand('insertHTML', false, sanitizeHtml(html));
          }}
          className="pasted max-h-[70vh] overflow-auto px-3 py-2 text-sm outline-none"
          style={{ minHeight }}
        />
      </div>
    </div>
  );
}

/**
 * Pasted rich text (cover page, executive summary).
 *
 * People copy these from Word or Google Docs. `sanitizeHtml` keeps the
 * structure that matters on paper — paragraphs, headings, lists, tables, bold /
 * italic / underline, centred text — and drops everything else (Office
 * markup, styles, scripts, images). `htmlBlocks` turns the result into simple
 * blocks the PDF writer can lay out.
 */

const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'BLOCKQUOTE']);
const INLINE = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'SUP', 'SUB']);
const DROP = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'XML', 'IMG', 'SVG', 'OBJECT', 'IFRAME', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'FORM']);

function styleOf(el: Element): CSSStyleDeclaration | null {
  return (el as HTMLElement).style ?? null;
}

export function sanitizeHtml(html: string): string {
  if (!html.trim()) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = document.implementation.createHTMLDocument('');
  const clean = (src: Node, dst: Node) => {
    src.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        const t = (n.textContent ?? '').replace(/ /g, ' ');
        if (t) dst.appendChild(out.createTextNode(t));
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as Element;
      const tag = el.tagName.toUpperCase();
      if (DROP.has(tag) || tag.includes(':')) {
        // Office tags like <o:p> carry only spacing
        if (tag.includes(':')) clean(el, dst);
        return;
      }
      const st = styleOf(el);
      let target: Node = dst;
      if (BLOCK.has(tag) || INLINE.has(tag)) {
        const name = tag === 'STRONG' ? 'B' : tag === 'EM' ? 'I' : tag === 'DIV' || tag === 'BLOCKQUOTE' ? 'P' : tag;
        const e = out.createElement(name);
        if (tag === 'TD' || tag === 'TH') {
          for (const a of ['colspan', 'rowspan']) {
            const v = el.getAttribute(a);
            if (v && /^\d+$/.test(v) && v !== '1') e.setAttribute(a, v);
          }
        }
        const align = st?.textAlign || el.getAttribute('align') || '';
        if (/^(center|right|justify)$/i.test(align) && BLOCK.has(tag)) e.setAttribute('style', `text-align:${align.toLowerCase()}`);
        dst.appendChild(e);
        target = e;
      }
      // Word often marks emphasis with inline styles on spans
      if (st) {
        const wrap = (name: string) => {
          const w = out.createElement(name);
          target.appendChild(w);
          target = w;
        };
        if (tag !== 'B' && tag !== 'STRONG' && /^(bold|bolder|[6-9]00)$/.test(st.fontWeight)) wrap('B');
        if (tag !== 'I' && tag !== 'EM' && st.fontStyle === 'italic') wrap('I');
        if (tag !== 'U' && /underline/.test(st.textDecoration || (st as unknown as { textDecorationLine?: string }).textDecorationLine || '')) wrap('U');
      }
      if (tag !== 'BR') clean(el, target);
    });
  };
  clean(doc.body, out.body);
  // drop empty inline wrappers and trailing empty paragraphs
  out.body.querySelectorAll('b,i,u').forEach((e) => {
    if (!e.textContent?.trim() && !e.querySelector('br')) e.replaceWith(...Array.from(e.childNodes));
  });
  let html2 = out.body.innerHTML;
  html2 = html2.replace(/(<p>\s*(<br>)?\s*<\/p>\s*)+$/g, '').trim();
  return html2;
}

// ---------------------------------------------------------------------------
// Blocks for the PDF writer
// ---------------------------------------------------------------------------

export interface Run {
  text: string;
  b: boolean;
  i: boolean;
  u: boolean;
}
export type Block =
  | { type: 'para'; runs: Run[]; align: 'left' | 'center' | 'right' | 'justify'; heading: 0 | 1 | 2 | 3 | 4; bullet?: string; indent: number }
  | { type: 'table'; el: HTMLTableElement };

export function htmlBlocks(html: string): Block[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const blocks: Block[] = [];
  let cur: Run[] = [];
  const flush = (el: Element | null, extra: Partial<Extract<Block, { type: 'para' }>> = {}) => {
    const runs = cur;
    cur = [];
    if (!runs.some((r) => r.text.trim()) && !extra.bullet) {
      if (runs.length || (el && el.tagName === 'P')) blocks.push({ type: 'para', runs: [], align: 'left', heading: 0, indent: 0 });
      return;
    }
    const a = ((el as HTMLElement | null)?.style?.textAlign || 'left') as 'left';
    const h = el && /^H[1-4]$/.test(el.tagName) ? (Number(el.tagName[1]) as 1) : 0;
    blocks.push({ type: 'para', runs, align: a, heading: h, indent: 0, ...extra });
  };
  const inline = (n: Node, f: { b: boolean; i: boolean; u: boolean }) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = (n.textContent ?? '').replace(/\s+/g, ' ');
      if (t) cur.push({ text: t, ...f });
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    const tag = el.tagName;
    if (tag === 'BR') {
      cur.push({ text: '\n', ...f });
      return;
    }
    const g = { b: f.b || tag === 'B', i: f.i || tag === 'I', u: f.u || tag === 'U' };
    el.childNodes.forEach((c) => walk(c, g));
  };
  const walk = (n: Node, f: { b: boolean; i: boolean; u: boolean }, depth = 0) => {
    if (n.nodeType !== Node.ELEMENT_NODE) return inline(n, f);
    const el = n as Element;
    const tag = el.tagName;
    if (tag === 'TABLE') {
      flush(null);
      blocks.push({ type: 'table', el: el as HTMLTableElement });
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      flush(null);
      let k = 0;
      el.childNodes.forEach((li) => {
        if (li.nodeType !== Node.ELEMENT_NODE) return;
        if ((li as Element).tagName === 'LI') {
          k++;
          li.childNodes.forEach((c) => {
            if (c.nodeType === Node.ELEMENT_NODE && /^(UL|OL)$/.test((c as Element).tagName)) {
              flush(li as Element, { bullet: tag === 'OL' ? `${k}.` : '•', indent: depth });
              walk(c, f, depth + 1);
            } else walk(c, f, depth);
          });
          flush(li as Element, { bullet: tag === 'OL' ? `${k}.` : '•', indent: depth });
        } else walk(li, f, depth);
      });
      return;
    }
    if (/^(P|H[1-4])$/.test(tag)) {
      flush(null);
      el.childNodes.forEach((c) => walk(c, f, depth));
      flush(el);
      return;
    }
    inline(n, f);
  };
  doc.body.childNodes.forEach((c) => walk(c, { b: false, i: false, u: false }));
  flush(null);
  // collapse runs of empty paragraphs
  return blocks.filter((b, i) => !(b.type === 'para' && !b.runs.length && i > 0 && blocks[i - 1].type === 'para' && !(blocks[i - 1] as { runs: Run[] }).runs.length));
}

export function htmlToText(html: string): string {
  return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
}

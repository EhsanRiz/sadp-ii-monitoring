/**
 * Milestone report exports.
 *
 *  - formsHtml(): the Cashbook, Financial Report and Reconciliation as HTML
 *    tables in the layout of the SADP forms — used by the on-screen preview
 *    and the Word download, so what is checked is what is printed.
 *  - Word (.doc): cover page, executive summary and the three forms in one
 *    file Word opens directly (landscape pages for the wide forms).
 *  - PDF: drawn with jsPDF, then the attached proofs of payment and bank
 *    statements are appended with pdf-lib — the full report pack.
 *
 * Libraries load on demand.
 */
import type { ReportModel, CashbookRow, FinRow } from './report';
import { acct } from './report';
import { htmlBlocks, type Block, type Run } from './rich';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const BLUE = '#1F6FD1';
const RED = '#E0303B';

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------------------------------------------------------------------------
// HTML (preview + Word)
// ---------------------------------------------------------------------------

const B = 'border:1px solid #000;padding:2px 5px;';
const num = (n: number | null | undefined, dash = true) => (n === null || n === undefined ? '' : acct(n, dash));

export function cashbookHtml(m: ReportModel): string {
  const cell = (s: string, extra = '') => `<td style="${B}${extra}">${s}</td>`;
  const right = 'text-align:right;white-space:nowrap;';
  const rows = m.cashbook
    .map((r: CashbookRow) =>
      r.total
        ? `<tr><td colspan="7" style="border:0"></td>${cell(num(r.accum), right + 'font-weight:bold;')}<td style="border:0"></td><td style="border:0"></td></tr>`
        : `<tr>${cell(esc(r.date), 'white-space:nowrap;')}${cell(esc(r.item))}${cell(esc(r.budget))}${cell(esc(r.supplier), r.red ? `color:${RED};` : '')}${cell(esc(r.description))}${cell(num(r.credit), right)}${cell(num(r.debit), right)}${cell(num(r.accum), right)}${cell(num(r.balance), right)}${cell('')}</tr>`,
    )
    .join('');
  const head = ['DATE', 'ITEM', 'BUDGET', 'SUPPLIER', 'DESCRIPTION', 'CREDIT', 'DEBIT', 'ACCUM', 'BALANCE', 'BUDGET BALANCE']
    .map((h) => `<th style="${B}font-weight:bold;">${h}</th>`)
    .join('');
  return `<div style="font-family:Calibri,Arial,sans-serif;font-size:9pt;">
<table style="border-collapse:collapse;width:100%;margin-bottom:6px;"><tr>
<td style="font-weight:bold;line-height:1.6;vertical-align:bottom;">SMALLHOLDER AGRICULTURE DEVELOPMENT PROJECT<br>MATCHING GRANTS PROGRAM<br><span style="color:${RED}">${esc(m.beneficiary)}</span><br>CASHBOOK</td>
<td style="font-weight:bold;vertical-align:bottom;text-align:center;">MILESTONE</td>
<td style="vertical-align:bottom;"><span style="display:inline-block;border:2px solid #000;padding:1px 8px;min-width:70px;text-align:right;font-weight:bold;">${m.milestoneNo}</span></td>
<td style="vertical-align:bottom;text-align:right;">PERIOD</td>
<td style="vertical-align:bottom;"><span style="display:inline-block;border:2px solid #000;padding:1px 6px;font-weight:bold;white-space:nowrap;">${esc(m.periodDots)}</span></td>
</tr></table>
<table style="border-collapse:collapse;width:100%;">
<thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
<table style="width:100%;margin-top:28px;font-weight:bold;"><tr>
<td style="width:50%;">APPLICANT SIGNATURE AND DATE<br><br><br>______________________________________</td>
<td style="width:50%;text-align:right;">SERVICE PROVIDER SIGNATURE &amp; DATE<br><br><br>______________________________________</td>
</tr></table></div>`;
}

export function finHtml(m: ReportModel): string {
  const right = 'text-align:right;white-space:nowrap;';
  const row = (r: FinRow) => {
    if (r.kind === 'blank') return `<tr>${Array.from({ length: 10 }, () => `<td style="${B}height:12px;"></td>`).join('')}</tr>`;
    const bold = r.kind === 'top' || r.kind === 'section' || r.kind === 'total' ? 'font-weight:bold;' : '';
    const blue = r.kind === 'realloc' ? `color:${BLUE};font-weight:bold;` : '';
    const lbl = r.kind === 'realloc' ? `color:${BLUE};font-weight:bold;` : r.kind === 'total' ? 'font-weight:bold;' : r.kind === 'top' || r.kind === 'section' ? '' : '';
    const v = (n: number | null) => num(n);
    return `<tr><td style="${B}">${esc(r.no)}</td><td style="${B}${lbl}${r.kind === 'line' ? 'padding-left:10px;' : ''}">${esc(r.label)}</td>`
      + `<td style="${B}${right}${bold}">${r.planned === null ? '' : v(r.planned)}</td><td style="${B}${right}${bold}${blue}">${r.incurred === null ? '' : v(r.incurred)}</td>`
      + `<td style="${B}">${esc(r.receipts)}</td><td style="${B}${right}${bold}${blue}">${v(r.ben)}</td><td style="${B}${right}${bold}${blue}">${v(r.ifad)}</td><td style="${B}${right}${bold}${blue}">${v(r.ida)}</td>`
      + `<td style="${B}${right}${bold}">${v(r.diff)}</td><td style="${B}font-size:8pt;">${esc(r.notes)}</td></tr>`;
  };
  const th = (s: string, extra = '') => `<th style="${B}font-weight:bold;${extra}">${s}</th>`;
  return `<div style="font-family:'Times New Roman',Times,serif;font-size:9pt;">
<table style="width:100%;border-collapse:collapse;margin-bottom:6px;"><tr>
<td style="vertical-align:top;line-height:1.5;">Grant Beneficiary: ${esc(m.beneficiary)}<br>Grant Number: ${esc(m.grantNumber)}<br>Grant Duration: ${esc(m.grantDuration)}<br>Place of Implementation: ${esc(m.place)}</td>
<td style="vertical-align:top;text-align:center;"><b>FORMAT FOR FINANCIAL REPORTS (In LSL)</b><br><br>
<table style="margin:0 auto;border-collapse:collapse;"><tr><td style="text-align:right;padding-right:8px;">Report Number:</td><td>${esc(m.reportNumber)}</td></tr>
<tr><td style="text-align:right;padding-right:8px;">Reporting Period:</td><td>${esc(m.period)}</td></tr>
<tr><td style="text-align:right;padding-right:8px;">Reporting Date:</td><td>${esc(m.reportingDate)}</td></tr></table></td>
</tr></table>
<table style="border-collapse:collapse;width:100%;">
<thead>
<tr>${th('No', 'width:30px;" rowspan="2')}${th('Approved Budget Items', '" rowspan="2')}${th('Total Planned Costs (In LSL)', 'width:80px;" rowspan="2')}${th('Incurred Costs (In LSL)', 'width:80px;" rowspan="2')}${th('Date of Receipts', 'width:70px;" rowspan="2')}${th('Source of Funds', '" colspan="3')}${th('Difference (Remaining funds)', 'width:75px;" rowspan="2')}${th('Notes on Differences', 'width:180px;" rowspan="2')}</tr>
<tr>${th('Beneficiary Contribution (In LSL) 20%', 'width:80px;')}${th('Matching IFAD 20% Grant (In LSL)', 'width:80px;')}${th('Matching Grant IDA (In LSL) 60%', 'width:80px;')}</tr>
</thead><tbody>${m.fin.map(row).join('')}</tbody></table>
<table style="width:100%;margin-top:24px;"><tr>
<td style="width:50%;">Project Leader (Principal Applicant)<br><br><br>______________________________<br>${esc(m.principal)}</td>
<td style="width:50%;text-align:center;">Service Provider<br><br><br>______________________________<br>${esc(m.serviceProvider)}</td>
</tr></table></div>`;
}

export function reconHtml(m: ReportModel): string {
  const right = 'text-align:right;white-space:nowrap;';
  const rows = m.recon
    .map((r) => {
      const lab = `${r.red ? `color:${RED};` : ''}${r.head ? '' : ''}`;
      return `<tr><td style="${B}${lab}">${esc(r.label)}</td><td style="${B}${right}${r.bold ? 'font-weight:bold;' : ''}">${r.value === null ? '' : num(r.value)}</td></tr>`;
    })
    .join('');
  return `<div style="font-family:'Times New Roman',Times,serif;font-size:9.5pt;">
<table style="border-collapse:collapse;width:100%;max-width:640px;">
<tr><td style="${B}font-weight:bold;">RECONCILIATION OF GRANT BANK STATEMENT</td><td style="${B}font-weight:bold;width:190px;">Column 1</td></tr>
<tr><td style="${B}"></td><td style="${B}"></td></tr>
<tr><td style="${B}font-weight:bold;">Milestone: ${m.milestoneNo}</td><td style="${B}font-weight:bold;">${esc(m.period.replace(/\//g, '-').replace(' - ', ' to '))}</td></tr>
<tr><td style="${B}"></td><td style="${B}text-align:center;">AMOUNT (In LSL)</td></tr>
${rows}
</table>
<p style="margin-top:18px;">Project Leader (Principal Applicant)</p>
<p>Name: <u>&nbsp;${esc(m.principal) || '&nbsp;'.repeat(40)}&nbsp;</u></p>
<p>Signature: ________________________</p>
<p>Date: ________________________</p></div>`;
}

export function formsHtml(m: ReportModel) {
  return { cashbook: cashbookHtml(m), fin: finHtml(m), recon: reconHtml(m) };
}

/** CSS for pasted content (cover page / summary) in the preview and Word. */
export const PASTED_CSS = `
.pasted{font-family:'Times New Roman',Times,serif;font-size:12pt;line-height:1.5;}
.pasted table{border-collapse:collapse;width:100%;margin:6px 0;}
.pasted td,.pasted th{border:1px solid #000;padding:3px 6px;vertical-align:top;}
.pasted h1{font-size:16pt;font-weight:bold;margin:8px 0;}.pasted h2{font-size:14pt;font-weight:bold;margin:8px 0;}
.pasted h3,.pasted h4{font-size:12pt;font-weight:bold;margin:6px 0;}
.pasted p{margin:0 0 6px;}.pasted ul{list-style:disc;padding-left:24px;}.pasted ol{list-style:decimal;padding-left:24px;}
`;

// ---------------------------------------------------------------------------
// Word (.doc, HTML that Word opens with page setup)
// ---------------------------------------------------------------------------

export function wordBlob(m: ReportModel): Blob {
  const f = formsHtml(m);
  const brk = `<br clear="all" style="page-break-before:always;mso-break-type:section-break">`;
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${esc(m.fileName)}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>
@page Portrait{size:595.3pt 841.9pt;margin:56pt 56pt 56pt 56pt;}
@page Landscape{size:841.9pt 595.3pt;mso-page-orientation:landscape;margin:36pt 36pt 36pt 36pt;}
div.Portrait{page:Portrait;} div.Landscape{page:Landscape;}
table{mso-table-layout-alt:fixed;} ${PASTED_CSS}
</style></head><body>
<div class="Portrait">
${m.cover_html ? `<div class="pasted">${m.cover_html}</div><p style="page-break-before:always"></p>` : ''}
${m.summary_html ? `<div class="pasted">${m.summary_html}</div>` : ''}
</div>
${m.cover_html || m.summary_html ? brk : ''}
<div class="Landscape">${f.cashbook}<p style="page-break-before:always"></p>${f.fin}</div>
${brk}
<div class="Portrait">${f.recon}</div>
</body></html>`;
  return new Blob(['﻿', html], { type: 'application/msword' });
}

export function downloadWord(m: ReportModel) {
  saveBlob(wordBlob(m), `${m.fileName}.doc`);
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

type JsPDF = import('jspdf').jsPDF;
type AutoTable = typeof import('jspdf-autotable').default;

function fontStyle(r: Pick<Run, 'b' | 'i'>) {
  return r.b && r.i ? 'bolditalic' : r.b ? 'bold' : r.i ? 'italic' : 'normal';
}

/** Lay out pasted rich text on portrait pages. */
function writeRich(pdf: JsPDF, autoTable: AutoTable, blocks: Block[], opts: { size: number }) {
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const L = 25;
  const R = pageW - 25;
  const T = 25;
  const BOT = pageH - 22;
  let y = T;
  const ensure = (h: number) => {
    if (y + h > BOT) {
      pdf.addPage('a4', 'portrait');
      y = T;
    }
  };
  for (const b of blocks) {
    if (b.type === 'table') {
      autoTable(pdf, {
        html: b.el,
        startY: y,
        margin: { left: L, right: pageW - R, top: T, bottom: pageH - BOT },
        theme: 'grid',
        styles: { font: 'times', fontSize: opts.size - 1, textColor: 0, lineColor: 0, lineWidth: 0.2, cellPadding: 1.6, valign: 'top' },
        headStyles: { fillColor: [255, 255, 255], textColor: 0, fontStyle: 'bold' },
        didParseCell: (d) => {
          const el = d.cell.raw as HTMLElement | undefined;
          if (el && typeof el.querySelector === 'function') {
            if (el.querySelector('b') && (el.querySelector('b')?.textContent ?? '').trim() === (el.textContent ?? '').trim()) d.cell.styles.fontStyle = 'bold';
            const al = el.getAttribute?.('style') ?? '';
            if (/text-align:\s*center/.test(al)) d.cell.styles.halign = 'center';
            if (/text-align:\s*right/.test(al)) d.cell.styles.halign = 'right';
          }
        },
      });
      y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;
      continue;
    }
    const size = b.heading === 1 ? opts.size + 5 : b.heading === 2 ? opts.size + 3 : b.heading ? opts.size + 1 : opts.size;
    const lh = size * 0.3528 * 1.45;
    if (!b.runs.length) {
      y += lh * 0.6;
      continue;
    }
    const indent = (b.bullet ? 6 : 0) + b.indent * 6;
    const x0 = L + indent;
    const maxW = R - x0;
    // words with their style
    type W = { text: string; r: Run; w: number; space: number };
    const lines: W[][] = [[]];
    let lineW = 0;
    const words: (W | 'br')[] = [];
    for (const r of b.runs) {
      const style = { ...r, b: r.b || b.heading > 0 };
      pdf.setFont('times', fontStyle(style));
      pdf.setFontSize(size);
      const spaceW = pdf.getTextWidth(' ');
      for (const part of r.text.split(/(\n)/)) {
        if (part === '\n') {
          words.push('br');
          continue;
        }
        const toks = part.split(/(\s+)/).filter((t) => t !== '');
        for (const t of toks) {
          if (/^\s+$/.test(t)) {
            const last = words[words.length - 1];
            if (last && last !== 'br') last.space = spaceW;
            continue;
          }
          words.push({ text: t, r: style, w: pdf.getTextWidth(t), space: 0 });
        }
      }
    }
    for (const w of words) {
      if (w === 'br') {
        lines.push([]);
        lineW = 0;
        continue;
      }
      const cur = lines[lines.length - 1];
      const prev = cur[cur.length - 1];
      const add = (prev ? prev.space : 0) + w.w;
      if (cur.length && lineW + add > maxW) {
        lines.push([w]);
        lineW = w.w;
      } else {
        cur.push(w);
        lineW += add;
      }
    }
    let first = true;
    for (const ln of lines) {
      ensure(lh);
      const width = ln.reduce((s, w, i) => s + w.w + (i < ln.length - 1 ? w.space : 0), 0);
      let x = b.align === 'center' ? x0 + (maxW - width) / 2 : b.align === 'right' ? x0 + maxW - width : x0;
      if (first && b.bullet) {
        pdf.setFont('times', 'normal');
        pdf.setFontSize(size);
        pdf.text(b.bullet, x0 - 5, y + lh * 0.75);
      }
      first = false;
      ln.forEach((w, i) => {
        pdf.setFont('times', fontStyle(w.r));
        pdf.setFontSize(size);
        pdf.text(w.text, x, y + lh * 0.75);
        const adv = w.w + (i < ln.length - 1 ? w.space : 0);
        if (w.r.u) {
          pdf.setLineWidth(0.2);
          pdf.line(x, y + lh * 0.8, x + adv, y + lh * 0.8);
        }
        x += adv;
      });
      y += lh;
    }
    y += lh * 0.35;
  }
}

async function reportPdf(m: ReportModel): Promise<ArrayBuffer> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let started = false;
  const newPage = (o: 'portrait' | 'landscape') => {
    if (started) pdf.addPage('a4', o);
    else if (o === 'landscape') {
      pdf.deletePage(1);
      pdf.addPage('a4', 'landscape');
    }
    started = true;
  };

  if (m.cover_html) {
    newPage('portrait');
    writeRich(pdf, autoTable, htmlBlocks(m.cover_html), { size: 11 });
  }
  if (m.summary_html) {
    newPage('portrait');
    writeRich(pdf, autoTable, htmlBlocks(m.summary_html), { size: 12 });
  }

  // ---- Cashbook ----
  newPage('landscape');
  let W = pdf.internal.pageSize.getWidth();
  const L = 12;
  pdf.setTextColor(0, 0, 0);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  let y = 14;
  pdf.text('SMALLHOLDER AGRICULTURE DEVELOPMENT PROJECT', L + 22, y);
  pdf.text('MATCHING GRANTS PROGRAM', L + 22, (y += 5));
  pdf.setTextColor(224, 48, 59);
  pdf.text(m.beneficiary, L + 22, (y += 5));
  pdf.setTextColor(0, 0, 0);
  pdf.text('CASHBOOK', L + 22, (y += 5));
  pdf.text('MILESTONE', 125, y);
  pdf.setLineWidth(0.6);
  pdf.rect(170, y - 4.5, 30, 6);
  pdf.text(m.milestoneNo, 198, y, { align: 'right' });
  pdf.setFont('helvetica', 'normal');
  pdf.text('PERIOD', 207, y);
  pdf.rect(222, y - 4.5, 46, 6);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.text(m.periodDots, 223, y);
  const cbBody = m.cashbook.map((r) =>
    r.total
      ? ['', '', '', '', '', '', '', acct(r.accum ?? 0), '', '']
      : [r.date, r.item, r.budget, r.supplier, r.description, r.credit === null ? '' : acct(r.credit), r.debit === null ? '' : acct(r.debit), r.accum === null ? '' : acct(r.accum), r.balance === null ? '' : acct(r.balance), ''],
  );
  autoTable(pdf, {
    startY: y + 4,
    margin: { left: L, right: L },
    theme: 'grid',
    head: [['DATE', 'ITEM', 'BUDGET', 'SUPPLIER', 'DESCRIPTION', 'CREDIT', 'DEBIT', 'ACCUM', 'BALANCE', 'BUDGET\nBALANCE']],
    body: cbBody,
    styles: { font: 'helvetica', fontSize: 7.5, textColor: 0, lineColor: 0, lineWidth: 0.2, cellPadding: 1.2, valign: 'middle' },
    headStyles: { fillColor: [255, 255, 255], textColor: 0, fontStyle: 'bold', halign: 'center' },
    columnStyles: {
      0: { cellWidth: 19 },
      1: { cellWidth: 11 },
      2: { cellWidth: 22 },
      3: { cellWidth: 52 },
      4: { cellWidth: 'auto' },
      5: { cellWidth: 22, halign: 'right' },
      6: { cellWidth: 22, halign: 'right' },
      7: { cellWidth: 22, halign: 'right' },
      8: { cellWidth: 22, halign: 'right' },
      9: { cellWidth: 16 },
    },
    didParseCell: (d) => {
      if (d.section !== 'body') return;
      const r = m.cashbook[d.row.index];
      if (r?.red && d.column.index === 3) d.cell.styles.textColor = [224, 48, 59];
      if (r?.total) {
        d.cell.styles.lineWidth = d.column.index === 7 ? 0.2 : 0;
        d.cell.styles.fontStyle = 'bold';
      }
    },
  });
  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14;
  if (y > 185) {
    pdf.addPage('a4', 'landscape');
    y = 30;
  }
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.text('APPLICANT SIGNATURE AND DATE', L + 25, y);
  pdf.text('SERVICE PROVIDER SIGNATURE & DATE', W - L - 75, y);
  pdf.setLineWidth(0.2);
  pdf.line(L + 15, y + 12, L + 100, y + 12);
  pdf.line(W - L - 90, y + 12, W - L - 10, y + 12);

  // ---- Financial report ----
  newPage('landscape');
  W = pdf.internal.pageSize.getWidth();
  pdf.setFont('times', 'normal');
  pdf.setFontSize(9);
  y = 14;
  pdf.text(`Grant Beneficiary: ${m.beneficiary}`, L + 4, y + 5);
  pdf.text(`Grant Number: ${m.grantNumber}`, L + 4, y + 9.5);
  pdf.text(`Grant Duration: ${m.grantDuration}`, L + 4, y + 14);
  pdf.text(`Place of Implementation: ${m.place}`, L + 4, y + 18.5);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(10);
  pdf.text('FORMAT FOR FINANCIAL REPORTS (In LSL)', W / 2 + 20, y, { align: 'center' });
  pdf.setFont('times', 'normal');
  pdf.setFontSize(9);
  const rx = W / 2 + 12;
  pdf.text('Report Number:', rx, y + 6, { align: 'right' });
  pdf.text(m.reportNumber, rx + 2, y + 6);
  pdf.text('Reporting Period:', rx, y + 10.5, { align: 'right' });
  pdf.text(m.period, rx + 8, y + 10.5);
  pdf.text('Reporting Date:', rx, y + 15, { align: 'right' });
  pdf.text(m.reportingDate, rx + 8, y + 15);
  const v = (n: number | null) => (n === null ? '' : acct(n));
  const finBody = m.fin.map((r) => [r.no, r.label, v(r.planned), v(r.incurred), r.receipts, v(r.ben), v(r.ifad), v(r.ida), v(r.diff), r.notes]);
  autoTable(pdf, {
    startY: y + 22,
    margin: { left: L, right: L },
    theme: 'grid',
    head: [
      [
        { content: 'No', rowSpan: 2 },
        { content: 'Approved Budget Items', rowSpan: 2 },
        { content: 'Total Planned Costs (In LSL)', rowSpan: 2 },
        { content: 'Incurred Costs (In LSL)', rowSpan: 2 },
        { content: 'Date of Receipts', rowSpan: 2 },
        { content: 'Source of Funds', colSpan: 3 },
        { content: 'Difference (Remaining funds)', rowSpan: 2 },
        { content: 'Notes on Differences', rowSpan: 2 },
      ],
      ['Beneficiary Contribution (In LSL) 20%', 'Matching IFAD 20% Grant (In LSL)', 'Matching Grant IDA (In LSL) 60%'],
    ],
    body: finBody,
    styles: { font: 'times', fontSize: 7.8, textColor: 0, lineColor: 0, lineWidth: 0.2, cellPadding: 1, valign: 'middle', minCellHeight: 4.2 },
    headStyles: { fillColor: [255, 255, 255], textColor: 0, fontStyle: 'bold', halign: 'center', valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 12 },
      1: { cellWidth: 52 },
      2: { cellWidth: 22, halign: 'right' },
      3: { cellWidth: 22, halign: 'right' },
      4: { cellWidth: 20 },
      5: { cellWidth: 23, halign: 'right' },
      6: { cellWidth: 23, halign: 'right' },
      7: { cellWidth: 23, halign: 'right' },
      8: { cellWidth: 22, halign: 'right' },
      9: { cellWidth: 'auto', fontSize: 7 },
    },
    didParseCell: (d) => {
      if (d.section !== 'body') return;
      const r = m.fin[d.row.index];
      if (!r) return;
      if ((r.kind === 'top' || r.kind === 'section' || r.kind === 'total') && d.column.index >= 2 && d.column.index <= 8) d.cell.styles.fontStyle = 'bold';
      if (r.kind === 'total' && d.column.index === 1) d.cell.styles.fontStyle = 'bold';
      if (r.kind === 'realloc' && (d.column.index === 1 || d.column.index === 3 || (d.column.index >= 5 && d.column.index <= 7))) {
        d.cell.styles.textColor = [31, 111, 209];
        d.cell.styles.fontStyle = 'bold';
      }
      if (r.kind === 'line' && d.column.index === 1) d.cell.styles.cellPadding = { left: 3, right: 1, top: 1, bottom: 1 };
    },
  });
  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  if (y > 175) {
    pdf.addPage('a4', 'landscape');
    y = 30;
  }
  pdf.setFont('times', 'normal');
  pdf.setFontSize(9);
  pdf.text('Project Leader (Principal Applicant)', L + 10, y);
  pdf.text('Service Provider', W / 2 + 40, y);
  pdf.line(L + 10, y + 12, L + 70, y + 12);
  pdf.line(W / 2 + 30, y + 12, W / 2 + 90, y + 12);
  pdf.text(m.principal, L + 10, y + 16);
  pdf.text(m.serviceProvider, W / 2 + 30, y + 16);

  // ---- Reconciliation ----
  newPage('portrait');
  const recBody = [
    ['', ''],
    [`Milestone: ${m.milestoneNo}`, m.period.replace(/\//g, '-').replace(' - ', ' to ')],
    ['', 'AMOUNT (In LSL)'],
    ...m.recon.map((r) => [r.label, r.value === null ? '' : acct(r.value)]),
  ];
  autoTable(pdf, {
    startY: 20,
    margin: { left: 20 },
    tableWidth: 150,
    theme: 'grid',
    head: [['RECONCILIATION OF GRANT BANK STATEMENT', 'Column 1']],
    body: recBody,
    styles: { font: 'times', fontSize: 8.5, textColor: 0, lineColor: 0, lineWidth: 0.2, cellPadding: 1.2 },
    headStyles: { fillColor: [255, 255, 255], textColor: 0, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 100 }, 1: { cellWidth: 50, halign: 'right' } },
    didParseCell: (d) => {
      if (d.section !== 'body') return;
      if (d.row.index === 1) d.cell.styles.fontStyle = 'bold';
      if (d.row.index === 1 || d.row.index === 2) d.cell.styles.halign = d.column.index === 1 ? (d.row.index === 2 ? 'center' : 'left') : 'left';
      const r = m.recon[d.row.index - 3];
      if (!r) return;
      if (r.bold) d.cell.styles.fontStyle = 'bold';
      if (r.red && d.column.index === 0) d.cell.styles.textColor = [224, 48, 59];
    },
  });
  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  pdf.setFont('times', 'normal');
  pdf.setFontSize(10);
  pdf.text('Project Leader (Principal Applicant)', 20, y);
  pdf.text('Name:', 20, (y += 10));
  pdf.line(33, y + 0.5, 90, y + 0.5);
  if (m.principal) pdf.text(m.principal, 35, y - 0.5);
  pdf.text('Signature:', 20, (y += 10));
  pdf.line(38, y + 0.5, 90, y + 0.5);
  pdf.text('Date:', 20, (y += 10));
  pdf.line(31, y + 0.5, 90, y + 0.5);

  pdf.setProperties({ title: m.fileName.replace(/_/g, ' '), creator: 'MGP Tracker — 4D Climate Solutions' });
  return pdf.output('arraybuffer');
}

export interface Attachment {
  name: string;
  mime: string;
  bytes: ArrayBuffer;
}

async function toJpeg(bytes: ArrayBuffer, mime: string): Promise<{ png: Uint8Array; w: number; h: number }> {
  const blob = new Blob([bytes], { type: mime });
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  const out = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/jpeg', 0.9));
  return { png: new Uint8Array(await out.arrayBuffer()), w: bmp.width, h: bmp.height };
}

/**
 * The report PDF, with the attached documents appended. Returns the blob and
 * the names of attachments that could not be added (e.g. password-protected).
 */
export async function pdfBlob(m: ReportModel, attachments: Attachment[] = []): Promise<{ blob: Blob; skipped: string[] }> {
  const base = await reportPdf(m);
  const skipped: string[] = [];
  if (!attachments.length) return { blob: new Blob([base], { type: 'application/pdf' }), skipped };
  const { PDFDocument } = await import('pdf-lib');
  const out = await PDFDocument.load(base);
  for (const a of attachments) {
    try {
      if (a.mime === 'application/pdf') {
        const src = await PDFDocument.load(a.bytes, { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((p) => out.addPage(p));
      } else {
        let img;
        if (a.mime === 'image/png') img = await out.embedPng(a.bytes);
        else if (a.mime === 'image/jpeg') img = await out.embedJpg(a.bytes);
        else img = await out.embedJpg((await toJpeg(a.bytes, a.mime)).png);
        const land = img.width > img.height;
        const [pw, ph] = land ? [841.89, 595.28] : [595.28, 841.89];
        const page = out.addPage([pw, ph]);
        const s = Math.min((pw - 40) / img.width, (ph - 40) / img.height);
        page.drawImage(img, { x: (pw - img.width * s) / 2, y: (ph - img.height * s) / 2, width: img.width * s, height: img.height * s });
      }
    } catch {
      skipped.push(a.name);
    }
  }
  out.setTitle(m.fileName.replace(/_/g, ' '));
  out.setCreator('MGP Tracker — 4D Climate Solutions');
  const bytes = await out.save();
  return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }), skipped };
}

export async function downloadPdf(m: ReportModel, attachments: Attachment[] = []): Promise<string[]> {
  const { blob, skipped } = await pdfBlob(m, attachments);
  saveBlob(blob, `${m.fileName}${attachments.length ? '' : '_FINANCIALS'}.pdf`);
  return skipped;
}

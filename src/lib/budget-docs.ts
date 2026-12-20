/**
 * Budget Allocation exports.
 *
 *  - .docx: fills public/templates/budget-allocation.docx (the SADP Word form,
 *    turned into a template by scripts/budget_template/make_template.py) with
 *    docxtemplater — the layout, fonts and borders are the original file's.
 *  - PDF: drawn with jsPDF to the same A4-landscape layout (serif headings,
 *    grey header row, shaded data rows, red milestone figures, signature blocks
 *    on the following page).
 *
 * Both libraries are loaded on demand so they don't weigh down the tracker.
 */
import type { DocModel } from './budget';

const TEMPLATE_URL = '/templates/budget-allocation.docx';
/** Light green fill for budget items ticked "Approved" (Word's Green, Lighter 80%). */
const APPROVED_HEX = 'E2EFDA';
const APPROVED_RGB: [number, number, number] = [226, 239, 218];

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

/** Keeps the service-provider name roughly where the form puts it. */
function padName(name: string, width = 16): string {
  return name.length >= width ? name : name + ' '.repeat(width - name.length);
}

export async function docxBlob(m: DocModel): Promise<Blob> {
  const [{ default: PizZip }, { default: Docxtemplater }] = await Promise.all([import('pizzip'), import('docxtemplater')]);
  const res = await fetch(TEMPLATE_URL);
  if (!res.ok) throw new Error('Could not load the Word template');
  const zip = new PizZip(await res.arrayBuffer());
  // The budget-item row is repeated once per line; each copy keeps the template
  // row's w14:paraId, which is how approved rows are found again after rendering.
  const tpl = zip.file('word/document.xml')?.asText() ?? '';
  const at = tpl.indexOf('{#lines}');
  const rowStart = at < 0 ? -1 : tpl.lastIndexOf('<w:tr ', at);
  const rowId = rowStart < 0 ? null : /w14:paraId="([0-9A-F]+)"/.exec(tpl.slice(rowStart, at))?.[1] ?? null;

  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true, nullGetter: () => '' });
  doc.render({ ...m, beneficiary_rep: padName(m.beneficiary_rep) });
  const out = doc.getZip();
  if (rowId && m.lines.some((l) => l.approved)) {
    let i = 0;
    const xml = out.file('word/document.xml')!.asText().replace(/<w:tr [\s\S]*?<\/w:tr>/g, (row) => {
      if (!row.includes(`w14:paraId="${rowId}"`)) return row;
      const approved = m.lines[i++]?.approved;
      return approved ? row.replace(/<w:shd [^>]*\/>/g, `<w:shd w:val="clear" w:color="auto" w:fill="${APPROVED_HEX}"/>`) : row;
    });
    out.file('word/document.xml', xml);
  }
  return out.generate({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    compression: 'DEFLATE',
  }) as Blob;
}

export async function downloadDocx(m: DocModel) {
  saveBlob(await docxBlob(m), `${m.fileName}.docx`);
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

const MM_PER_TWIP = 25.4 / 1440;
// Word table grid (twips) → mm
const COLS = [1658, 1670, 1743, 2087, 2037, 1819, 4536].map((t) => t * MM_PER_TWIP);
const RED: [number, number, number] = [238, 0, 0];

export async function pdfBlob(m: DocModel): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const left = 25.4 - 431 * MM_PER_TWIP; // page margin minus the table's negative indent
  const tableW = COLS.reduce((a, b) => a + b, 0);
  pdf.setFont('times', 'bold');
  pdf.setTextColor(0, 0, 0);

  let y = 25;
  const center = (text: string, size: number) => {
    pdf.setFontSize(size);
    pdf.text(text, pageW / 2, y, { align: 'center' });
  };
  center('MINISTRY OF AGRICULTURE & FOOD SECURITY', 13);
  y += 5.6;
  center('SMALLHOLDER AGRICULTURE DEVELOPMENT PROJECT (SADP) II', 13);
  y += 4.8;

  // "ROUND {n} MGP GRANT" with the number red + underlined, as on the form.
  pdf.setFontSize(10);
  const pre = 'ROUND ';
  const post = ' MGP GRANT';
  const wPre = pdf.getTextWidth(pre);
  const wNum = pdf.getTextWidth(m.round);
  const wPost = pdf.getTextWidth(post);
  let x = pageW / 2 - (wPre + wNum + wPost) / 2;
  pdf.text(pre, x, y);
  pdf.setTextColor(...RED);
  pdf.text(m.round, x + wPre, y);
  pdf.setDrawColor(...RED);
  pdf.setLineWidth(0.2);
  pdf.line(x + wPre, y + 0.6, x + wPre + wNum, y + 0.6);
  pdf.setTextColor(0, 0, 0);
  pdf.text(post, x + wPre + wNum, y);
  y += 7;

  const ms1 = 'Milestone ';
  const ms2 = ' Budget Allocation';
  x = pageW / 2 - (pdf.getTextWidth(ms1) + pdf.getTextWidth(m.milestone_no) + pdf.getTextWidth(ms2)) / 2;
  pdf.text(ms1, x, y);
  pdf.setTextColor(...RED);
  pdf.text(m.milestone_no, x + pdf.getTextWidth(ms1), y);
  pdf.setTextColor(0, 0, 0);
  pdf.text(ms2, x + pdf.getTextWidth(ms1) + pdf.getTextWidth(m.milestone_no), y);
  y += 4.5;
  pdf.setFont('times', 'bolditalic');
  pdf.setFontSize(8.5);
  pdf.text(m.version_line, pageW / 2, y, { align: 'center' });
  pdf.setFont('times', 'bold');
  pdf.setFontSize(10);
  y += 6;

  const lx = 25.4;
  const colon = lx + 50;
  pdf.text('DISTRICT', lx, y);
  pdf.text(':', colon, y);
  pdf.text(m.district, colon + 6, y);
  y += 7;
  pdf.text('NAME OF BENEFICIARY', lx, y);
  pdf.text(':', colon, y);
  pdf.text(m.beneficiary, colon + 6, y, { maxWidth: 150 });
  pdf.text(`PROJECT #  :${m.project_number}`, left + tableW - 35, y, { align: 'left' });
  y += 4;

  const body = m.lines.map((l) => [l.item, l.budgeted, l.quoted_amounts, l.quoted_suppliers, l.proposed, l.variance, l.comments]);

  autoTable(pdf, {
    startY: y,
    margin: { left, right: pageW - left - tableW },
    tableWidth: tableW,
    theme: 'grid',
    styles: {
      font: 'times',
      fontStyle: 'bold',
      fontSize: 8.5,
      textColor: 0,
      lineColor: 0,
      lineWidth: 0.2,
      cellPadding: { top: 1.2, bottom: 1.2, left: 1.5, right: 1.5 },
      valign: 'top',
      overflow: 'linebreak',
    },
    columnStyles: Object.fromEntries(COLS.map((w, i) => [i, { cellWidth: w }])),
    head: [
      [
        {
          content: '',
          colSpan: 7,
          styles: { fillColor: [217, 217, 217], minCellHeight: 6 },
        },
      ],
      ['Budget Item', 'Budgeted Amount (Procurement Plan)', 'Actual Amount (Quotations)', 'Quoted Suppliers', 'Proposed Supplier', 'Variance (+/- if any)', 'Comments (if any)'],
    ],
    body,
    headStyles: { fillColor: [217, 217, 217], textColor: 0, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fillColor: [238, 236, 225], minCellHeight: 14 },
    didParseCell: (data) => {
      if (data.section === 'body' && m.lines[data.row.index]?.approved) data.cell.styles.fillColor = APPROVED_RGB;
    },
    didDrawCell: (data) => {
      // Milestone line in the first (grey) header row, with red figures.
      if (data.section === 'head' && data.row.index === 0 && data.column.index === 0) {
        const cy = data.cell.y + data.cell.height / 2 + 1.2;
        const cx = data.cell.x + tableW * 0.18;
        pdf.setFont('times', 'bold');
        pdf.setFontSize(9);
        pdf.setTextColor(0, 0, 0);
        const lab = 'Milestone Amount  : ';
        pdf.text(lab, cx, cy);
        pdf.setTextColor(...RED);
        pdf.text(m.milestone_amount, cx + pdf.getTextWidth(lab), cy);
        const mx = cx + pdf.getTextWidth(lab) + pdf.getTextWidth(m.milestone_amount) + 14;
        pdf.setTextColor(0, 0, 0);
        pdf.text('Milestone', mx, cy);
        pdf.text(':', mx + 18, cy);
        pdf.setTextColor(...RED);
        pdf.text(m.milestone_no, mx + 19.5, cy);
        pdf.setTextColor(0, 0, 0);
      }
    },
  });

  // Signatures on a new page, as in the Word form.
  pdf.addPage('a4', 'landscape');
  pdf.setFont('times', 'bold');
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  const rx = 190;
  y = 60;
  pdf.text('Prepared by:', lx, y);
  y += 9;
  pdf.text('On Behalf of the Beneficiary', lx, y);
  pdf.text('On Behalf of the Service Provider', rx, y);
  y += 9;
  const sig = (sx: number, w: number) => {
    pdf.setLineWidth(0.2);
    pdf.setDrawColor(0, 0, 0);
    pdf.line(sx, y, sx + w, y);
    pdf.setFont('times', 'bolditalic');
    pdf.text('(Signature)', sx + w + 1.5, y);
    pdf.setFont('times', 'bold');
  };
  sig(lx, 45);
  sig(rx, 55);
  y += 9;
  pdf.setFont('times', 'bolditalic');
  pdf.text(m.beneficiary_rep, lx, y);
  pdf.text(m.sp_rep, rx, y);
  pdf.setFont('times', 'bold');
  y += 11;
  pdf.text('Checked by:', lx, y);
  y += 9;
  pdf.text('On Behalf of the (SADP) PFO', lx, y);
  y += 9;
  sig(lx, 70);
  y += 9;
  pdf.setFont('times', 'bolditalic');
  pdf.text(m.pfo, lx, y);

  pdf.setProperties({ title: m.fileName.replace(/_/g, ' '), creator: 'MGP Tracker — 4D Climate Solutions' });
  return pdf.output('blob');
}

export async function downloadPdf(m: DocModel) {
  saveBlob(await pdfBlob(m), `${m.fileName}.pdf`);
}

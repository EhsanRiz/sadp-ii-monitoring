/**
 * Milestone (M1) report module (migration 500).
 *
 * People upload bank statements, proofs of payment and their audit trails; the
 * `mgp-extract-report-doc` edge function reads them. Statement rows become
 * cashbook entries (mgp_report_txns); proofs of payment are matched to the
 * payments by amount and date and give the supplier and description. From
 * those the three SADP forms are worked out:
 *
 *   - Cashbook
 *   - Format for Financial Reports (in LSL)
 *   - Reconciliation of Grant Bank Statement
 *
 * The cover page and executive summary are pasted in (HTML) and printed with
 * them. Saving locks the report and stores a snapshot (mgp_report_versions).
 */
import { supabase } from './supabase';
import { errMsg } from './data';
import { toast } from '../components/ui';
import { money } from './budget';

export type Milestone = 'm1' | 'm2';
export type Section = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'II' | 'III';
export type TxnKind = 'unclassified' | 'contribution' | 'sadp' | 'payment' | 'bank_charge' | 'interest' | 'other_in' | 'other_out' | 'exclude';

export interface Report {
  id: string;
  tracking_id: string;
  milestone: Milestone;
  budget_allocation_id: string | null;
  beneficiary_name: string;
  district: string | null;
  place_of_implementation: string | null;
  grant_number: string | null;
  grant_duration: string;
  report_number: string;
  period_from: string | null;
  period_to: string | null;
  reporting_date: string | null;
  principal_applicant: string | null;
  service_provider: string | null;
  bank_name: string | null;
  opening_balance_lsl: number | null;
  closing_balance_lsl: number | null;
  beneficiary_pct: number;
  ifad_pct: number;
  ida_pct: number;
  cover_html: string | null;
  summary_html: string | null;
  status: 'draft' | 'saved';
  version: number;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
  saved_by: string | null;
  saved_at: string | null;
}

export interface ReportLine {
  id: string;
  report_id: string;
  position: number;
  section: Section;
  item: string;
  planned_lsl: number | null;
  notes: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface StatementTxn {
  date: string | null;
  description: string;
  reference: string | null;
  amount: number;
  direction: 'credit' | 'debit';
  balance: number | null;
  kind: TxnKind | null;
  line_id: string | null;
}
export interface Statement {
  bank_name?: string | null;
  statement_no: string | null;
  account_no: string | null;
  period_from: string | null;
  period_to: string | null;
  opening_balance: number | null;
  closing_balance: number | null;
  transactions: StatementTxn[];
}
export interface PaymentProof {
  date: string | null;
  amount: number | null;
  payee: string | null;
  payee_bank: string | null;
  payee_account: string | null;
  reference: string | null;
  payment_name: string | null;
  trace_id: string | null;
  own_account: string | null;
  authorised_by: string[];
  line_id: string | null;
}

export type DocType = 'bank_statement' | 'proof_of_payment' | 'audit_trail' | 'mixed' | 'other';

export interface ReportDoc {
  id: string;
  report_id: string;
  storage_path: string | null;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  doc_type: DocType | null;
  extracted: { statements?: Statement[]; payments?: PaymentProof[] };
  warnings: string[];
  extraction_status: 'pending' | 'extracting' | 'done' | 'failed' | 'manual';
  extraction_notes: string | null;
  include_in_pack: boolean;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
}

export interface Txn {
  id: string;
  report_id: string;
  doc_id: string | null;
  statement_no: string | null;
  txn_date: string | null;
  description: string;
  reference: string | null;
  amount_lsl: number;
  direction: 'credit' | 'debit';
  balance_lsl: number | null;
  kind: TxnKind;
  line_id: string | null;
  section: Section | null;
  supplier: string | null;
  cb_description: string | null;
  pop_doc_id: string | null;
  pop_index: number | null;
  manual: boolean;
  updated_by: string | null;
  updated_at: string;
}

export interface VersionRow {
  id: string;
  report_id: string;
  version: number;
  snapshot: ReportBundle;
  saved_by: string | null;
  saved_at: string;
}

export interface ReportBundle {
  report: Report;
  lines: ReportLine[];
  docs: ReportDoc[];
  txns: Txn[];
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const MILESTONE_LABEL: Record<Milestone, string> = { m1: 'Milestone 1', m2: 'Milestone 2' };

export const SECTIONS: { key: Section; code: string; title: string; cashbook: string }[] = [
  { key: 'A', code: 'I-A', title: 'Equipment, supplies, material', cashbook: 'MATERIAL' },
  { key: 'B', code: 'I-B', title: 'INPUTS', cashbook: 'INPUTS' },
  { key: 'C', code: 'I-C', title: 'LABOUR', cashbook: 'LABOUR' },
  { key: 'D', code: 'I-D', title: 'TRANSPORTATION', cashbook: 'TRANSPORT' },
  { key: 'E', code: 'I-E', title: 'TRAVEL FOR APPLICANTS', cashbook: 'TRAVEL' },
  { key: 'F', code: 'I-F', title: 'OTHERS', cashbook: 'OTHERS' },
  { key: 'II', code: 'II', title: 'TECHNICAL ASSISTANCE', cashbook: 'TECH. ASSISTANCE' },
  { key: 'III', code: 'III', title: 'TECHNOLOGY TRANSFER', cashbook: 'TECH. TRANSFER' },
];
export const SECTION = Object.fromEntries(SECTIONS.map((s) => [s.key, s])) as Record<Section, (typeof SECTIONS)[number]>;

export const KINDS: { key: TxnKind; label: string; dir?: 'credit' | 'debit' }[] = [
  { key: 'unclassified', label: '— choose —' },
  { key: 'contribution', label: 'Beneficiary contribution', dir: 'credit' },
  { key: 'sadp', label: 'SADP grant funds', dir: 'credit' },
  { key: 'other_in', label: 'Own deposit (other)', dir: 'credit' },
  { key: 'interest', label: 'Interest received', dir: 'credit' },
  { key: 'payment', label: 'Payment (eligible expenditure)', dir: 'debit' },
  { key: 'bank_charge', label: 'Bank charge / fee refund' },
  { key: 'other_out', label: 'Other withdrawal (not eligible)', dir: 'debit' },
  { key: 'exclude', label: 'Leave out (not grant account)' },
];
export const KIND_LABEL = Object.fromEntries(KINDS.map((k) => [k.key, k.label])) as Record<TxnKind, string>;

/** Budget-allocation category (migration 490) → financial-report section. */
export function sectionForCategory(c: string | null | undefined): Section {
  switch (c) {
    case 'livestock':
    case 'feed':
      return 'B';
    case 'labour':
      return 'C';
    case 'transport':
      return 'D';
    case 'other':
      return 'F';
    default:
      return 'A';
  }
}

// ---------------------------------------------------------------------------
// Numbers & dates
// ---------------------------------------------------------------------------

const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** 15,810.00 / (7,073.46) / "-" for zero — the spreadsheet style on the forms. */
export function acct(n: number | null | undefined, dash = true): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '';
  const v = r2(n);
  if (v === 0) return dash ? '-' : '0.00';
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return v < 0 ? `(${s})` : s;
}

/** 2025-03-10 → 10/03/2025 (dd/mm/yyyy as on the SADP forms). */
export function dmy(iso: string | null | undefined, sep = '/'): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}${sep}${m}${sep}${y}`;
}

export function periodText(r: Pick<Report, 'period_from' | 'period_to'>, sep = '/'): string {
  if (!r.period_from && !r.period_to) return '';
  return `${dmy(r.period_from, sep)} - ${dmy(r.period_to, sep)}`;
}

// ---------------------------------------------------------------------------
// Classification helpers
// ---------------------------------------------------------------------------

/** Guess what a statement row is when the reader gave no kind. */
export function guessKind(description: string, reference: string | null, direction: 'credit' | 'debit'): TxnKind {
  const t = `${description} ${reference ?? ''}`.toLowerCase();
  if (/\bfee|charge|commission|levy|monthly account|service fee/.test(t)) return 'bank_charge';
  if (direction === 'credit') {
    if (/interest/.test(t)) return 'interest';
    if (/sadp|ministr|milestone|mgp|moafs|government|gov\b|pmu/.test(t)) return 'sadp';
    return 'contribution';
  }
  return 'payment';
}

/** Sign of a row on the bank balance. */
const signed = (t: Pick<Txn, 'amount_lsl' | 'direction'>) => (t.direction === 'credit' ? num(t.amount_lsl) : -num(t.amount_lsl));

export function txnSection(t: Txn, lines: ReportLine[]): Section | null {
  if (t.section) return t.section;
  if (t.kind === 'other_out') return 'F';
  const l = t.line_id ? lines.find((x) => x.id === t.line_id) : undefined;
  return l?.section ?? null;
}

/** The proof of payment matched to a payment, if any. */
export function popFor(t: Txn, docs: ReportDoc[]): { doc: ReportDoc; pay: PaymentProof } | null {
  if (!t.pop_doc_id || t.pop_index === null) return null;
  const doc = docs.find((d) => d.id === t.pop_doc_id);
  const pay = doc?.extracted?.payments?.[t.pop_index];
  return doc && pay ? { doc, pay } : null;
}

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function dayDiff(a: string | null, b: string | null): number {
  if (!a || !b) return 999;
  return Math.abs((Date.parse(a) - Date.parse(b)) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Sync: statement rows → cashbook entries; proofs of payment → payments
// ---------------------------------------------------------------------------

export interface SyncPlan {
  inserts: Partial<Txn>[];
  updates: { id: string; patch: Partial<Txn> }[];
  report: Partial<Report>;
}

const txnKey = (date: string | null, dir: string, amount: number, balance: number | null, desc: string) =>
  `${date ?? ''}|${dir}|${r2(amount).toFixed(2)}|${balance === null ? '' : r2(balance).toFixed(2)}|${norm(desc).slice(0, 24)}`;

/**
 * Work out what reading the documents adds: new statement rows (deduplicated —
 * the same statement can be uploaded twice), POP matches for payments that
 * have none, and the report's period / opening / closing balance when blank.
 */
export function planSync(b: ReportBundle): SyncPlan {
  const plan: SyncPlan = { inserts: [], updates: [], report: {} };
  const seen = new Set(b.txns.map((t) => txnKey(t.txn_date, t.direction, t.amount_lsl, t.balance_lsl, t.description)));
  const statements: Statement[] = [];

  for (const d of b.docs) {
    if (d.extraction_status !== 'done') continue;
    for (const s of d.extracted?.statements ?? []) {
      statements.push(s);
      for (const x of s.transactions ?? []) {
        const k = txnKey(x.date, x.direction, x.amount, x.balance, x.description);
        if (seen.has(k)) continue;
        seen.add(k);
        let kind = (x.kind ?? guessKind(x.description, x.reference, x.direction)) as TxnKind;
        // a refunded fee is a credit bank charge — keep; any other credit can't be a payment
        if (kind === 'payment' && x.direction === 'credit') kind = 'other_in';
        plan.inserts.push({
          report_id: b.report.id,
          doc_id: d.id,
          statement_no: s.statement_no,
          txn_date: x.date,
          description: x.description,
          reference: x.reference,
          amount_lsl: r2(x.amount),
          direction: x.direction,
          balance_lsl: x.balance,
          kind,
          line_id: kind === 'payment' ? x.line_id : null,
        });
      }
    }
  }

  // Period and balances from the statements, when not set by hand.
  const dated = statements.filter((s) => s.period_from || s.period_to);
  if (dated.length) {
    const first = [...dated].sort((x, y) => (x.period_from ?? x.period_to ?? '').localeCompare(y.period_from ?? y.period_to ?? ''))[0];
    const last = [...dated].sort((x, y) => (y.period_to ?? y.period_from ?? '').localeCompare(x.period_to ?? x.period_from ?? ''))[0];
    if (!b.report.period_from && first.period_from) plan.report.period_from = first.period_from;
    if (!b.report.period_to && last.period_to) plan.report.period_to = last.period_to;
    if (b.report.opening_balance_lsl === null && first.opening_balance !== null) plan.report.opening_balance_lsl = first.opening_balance;
    if (b.report.closing_balance_lsl === null && last.closing_balance !== null) plan.report.closing_balance_lsl = last.closing_balance;
  }
  const bank = statements.find((s) => s.bank_name)?.bank_name;
  if (!b.report.bank_name && bank) plan.report.bank_name = bank.toUpperCase();

  // Match proofs of payment to payments (existing + new).
  const proofs: { doc: ReportDoc; idx: number; pay: PaymentProof }[] = [];
  for (const d of b.docs) {
    if (d.extraction_status !== 'done') continue;
    (d.extracted?.payments ?? []).forEach((pay, idx) => proofs.push({ doc: d, idx, pay }));
  }
  const used = new Set(b.txns.filter((t) => t.pop_doc_id).map((t) => `${t.pop_doc_id}#${t.pop_index}`));
  // the same payment can appear in its notification and in its audit trail — count it once
  const usedPay = new Set(
    b.txns.map((t) => popFor(t, b.docs)).filter(Boolean).map((p) => `${r2(num(p!.pay.amount))}|${p!.pay.date}|${norm(p!.pay.payee)}`),
  );
  const take = (amount: number, date: string | null) => {
    const cands = proofs
      .filter((p) => !used.has(`${p.doc.id}#${p.idx}`) && p.pay.amount !== null && Math.abs(num(p.pay.amount) - amount) < 0.005)
      .filter((p) => !usedPay.has(`${r2(num(p.pay.amount))}|${p.pay.date}|${norm(p.pay.payee)}`))
      .map((p) => ({ p, dd: dayDiff(p.pay.date, date) }))
      .filter((x) => x.dd <= 45)
      .sort((x, y) => x.dd - y.dd || (y.p.pay.payee ? 1 : 0) - (x.p.pay.payee ? 1 : 0));
    const hit = cands[0]?.p;
    if (hit) {
      used.add(`${hit.doc.id}#${hit.idx}`);
      usedPay.add(`${r2(num(hit.pay.amount))}|${hit.pay.date}|${norm(hit.pay.payee)}`);
    }
    return hit;
  };
  const fromPop = (t: Partial<Txn>, hit: { doc: ReportDoc; idx: number; pay: PaymentProof }): Partial<Txn> => ({
    pop_doc_id: hit.doc.id,
    pop_index: hit.idx,
    ...(!t.supplier && hit.pay.payee ? { supplier: hit.pay.payee } : {}),
    ...(!t.cb_description && (hit.pay.payment_name || hit.pay.reference) ? { cb_description: hit.pay.payment_name || hit.pay.reference } : {}),
    ...(!t.line_id && hit.pay.line_id ? { line_id: hit.pay.line_id } : {}),
  });

  for (const t of b.txns) {
    if (t.kind !== 'payment' || t.pop_doc_id) continue;
    const hit = take(num(t.amount_lsl), t.txn_date);
    if (hit) plan.updates.push({ id: t.id, patch: fromPop(t, hit) });
  }
  for (const t of plan.inserts) {
    if (t.kind !== 'payment') continue;
    const hit = take(num(t.amount_lsl), t.txn_date ?? null);
    if (hit) Object.assign(t, fromPop(t, hit));
  }
  return plan;
}

/** True when the documents hold something the cashbook/report doesn't have yet. */
export function syncPending(b: ReportBundle): boolean {
  if (b.report.status !== 'draft') return false;
  const plan = planSync(b);
  return plan.inserts.length > 0 || plan.updates.length > 0 || Object.keys(plan.report).length > 0;
}

// One sync at a time per report: two overlapping syncs would both see the same
// "new" statement rows and insert them twice.
const syncChains = new Map<string, Promise<number>>();

/**
 * Bring the cashbook up to date with the report's documents: reads the report
 * fresh, adds statement rows not yet in the cashbook, matches proofs of payment
 * and fills period/balances. Safe to call often; errors are shown, not thrown.
 */
export function syncReport(reportId: string): Promise<number> {
  const prev = syncChains.get(reportId) ?? Promise.resolve(0);
  const next = prev
    .catch(() => 0)
    .then(async () => {
      try {
        return await applySync(await loadBundle(reportId));
      } catch (e) {
        toast.err(`Could not update the cashbook: ${errMsg(e)}`);
        return 0;
      }
    });
  syncChains.set(reportId, next);
  return next;
}

export async function applySync(b: ReportBundle): Promise<number> {
  const plan = planSync(b);
  let changed = 0;
  if (Object.keys(plan.report).length) {
    if (await updateReport(b.report.id, plan.report)) changed++;
  }
  if (plan.inserts.length) {
    const { error } = await supabase.from('mgp_report_txns').insert(plan.inserts);
    if (error) toast.err(errMsg(error));
    else changed += plan.inserts.length;
  }
  for (const u of plan.updates) if (await updateTxn(u.id, u.patch)) changed++;
  return changed;
}

// ---------------------------------------------------------------------------
// The forms
// ---------------------------------------------------------------------------

export interface CashbookRow {
  date: string;
  item: string;
  budget: string;
  supplier: string;
  description: string;
  credit: number | null;
  debit: number | null;
  accum: number | null;
  balance: number | null;
  /** supplier shown in red (the beneficiary / SADP), as on the form */
  red?: boolean;
  total?: boolean;
}

export interface FinRow {
  no: string;
  label: string;
  planned: number | null;
  incurred: number | null;
  receipts: string;
  ben: number | null;
  ifad: number | null;
  ida: number | null;
  diff: number | null;
  notes: string;
  kind: 'section' | 'line' | 'blank' | 'total' | 'realloc' | 'top';
}

export interface ReconRow {
  label: string;
  value: number | null;
  bold?: boolean;
  red?: boolean;
  /** header row with no value */
  head?: boolean;
}

export interface Totals {
  opening: number;
  closing: number;
  contributions: number;
  sadp: number;
  ownDeposits: number;
  interest: number;
  payments: number;
  bankCharges: number;
  otherOut: number;
  /** opening + credits − debits — should equal the closing balance */
  bookBalance: number;
}

export function totals(b: ReportBundle): Totals {
  const live = b.txns.filter((t) => t.kind !== 'exclude');
  const sum = (k: TxnKind) => r2(live.filter((t) => t.kind === k).reduce((s, t) => s + num(t.amount_lsl), 0));
  const bankCharges = r2(live.filter((t) => t.kind === 'bank_charge').reduce((s, t) => s - signed(t), 0));
  const opening = num(b.report.opening_balance_lsl);
  const out: Totals = {
    opening,
    closing: num(b.report.closing_balance_lsl),
    contributions: sum('contribution'),
    sadp: sum('sadp'),
    ownDeposits: sum('other_in'),
    interest: sum('interest'),
    payments: sum('payment'),
    bankCharges,
    otherOut: sum('other_out'),
    bookBalance: 0,
  };
  out.bookBalance = r2(opening + out.contributions + out.sadp + out.ownDeposits + out.interest - out.payments - out.bankCharges - out.otherOut);
  return out;
}

const byDate = (a: Txn, b: Txn) => (a.txn_date ?? '9999').localeCompare(b.txn_date ?? '9999') || a.updated_at.localeCompare(b.updated_at);

export function cashbookRows(b: ReportBundle): CashbookRow[] {
  const r = b.report;
  const t = totals(b);
  const rows: CashbookRow[] = [];
  let bal = t.opening;
  let accum = 0;
  const live = b.txns.filter((x) => x.kind !== 'exclude' && x.kind !== 'unclassified');

  rows.push({ date: dmy(r.period_from), item: '', budget: '', supplier: 'BANK STATEMENT', description: 'BALANCE B/F', credit: t.opening || null, debit: null, accum: null, balance: t.opening });

  const creditDesc: Partial<Record<TxnKind, string>> = {
    contribution: 'MATCHING BENEFICIARY CONTRIBUTION',
    sadp: MILESTONE_LABEL[r.milestone].toUpperCase(),
    other_in: 'OWN DEPOSIT',
  };
  for (const x of live.filter((x) => x.kind === 'contribution' || x.kind === 'sadp' || x.kind === 'other_in').sort(byDate)) {
    bal += num(x.amount_lsl);
    rows.push({
      date: dmy(x.txn_date),
      item: '',
      budget: '',
      supplier: x.supplier || (x.kind === 'sadp' ? 'SADP' : r.beneficiary_name.toUpperCase()),
      description: x.cb_description || creditDesc[x.kind]!,
      credit: num(x.amount_lsl),
      debit: null,
      accum: null,
      balance: r2(bal),
      red: x.kind !== 'other_in' && !x.supplier,
    });
  }

  // payments, grouped under their budget heading
  const pay = live.filter((x) => x.kind === 'payment' || x.kind === 'other_out');
  for (const s of SECTIONS) {
    const group = pay.filter((x) => (txnSection(x, b.lines) ?? 'A') === s.key).sort(byDate);
    const isOthers = s.key === 'F';
    if (!group.length && !isOthers) continue;
    group.forEach((x, i) => {
      accum += num(x.amount_lsl);
      bal -= num(x.amount_lsl);
      rows.push({
        date: dmy(x.txn_date),
        item: i === 0 ? s.code : '',
        budget: i === 0 ? s.cashbook : '',
        supplier: (x.supplier ?? '').toUpperCase(),
        description: x.cb_description || x.reference || x.description,
        credit: null,
        debit: num(x.amount_lsl),
        accum: r2(accum),
        balance: r2(bal),
      });
    });
    if (isOthers) {
      const bankName = (r.bank_name || 'BANK').toUpperCase();
      bal += t.interest;
      rows.push({ date: '', item: group.length ? '' : s.code, budget: group.length ? '' : s.cashbook, supplier: bankName, description: 'INTEREST RECEIVED', credit: t.interest, debit: null, accum: r2(accum), balance: r2(bal) });
      accum += t.bankCharges;
      bal -= t.bankCharges;
      rows.push({ date: '', item: s.code, budget: s.cashbook, supplier: bankName, description: 'BANK CHARGES', credit: null, debit: t.bankCharges, accum: r2(accum), balance: r2(bal) });
    }
  }
  rows.push({ date: '', item: '', budget: '', supplier: '', description: '', credit: null, debit: null, accum: r2(accum), balance: null, total: true });
  return rows;
}

/** Incurred per budget item (eligible payments assigned to it). */
export function incurredByLine(b: ReportBundle): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of b.txns) if (t.kind === 'payment' && t.line_id) m.set(t.line_id, r2((m.get(t.line_id) ?? 0) + num(t.amount_lsl)));
  return m;
}

export function finRows(b: ReportBundle): FinRow[] {
  const r = b.report;
  const t = totals(b);
  const inc = incurredByLine(b);
  const lines = [...b.lines].sort((x, y) => x.position - y.position);
  const pb = num(r.beneficiary_pct) / 100;
  const pi = num(r.ifad_pct) / 100;
  const pd = num(r.ida_pct) / 100;
  const mk = (kind: FinRow['kind'], no: string, label: string, planned: number | null, incurred: number | null, notes = ''): FinRow => {
    const has = incurred !== null || planned !== null;
    const i = incurred ?? 0;
    return {
      no, label, planned, incurred, receipts: '',
      ben: has ? r2(i * pb) : null,
      ifad: has ? r2(i * pi) : null,
      ida: has ? r2(i * pd) : null,
      diff: has ? r2((planned ?? 0) - i) : null,
      notes, kind,
    };
  };
  const blank = (): FinRow => ({ no: '', label: '', planned: null, incurred: null, receipts: '', ben: null, ifad: null, ida: null, diff: null, notes: '', kind: 'blank' });

  const sectionRows = (s: Section): { rows: FinRow[]; planned: number; incurred: number } => {
    const ls = lines.filter((l) => l.section === s);
    let planned = ls.reduce((a, l) => a + num(l.planned_lsl), 0);
    let incurred = ls.reduce((a, l) => a + (inc.get(l.id) ?? 0), 0);
    const sub: FinRow[] = ls.map((l) => mk('line', '', l.item, l.planned_lsl === null ? null : num(l.planned_lsl), inc.get(l.id) ?? 0, l.notes ?? ''));
    if (s === 'F') {
      sub.unshift(mk('line', '', 'Bank Charges (Less Interest received)', null, r2(t.bankCharges - t.interest)));
      incurred += t.bankCharges - t.interest;
      if (t.otherOut) {
        sub.push(mk('line', '', 'Other withdrawals', null, t.otherOut));
        incurred += t.otherOut;
      }
    }
    planned = r2(planned);
    incurred = r2(incurred);
    const head = mk('section', s, SECTION[s].title, planned || null, incurred);
    return { rows: [head, ...sub], planned, incurred };
  };

  const impl = (['A', 'B', 'C', 'D', 'E', 'F'] as Section[]).map((s) => ({ s, ...sectionRows(s) }));
  const ta = sectionRows('II');
  const tt = sectionRows('III');
  const implPlanned = r2(impl.reduce((a, x) => a + x.planned, 0));
  const implInc = r2(impl.reduce((a, x) => a + x.incurred, 0));

  const out: FinRow[] = [mk('top', 'I', 'Project Implementation Costs', implPlanned || null, implInc)];
  for (const x of impl) {
    out.push(...x.rows);
    if (x.s !== 'E' && x.s !== 'F') out.push(blank());
  }
  out.push(...ta.rows, blank(), ...tt.rows, blank());
  const totalPlanned = r2(implPlanned + ta.planned + tt.planned);
  const total = r2(implInc + ta.incurred + tt.incurred);
  out.push(mk('total', '', 'Total Costs', totalPlanned || null, total));

  // Reallocation: SADP money split IFAD : IDA, the beneficiary covers the rest.
  const gp = pi + pd || 1;
  const ifad = r2(t.sadp * (pi / gp));
  const ida = r2(t.sadp * (pd / gp));
  out.push({ no: '', label: 'Reallocation of Total Costs', planned: null, incurred: total, receipts: '', ben: r2(total - ifad - ida), ifad, ida, diff: null, notes: '', kind: 'realloc' });
  return out;
}

export function reconRows(b: ReportBundle): { rows: ReconRow[]; unexplained: number } {
  const t = totals(b);
  const received = r2(t.contributions + t.sadp);
  const net = r2(received - t.payments);
  const diff = r2(t.closing - net);
  const receipts = r2(t.opening + t.ownDeposits + t.interest);
  const explained = r2(receipts - t.bankCharges - t.otherOut);
  const unexplained = r2(diff - explained);
  const rows: ReconRow[] = [
    { label: 'MATCHING GRANT BENEFICIARY CONTRIBUTION', value: t.contributions },
    { label: 'TOTAL GRANT FUNDS FROM SADP PMU', value: t.sadp },
    { label: '', value: received, bold: true },
    { label: 'LESS: TOTAL ELIGIBLE EXPENDITURE FOR GRANT FINANCING', value: t.payments },
    { label: 'NET SURPLUS/DEFICIT OF FUNDS RECEIVED FROM ELIGIBLE EXPENDITURE', value: net, bold: true },
    { label: '', value: null },
    { label: 'AMOUNT HELD IN GRANT BANK ACCOUNT (Attach Bank Statement)', value: null, head: true },
    { label: 'BALANCE PER BANK STATEMENT', value: t.closing },
    { label: 'DIFFERENCE', value: diff },
    { label: 'EXPLANATION OF DIFFERENCE', value: null, head: true },
    { label: 'OPENING BALANCE', value: t.opening },
    { label: 'OWN DEPOSIT', value: t.ownDeposits },
    { label: 'INTEREST RECEIVED', value: t.interest },
    { label: 'TOTAL RECEIPTS', value: receipts },
    { label: 'LESS: BANK CHARGES', value: -t.bankCharges },
    ...(t.otherOut ? [{ label: 'LESS: OTHER WITHDRAWALS', value: -t.otherOut }] : []),
    { label: 'TOTAL EXPLAINED DIFFERENCES', value: explained },
    { label: '', value: null },
    { label: 'UNEXPLAINED DIFFERENCES (To be reimbursed to PMU)', value: unexplained, red: true },
  ];
  return { rows, unexplained };
}

// ---------------------------------------------------------------------------
// Document model — shared by the preview, PDF and Word exports
// ---------------------------------------------------------------------------

export interface ReportModel {
  beneficiary: string;
  district: string;
  place: string;
  grantNumber: string;
  grantDuration: string;
  reportNumber: string;
  milestoneNo: string;
  period: string;
  periodDots: string;
  reportingDate: string;
  principal: string;
  serviceProvider: string;
  cover_html: string;
  summary_html: string;
  cashbook: CashbookRow[];
  fin: FinRow[];
  recon: ReconRow[];
  fileName: string;
}

export function buildModel(b: ReportBundle): ReportModel {
  const r = b.report;
  const ms = r.milestone === 'm1' ? '1' : '2';
  const slug = r.beneficiary_name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase();
  return {
    beneficiary: r.beneficiary_name.toUpperCase(),
    district: (r.district ?? '').toUpperCase(),
    place: r.place_of_implementation ?? [r.district].filter(Boolean).join(''),
    grantNumber: r.grant_number ?? '',
    grantDuration: r.grant_duration ?? '',
    reportNumber: r.report_number ?? ms,
    milestoneNo: ms,
    period: periodText(r),
    periodDots: periodText(r, ' '),
    reportingDate: dmy(r.reporting_date),
    principal: r.principal_applicant ?? '',
    serviceProvider: r.service_provider ?? '',
    cover_html: r.cover_html ?? '',
    summary_html: r.summary_html ?? '',
    cashbook: cashbookRows(b),
    fin: finRows(b),
    recon: reconRows(b).rows,
    fileName: `${slug}_M${ms}_REPORT_v${r.version}`,
  };
}

/** Things that should be fixed before saving. Empty = ready. */
export function readinessIssues(b: ReportBundle): { blocking: string[]; warnings: string[] } {
  const blocking: string[] = [];
  const warnings: string[] = [];
  const r = b.report;
  if (!r.period_from || !r.period_to) blocking.push('Enter the reporting period.');
  if (!r.reporting_date) blocking.push('Enter the reporting date.');
  if (r.closing_balance_lsl === null) blocking.push('Enter the balance per bank statement (closing balance).');
  if (!b.lines.length) blocking.push('Add the approved budget items.');
  const busy = b.docs.filter((d) => d.extraction_status === 'pending' || d.extraction_status === 'extracting');
  if (busy.length) blocking.push(`${busy.length} document(s) are still being read.`);
  const failed = b.docs.filter((d) => d.extraction_status === 'failed');
  if (failed.length) warnings.push(`${failed.length} document(s) could not be read — enter their rows by hand or upload a clearer copy.`);
  const uncl = b.txns.filter((t) => t.kind === 'unclassified');
  if (uncl.length) blocking.push(`${uncl.length} bank transaction(s) are not classified.`);
  const pays = b.txns.filter((t) => t.kind === 'payment');
  const noLine = pays.filter((t) => !t.line_id);
  if (noLine.length) blocking.push(`${noLine.length} payment(s) have no budget item.`);
  const noSupplier = pays.filter((t) => !t.supplier?.trim());
  if (noSupplier.length) blocking.push(`${noSupplier.length} payment(s) have no supplier.`);
  const noPop = pays.filter((t) => !t.pop_doc_id);
  if (noPop.length) warnings.push(`${noPop.length} payment(s) have no proof of payment matched.`);
  const tt = totals(b);
  if (r.closing_balance_lsl !== null && Math.abs(tt.bookBalance - tt.closing) >= 0.01)
    warnings.push(`The cashbook ends at ${money(tt.bookBalance)} but the bank statement shows ${money(tt.closing)} — a statement row may be missing or left out.`);
  const { unexplained } = reconRows(b);
  if (Math.abs(unexplained) >= 0.01) warnings.push(`Unexplained difference of ${money(unexplained)} on the reconciliation (to be reimbursed to PMU).`);
  if (!r.cover_html?.trim()) warnings.push('No cover page pasted yet.');
  if (!r.summary_html?.trim()) warnings.push('No executive summary pasted yet.');
  return { blocking, warnings };
}

// ---------------------------------------------------------------------------
// Standard cover page (Annex V/A Project Summary Form) — a starting point
// ---------------------------------------------------------------------------

export function standardCoverHtml(b: ReportBundle, extra: { projectTitle?: string; totalCost?: number | null; totalGrant?: number | null; currentPayment?: number | null }): string {
  const r = b.report;
  const e = (s: string | null | undefined) => (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const m = (n: number | null | undefined) => (n ? acct(n) : '');
  return `<p style="text-align:center"><u><i>Annex V/A: Applicant's Progress report Forms</i></u></p>
<p style="text-align:center"><i>(Cover Page)</i></p>
<table>
<tr><td colspan="4"><b>I. PROJECT SUMMARY FORM</b></td></tr>
<tr><td>Project Title:</td><td colspan="3"><b>${e(extra.projectTitle?.toUpperCase())}</b></td></tr>
<tr><td>Project Registration Number:</td><td>${e(r.grant_number)}</td><td>District</td><td><b>${e(r.district?.toUpperCase())}</b></td></tr>
<tr><td></td><td></td><td>Location</td><td><b>${e(r.place_of_implementation?.toUpperCase())}</b></td></tr>
<tr><td>Period covered by the Report:</td><td colspan="3">${e(periodText(r))}</td></tr>
<tr><td>Total Project Cost:</td><td><b>${m(extra.totalCost)}</b></td><td>Total Grant:</td><td><b>${m(extra.totalGrant)}</b></td></tr>
<tr><td></td><td></td><td>Current Grant Payment:</td><td><b>${m(extra.currentPayment)}</b></td></tr>
<tr><td>Applicant Organisation:</td><td colspan="3"><b>${e(r.beneficiary_name.toUpperCase())}</b></td></tr>
<tr><td>Principal Applicant:</td><td><b>${e(r.principal_applicant?.toUpperCase())}</b></td><td>Service Provider:</td><td><b>${e(r.service_provider?.toUpperCase())}</b></td></tr>
<tr><td>Signature of Principal Applicants:</td><td></td><td>Signature of Service Provider:</td><td></td></tr>
<tr><td>Date:</td><td>${e(dmy(r.reporting_date))}</td><td>Date:</td><td>${e(dmy(r.reporting_date))}</td></tr>
<tr><td colspan="4" style="text-align:center">( ONLY FOR OFFICE USE)</td></tr>
<tr><td colspan="2">Received by the CGP Secretariat on date:</td><td colspan="2">(dd/mm/yy)</td></tr>
<tr><td colspan="2">Name and Signature of CGP Officer:</td><td colspan="2"></td></tr>
</table>`;
}

// ---------------------------------------------------------------------------
// Data access
// ---------------------------------------------------------------------------

export async function listReports(): Promise<Report[]> {
  const { data, error } = await supabase.from('mgp_reports').select('*').order('updated_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Report[];
}

export async function loadBundle(id: string): Promise<ReportBundle & { versions: VersionRow[] }> {
  const [r, l, d, t, v] = await Promise.all([
    supabase.from('mgp_reports').select('*').eq('id', id).single(),
    supabase.from('mgp_report_lines').select('*').eq('report_id', id).order('position'),
    supabase.from('mgp_report_docs').select('*').eq('report_id', id).order('created_at'),
    supabase.from('mgp_report_txns').select('*').eq('report_id', id).order('txn_date', { nullsFirst: false }),
    supabase.from('mgp_report_versions').select('*').eq('report_id', id).order('version', { ascending: false }),
  ]);
  const err = [r, l, d, t, v].find((x) => x.error)?.error;
  if (err) throw err;
  return {
    report: r.data as Report,
    lines: (l.data ?? []) as ReportLine[],
    docs: (d.data ?? []) as ReportDoc[],
    txns: (t.data ?? []) as Txn[],
    versions: (v.data ?? []) as VersionRow[],
  };
}

async function run<T>(p: PromiseLike<{ data: T; error: unknown }>, okMsg?: string): Promise<T | null> {
  const { data, error } = await p;
  if (error) {
    const msg = errMsg(error);
    toast.err(/mgp_reports_tracking_id_milestone_key|duplicate key/i.test(msg) ? 'This enterprise already has a report for that milestone — open that one instead.' : msg);
    return null;
  }
  if (okMsg) toast.ok(okMsg);
  return data;
}

export const createReport = (row: Partial<Report> & { tracking_id: string; milestone: Milestone; beneficiary_name: string }) =>
  run(supabase.from('mgp_reports').insert(row).select('*').single()) as Promise<Report | null>;
export const updateReport = (id: string, patch: Partial<Report>) =>
  run(supabase.from('mgp_reports').update(patch).eq('id', id).select('*').single()) as Promise<Report | null>;
export const deleteReport = (id: string) => run(supabase.from('mgp_reports').delete().eq('id', id), 'Report deleted');

export const addLine = (reportId: string, row: Partial<ReportLine>) =>
  run(supabase.from('mgp_report_lines').insert({ report_id: reportId, ...row }).select('*').single()) as Promise<ReportLine | null>;
export const updateLine = (id: string, patch: Partial<ReportLine>) =>
  run(supabase.from('mgp_report_lines').update(patch).eq('id', id).select('*').single()) as Promise<ReportLine | null>;
export const deleteLine = (id: string) => run(supabase.from('mgp_report_lines').delete().eq('id', id));

export const addTxn = (reportId: string, row: Partial<Txn>) =>
  run(supabase.from('mgp_report_txns').insert({ report_id: reportId, manual: true, ...row }).select('*').single()) as Promise<Txn | null>;
export const updateTxn = (id: string, patch: Partial<Txn>) =>
  run(supabase.from('mgp_report_txns').update(patch).eq('id', id).select('*').single()) as Promise<Txn | null>;
export const deleteTxn = (id: string) => run(supabase.from('mgp_report_txns').delete().eq('id', id));

export const updateDoc = (id: string, patch: Partial<ReportDoc>) =>
  run(supabase.from('mgp_report_docs').update(patch).eq('id', id).select('*').single()) as Promise<ReportDoc | null>;

/** Delete a document, the cashbook rows read from it and its file. */
export async function deleteDoc(d: ReportDoc) {
  const t = await run(supabase.from('mgp_report_txns').delete().eq('doc_id', d.id).eq('manual', false));
  if (t === null) return null;
  const ok = await run(supabase.from('mgp_report_docs').delete().eq('id', d.id));
  if (ok !== null && d.storage_path) await supabase.storage.from('mgp-reports').remove([d.storage_path]);
  return ok;
}

/** Copy the approved items from the enterprise's budget allocation for the milestone. */
export async function importBudgetLines(b: ReportBundle, allocationId: string): Promise<number> {
  const { data, error } = await supabase.from('mgp_budget_lines').select('item, budgeted_lsl, category, position').eq('allocation_id', allocationId).order('position');
  if (error) {
    toast.err(errMsg(error));
    return 0;
  }
  const have = new Set(b.lines.map((l) => norm(l.item)));
  let pos = b.lines.length ? Math.max(...b.lines.map((l) => l.position)) + 1 : 0;
  const rows = (data ?? [])
    .filter((x: { item: string }) => x.item.trim() && !have.has(norm(x.item)))
    .map((x: { item: string; budgeted_lsl: number | null; category: string | null }) => ({
      report_id: b.report.id,
      position: pos++,
      item: x.item.split('\n')[0].trim(),
      planned_lsl: x.budgeted_lsl,
      section: sectionForCategory(x.category),
    }));
  if (!rows.length) return 0;
  const { error: e2 } = await supabase.from('mgp_report_lines').insert(rows);
  if (e2) {
    toast.err(errMsg(e2));
    return 0;
  }
  return rows.length;
}

const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export async function uploadDoc(reportId: string, file: File): Promise<ReportDoc | null> {
  const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : '');
  if (!EXT[mime]) {
    toast.err(`${file.name}: upload a PDF or a photo (JPG, PNG, WEBP).`);
    return null;
  }
  if (file.size > 30 * 1024 * 1024) {
    toast.err(`${file.name} is larger than 30 MB — split it into smaller files.`);
    return null;
  }
  const path = `${reportId}/${crypto.randomUUID()}.${EXT[mime]}`;
  const up = await supabase.storage.from('mgp-reports').upload(path, file, { contentType: mime, upsert: false });
  if (up.error) {
    toast.err(`${file.name}: ${up.error.message}`);
    return null;
  }
  const d = (await run(
    supabase.from('mgp_report_docs').insert({ report_id: reportId, storage_path: path, original_filename: file.name, mime_type: mime, size_bytes: file.size }).select('*').single(),
  )) as ReportDoc | null;
  if (!d) await supabase.storage.from('mgp-reports').remove([path]);
  return d;
}

export async function extractDoc(id: string): Promise<ReportDoc | null> {
  const { data, error } = await supabase.functions.invoke('mgp-extract-report-doc', { body: { doc_id: id } });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = (await ctx.json()).error ?? msg;
    } catch {
      /* keep default */
    }
    toast.err(`Could not read the document: ${msg}`);
    return null;
  }
  return (data?.doc ?? null) as ReportDoc | null;
}

export async function docUrl(d: Pick<ReportDoc, 'storage_path'>): Promise<string | null> {
  if (!d.storage_path) return null;
  const { data, error } = await supabase.storage.from('mgp-reports').createSignedUrl(d.storage_path, 600);
  if (error) {
    toast.err(error.message);
    return null;
  }
  return data.signedUrl;
}

export async function docBytes(d: Pick<ReportDoc, 'storage_path'>): Promise<Blob | null> {
  if (!d.storage_path) return null;
  const { data, error } = await supabase.storage.from('mgp-reports').download(d.storage_path);
  return error ? null : data;
}

export const saveReport = (id: string) => run(supabase.rpc('mgp_report_save', { p_report_id: id })) as Promise<number | null>;
export const reopenReport = (id: string) => run(supabase.rpc('mgp_report_reopen', { p_report_id: id })) as Promise<number | null>;

/**
 * Order of the attached documents in the printed pack: proofs of payment (in
 * cashbook order), then bank statements (oldest first), then anything else.
 */
export function packDocs(b: ReportBundle): ReportDoc[] {
  const firstPay = new Map<string, string>();
  for (const t of [...b.txns].sort(byDate)) if (t.pop_doc_id && !firstPay.has(t.pop_doc_id)) firstPay.set(t.pop_doc_id, t.txn_date ?? '9999');
  const firstStmt = (d: ReportDoc) => (d.extracted?.statements ?? []).map((s) => s.period_from ?? s.period_to ?? '9999').sort()[0] ?? '9999';
  const rank = (d: ReportDoc) => {
    if (d.doc_type === 'proof_of_payment' || d.doc_type === 'audit_trail') return 0;
    if (d.doc_type === 'bank_statement') return 1;
    return 2;
  };
  const key = (d: ReportDoc) => (rank(d) === 0 ? firstPay.get(d.id) ?? '9999' : rank(d) === 1 ? firstStmt(d) : d.created_at);
  return b.docs.filter((d) => d.include_in_pack && d.storage_path).sort((x, y) => rank(x) - rank(y) || key(x).localeCompare(key(y)));
}

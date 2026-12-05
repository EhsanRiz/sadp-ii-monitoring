/**
 * Budget Allocation module (migration 480).
 *
 * One allocation per enterprise per milestone. Lines are the budget items from
 * the procurement plan; quotations are uploaded files read by the
 * `mgp-extract-quotation` edge function. Each line proposes one quotation.
 * Saving locks the allocation and stores a snapshot (mgp_budget_versions).
 */
import { supabase } from './supabase';
import { errMsg } from './data';
import { toast } from '../components/ui';

export type Milestone = 'm1' | 'm2';

export interface Allocation {
  id: string;
  tracking_id: string;
  milestone: Milestone;
  round_label: string;
  district: string | null;
  beneficiary_name: string;
  project_number: string | null;
  milestone_amount_lsl: number | null;
  beneficiary_rep: string | null;
  sp_rep: string | null;
  pfo_name: string | null;
  status: 'draft' | 'saved';
  version: number;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
  saved_by: string | null;
  saved_at: string | null;
}

export interface BudgetLine {
  id: string;
  allocation_id: string;
  position: number;
  item: string;
  budgeted_lsl: number | null;
  budget_note: string | null;
  available_lsl: number | null;
  proposed_quotation_id: string | null;
  comments: string | null;
  /** 490: what is being bought */
  category: Category | null;
  quantity: number | null;
  unit: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface QuoteLineItem {
  description: string;
  qty: number | null;
  unit_price: number | null;
  total: number | null;
}

export interface Quotation {
  id: string;
  allocation_id: string;
  line_id: string | null;
  storage_path: string | null;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  supplier: string | null;
  /** 490: the supplier register entry this quote is linked to (set by the database) */
  supplier_id?: string | null;
  quote_date: string | null;
  quote_number: string | null;
  quoted_total_lsl: number | null;
  line_items: QuoteLineItem[];
  selected_item_index: number | null;
  share_pct: number;
  amount_lsl: number | null;
  suggested_item: string | null;
  warnings: string[];
  extraction_status: 'pending' | 'extracting' | 'done' | 'failed' | 'manual';
  extraction_notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
}

export interface VersionRow {
  id: string;
  allocation_id: string;
  version: number;
  snapshot: { allocation: Allocation; lines: BudgetLine[]; quotations: Quotation[] };
  saved_by: string | null;
  saved_at: string;
}

export interface AllocationBundle {
  allocation: Allocation;
  lines: BudgetLine[];
  quotations: Quotation[];
}

export type Category = 'structure' | 'livestock' | 'feed' | 'water' | 'equipment' | 'shade_net' | 'transport' | 'labour' | 'other';

export const CATEGORIES: { key: Category; label: string; color: string }[] = [
  { key: 'structure', label: 'Structure & building materials', color: '#A78C83' },
  { key: 'livestock', label: 'Livestock / planting material', color: '#008C44' },
  { key: 'feed', label: 'Feed & inputs', color: '#A6CC38' },
  { key: 'water', label: 'Water (borehole, tanks, irrigation)', color: '#00ADEF' },
  { key: 'equipment', label: 'Equipment & tools', color: '#7F6B64' },
  { key: 'shade_net', label: 'Shade nets & tunnels', color: '#4FB3A9' },
  { key: 'transport', label: 'Transport', color: '#E0A526' },
  { key: 'labour', label: 'Labour', color: '#C06C84' },
  { key: 'other', label: 'Other', color: '#94A3B8' },
];
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label])) as Record<Category, string>;

/** The quote line a quantity can be read from: the chosen line, or the only line. */
export function quoteQuantity(q: Quotation | undefined): number | null {
  if (!q) return null;
  const items = q.line_items ?? [];
  const it = q.selected_item_index !== null ? items[q.selected_item_index] : items.length === 1 ? items[0] : undefined;
  const n = it?.qty;
  return typeof n === 'number' && n > 0 ? n : null;
}

export const MILESTONE_LABEL: Record<Milestone, string> = { m1: 'Milestone 1', m2: 'Milestone 2' };
export const DEFAULT_PFO = 'Mopeli Mphoto';

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

/** "M16,200.00" (always 2 decimals, as on the SADP form). */
export function money(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '';
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '-' : ''}M${s}`;
}

/** Parse what people type: "M 15 000,00", "15,000.00", "15000" → 15000. */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[MmRr\s]/g, '').replace(/,(?=\d{3}(\D|$))/g, '');
  if (!t) return null;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Money left for the item: the available figure if entered, else the budgeted one. */
export function lineBase(l: BudgetLine): number | null {
  return num(l.available_lsl) ?? num(l.budgeted_lsl);
}

export function proposedQuote(l: BudgetLine, quotes: Quotation[]): Quotation | undefined {
  return l.proposed_quotation_id ? quotes.find((q) => q.id === l.proposed_quotation_id) : undefined;
}

export function lineVariance(l: BudgetLine, quotes: Quotation[]): number | null {
  const base = lineBase(l);
  const p = proposedQuote(l, quotes);
  const amt = num(p?.amount_lsl);
  if (base === null || amt === null) return null;
  return Math.round((base - amt) * 100) / 100;
}

export function quotesForLine(l: BudgetLine, quotes: Quotation[]): Quotation[] {
  return quotes
    .filter((q) => q.line_id === l.id)
    .sort((a, b) => (num(a.amount_lsl) ?? Infinity) - (num(b.amount_lsl) ?? Infinity) || a.created_at.localeCompare(b.created_at));
}

export function quoteLabel(q: Quotation): string {
  return q.supplier || q.original_filename || 'Quotation';
}

/** Amount counted for a quote from its chosen line (or total) and share %. */
export function quoteAmount(q: Pick<Quotation, 'line_items' | 'selected_item_index' | 'quoted_total_lsl' | 'share_pct'>): number | null {
  const items = q.line_items ?? [];
  let base: number | null = null;
  if (q.selected_item_index !== null && items[q.selected_item_index]) base = num(items[q.selected_item_index].total);
  else base = num(q.quoted_total_lsl) ?? (items.length ? items.reduce((s, i) => s + (num(i.total) ?? 0), 0) : null);
  if (base === null) return null;
  return Math.round(base * (Number(q.share_pct) || 100)) / 100;
}

// ---------------------------------------------------------------------------
// Draft helper: pick cheapest quote + draft comments where empty
// ---------------------------------------------------------------------------

export function draftComment(l: BudgetLine, quotes: Quotation[]): string {
  const p = proposedQuote(l, quotes);
  if (!p) return '';
  const others = quotesForLine(l, quotes).filter((q) => q.id !== p.id);
  const name = quoteLabel(p);
  const parts: string[] = [];
  if (others.length === 0) parts.push(`${name} was single sourced.`);
  else if (others.every((o) => (num(o.amount_lsl) ?? Infinity) >= (num(p.amount_lsl) ?? 0)))
    parts.push(`${name} was selected because it is the most affordable and reliable.`);
  else parts.push(`${name} was selected because it is reliable.`);
  if (Number(p.share_pct) < 100) {
    const full = quoteAmount({ ...p, share_pct: 100 });
    parts.push(`The cost is shared: we are paying ${money(num(p.amount_lsl))} as ${Number(p.share_pct)}% of ${money(full)}.`);
  }
  const v = lineVariance(l, quotes);
  if (v !== null && v > 0) parts.push('The remaining funds will be used on other activities.');
  if (v !== null && v < 0) parts.push(`The quote exceeds the budget by ${money(-v)}.`);
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Document model — shared by the on-screen preview, .docx and PDF
// ---------------------------------------------------------------------------

export interface DocLine {
  item: string;
  budgeted: string;
  quoted_amounts: string;
  quoted_suppliers: string;
  proposed: string;
  variance: string;
  comments: string;
}

export interface DocModel {
  round: string;
  milestone_no: string;
  district: string;
  beneficiary: string;
  project_number: string;
  milestone_amount: string;
  beneficiary_rep: string;
  sp_rep: string;
  pfo: string;
  lines: DocLine[];
  fileName: string;
}

export function buildDocModel({ allocation: a, lines, quotations }: AllocationBundle): DocModel {
  const sorted = [...lines].sort((x, y) => x.position - y.position);
  const docLines = sorted.map<DocLine>((l) => {
    const qs = quotesForLine(l, quotations);
    const p = proposedQuote(l, quotations);
    const v = lineVariance(l, quotations);
    const budgeted = [money(num(l.budgeted_lsl)), l.budget_note ? `(${l.budget_note})` : ''].filter(Boolean).join('\n\n');
    return {
      item: l.item,
      budgeted,
      quoted_amounts: qs.map((q) => money(num(q.amount_lsl)) || '—').join('\n\n'),
      quoted_suppliers: qs.map(quoteLabel).join('\n\n'),
      proposed: p ? `${quoteLabel(p)}\n${money(num(p.amount_lsl))}` : '',
      variance: v === null ? '' : v === 0 ? 'NIL' : money(v),
      comments: l.comments ?? '',
    };
  });
  const ms = a.milestone === 'm1' ? '1' : '2';
  const slug = a.beneficiary_name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase();
  return {
    round: a.round_label || '3',
    milestone_no: ms,
    district: (a.district ?? '').toUpperCase(),
    beneficiary: a.beneficiary_name.toUpperCase(),
    project_number: a.project_number ?? '',
    milestone_amount: money(num(a.milestone_amount_lsl)),
    beneficiary_rep: a.beneficiary_rep ?? '',
    sp_rep: a.sp_rep ?? '',
    pfo: a.pfo_name ?? '',
    lines: docLines,
    fileName: `${slug}_MILESTONE_${ms}_BUDGET_ALLOCATION_v${a.version}`,
  };
}

// ---------------------------------------------------------------------------
// Data access
// ---------------------------------------------------------------------------

export async function listAllocations(): Promise<Allocation[]> {
  const { data, error } = await supabase.from('mgp_budget_allocations').select('*').order('updated_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Allocation[];
}

export async function loadBundle(id: string): Promise<AllocationBundle & { versions: VersionRow[] }> {
  const [a, l, q, v] = await Promise.all([
    supabase.from('mgp_budget_allocations').select('*').eq('id', id).single(),
    supabase.from('mgp_budget_lines').select('*').eq('allocation_id', id).order('position'),
    supabase.from('mgp_quotations').select('*').eq('allocation_id', id).order('created_at'),
    supabase.from('mgp_budget_versions').select('*').eq('allocation_id', id).order('version', { ascending: false }),
  ]);
  const err = [a, l, q, v].find((r) => r.error)?.error;
  if (err) throw err;
  return {
    allocation: a.data as Allocation,
    lines: (l.data ?? []) as BudgetLine[],
    quotations: (q.data ?? []) as Quotation[],
    versions: (v.data ?? []) as VersionRow[],
  };
}

async function run<T>(p: PromiseLike<{ data: T; error: unknown }>, okMsg?: string): Promise<T | null> {
  const { data, error } = await p;
  if (error) {
    const msg = errMsg(error);
    toast.err(
      /mgp_budget_allocations_tracking_id_milestone_key|duplicate key/i.test(msg)
        ? 'This enterprise already has a budget allocation for that milestone — open that one instead.'
        : msg,
    );
    return null;
  }
  if (okMsg) toast.ok(okMsg);
  return data;
}

export async function createAllocation(row: Partial<Allocation> & { tracking_id: string; milestone: Milestone; beneficiary_name: string }) {
  return run(supabase.from('mgp_budget_allocations').insert(row).select('*').single()) as Promise<Allocation | null>;
}

export async function updateAllocation(id: string, patch: Partial<Allocation>) {
  return run(supabase.from('mgp_budget_allocations').update(patch).eq('id', id).select('*').single()) as Promise<Allocation | null>;
}

export async function deleteAllocation(id: string) {
  return run(supabase.from('mgp_budget_allocations').delete().eq('id', id), 'Budget allocation deleted');
}

export async function addLine(allocationId: string, position: number, item = '') {
  return run(supabase.from('mgp_budget_lines').insert({ allocation_id: allocationId, position, item }).select('*').single()) as Promise<BudgetLine | null>;
}

export async function updateLine(id: string, patch: Partial<BudgetLine>) {
  return run(supabase.from('mgp_budget_lines').update(patch).eq('id', id).select('*').single()) as Promise<BudgetLine | null>;
}

export async function deleteLine(id: string) {
  return run(supabase.from('mgp_budget_lines').delete().eq('id', id));
}

export async function updateQuotation(id: string, patch: Partial<Quotation>) {
  return run(supabase.from('mgp_quotations').update(patch).eq('id', id).select('*').single()) as Promise<Quotation | null>;
}

export async function deleteQuotation(q: Quotation) {
  const ok = await run(supabase.from('mgp_quotations').delete().eq('id', q.id));
  if (ok !== null && q.storage_path) await supabase.storage.from('mgp-quotations').remove([q.storage_path]);
  return ok;
}

const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Upload a file, create its quotation row, then have it read. */
export async function uploadQuotation(allocationId: string, file: File): Promise<Quotation | null> {
  const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : '');
  if (!EXT[mime]) {
    toast.err(`${file.name}: upload a PDF or a photo (JPG, PNG, WEBP).`);
    return null;
  }
  if (file.size > 20 * 1024 * 1024) {
    toast.err(`${file.name} is larger than 20 MB.`);
    return null;
  }
  const path = `${allocationId}/${crypto.randomUUID()}.${EXT[mime]}`;
  const up = await supabase.storage.from('mgp-quotations').upload(path, file, { contentType: mime, upsert: false });
  if (up.error) {
    toast.err(`${file.name}: ${up.error.message}`);
    return null;
  }
  const q = (await run(
    supabase
      .from('mgp_quotations')
      .insert({ allocation_id: allocationId, storage_path: path, original_filename: file.name, mime_type: mime, size_bytes: file.size })
      .select('*')
      .single(),
  )) as Quotation | null;
  if (!q) {
    await supabase.storage.from('mgp-quotations').remove([path]);
    return null;
  }
  return q;
}

/** Ask the edge function to read a quotation. Returns the updated row. */
export async function extractQuotation(id: string): Promise<Quotation | null> {
  const { data, error } = await supabase.functions.invoke('mgp-extract-quotation', { body: { quotation_id: id } });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = (await ctx.json()).error ?? msg;
    } catch {
      /* keep default */
    }
    toast.err(`Could not read quotation: ${msg}`);
    return null;
  }
  return (data?.quotation ?? null) as Quotation | null;
}

export async function quotationUrl(q: Quotation): Promise<string | null> {
  if (!q.storage_path) return null;
  const { data, error } = await supabase.storage.from('mgp-quotations').createSignedUrl(q.storage_path, 600);
  if (error) {
    toast.err(error.message);
    return null;
  }
  return data.signedUrl;
}

export async function saveAllocation(id: string): Promise<number | null> {
  return run(supabase.rpc('mgp_budget_save', { p_allocation_id: id })) as Promise<number | null>;
}

export async function reopenAllocation(id: string): Promise<number | null> {
  return run(supabase.rpc('mgp_budget_reopen', { p_allocation_id: id })) as Promise<number | null>;
}

/** Things that should be fixed before saving. Empty = ready. */
export function readinessIssues({ allocation: a, lines, quotations }: AllocationBundle): string[] {
  const out: string[] = [];
  if (num(a.milestone_amount_lsl) === null) out.push('Enter the milestone amount.');
  if (!a.beneficiary_rep?.trim()) out.push('Enter the beneficiary representative (signs the form).');
  if (!a.sp_rep?.trim()) out.push('Enter the service provider representative.');
  if (!a.pfo_name?.trim()) out.push('Enter who checks it for the SADP PFO.');
  if (!lines.length) out.push('Add at least one budget item.');
  for (const l of lines) {
    const name = l.item || 'An unnamed budget item';
    if (!l.item.trim()) out.push('A budget item has no name.');
    if (num(l.budgeted_lsl) === null) out.push(`${name}: enter the budgeted amount.`);
    if (!l.proposed_quotation_id) out.push(`${name}: choose the proposed supplier.`);
    else if (num(proposedQuote(l, quotations)?.amount_lsl) === null) out.push(`${name}: the proposed quotation has no amount.`);
  }
  const busy = quotations.filter((q) => q.extraction_status === 'extracting' || q.extraction_status === 'pending');
  if (busy.length) out.push(`${busy.length} quotation(s) are still being read.`);
  return out;
}

/**
 * Admin clean-up: delete uploaded quotation files that no quotation points to
 * any more (e.g. left behind when an allocation was deleted outside the app).
 * Returns how many files were removed.
 */
export async function cleanupOrphanFiles(): Promise<number> {
  const bucket = supabase.storage.from('mgp-quotations');
  const [{ data: folders, error }, { data: used, error: e2 }] = await Promise.all([
    bucket.list('', { limit: 1000 }),
    supabase.from('mgp_quotations').select('storage_path'),
  ]);
  if (error || e2) throw error ?? e2;
  const keep = new Set((used ?? []).map((r: { storage_path: string | null }) => r.storage_path).filter(Boolean));
  const orphans: string[] = [];
  for (const f of folders ?? []) {
    if (f.id) continue; // a file at the root — not one of ours
    const { data: files, error: e3 } = await bucket.list(f.name, { limit: 1000 });
    if (e3) throw e3;
    for (const x of files ?? []) {
      const path = `${f.name}/${x.name}`;
      if (x.id && !keep.has(path)) orphans.push(path);
    }
  }
  if (orphans.length) {
    const { error: e4 } = await bucket.remove(orphans);
    if (e4) throw e4;
  }
  return orphans.length;
}

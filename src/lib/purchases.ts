/**
 * Purchases — what each enterprise is buying, from whom, for how much.
 *
 * Built from the budget allocations. "Saved only" (the default) counts the
 * signed record: a saved allocation as it stands, or — while a reopened one is
 * being revised — its last saved version. "Include drafts" uses every
 * allocation's current working copy.
 */
import { supabase } from './supabase';
import type { Item } from './data';
import { quotesForLine, STATUS_META, type Allocation, type BudgetLine, type Category, type Milestone, type Quotation, type VersionRow } from './budget';

export interface Supplier {
  id: string;
  name: string;
  key: string;
  aliases: string[];
  phone: string | null;
  notes: string | null;
}

export interface PurchaseData {
  allocations: Allocation[];
  lines: BudgetLine[];
  quotations: Quotation[];
  versions: Pick<VersionRow, 'allocation_id' | 'version' | 'snapshot' | 'saved_at' | 'status'>[];
  suppliers: Supplier[];
}

export interface PurchaseRow {
  allocationId: string;
  enterprise: string;
  district: string;
  enterpriseType: string | null;
  milestone: Milestone;
  statusLabel: string;
  saved: boolean;
  lineId: string;
  category: Category | null;
  item: string;
  quantity: number | null;
  unit: string | null;
  supplierId: string | null;
  supplier: string;
  amount: number | null;
  budgeted: number | null;
  unitPrice: number | null;
  quotes: number;
}

export async function loadPurchaseData(): Promise<PurchaseData> {
  const [a, l, q, v, s] = await Promise.all([
    supabase.from('mgp_budget_allocations').select('*'),
    supabase.from('mgp_budget_lines').select('*'),
    supabase.from('mgp_quotations').select('*'),
    supabase.from('mgp_budget_versions').select('allocation_id, version, snapshot, saved_at, status'),
    supabase.from('mgp_suppliers').select('id, name, key, aliases, phone, notes').order('name'),
  ]);
  const err = [a, l, q, v, s].find((r) => r.error)?.error;
  if (err) throw err;
  return {
    allocations: (a.data ?? []) as Allocation[],
    lines: (l.data ?? []) as BudgetLine[],
    quotations: (q.data ?? []) as Quotation[],
    versions: (v.data ?? []) as PurchaseData['versions'],
    suppliers: (s.data ?? []) as Supplier[],
  };
}

const known = (name: string | undefined) => (name && name !== '(unknown enterprise)' ? name : undefined);
const n = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * Which record counts:
 *  - 'approved'  only SADP-approved versions
 *  - 'official'  the approved version, else the latest saved/submitted one (not a returned one)
 *  - 'drafts'    every allocation's current working copy
 */
export type PurchaseMode = 'approved' | 'official' | 'drafts';

export function buildPurchaseRows(d: PurchaseData, items: Item[], mode: PurchaseMode): PurchaseRow[] {
  const itemByTracking = new Map(items.map((i) => [i.id, i]));
  const supplierName = new Map(d.suppliers.map((s) => [s.id, s.name]));
  const liveLine = new Map(d.lines.map((l) => [l.id, l]));
  const liveQuote = new Map(d.quotations.map((q) => [q.id, q]));
  const rows: PurchaseRow[] = [];

  for (const a of d.allocations) {
    let lines: BudgetLine[];
    let quotes: Quotation[];
    let statusLabel: string;
    let saved: boolean;
    if (mode === 'drafts') {
      lines = d.lines.filter((l) => l.allocation_id === a.id);
      quotes = d.quotations.filter((q) => q.allocation_id === a.id);
      saved = a.status !== 'draft';
      statusLabel = `${STATUS_META[a.status].label} v${a.version}`;
    } else {
      const vs = d.versions.filter((v) => v.allocation_id === a.id).sort((x, y) => y.version - x.version);
      const pick =
        vs.find((v) => v.status === 'approved') ?? (mode === 'official' ? vs.find((v) => (v.status ?? 'saved') !== 'returned') : undefined);
      if (!pick) continue;
      // Older snapshots pre-date categories / quantities / the supplier register: fill from the live rows.
      lines = pick.snapshot.lines.map((l) => {
        const live = liveLine.get(l.id);
        return {
          ...l,
          category: l.category ?? live?.category ?? null,
          quantity: l.quantity === undefined ? live?.quantity ?? null : l.quantity,
          unit: l.unit === undefined ? live?.unit ?? null : l.unit,
        };
      });
      quotes = pick.snapshot.quotations.map((q) => ({ ...q, supplier_id: q.supplier_id ?? liveQuote.get(q.id)?.supplier_id ?? null }));
      saved = true;
      const st = pick.status ?? 'saved';
      statusLabel =
        st === 'approved' ? `Approved v${pick.version}` : st === 'submitted' ? `Submitted v${pick.version} — awaiting SADP` : `Saved v${pick.version} — not yet submitted`;
      if (a.version > pick.version) statusLabel += ` (v${a.version} in progress)`;
    }
    const it = itemByTracking.get(a.tracking_id);
    for (const l of [...lines].sort((x, y) => x.position - y.position)) {
      const p = l.proposed_quotation_id ? quotes.find((q) => q.id === l.proposed_quotation_id) : undefined;
      const amount = n(p?.amount_lsl);
      const qty = n(l.quantity);
      rows.push({
        allocationId: a.id,
        enterprise: known(it?.name) ?? a.beneficiary_name,
        district: a.district ?? it?.district ?? '—',
        enterpriseType: it?.enterprise_type ?? null,
        milestone: a.milestone,
        statusLabel,
        saved,
        lineId: l.id,
        category: l.category ?? null,
        item: l.item.replace(/\s*\n\s*/g, ' ').trim(),
        quantity: qty,
        unit: l.unit ?? null,
        supplierId: p?.supplier_id ?? null,
        supplier: p ? (p.supplier_id && supplierName.get(p.supplier_id)) || p.supplier || '—' : '—',
        amount,
        budgeted: n(l.budgeted_lsl),
        unitPrice: amount !== null && qty ? Math.round((amount / qty) * 100) / 100 : null,
        quotes: quotesForLine(l, quotes).length,
      });
    }
  }
  return rows;
}

export interface SupplierStat {
  supplier: Supplier;
  quotes: number;
  enterprisesQuoted: number;
  won: number;
  wonValue: number;
  enterprisesWon: string[];
}

/** Across every allocation's current working copy (drafts included). */
export function supplierStats(d: PurchaseData, items: Item[]): SupplierStat[] {
  const itemByTracking = new Map(items.map((i) => [i.id, i]));
  const allocById = new Map(d.allocations.map((a) => [a.id, a]));
  const entName = (allocId: string) => {
    const a = allocById.get(allocId);
    return a ? known(itemByTracking.get(a.tracking_id)?.name) ?? a.beneficiary_name : '—';
  };
  const proposed = new Set(d.lines.map((l) => l.proposed_quotation_id).filter(Boolean) as string[]);
  return d.suppliers
    .map((s) => {
      const qs = d.quotations.filter((q) => q.supplier_id === s.id);
      const won = qs.filter((q) => proposed.has(q.id));
      return {
        supplier: s,
        quotes: qs.length,
        enterprisesQuoted: new Set(qs.map((q) => q.allocation_id)).size,
        won: won.length,
        wonValue: won.reduce((t, q) => t + (n(q.amount_lsl) ?? 0), 0),
        enterprisesWon: Array.from(new Set(won.map((q) => entName(q.allocation_id)))),
      };
    })
    .filter((x) => x.quotes > 0)
    .sort((x, y) => y.wonValue - x.wonValue || y.quotes - x.quotes || x.supplier.name.localeCompare(y.supplier.name));
}

export async function supplierDuplicates(): Promise<{ a: string; b: string; score: number }[]> {
  const { data, error } = await supabase.rpc('mgp_supplier_duplicates');
  if (error) throw error;
  return (data ?? []) as { a: string; b: string; score: number }[];
}

export async function mergeSuppliers(keep: string, drop: string) {
  const { error } = await supabase.rpc('mgp_supplier_merge', { p_keep: keep, p_drop: drop });
  if (error) throw error;
}

export function toCsv(rows: PurchaseRow[], categoryLabel: (c: Category | null) => string): string {
  const head = ['Enterprise', 'District', 'Enterprise type', 'Milestone', 'Status', 'Category', 'Item', 'Quantity', 'Unit', 'Supplier', 'Amount (M)', 'Unit price (M)', 'Budgeted (M)', 'Quotes'];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = rows.map((r) =>
    [r.enterprise, r.district, r.enterpriseType, r.milestone.toUpperCase(), r.statusLabel, categoryLabel(r.category), r.item, r.quantity, r.unit, r.supplier, r.amount, r.unitPrice, r.budgeted, r.quotes]
      .map(esc)
      .join(','),
  );
  return '﻿' + [head.join(','), ...body].join('\r\n');
}

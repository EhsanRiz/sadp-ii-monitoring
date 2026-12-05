/**
 * Purchases — what each enterprise is buying, grouped by enterprise, category,
 * supplier or district, with totals, unit prices and a CSV export.
 */
import { useMemo, useState } from 'react';
import { Download, AlertTriangle } from 'lucide-react';
import { useData } from '../lib/data';
import { CATEGORIES, CATEGORY_LABEL, money, type Category, type Milestone } from '../lib/budget';
import { buildPurchaseRows, toCsv, type PurchaseData, type PurchaseMode, type PurchaseRow } from '../lib/purchases';
import { Button, Empty, inputCls, selectCls } from './ui';
import { matches } from './Filters';

type GroupBy = 'enterprise' | 'category' | 'supplier' | 'district';
const catLabel = (c: Category | null) => (c ? CATEGORY_LABEL[c] : 'Not categorised');
const catColor = (c: Category | null) => CATEGORIES.find((x) => x.key === c)?.color ?? '#CBD5E1';

export function PurchasesView({ data, onOpen }: { data: PurchaseData; onOpen: (allocationId: string) => void }) {
  const { items } = useData();
  const [mode, setMode] = useState<PurchaseMode>('official');
  const drafts = mode === 'drafts';
  const [groupBy, setGroupBy] = useState<GroupBy>('enterprise');
  const [category, setCategory] = useState<Category | ''>('');
  const [milestone, setMilestone] = useState<Milestone | ''>('');
  const [search, setSearch] = useState('');

  const all = useMemo(() => buildPurchaseRows(data, items, mode), [data, items, mode]);
  const rows = all.filter(
    (r) =>
      (!category || r.category === category) &&
      (!milestone || r.milestone === milestone) &&
      (matches(r.enterprise, search) || matches(r.item, search) || matches(r.supplier, search) || matches(r.district, search)),
  );

  const total = rows.reduce((t, r) => t + (r.amount ?? 0), 0);
  const byCat = CATEGORIES.map((c) => ({ ...c, value: rows.filter((r) => r.category === c.key).reduce((t, r) => t + (r.amount ?? 0), 0) }))
    .concat([{ key: null as unknown as Category, label: 'Not categorised', color: '#CBD5E1', value: rows.filter((r) => !r.category).reduce((t, r) => t + (r.amount ?? 0), 0) }])
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value);

  const groups = useMemo(() => {
    const key = (r: PurchaseRow) =>
      groupBy === 'enterprise' ? r.enterprise : groupBy === 'category' ? catLabel(r.category) : groupBy === 'supplier' ? r.supplier : r.district;
    const m = new Map<string, PurchaseRow[]>();
    for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return Array.from(m.entries())
      .map(([k, rs]) => ({ key: k, rows: rs, total: rs.reduce((t, r) => t + (r.amount ?? 0), 0) }))
      .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
  }, [rows, groupBy]);

  function exportCsv() {
    const blob = new Blob([toCsv(rows, catLabel)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MGP_purchases_${mode}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const enterprises = new Set(rows.map((r) => r.allocationId)).size;
  const suppliers = new Set(rows.filter((r) => r.supplier !== '—').map((r) => r.supplierId ?? r.supplier)).size;
  const counted = new Set(all.map((r) => r.allocationId)).size;
  const skipped = data.allocations.length - counted;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-slate-300 bg-white p-0.5 text-sm">
          {(
            [
              ['approved', 'SADP-approved', 'Only versions SADP has approved'],
              ['official', 'Saved & approved', 'The approved version, or else the latest saved / submitted one'],
              ['drafts', 'Include drafts', 'Every allocation as it stands now, drafts included'],
            ] as [PurchaseMode, string, string][]
          ).map(([v, l, t]) => (
            <button key={v} title={t} onClick={() => setMode(v)} className={`rounded px-3 py-1 ${mode === v ? 'bg-brand text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
              {l}
            </button>
          ))}
        </div>
        <input className={`${inputCls} max-w-xs`} placeholder="Search enterprise, item, supplier…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className={selectCls} value={category} onChange={(e) => setCategory(e.target.value as Category | '')}>
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c.key} value={c.key}>{c.label}</option>
          ))}
        </select>
        <select className={selectCls} value={milestone} onChange={(e) => setMilestone(e.target.value as Milestone | '')}>
          <option value="">M1 & M2</option>
          <option value="m1">Milestone 1</option>
          <option value="m2">Milestone 2</option>
        </select>
        <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">
          Group by
          <select className={selectCls} value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
            <option value="enterprise">Enterprise</option>
            <option value="category">Category</option>
            <option value="supplier">Supplier</option>
            <option value="district">District</option>
          </select>
        </label>
        <Button variant="secondary" onClick={exportCsv} disabled={!rows.length}>
          <Download size={15} /> CSV
        </Button>
      </div>

      {!drafts && skipped > 0 && (
        <p className="text-xs text-slate-500">
          Counting {counted} allocation{counted === 1 ? '' : 's'}. {skipped} {skipped === 1 ? 'is' : 'are'} not {mode === 'approved' ? 'SADP-approved' : 'saved'} yet — choose “
          {mode === 'approved' ? 'Saved & approved' : 'Include drafts'}” to include {skipped === 1 ? 'it' : 'them'}.
        </p>
      )}

      {rows.length === 0 ? (
        <Empty>{all.length ? 'Nothing matches these filters.' : drafts ? 'No budget items yet.' : mode === 'approved' ? 'No SADP-approved allocations yet.' : 'No saved budget allocations yet. Switch to “Include drafts” to see work in progress.'}</Empty>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            {[
              ['Proposed spend', money(total)],
              ['Enterprises', String(enterprises)],
              ['Suppliers', String(suppliers)],
              ['Items', String(rows.length)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border bg-white px-4 py-3">
                <div className="text-xs text-slate-500">{k}</div>
                <div className="text-lg font-bold tabular-nums">{v}</div>
              </div>
            ))}
          </div>

          <div className="rounded-xl border bg-white p-4">
            <div className="mb-2 text-sm font-semibold">Spend by category</div>
            <div className="flex h-3 overflow-hidden rounded-full bg-slate-100">
              {byCat.map((c) => (
                <div key={String(c.key)} style={{ width: `${(c.value / total) * 100}%`, background: c.color }} title={`${c.label}: ${money(c.value)}`} />
              ))}
            </div>
            <div className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {byCat.map((c) => (
                <button
                  key={String(c.key)}
                  onClick={() => setCategory(category === c.key ? '' : c.key ?? '')}
                  className="flex items-center gap-2 text-left hover:underline"
                >
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
                  <span className="flex-1 truncate">{c.label}</span>
                  <span className="tabular-nums text-slate-600">{money(c.value)}</span>
                  <span className="w-10 text-right text-xs tabular-nums text-slate-400">{Math.round((c.value / total) * 100)}%</span>
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border bg-white">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  {groupBy !== 'enterprise' && <th className="px-3 py-2">Enterprise</th>}
                  <th className="px-3 py-2">Item</th>
                  {groupBy !== 'category' && <th className="px-3 py-2">Category</th>}
                  <th className="px-3 py-2 text-right">Qty</th>
                  {groupBy !== 'supplier' && <th className="px-3 py-2">Supplier</th>}
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2 text-right">Unit price</th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.key}>
                  <tr className="border-t bg-slate-50/70">
                    <td colSpan={7} className="px-3 py-2">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="font-semibold">{g.key}</span>
                        <span className="text-xs text-slate-500">
                          {g.rows.length} item{g.rows.length > 1 ? 's' : ''} · <b className="text-sm text-slate-800">{money(g.total)}</b>
                        </span>
                      </div>
                    </td>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.lineId} onClick={() => onOpen(r.allocationId)} className="cursor-pointer border-t border-slate-100 hover:bg-brand-light/40">
                      {groupBy !== 'enterprise' && (
                        <td className="px-3 py-1.5">
                          {r.enterprise}
                          <div className="text-[11px] text-slate-400">{r.milestone.toUpperCase()} · {r.statusLabel}</div>
                        </td>
                      )}
                      <td className="px-3 py-1.5">
                        {r.item || <span className="text-slate-400">(unnamed)</span>}
                        {groupBy === 'enterprise' && <div className="text-[11px] text-slate-400">{r.milestone.toUpperCase()} · {r.statusLabel}</div>}
                      </td>
                      {groupBy !== 'category' && (
                        <td className="px-3 py-1.5">
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <span className="h-2 w-2 rounded-full" style={{ background: catColor(r.category) }} />
                            {catLabel(r.category)}
                          </span>
                        </td>
                      )}
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{r.quantity ? `${r.quantity.toLocaleString('en-US')}${r.unit ? ` ${r.unit}` : ''}` : '—'}</td>
                      {groupBy !== 'supplier' && (
                        <td className="px-3 py-1.5">
                          {r.supplier}
                          {r.supplier !== '—' && r.quotes <= 1 && (
                            <span className="ml-1.5 inline-flex items-center gap-0.5 rounded bg-amber-50 px-1 text-[10px] font-medium text-amber-800" title="Only one quotation for this item">
                              <AlertTriangle size={10} /> single quote
                            </span>
                          )}
                        </td>
                      )}
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{r.amount === null ? <span className="text-slate-400">not chosen</span> : money(r.amount)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-slate-600">
                        {r.unitPrice !== null && r.quantity && r.quantity > 1 ? money(r.unitPrice) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </>
      )}
    </div>
  );
}

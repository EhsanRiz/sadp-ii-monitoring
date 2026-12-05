/**
 * Suppliers — every supplier that has quoted, how often they win and for how
 * much, plus likely duplicate names that an admin can merge.
 */
import { useEffect, useMemo, useState } from 'react';
import { GitMerge, X } from 'lucide-react';
import { useData } from '../lib/data';
import { money } from '../lib/budget';
import { supplierStats, supplierDuplicates, mergeSuppliers, type PurchaseData } from '../lib/purchases';
import { Button, Empty, inputCls, toast } from './ui';
import { matches } from './Filters';

const DISMISS_KEY = 'mgp-supplier-not-duplicates';

export function SuppliersView({ data, reload }: { data: PurchaseData; reload: () => void }) {
  const { items, isAdmin } = useData();
  const [search, setSearch] = useState('');
  const [dups, setDups] = useState<{ a: string; b: string; score: number }[]>([]);
  const [dismissed, setDismissed] = useState<string[]>(() => JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '[]'));
  const [busy, setBusy] = useState(false);

  const stats = useMemo(() => supplierStats(data, items), [data, items]);
  const statById = new Map(stats.map((s) => [s.supplier.id, s]));
  const byId = new Map(data.suppliers.map((s) => [s.id, s]));

  useEffect(() => {
    if (!isAdmin) return;
    supplierDuplicates()
      .then(setDups)
      .catch(() => setDups([]));
  }, [isAdmin, data]);

  const pairs = dups.filter((d) => byId.has(d.a) && byId.has(d.b) && !dismissed.includes(`${d.a}|${d.b}`));

  async function merge(keep: string, drop: string) {
    const k = byId.get(keep)!;
    const dr = byId.get(drop)!;
    if (!confirm(`Merge “${dr.name}” into “${k.name}”? Its quotations move to “${k.name}” and the old spelling is remembered for future quotes.`)) return;
    setBusy(true);
    try {
      await mergeSuppliers(keep, drop);
      toast.ok(`Merged into ${k.name}`);
      reload();
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }
  function dismiss(a: string, b: string) {
    const next = [...dismissed, `${a}|${b}`];
    setDismissed(next);
    localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
  }

  const shown = stats.filter((s) => matches(s.supplier.name, search) || s.supplier.aliases.some((x) => matches(x, search)));

  return (
    <div className="space-y-4">
      {isAdmin && pairs.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <div className="mb-1 font-semibold text-amber-900">Possible duplicate suppliers</div>
          <p className="mb-3 text-xs text-amber-800">Similar names — merge them if they are the same business. Different businesses with similar names can be marked “Not the same”.</p>
          <div className="space-y-2">
            {pairs.map((d) => {
              const A = byId.get(d.a)!;
              const B = byId.get(d.b)!;
              return (
                <div key={`${d.a}|${d.b}`} className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm">
                  <span className="font-medium">{A.name}</span>
                  <span className="text-xs text-slate-400">({statById.get(A.id)?.quotes ?? 0} quotes)</span>
                  <span className="text-slate-400">vs</span>
                  <span className="font-medium">{B.name}</span>
                  <span className="text-xs text-slate-400">({statById.get(B.id)?.quotes ?? 0} quotes)</span>
                  <span className="ml-auto flex flex-wrap gap-1">
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => merge(A.id, B.id)} title={`Keep “${A.name}”`}>
                      <GitMerge size={13} /> Keep 1st
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => merge(B.id, A.id)} title={`Keep “${B.name}”`}>
                      <GitMerge size={13} /> Keep 2nd
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => dismiss(d.a, d.b)}>
                      <X size={13} /> Not the same
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <input className={`${inputCls} max-w-sm`} placeholder="Search supplier…" value={search} onChange={(e) => setSearch(e.target.value)} />

      {shown.length === 0 ? (
        <Empty>{stats.length ? 'No supplier matches.' : 'No quotations yet.'}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full min-w-[680px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Supplier</th>
                <th className="px-3 py-2 text-right">Quotes</th>
                <th className="px-3 py-2 text-right">Enterprises quoted</th>
                <th className="px-3 py-2 text-right">Chosen</th>
                <th className="px-3 py-2 text-right">Value chosen</th>
                <th className="px-3 py-2">Chosen by</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.supplier.id} className="border-t align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium">{s.supplier.name}</div>
                    {s.supplier.aliases.length > 0 && <div className="text-[11px] text-slate-400">also: {s.supplier.aliases.join('; ')}</div>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{s.quotes}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{s.enterprisesQuoted}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {s.won}
                    {s.quotes > 0 && <span className="ml-1 text-xs text-slate-400">({Math.round((s.won / s.quotes) * 100)}%)</span>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{s.wonValue ? money(s.wonValue) : '—'}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{s.enterprisesWon.join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t px-3 py-2 text-[11px] text-slate-400">Counts every allocation’s current working copy, drafts included.</p>
        </div>
      )}
    </div>
  );
}

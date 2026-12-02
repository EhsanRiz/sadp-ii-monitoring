/**
 * Budgets — list of Milestone Budget Allocations, start a new one, open the
 * editor. The open allocation is kept in the URL hash (#budget/<id>) so a
 * link or a refresh lands back on it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Lock, FileSpreadsheet } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useData, fmtDateTime } from '../lib/data';
import { listAllocations, createAllocation, MILESTONE_LABEL, DEFAULT_PFO, money, parseMoney, type Allocation, type Milestone } from '../lib/budget';
import { BudgetEditor } from './BudgetEditor';
import { Button, Empty, Modal, inputCls, toast } from './ui';
import { matches } from './Filters';

function hashId(): string | null {
  const m = window.location.hash.match(/^#budget\/([0-9a-f-]{36})$/i);
  return m ? m[1] : null;
}

export function BudgetView() {
  const { items, canEdit, userName } = useData();
  const [rows, setRows] = useState<Allocation[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(hashId());
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');

  const reload = useCallback(async () => {
    try {
      setRows(await listAllocations());
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
      setRows([]);
    }
  }, []);

  useEffect(() => {
    reload();
    const ch = supabase
      .channel('mgp-budget-list')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_budget_allocations' }, () => reload())
      .subscribe();
    const onHash = () => {
      const id = hashId();
      setOpenId(id);
      if (!id) reload(); // e.g. phone Back button from the editor
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      supabase.removeChannel(ch);
      window.removeEventListener('hashchange', onHash);
    };
  }, [reload]);

  const open = (id: string | null) => {
    window.location.hash = id ? `budget/${id}` : 'budget';
    setOpenId(id);
    window.scrollTo(0, 0);
  };

  const itemByTracking = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  if (openId) return <BudgetEditor id={openId} onBack={() => { open(null); reload(); }} />;

  const shown = (rows ?? []).filter((r) => matches(r.beneficiary_name, search) || matches(itemByTracking.get(r.tracking_id)?.name ?? '', search));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Budget allocations</h2>
          <p className="text-sm text-slate-500">Milestone budget allocations built from supplier quotations, ready to print for signatures.</p>
        </div>
        {canEdit && (
          <Button onClick={() => setCreating(true)}>
            <Plus size={16} /> New budget allocation
          </Button>
        )}
      </div>

      <input className={`${inputCls} max-w-sm`} placeholder="Search enterprise…" value={search} onChange={(e) => setSearch(e.target.value)} />

      {rows === null ? (
        <div className="py-8 text-center text-sm text-slate-500">Loading…</div>
      ) : shown.length === 0 ? (
        <Empty>{rows.length ? 'No allocation matches.' : 'No budget allocations yet.'}</Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Enterprise</th>
                <th className="px-3 py-2">Milestone</th>
                <th className="hidden px-3 py-2 sm:table-cell">Amount</th>
                <th className="px-3 py-2">Status</th>
                <th className="hidden px-3 py-2 md:table-cell">Last change</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} onClick={() => open(r.id)} className="cursor-pointer border-t hover:bg-slate-50">
                  <td className="px-3 py-2.5">
                    <div className="font-medium">{itemByTracking.get(r.tracking_id)?.name ?? r.beneficiary_name}</div>
                    <div className="text-xs text-slate-500">{r.district ?? '—'}</div>
                  </td>
                  <td className="px-3 py-2.5">{MILESTONE_LABEL[r.milestone]}</td>
                  <td className="hidden px-3 py-2.5 tabular-nums sm:table-cell">{r.milestone_amount_lsl === null ? '—' : money(Number(r.milestone_amount_lsl))}</td>
                  <td className="px-3 py-2.5">
                    {r.status === 'saved' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-light px-2 py-0.5 text-xs font-medium text-brand-dark">
                        <Lock size={11} /> Saved v{r.version}
                      </span>
                    ) : (
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">Draft v{r.version}</span>
                    )}
                  </td>
                  <td className="hidden px-3 py-2.5 text-xs text-slate-500 md:table-cell">
                    {userName(r.updated_by)} · {fmtDateTime(r.updated_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <NewAllocation
        open={creating}
        onClose={() => setCreating(false)}
        existing={rows ?? []}
        onCreated={(id) => {
          setCreating(false);
          open(id);
        }}
      />
    </div>
  );
}

function NewAllocation({ open, onClose, existing, onCreated }: { open: boolean; onClose: () => void; existing: Allocation[]; onCreated: (id: string) => void }) {
  const { items, catalog } = useData();
  const [trackingId, setTrackingId] = useState('');
  const [milestone, setMilestone] = useState<Milestone>('m2');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);

  const item = items.find((i) => i.id === trackingId);
  useEffect(() => {
    if (item) setMilestone(item.lifecycle_stage === 'm1' ? 'm1' : 'm2');
  }, [item]);
  useEffect(() => {
    if (!open) {
      setTrackingId('');
      setAmount('');
    }
  }, [open]);

  const dup = existing.find((r) => r.tracking_id === trackingId && r.milestone === milestone);

  async function create() {
    if (!item) return;
    if (dup) return onCreated(dup.id);
    const amt = amount.trim() ? parseMoney(amount) : null;
    if (amount.trim() && amt === null) return toast.err('Milestone amount is not a number');
    setBusy(true);
    const org = catalog.find((c) => c.enterprise_id === item.enterprise_id)?.organisation_name;
    // Carry signatories over from this enterprise's other allocation, if any.
    const prev = existing.find((r) => r.tracking_id === item.id);
    const row = await createAllocation({
      tracking_id: item.id,
      milestone,
      beneficiary_name: org || item.name,
      district: item.district !== '—' ? item.district : null,
      milestone_amount_lsl: amt,
      beneficiary_rep: prev?.beneficiary_rep ?? null,
      sp_rep: prev?.sp_rep ?? item.service_provider ?? null,
      pfo_name: prev?.pfo_name ?? DEFAULT_PFO,
    });
    setBusy(false);
    if (row) onCreated(row.id);
  }

  return (
    <Modal open={open} onClose={onClose} title="New budget allocation">
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Enterprise</span>
          <select className={inputCls} value={trackingId} onChange={(e) => setTrackingId(e.target.value)}>
            <option value="">Choose…</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} — {i.district}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Milestone</span>
            <select className={inputCls} value={milestone} onChange={(e) => setMilestone(e.target.value as Milestone)}>
              <option value="m1">Milestone 1</option>
              <option value="m2">Milestone 2</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Milestone amount (M)</span>
            <input className={inputCls} inputMode="decimal" placeholder="e.g. 200,000" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        </div>
        {dup && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {item?.name} already has a {MILESTONE_LABEL[milestone]} allocation ({dup.status === 'saved' ? `saved v${dup.version}` : 'draft'}). Continue to open it.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={create} disabled={!item || busy}>
            <FileSpreadsheet size={15} /> {dup ? 'Open it' : 'Create'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Budgets — list of Milestone Budget Allocations, start a new one, open the
 * editor. The open allocation is kept in the URL hash (#budget/<id>) so a
 * link or a refresh lands back on it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Lock, FileSpreadsheet, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useData, fmtDateTime } from '../lib/data';
import { listAllocations, createAllocation, cleanupOrphanFiles, STATUS_META, MILESTONE_LABEL, DEFAULT_PFO, money, parseMoney, type Allocation, type Milestone } from '../lib/budget';
import { BudgetEditor } from './BudgetEditor';
import { Button, Empty, Modal, inputCls, toast } from './ui';
import { matches } from './Filters';
import { EnterprisePicker } from './EnterprisePicker';
import { MoneyInput } from './MoneyInput';
import { PurchasesView } from './PurchasesView';
import { SuppliersView } from './SuppliersView';
import { InboxView } from './InboxView';
import { loadPurchaseData, type PurchaseData } from '../lib/purchases';

type Tab = 'allocations' | 'purchases' | 'suppliers' | 'inbox';
function hashTab(): Tab {
  const h = window.location.hash;
  return h === '#budget/purchases' ? 'purchases' : h === '#budget/suppliers' ? 'suppliers' : h === '#budget/inbox' ? 'inbox' : 'allocations';
}

function hashId(): string | null {
  const m = window.location.hash.match(/^#budget\/([0-9a-f-]{36})$/i);
  return m ? m[1] : null;
}

export function BudgetView() {
  const { items, canEdit, isAdmin, userName } = useData();
  const [rows, setRows] = useState<Allocation[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(hashId());
  const [tab, setTab] = useState<Tab>(hashTab());
  const [pdata, setPdata] = useState<PurchaseData | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const reloadPurchases = useCallback(async () => {
    try {
      setPdata(await loadPurchaseData());
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    if (tab === 'allocations' || tab === 'inbox') return;
    reloadPurchases();
    let t: number | null = null;
    const later = () => {
      if (t) window.clearTimeout(t);
      t = window.setTimeout(reloadPurchases, 600);
    };
    const ch = supabase
      .channel('mgp-purchases-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_budget_lines' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_quotations' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_suppliers' }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_budget_versions' }, later)
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
      if (t) window.clearTimeout(t);
    };
  }, [tab, reloadPurchases]);

  const goTab = (t: Tab) => {
    window.location.hash = t === 'allocations' ? 'budget' : `budget/${t}`;
    setTab(t);
  };

  async function cleanup() {
    setCleaning(true);
    try {
      const n = await cleanupOrphanFiles();
      toast.ok(n ? `Removed ${n} unused quotation file${n > 1 ? 's' : ''}` : 'No unused files');
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
    setCleaning(false);
  }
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
      setTab(hashTab());
      if (!id) reload(); // e.g. phone Back button from the editor
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      supabase.removeChannel(ch);
      window.removeEventListener('hashchange', onHash);
    };
  }, [reload]);

  const open = (id: string | null) => {
    window.location.hash = id ? `budget/${id}` : tab === 'allocations' ? 'budget' : `budget/${tab}`;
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
          <p className="text-sm text-slate-500">Milestone budget allocations built from supplier quotations — and what each enterprise is buying, from whom.</p>
        </div>
        {canEdit && tab === 'allocations' && (
          <Button onClick={() => setCreating(true)}>
            <Plus size={16} /> New budget allocation
          </Button>
        )}
      </div>

      <div className="flex gap-1 border-b">
        {(
          [
            ['allocations', 'Allocations'],
            ['purchases', 'Purchases'],
            ['suppliers', 'Suppliers'],
            ['inbox', 'Inbox'],
          ] as [Tab, string][]
        ).map(([k, l]) => (
          <button
            key={k}
            onClick={() => goTab(k)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === k ? 'border-brand text-brand' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'purchases' && (pdata ? <PurchasesView data={pdata} onOpen={(id) => open(id)} /> : <div className="py-8 text-center text-sm text-slate-500">Loading…</div>)}
      {tab === 'inbox' && <InboxView onOpenAllocation={(id) => open(id)} />}
      {tab === 'suppliers' && (pdata ? <SuppliersView data={pdata} reload={reloadPurchases} /> : <div className="py-8 text-center text-sm text-slate-500">Loading…</div>)}

      {tab === 'allocations' && (<>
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
                    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_META[r.status].chip}`}>
                      {r.status !== 'draft' && <Lock size={11} />} {STATUS_META[r.status].label} v{r.version}
                    </span>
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

      {isAdmin && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={cleanup} disabled={cleaning} title="Delete uploaded files that no quotation uses any more">
            <Trash2 size={13} /> Clean up unused files
          </Button>
        </div>
      )}
      </>)}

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
        <div>
          <span className="mb-1 block text-xs font-medium text-slate-600">Enterprise</span>
          <EnterprisePicker
            items={items}
            value={trackingId}
            onChange={setTrackingId}
            orgName={(it) => catalog.find((c) => c.enterprise_id === it.enterprise_id)?.organisation_name}
            autoFocus
          />
        </div>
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
            <MoneyInput className={inputCls} placeholder="e.g. 200,000" value={amount} onChange={setAmount} />
          </label>
        </div>
        {dup && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {item?.name} already has a {MILESTONE_LABEL[milestone]} allocation ({STATUS_META[dup.status].label.toLowerCase()} v{dup.version}). Continue to open it.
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

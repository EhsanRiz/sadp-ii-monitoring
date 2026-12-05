/**
 * Reports — milestone (M1) reports: list, start a new one, open the editor.
 * The open report is kept in the URL hash (#reports/<id>).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Lock, FileText } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useData, fmtDateTime } from '../lib/data';
import { listReports, createReport, importBudgetLines, loadBundle, MILESTONE_LABEL, type Report, type Milestone } from '../lib/report';
import { listAllocations, type Allocation } from '../lib/budget';
import { ReportEditor } from './ReportEditor';
import { Button, Empty, Modal, inputCls, toast } from './ui';
import { matches } from './Filters';
import { EnterprisePicker } from './EnterprisePicker';

function hashId(): string | null {
  const m = window.location.hash.match(/^#reports\/([0-9a-f-]{36})$/i);
  return m ? m[1] : null;
}

export function ReportsView() {
  const { items, canEdit, userName } = useData();
  const [rows, setRows] = useState<Report[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(hashId());
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');

  const reload = useCallback(async () => {
    try {
      setRows(await listReports());
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
      setRows([]);
    }
  }, []);

  useEffect(() => {
    reload();
    const ch = supabase
      .channel('mgp-report-list')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_reports' }, () => reload())
      .subscribe();
    const onHash = () => {
      const id = hashId();
      setOpenId(id);
      if (!id) reload();
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      supabase.removeChannel(ch);
      window.removeEventListener('hashchange', onHash);
    };
  }, [reload]);

  const open = (id: string | null) => {
    window.location.hash = id ? `reports/${id}` : 'reports';
    setOpenId(id);
    window.scrollTo(0, 0);
  };

  const itemByTracking = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  if (openId) return <ReportEditor id={openId} onBack={() => { open(null); reload(); }} />;

  const shown = (rows ?? []).filter((r) => matches(r.beneficiary_name, search) || matches(itemByTracking.get(r.tracking_id)?.name ?? '', search));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Milestone reports</h2>
          <p className="text-sm text-slate-500">
            Upload bank statements, proofs of payment and audit trails — the Cashbook, Financial Report and Reconciliation are worked out from them.
          </p>
        </div>
        {canEdit && (
          <Button onClick={() => setCreating(true)}>
            <Plus size={16} /> New report
          </Button>
        )}
      </div>

      <input className={`${inputCls} max-w-sm`} placeholder="Search enterprise…" value={search} onChange={(e) => setSearch(e.target.value)} />

      {rows === null ? (
        <div className="py-8 text-center text-sm text-slate-500">Loading…</div>
      ) : shown.length === 0 ? (
        <Empty>{rows.length ? 'No report matches.' : 'No reports yet.'}</Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Enterprise</th>
                <th className="px-3 py-2">Milestone</th>
                <th className="hidden px-3 py-2 sm:table-cell">Period</th>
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
                  <td className="hidden whitespace-nowrap px-3 py-2.5 text-xs text-slate-600 sm:table-cell">
                    {r.period_from ? `${r.period_from} → ${r.period_to ?? '…'}` : '—'}
                  </td>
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

      <NewReport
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

function NewReport({ open, onClose, existing, onCreated }: { open: boolean; onClose: () => void; existing: Report[]; onCreated: (id: string) => void }) {
  const { items, catalog } = useData();
  const [trackingId, setTrackingId] = useState('');
  const [milestone, setMilestone] = useState<Milestone>('m1');
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) listAllocations().then(setAllocs).catch(() => setAllocs([]));
    else setTrackingId('');
  }, [open]);

  const item = items.find((i) => i.id === trackingId);
  const dup = existing.find((r) => r.tracking_id === trackingId && r.milestone === milestone);
  const alloc = allocs.find((a) => a.tracking_id === trackingId && a.milestone === milestone);

  async function create() {
    if (!item) return;
    if (dup) return onCreated(dup.id);
    setBusy(true);
    const cat = catalog.find((c) => c.enterprise_id === item.enterprise_id);
    const anyAlloc = alloc ?? allocs.find((a) => a.tracking_id === item.id);
    const row = await createReport({
      tracking_id: item.id,
      milestone,
      budget_allocation_id: alloc?.id ?? null,
      beneficiary_name: cat?.organisation_name || item.name,
      district: item.district !== '—' ? item.district : null,
      place_of_implementation: [cat?.community_council, item.district !== '—' ? item.district : null].filter(Boolean).join(', ') || null,
      report_number: milestone === 'm1' ? '1' : '2',
      reporting_date: new Date().toISOString().slice(0, 10),
      principal_applicant: anyAlloc?.beneficiary_rep ?? null,
      service_provider: anyAlloc?.sp_rep ?? item.service_provider ?? null,
    });
    if (row && alloc) {
      const b = await loadBundle(row.id);
      const n = await importBudgetLines(b, alloc.id);
      if (n) toast.ok(`${n} budget item${n > 1 ? 's' : ''} copied from the ${MILESTONE_LABEL[milestone]} budget allocation`);
    }
    setBusy(false);
    if (row) onCreated(row.id);
  }

  return (
    <Modal open={open} onClose={onClose} title="New milestone report">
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
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Milestone</span>
          <select className={inputCls} value={milestone} onChange={(e) => setMilestone(e.target.value as Milestone)}>
            <option value="m1">Milestone 1</option>
            <option value="m2">Milestone 2</option>
          </select>
        </label>
        {item && !dup && (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {alloc
              ? `The approved budget items will be copied from its ${MILESTONE_LABEL[milestone]} budget allocation.`
              : `No ${MILESTONE_LABEL[milestone]} budget allocation in the tracker — you will type the approved budget items in.`}
          </p>
        )}
        {dup && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {item?.name} already has a {MILESTONE_LABEL[milestone]} report ({dup.status === 'saved' ? `saved v${dup.version}` : 'draft'}). Continue to open it.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={create} disabled={!item || busy}>
            <FileText size={15} /> {dup ? 'Open it' : 'Create'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

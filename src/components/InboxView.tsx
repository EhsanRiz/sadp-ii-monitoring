/**
 * Budgets → Inbox: documents emailed to the tracker.
 * Staff email quotations / procurement plans / bank documents with the
 * enterprise name (and M1/M2) in the subject; the mgp-inbound function sorts
 * each file into the draft budget allocation or the milestone report. This
 * screen shows what arrived, where it went, and lets staff pick the
 * enterprise when the subject didn't make it clear.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Mail, RefreshCw, FileText, ExternalLink, Copy } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useData, fmtDateTime } from '../lib/data';
import { Button, Empty, inputCls, toast } from './ui';
import { EnterprisePicker } from './EnterprisePicker';

export const INBOX_ADDRESS = 'docs@in.4dcs.co.za';

interface InboxFile {
  id: string;
  inbox_id: string;
  position: number;
  filename: string;
  mime_type: string | null;
  size_bytes: number | null;
  storage_path: string | null;
  kind: string;
  status: string;
  note: string | null;
}
interface InboxRow {
  id: string;
  received_at: string;
  from_email: string;
  from_name: string | null;
  subject: string | null;
  tracking_id: string | null;
  milestone: 'm1' | 'm2' | null;
  match_note: string | null;
  candidates: { tracking_id: string; name: string; district: string | null; score: number }[] | null;
  allocation_id: string | null;
  report_id: string | null;
  status: string;
  files_total: number;
  files_left: number;
  summary: string | null;
  files: InboxFile[];
}

const STATUS: Record<string, [string, string]> = {
  received: ['Received', 'bg-slate-100 text-slate-700'],
  unmatched: ['Choose enterprise', 'bg-amber-100 text-amber-800'],
  processing: ['Reading…', 'bg-blue-100 text-blue-800'],
  done: ['Done', 'bg-green-100 text-green-800'],
  failed: ['Failed', 'bg-red-100 text-red-800'],
};
const KIND: Record<string, string> = {
  pending: 'Not sorted yet',
  quotation: 'Quotation',
  procurement_plan: 'Procurement plan',
  bank_document: 'Bank document',
  other: 'Other',
  unsupported: 'Not readable',
};
const FILE_STATUS: Record<string, string> = {
  pending: 'text-slate-500',
  processing: 'text-blue-700',
  done: 'text-green-700',
  failed: 'text-red-700',
  skipped: 'text-slate-500',
};

async function loadInbox(): Promise<InboxRow[]> {
  const { data, error } = await supabase
    .from('mgp_inbox')
    .select('*, files:mgp_inbox_files(*)')
    .order('received_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ ...r, files: [...(r.files ?? [])].sort((a: InboxFile, b: InboxFile) => a.position - b.position) }));
}

async function callInbound(action: string, body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke(`mgp-inbound?action=${action}`, { body });
  if (error) {
    let msg = error.message;
    try {
      const j = await (error as any).context?.json?.();
      if (j?.error) msg = j.error;
    } catch {
      /* keep the generic message */
    }
    throw new Error(msg);
  }
  return data;
}

export function InboxView({ onOpenAllocation }: { onOpenAllocation: (id: string) => void }) {
  const { items, canEdit } = useData();
  const [rows, setRows] = useState<InboxRow[] | null>(null);

  const reload = useCallback(async () => {
    try {
      setRows(await loadInbox());
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
      setRows([]);
    }
  }, []);

  useEffect(() => {
    reload();
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(t);
      t = setTimeout(reload, 400);
    };
    const ch = supabase
      .channel('mgp-inbox')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_inbox' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_inbox_files' }, soon)
      .subscribe();
    return () => {
      clearTimeout(t);
      supabase.removeChannel(ch);
    };
  }, [reload]);

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-slate-700">
        <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-800">
          <Mail size={16} /> Email documents to
          <button
            className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-mono text-brand ring-1 ring-blue-200 hover:bg-blue-100"
            onClick={() => navigator.clipboard?.writeText(INBOX_ADDRESS).then(() => toast.ok('Address copied'))}
            title="Copy address"
          >
            {INBOX_ADDRESS} <Copy size={12} />
          </button>
        </div>
        <ul className="mt-2 list-disc space-y-0.5 pl-5">
          <li>
            Put the <b>enterprise name</b> in the subject, and <b>M1</b> or <b>M2</b> — e.g. <span className="font-mono">Masotsa M2</span>.
          </li>
          <li>Attach the quotations, procurement plan and/or bank statements and proofs of payment (PDF or photos). One enterprise per email.</li>
          <li>Send from your @4dclimatesolutions.com address. You get a reply, and the documents appear below within a few minutes.</li>
          <li>Quotations make a draft budget allocation; bank documents go into the milestone report. Check the figures and enter any missing budgeted amounts before saving.</li>
        </ul>
      </div>

      {rows === null ? (
        <div className="py-8 text-center text-sm text-slate-500">Loading…</div>
      ) : rows.length === 0 ? (
        <Empty>No emailed documents yet.</Empty>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <InboxCard key={r.id} row={r} entName={r.tracking_id ? itemById.get(r.tracking_id)?.name ?? null : null} canEdit={canEdit} onOpenAllocation={onOpenAllocation} />
          ))}
        </div>
      )}
    </div>
  );
}

function InboxCard({ row: r, entName, canEdit, onOpenAllocation }: { row: InboxRow; entName: string | null; canEdit: boolean; onOpenAllocation: (id: string) => void }) {
  const { items } = useData();
  const [picking, setPicking] = useState(r.status === 'unmatched');
  const [trackingId, setTrackingId] = useState(r.tracking_id ?? '');
  const [milestone, setMilestone] = useState<'m1' | 'm2'>(r.milestone ?? 'm2');
  const [busy, setBusy] = useState(false);
  const [st, cls] = STATUS[r.status] ?? [r.status, 'bg-slate-100'];
  const done = r.files_total - r.files_left;

  useEffect(() => setPicking(r.status === 'unmatched'), [r.status]);

  async function assign() {
    if (!trackingId) return toast.err('Choose the enterprise first');
    setBusy(true);
    try {
      const out = await callInbound('assign', { inbox_id: r.id, tracking_id: trackingId, milestone });
      toast.ok(out?.files ? `Reading ${out.files} file${out.files > 1 ? 's' : ''}…` : 'Enterprise set');
      setPicking(false);
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function retry(f: InboxFile) {
    try {
      await callInbound('process', { file_id: f.id, retry: true });
      toast.ok(`Reading ${f.filename} again…`);
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
  }

  async function openFile(f: InboxFile) {
    if (!f.storage_path) return;
    const { data, error } = await supabase.storage.from('mgp-inbox').createSignedUrl(f.storage_path, 300);
    if (error || !data) return toast.err(error?.message ?? 'Could not open the file');
    window.open(data.signedUrl, '_blank', 'noopener');
  }

  return (
    <div className="rounded-lg border bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-semibold">{r.subject || '(no subject)'}</div>
          <div className="text-xs text-slate-500">
            {r.from_name ? `${r.from_name} · ` : ''}
            {r.from_email} · {fmtDateTime(r.received_at)}
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>
          {st}
          {r.status === 'processing' && r.files_total ? ` ${done}/${r.files_total}` : ''}
        </span>
      </div>

      {r.tracking_id && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>
            <b>{entName ?? 'Enterprise'}</b> · {r.milestone === 'm1' ? 'Milestone 1' : 'Milestone 2'}
          </span>
          {r.allocation_id && (
            <button className="inline-flex items-center gap-1 text-brand hover:underline" onClick={() => onOpenAllocation(r.allocation_id!)}>
              Budget allocation <ExternalLink size={12} />
            </button>
          )}
          {r.report_id && (
            <a className="inline-flex items-center gap-1 text-brand hover:underline" href={`#reports/${r.report_id}`}>
              Milestone report <ExternalLink size={12} />
            </a>
          )}
          {canEdit && !picking && r.status !== 'processing' && (
            <button className="text-xs text-slate-500 underline hover:text-slate-800" onClick={() => setPicking(true)}>
              Wrong enterprise?
            </button>
          )}
        </div>
      )}
      {r.match_note && <div className="mt-1 text-xs text-slate-500">{r.match_note}</div>}
      {r.summary && <div className="mt-2 rounded bg-slate-50 px-3 py-2 text-sm text-slate-700">{r.summary}</div>}

      {picking && canEdit && (
        <div className="mt-3 space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
          <div className="text-sm font-medium">Which enterprise are these documents for?</div>
          {!!r.candidates?.length && (
            <div className="flex flex-wrap gap-1.5">
              {r.candidates
                .filter((c) => c.score > 0.2)
                .slice(0, 4)
                .map((c) => (
                  <button
                    key={c.tracking_id}
                    onClick={() => setTrackingId(c.tracking_id)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs ${trackingId === c.tracking_id ? 'border-brand bg-brand text-white' : 'border-slate-300 bg-white hover:bg-slate-50'}`}
                  >
                    {c.name}
                    {c.district ? ` · ${c.district}` : ''}
                  </button>
                ))}
            </div>
          )}
          <EnterprisePicker items={items} value={trackingId} onChange={setTrackingId} />
          <div className="flex flex-wrap items-center gap-2">
            <select className={`${inputCls} !w-auto`} value={milestone} onChange={(e) => setMilestone(e.target.value as 'm1' | 'm2')}>
              <option value="m1">Milestone 1</option>
              <option value="m2">Milestone 2</option>
            </select>
            <Button onClick={assign} disabled={busy || !trackingId}>
              {busy ? 'Starting…' : 'Read the documents'}
            </Button>
            {r.status !== 'unmatched' && (
              <Button variant="ghost" onClick={() => setPicking(false)}>
                Cancel
              </Button>
            )}
          </div>
          {r.status !== 'unmatched' && (
            <div className="text-xs text-amber-800">Documents already added to the other enterprise stay there — remove them from its budget allocation / report by hand.</div>
          )}
        </div>
      )}

      {r.files.length > 0 && (
        <ul className="mt-3 divide-y rounded-md border text-sm">
          {r.files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <button className="inline-flex min-w-0 items-center gap-1.5 text-left hover:underline disabled:no-underline" onClick={() => openFile(f)} disabled={!f.storage_path}>
                <FileText size={14} className="shrink-0 text-slate-400" />
                <span className="truncate">{f.filename}</span>
              </button>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{KIND[f.kind] ?? f.kind}</span>
              <span className={`text-xs ${FILE_STATUS[f.status] ?? ''}`}>{f.status === 'processing' ? 'Reading…' : f.note ?? (f.status === 'pending' ? 'Waiting' : f.status)}</span>
              {canEdit && r.tracking_id && (f.status === 'failed' || (f.status === 'skipped' && f.kind !== 'unsupported')) && (
                <Button size="sm" variant="secondary" className="ml-auto" onClick={() => retry(f)}>
                  <RefreshCw size={12} /> Process again
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

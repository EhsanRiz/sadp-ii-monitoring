/**
 * Milestone report editor — one enterprise, one milestone.
 *
 *  1. Report details (header, period, signatories, bank balances)
 *  2. Cover page & executive summary (pasted)
 *  3. Documents: bank statements, proofs of payment, audit trails (read automatically)
 *  4. Approved budget items (planned costs, section on the financial report)
 *  5. Cashbook entries (statement rows: what each is, supplier, budget item)
 *  6. Preview, checks, save & download
 *
 * Every field saves on blur. A saved report is read-only until reopened.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Upload, FileText, Image as ImageIcon, RefreshCw, Trash2, Plus, Lock, Unlock, Download, AlertTriangle,
  Loader2, CheckCircle2, ExternalLink, History, Link2, Wand2, Receipt, Landmark, FileCheck2,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useData, fmtDate, fmtDateTime } from '../lib/data';
import {
  loadBundle, updateReport, deleteReport, addLine, updateLine, deleteLine, addTxn, updateTxn, deleteTxn, updateDoc, deleteDoc,
  uploadDoc, extractDoc, docUrl, docBytes, syncReport, syncPending, importBudgetLines, saveReport, reopenReport, buildModel, readinessIssues,
  totals, incurredByLine, popFor, txnSection, packDocs, standardCoverHtml, acct, dmy, SECTIONS, SECTION, KINDS, MILESTONE_LABEL,
  type Report, type ReportBundle, type ReportLine, type ReportDoc, type Txn, type TxnKind, type Section as Sec, type VersionRow, type ReportModel, type Milestone,
} from '../lib/report';
import { listAllocations, money, STATUS_META, type Allocation } from '../lib/budget';
import { parseFinances, contractGrandTotal, contractSadp } from '../lib/stage-finances';
import { formsHtml, downloadPdf, downloadWord, type Attachment } from '../lib/report-docs';
import { Button, Empty, inputCls, toast } from './ui';
import { Section, Field, Label, moneyPatch } from './BudgetEditor';
import { RichPaste } from './RichPaste';

type Bundle = ReportBundle & { versions: VersionRow[] };

export function ReportEditor({ id, onBack }: { id: string; onBack: () => void }) {
  const { canEdit, isAdmin, userName } = useData();
  const [b, setB] = useState<Bundle | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setB(await loadBundle(id));
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  const timer = useRef<number | null>(null);
  useEffect(() => {
    reload();
    const later = () => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(reload, 400);
    };
    const ch = supabase
      .channel(`mgp-report-${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_reports', filter: `id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_report_lines', filter: `report_id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_report_docs', filter: `report_id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_report_txns', filter: `report_id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_report_versions', filter: `report_id=eq.${id}` }, later)
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [id, reload]);

  // If documents were read but the cashbook missed them (page closed mid-batch,
  // a network hiccup…), catch up as soon as the report is opened. Once per
  // distinct state, so a failing sync doesn't loop.
  const autoSynced = useRef<string>('');
  useEffect(() => {
    if (!b || !canEdit || b.report.status !== 'draft' || !syncPending(b)) return;
    const sig = `${b.docs.filter((d) => d.extraction_status === 'done').length}:${b.txns.length}:${b.report.updated_at}`;
    if (autoSynced.current === sig) return;
    autoSynced.current = sig;
    syncReport(b.report.id).then((n) => {
      if (n) toast.ok('Cashbook updated from the documents — please check it');
      reload();
    });
  }, [b, canEdit, reload]);

  if (loadErr) return <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">Could not load: {loadErr}</div>;
  if (!b) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;

  const r = b.report;
  const locked = r.status === 'saved';
  const editable = canEdit && !locked;

  const setReport = (x: Report | null) => x && setB((s) => (s ? { ...s, report: x } : s));
  const setLine = (x: ReportLine | null) => x && setB((s) => (s ? { ...s, lines: s.lines.map((l) => (l.id === x.id ? x : l)) } : s));
  const setTxn = (x: Txn | null) => x && setB((s) => (s ? { ...s, txns: s.txns.map((t) => (t.id === x.id ? x : t)) } : s));
  const setDoc = (x: ReportDoc | null) =>
    x && setB((s) => (s ? { ...s, docs: s.docs.some((d) => d.id === x.id) ? s.docs.map((d) => (d.id === x.id ? x : d)) : [...s.docs, x] } : s));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <button onClick={onBack} className="mb-1 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
            <ArrowLeft size={15} /> All reports
          </button>
          <h2 className="text-lg font-bold">{r.beneficiary_name}</h2>
          <p className="text-sm text-slate-500">
            {MILESTONE_LABEL[r.milestone]} report · {r.district ?? '—'} · version {r.version}
          </p>
        </div>
        {locked ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/30 bg-brand-light px-2.5 py-1 text-xs font-medium text-brand-dark">
            <Lock size={13} /> Saved · v{r.version}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">Draft · v{r.version}</span>
        )}
      </div>

      {locked && (
        <div className="flex items-start gap-2 rounded-md border border-brand/30 bg-brand-light px-3 py-2 text-sm text-brand-dark">
          <Lock size={16} className="mt-0.5 shrink-0" />
          <span>
            Saved by {userName(r.saved_by)} on {r.saved_at ? fmtDateTime(r.saved_at) : '—'}. It is locked — download it below, or reopen it to make changes (that creates
            version {r.version + 1}).
          </span>
        </div>
      )}

      <Section n={1} title="Report details" hint="Header of the forms, signatories and the bank balances for the reconciliation. Period and balances fill in from the statements.">
        <DetailsEditor b={b} editable={editable} onSaved={setReport} reload={reload} />
      </Section>

      <Section n={2} title="Cover page & executive summary" hint="Paste them from Word (or wherever they were written). They print in front of the financial documents.">
        <PastedEditor b={b} editable={editable} onSaved={setReport} />
      </Section>

      <Section n={3} title="Bank statements, proofs of payment & audit trails" hint="Upload PDFs or phone photos — one file can hold several. Each is read automatically; statement rows become cashbook entries and proofs of payment are matched to them.">
        <DocsEditor b={b} editable={editable} onDoc={setDoc} reload={reload} />
      </Section>

      <Section n={4} title="Approved budget items" hint="Rows of the financial report. The section decides where an item is listed (A materials, B inputs, C labour …).">
        <LinesEditor b={b} editable={editable} onLine={setLine} reload={reload} />
      </Section>

      <Section n={5} title="Cashbook entries" hint="Every bank-statement row. Say what each is; for payments choose the budget item and check the supplier and description.">
        <TxnsEditor b={b} editable={editable} onTxn={setTxn} reload={reload} />
      </Section>

      <Section n={6} title="Check, save & download">
        <Finish b={b} editable={editable} canEdit={canEdit} isAdmin={isAdmin} reload={reload} onBack={onBack} userName={userName} />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Details
// ---------------------------------------------------------------------------

function DetailsEditor({ b, editable, onSaved, reload }: { b: Bundle; editable: boolean; onSaved: (x: Report | null) => void; reload: () => void }) {
  const r = b.report;
  const [allocs, setAllocs] = useState<Allocation[]>([]);
  useEffect(() => {
    listAllocations().then((a) => setAllocs(a.filter((x) => x.tracking_id === r.tracking_id))).catch(() => setAllocs([]));
  }, [r.tracking_id]);
  const save = async (patch: Partial<Report>) => onSaved(await updateReport(r.id, patch));
  const text = (k: keyof Report) => (v: string) => save({ [k]: v.trim() || null } as Partial<Report>);
  const date = (k: keyof Report) => (
    <input type="date" className={`${inputCls} disabled:bg-slate-50`} disabled={!editable} value={(r[k] as string | null) ?? ''} onChange={(e) => save({ [k]: e.target.value || null } as Partial<Report>)} />
  );
  const moneyField = (k: 'opening_balance_lsl' | 'closing_balance_lsl') => (
    <Field
      money
      value={r[k]}
      disabled={!editable}
      onCommit={(v) => {
        const n = moneyPatch(v);
        if (n !== undefined) return save({ [k]: n });
      }}
    />
  );
  const pct = (k: 'beneficiary_pct' | 'ifad_pct' | 'ida_pct') => (
    <Field
      value={Number(r[k])}
      disabled={!editable}
      onCommit={(v) => {
        const n = Number(v.replace('%', ''));
        if (!(n >= 0 && n <= 100)) return toast.err('Enter a percentage between 0 and 100');
        return save({ [k]: n });
      }}
    />
  );
  const linked = allocs.find((a) => a.id === r.budget_allocation_id);
  async function copyLines(a: Allocation) {
    if (r.budget_allocation_id !== a.id) await save({ budget_allocation_id: a.id });
    const n = await importBudgetLines(b, a.id);
    toast.ok(n ? `${n} budget item${n > 1 ? 's' : ''} copied` : 'All its budget items are already here');
    reload();
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2">
          <Label label="Grant beneficiary (applicant organisation)">
            <Field value={r.beneficiary_name} disabled={!editable} onCommit={(v) => { if (v.trim()) return save({ beneficiary_name: v.trim() }); }} />
          </Label>
        </div>
        <Label label="District">
          <Field value={r.district} disabled={!editable} onCommit={text('district')} />
        </Label>
        <Label label="Place of implementation">
          <Field value={r.place_of_implementation} disabled={!editable} onCommit={text('place_of_implementation')} placeholder="e.g. Ha Makhalanyane, Maseru" />
        </Label>
        <Label label="Grant / registration number">
          <Field value={r.grant_number} disabled={!editable} onCommit={text('grant_number')} />
        </Label>
        <Label label="Grant duration">
          <Field value={r.grant_duration} disabled={!editable} onCommit={(v) => save({ grant_duration: v.trim() || '1 Year' })} />
        </Label>
        <Label label="Report number">
          <Field value={r.report_number} disabled={!editable} onCommit={(v) => save({ report_number: v.trim() || '1' })} />
        </Label>
        <Label label="Milestone">
          <select
            className={`${inputCls} disabled:bg-slate-50`}
            disabled={!editable}
            value={r.milestone}
            onChange={(e) => {
              const m = e.target.value as Milestone;
              if (m !== r.milestone && confirm(`Change this report to ${MILESTONE_LABEL[m]}?`)) save({ milestone: m });
            }}
          >
            <option value="m1">Milestone 1</option>
            <option value="m2">Milestone 2</option>
          </select>
        </Label>
        <Label label="Period from">{date('period_from')}</Label>
        <Label label="Period to">{date('period_to')}</Label>
        <Label label="Reporting date">{date('reporting_date')}</Label>
        <Label label="Bank (on interest / charges rows)">
          <Field value={r.bank_name} disabled={!editable} onCommit={text('bank_name')} placeholder="e.g. FNB LESOTHO" />
        </Label>
        <Label label="Principal applicant (project leader)">
          <Field value={r.principal_applicant} disabled={!editable} onCommit={text('principal_applicant')} />
        </Label>
        <Label label="Service provider">
          <Field value={r.service_provider} disabled={!editable} onCommit={text('service_provider')} />
        </Label>
        <Label label="Opening balance (first statement)">{moneyField('opening_balance_lsl')}</Label>
        <Label label="Balance per bank statement (closing)">{moneyField('closing_balance_lsl')}</Label>
      </div>
      <div className="grid gap-3 sm:grid-cols-3 lg:w-2/3">
        <Label label="Source of funds — beneficiary %">{pct('beneficiary_pct')}</Label>
        <Label label="Matching IFAD %">{pct('ifad_pct')}</Label>
        <Label label="Matching grant IDA %">{pct('ida_pct')}</Label>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-slate-50 px-3 py-2 text-sm">
        <Link2 size={15} className="text-slate-500" />
        {linked ? (
          <span>
            Budget items from the <b>{MILESTONE_LABEL[linked.milestone]} budget allocation</b> ({STATUS_META[linked.status].label.toLowerCase()} v{linked.version}).
          </span>
        ) : allocs.length ? (
          <span>Not linked to a budget allocation.</span>
        ) : (
          <span className="text-slate-500">This enterprise has no budget allocation in the tracker — type the approved budget items in section 4.</span>
        )}
        {editable &&
          allocs.map((a) => (
            <Button key={a.id} size="sm" variant="secondary" onClick={() => copyLines(a)}>
              Copy items from {MILESTONE_LABEL[a.milestone]} allocation
            </Button>
          ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Cover page & executive summary
// ---------------------------------------------------------------------------

function PastedEditor({ b, editable, onSaved }: { b: Bundle; editable: boolean; onSaved: (x: Report | null) => void }) {
  const { itemById } = useData();
  const r = b.report;
  const save = async (patch: Partial<Report>) => onSaved(await updateReport(r.id, patch));
  function insertCover() {
    if (r.cover_html?.trim() && !confirm('Replace the pasted cover page with the standard Project Summary Form?')) return;
    const it = itemById[r.tracking_id];
    const c = parseFinances(it?.stage_finances).contract;
    const t = totals(b);
    save({
      cover_html: standardCoverHtml(b, {
        projectTitle: it?.enterprise_type ?? '',
        totalCost: contractGrandTotal(c) || null,
        totalGrant: contractSadp(c) || null,
        currentPayment: t.sadp || null,
      }),
    });
  }
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600">Cover page</span>
          {editable && (
            <button className="inline-flex items-center gap-1 text-xs text-brand hover:underline" onClick={insertCover}>
              <Wand2 size={12} /> Use the standard Project Summary Form
            </button>
          )}
        </div>
        <RichPaste value={r.cover_html} disabled={!editable} placeholder="Paste the cover page (Project Summary Form) here…" onCommit={(html) => save({ cover_html: html || null })} />
      </div>
      <div>
        <div className="mb-1 text-xs font-medium text-slate-600">Executive summary / narrative progress report</div>
        <RichPaste value={r.summary_html} disabled={!editable} placeholder="Paste the executive summary and narrative report here…" onCommit={(html) => save({ summary_html: html || null })} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Documents
// ---------------------------------------------------------------------------

const DOC_TYPE: Record<string, { label: string; icon: typeof FileText }> = {
  bank_statement: { label: 'Bank statement', icon: Landmark },
  proof_of_payment: { label: 'Proof of payment', icon: Receipt },
  audit_trail: { label: 'Audit trail', icon: FileCheck2 },
  mixed: { label: 'Several documents', icon: FileText },
  other: { label: 'Other', icon: FileText },
};

function DocsEditor({ b, editable, onDoc, reload }: { b: Bundle; editable: boolean; onDoc: (d: ReportDoc | null) => void; reload: () => void }) {
  const [busy, setBusy] = useState(0);
  const [drag, setDrag] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const sync = useCallback(async () => {
    const n = await syncReport(b.report.id);
    reload();
    return n;
  }, [b.report.id, reload]);

  async function handleFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setBusy((n) => n + list.length);
    const uploaded: ReportDoc[] = [];
    for (const f of list) {
      const d = await uploadDoc(b.report.id, f);
      if (d) {
        uploaded.push(d);
        onDoc(d);
      } else setBusy((n) => n - 1);
    }
    await readAll(uploaded);
  }

  /** Read documents two at a time, then update the cashbook. */
  async function readAll(docs: ReportDoc[]) {
    const queue = [...docs];
    let ok = 0;
    const worker = async () => {
      for (let d = queue.shift(); d; d = queue.shift()) {
        onDoc({ ...d, extraction_status: 'extracting' });
        try {
          const done = await extractDoc(d.id);
          if (done) {
            ok++;
            onDoc(done);
            added += await sync(); // cashbook fills as each document is read
          }
        } finally {
          setBusy((n) => n - 1);
        }
      }
    };
    let added = 0;
    await Promise.allSettled([worker(), worker()]);
    added += await sync();
    if (ok) toast.ok(`${ok} document${ok > 1 ? 's' : ''} read${added ? ' — cashbook updated, please check it' : ''}`);
    else reload();
  }

  const failed = b.docs.filter((d) => d.extraction_status === 'failed');
  async function retryFailed() {
    setBusy((n) => n + failed.length);
    await readAll(failed);
  }

  async function rematch() {
    setSyncing(true);
    const n = await sync();
    setSyncing(false);
    toast.ok(n ? 'Cashbook updated from the documents' : 'Nothing new in the documents');
  }

  const sorted = [...b.docs].sort((x, y) => x.created_at.localeCompare(y.created_at));
  const stmts = b.docs.reduce((a, d) => a + (d.extracted?.statements?.length ?? 0), 0);
  const pops = b.docs.reduce((a, d) => a + (d.extracted?.payments?.length ?? 0), 0);

  return (
    <div className="space-y-3">
      {editable && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => input.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition ${drag ? 'border-brand bg-brand-light' : 'border-slate-300 hover:border-brand hover:bg-slate-50'}`}
        >
          {busy > 0 ? <Loader2 className="animate-spin text-brand" /> : <Upload className="text-brand" />}
          <span className="text-sm font-medium">{busy > 0 ? `Reading ${busy} document${busy > 1 ? 's' : ''}… (a long statement can take a minute or two)` : 'Upload bank statements, proofs of payment & audit trails'}</span>
          <span className="text-xs text-slate-500">PDF, JPG or PNG · drop files here, tap to choose, or take a photo · up to 30 MB each</span>
          <input
            ref={input}
            type="file"
            multiple
            accept="application/pdf,image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      )}
      {sorted.length === 0 && !editable && <Empty>No documents.</Empty>}
      {sorted.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {sorted.length} file{sorted.length > 1 ? 's' : ''} · {stmts} statement{stmts === 1 ? '' : 's'} · {pops} payment{pops === 1 ? '' : 's'} with proof
          </span>
          {editable && failed.length > 0 && (
            <Button size="sm" variant="secondary" onClick={retryFailed} disabled={busy > 0} title="Try reading every file marked “Not read” again">
              <RefreshCw size={13} /> Read {failed.length} failed file{failed.length > 1 ? 's' : ''} again
            </Button>
          )}
          {editable && (
            <Button size="sm" variant="ghost" onClick={rematch} disabled={syncing || busy > 0} title="Add any statement rows not yet in the cashbook and match proofs of payment again">
              {syncing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Update cashbook from documents
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {sorted.map((d) => (
          <DocCard key={d.id} d={d} b={b} editable={editable} onDoc={onDoc} reload={reload} sync={sync} />
        ))}
      </div>
    </div>
  );
}

function DocCard({ d, b, editable, onDoc, reload, sync }: { d: ReportDoc; b: Bundle; editable: boolean; onDoc: (d: ReportDoc | null) => void; reload: () => void; sync: () => Promise<number> }) {
  const [rereading, setRereading] = useState(false);
  const reading = rereading || d.extraction_status === 'extracting' || d.extraction_status === 'pending';
  const type = DOC_TYPE[d.doc_type ?? ''] ?? null;
  const st = d.extracted?.statements ?? [];
  const pays = d.extracted?.payments ?? [];
  const rows = b.txns.filter((t) => t.doc_id === d.id).length;
  const matched = b.txns.filter((t) => t.pop_doc_id === d.id).length;

  async function open() {
    const url = await docUrl(d);
    if (url) window.open(url, '_blank', 'noopener');
  }
  async function reread() {
    setRereading(true);
    const r = await extractDoc(d.id);
    setRereading(false);
    if (r) {
      onDoc(r);
      await sync();
    } else reload();
  }
  async function remove() {
    if (!confirm(`Delete ${d.original_filename ?? 'this document'}? Cashbook entries read from it are removed too.`)) return;
    if ((await deleteDoc(d)) !== null) reload();
  }

  return (
    <div className={`rounded-lg border p-3 ${d.extraction_status === 'failed' ? 'border-red-200 bg-red-50/40' : 'border-slate-200'}`}>
      <div className="flex items-start justify-between gap-2">
        <button onClick={open} className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium hover:text-brand" title="Open the uploaded file">
          {d.mime_type === 'application/pdf' ? <FileText size={15} className="shrink-0 text-slate-400" /> : <ImageIcon size={15} className="shrink-0 text-slate-400" />}
          <span className="truncate">{d.original_filename ?? 'file'}</span>
          <ExternalLink size={12} className="shrink-0 text-slate-400" />
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {reading ? (
            <span className="inline-flex items-center gap-1 text-xs text-brand"><Loader2 size={13} className="animate-spin" /> Reading…</span>
          ) : d.extraction_status === 'done' ? (
            <span className="inline-flex items-center gap-1 text-xs text-brand-dark"><CheckCircle2 size={13} /> Read</span>
          ) : d.extraction_status === 'failed' ? (
            <span className="text-xs font-medium text-red-700">Not read</span>
          ) : null}
          {editable && !reading && (
            <>
              <button onClick={reread} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Read again">
                <RefreshCw size={14} />
              </button>
              <button onClick={remove} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Delete document">
                <Trash2 size={14} />
              </button>
            </>
          )}
        </div>
      </div>
      {type && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-medium">
            <type.icon size={12} /> {type.label}
          </span>
          {st.length > 0 && <span>{st.length} statement{st.length > 1 ? 's' : ''} ({st.map((s) => s.statement_no).filter(Boolean).join(', ') || '—'}) · {rows} row{rows === 1 ? '' : 's'} in the cashbook</span>}
          {pays.length > 0 && <span>{pays.length} payment{pays.length > 1 ? 's' : ''} · {matched} matched</span>}
        </div>
      )}
      {d.extraction_status === 'failed' && d.extraction_notes && <p className="mt-1 text-xs text-red-700">{d.extraction_notes}</p>}
      {d.extraction_status === 'done' && d.extraction_notes && <p className="mt-1 text-xs text-slate-500">{d.extraction_notes}</p>}
      {pays.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
          {pays.map((p, i) => {
            const t = b.txns.find((x) => x.pop_doc_id === d.id && x.pop_index === i);
            return (
              <li key={i} className="flex gap-2">
                <span className="w-20 shrink-0 tabular-nums">{dmy(p.date)}</span>
                <span className="min-w-0 flex-1 truncate">{p.payee ?? '—'}{p.payment_name ? ` · ${p.payment_name}` : ''}</span>
                <span className="tabular-nums">{p.amount === null ? '—' : acct(p.amount)}</span>
                {t ? <CheckCircle2 size={13} className="shrink-0 text-brand" /> : <span className="w-[13px] shrink-0" title="Not matched to a statement row (yet)">·</span>}
              </li>
            );
          })}
        </ul>
      )}
      {d.warnings?.length > 0 && (
        <ul className="mt-2 space-y-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          {d.warnings.map((w, i) => (
            <li key={i} className="flex gap-1.5">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {w}
            </li>
          ))}
        </ul>
      )}
      <label className="mt-2 flex items-center gap-1.5 text-xs text-slate-600">
        <input type="checkbox" disabled={!editable} checked={d.include_in_pack} onChange={async (e) => onDoc(await updateDoc(d.id, { include_in_pack: e.target.checked }))} />
        Attach to the printed report
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Approved budget items
// ---------------------------------------------------------------------------

function LinesEditor({ b, editable, onLine, reload }: { b: Bundle; editable: boolean; onLine: (l: ReportLine | null) => void; reload: () => void }) {
  const lines = [...b.lines].sort((x, y) => x.position - y.position);
  const inc = incurredByLine(b);
  const totalPlanned = lines.reduce((s, l) => s + (Number(l.planned_lsl) || 0), 0);

  async function add() {
    const pos = lines.length ? Math.max(...lines.map((l) => l.position)) + 1 : 0;
    if (await addLine(b.report.id, { position: pos, section: 'A' })) reload();
  }
  async function remove(l: ReportLine) {
    if (!confirm(`Remove “${l.item || 'this item'}”? Payments assigned to it will need another item.`)) return;
    if ((await deleteLine(l.id)) !== null) reload();
  }

  return (
    <div className="space-y-2">
      {lines.length === 0 && <Empty>No budget items yet. Copy them from the budget allocation (section 1) or add them here.</Empty>}
      {lines.map((l, i) => {
        const used = inc.get(l.id) ?? 0;
        const diff = l.planned_lsl === null ? null : Number(l.planned_lsl) - used;
        return (
          <div key={l.id} className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-[1.5rem_10rem_1fr_9rem_1fr_auto] sm:items-start">
            <span className="pt-7 text-sm font-semibold text-slate-400">{i + 1}.</span>
            <Label label="Section">
              <select className={`${inputCls} disabled:bg-slate-50`} disabled={!editable} value={l.section} onChange={async (e) => onLine(await updateLine(l.id, { section: e.target.value as Sec }))}>
                {SECTIONS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.key} — {s.title.charAt(0) + s.title.slice(1).toLowerCase()}
                  </option>
                ))}
              </select>
            </Label>
            <Label label="Approved budget item">
              <Field value={l.item} disabled={!editable} placeholder="e.g. Borehole Drilling" onCommit={async (v) => onLine(await updateLine(l.id, { item: v.trim() }))} />
            </Label>
            <div>
              <Label label="Planned (M)">
                <Field
                  money
                  value={l.planned_lsl}
                  disabled={!editable}
                  onCommit={async (v) => {
                    const n = moneyPatch(v);
                    if (n !== undefined) onLine(await updateLine(l.id, { planned_lsl: n }));
                  }}
                />
              </Label>
              <div className="mt-1 text-[11px] text-slate-500">
                Incurred <b className="tabular-nums">{acct(used)}</b>
                {diff !== null && <> · left <b className={`tabular-nums ${diff < 0 ? 'text-red-700' : ''}`}>{acct(diff)}</b></>}
              </div>
            </div>
            <Label label="Notes on differences">
              <Field multiline value={l.notes} disabled={!editable} placeholder="e.g. The 10% balance will be settled in M2" onCommit={async (v) => onLine(await updateLine(l.id, { notes: v.trim() || null }))} />
            </Label>
            {editable ? (
              <button onClick={() => remove(l)} className="mt-6 self-start rounded p-2 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Remove item">
                <Trash2 size={16} />
              </button>
            ) : (
              <span />
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {editable ? (
          <Button variant="secondary" size="sm" onClick={add}>
            <Plus size={14} /> Add budget item
          </Button>
        ) : (
          <span />
        )}
        {lines.length > 0 && <span className="text-sm text-slate-600">Total planned <b>{money(totalPlanned)}</b></span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. Cashbook entries
// ---------------------------------------------------------------------------

type TxnFilter = 'all' | 'attention' | 'in' | 'payments' | 'charges';

function needsAttention(t: Txn): boolean {
  if (t.kind === 'unclassified') return true;
  if (t.kind === 'payment') return !t.line_id || !t.supplier?.trim() || !t.pop_doc_id;
  return false;
}

function TxnsEditor({ b, editable, onTxn, reload }: { b: Bundle; editable: boolean; onTxn: (t: Txn | null) => void; reload: () => void }) {
  const [filter, setFilter] = useState<TxnFilter>('all');
  const t = totals(b);
  const sorted = [...b.txns].sort((x, y) => (x.txn_date ?? '9999').localeCompare(y.txn_date ?? '9999') || x.updated_at.localeCompare(y.updated_at));
  const shown = sorted.filter((x) =>
    filter === 'all' ? true
      : filter === 'attention' ? needsAttention(x)
      : filter === 'in' ? ['contribution', 'sadp', 'other_in', 'interest'].includes(x.kind)
      : filter === 'payments' ? x.kind === 'payment' || x.kind === 'other_out'
      : x.kind === 'bank_charge',
  );
  const attention = sorted.filter(needsAttention).length;
  const balOk = b.report.closing_balance_lsl === null || Math.abs(t.bookBalance - t.closing) < 0.01;

  async function addManual() {
    if (await addTxn(b.report.id, { txn_date: b.report.period_to, description: 'Entered by hand', amount_lsl: 0, direction: 'debit', kind: 'payment' })) reload();
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {(
          [
            ['Beneficiary contribution', t.contributions],
            ['SADP funds', t.sadp],
            ['Eligible payments', t.payments],
            ['Bank charges (net)', t.bankCharges],
            ['Cashbook balance', t.bookBalance],
            ['Bank statement balance', t.closing],
          ] as [string, number][]
        ).map(([l, v], i) => (
          <div key={l} className={`rounded-lg border px-3 py-2 ${i >= 4 && !balOk ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-slate-50'}`}>
            <div className="text-[11px] text-slate-500">{l}</div>
            <div className="font-semibold tabular-nums">{acct(v, false)}</div>
          </div>
        ))}
      </div>
      {!balOk && (
        <p className="flex items-center gap-1.5 text-xs text-red-700">
          <AlertTriangle size={14} /> The cashbook does not end at the bank-statement balance — a statement may be missing, a row read wrongly, or something left out.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1">
        {(
          [
            ['all', `All (${sorted.length})`],
            ['attention', `Needs attention (${attention})`],
            ['in', 'Money in'],
            ['payments', 'Payments'],
            ['charges', 'Bank charges'],
          ] as [TxnFilter, string][]
        ).map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-2.5 py-1 text-xs font-medium ${filter === k ? 'bg-brand text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
            {l}
          </button>
        ))}
        {editable && (
          <Button size="sm" variant="secondary" className="ml-auto" onClick={addManual}>
            <Plus size={13} /> Add entry by hand
          </Button>
        )}
      </div>

      {sorted.length === 0 ? (
        <Empty>No entries yet — upload the bank statements (section 3).</Empty>
      ) : shown.length === 0 ? (
        <Empty>Nothing here.</Empty>
      ) : (
        <div className="space-y-2">
          {shown.map((x) => (
            <TxnRow key={x.id} t={x} b={b} editable={editable} onTxn={onTxn} reload={reload} />
          ))}
        </div>
      )}
    </div>
  );
}

function TxnRow({ t, b, editable, onTxn, reload }: { t: Txn; b: Bundle; editable: boolean; onTxn: (t: Txn | null) => void; reload: () => void }) {
  const save = async (patch: Partial<Txn>) => onTxn(await updateTxn(t.id, patch));
  const pop = popFor(t, b.docs);
  const lines = [...b.lines].sort((x, y) => x.position - y.position);
  const isPay = t.kind === 'payment' || t.kind === 'other_out';
  const sec = txnSection(t, b.lines);
  const kinds = KINDS.filter((k) => !k.dir || k.dir === t.direction || k.key === t.kind);
  const attention = needsAttention(t);
  const dim = t.kind === 'exclude';

  async function openPop() {
    if (!pop) return;
    const url = await docUrl(pop.doc);
    if (url) window.open(url, '_blank', 'noopener');
  }

  return (
    <div className={`rounded-lg border p-2.5 ${attention ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200'} ${dim ? 'opacity-60' : ''}`}>
      <div className="grid gap-2 md:grid-cols-[7.5rem_1fr_8rem_13rem] md:items-start">
        <div>
          {t.manual && editable ? (
            <input type="date" className={`${inputCls} py-1 text-xs`} value={t.txn_date ?? ''} onChange={(e) => save({ txn_date: e.target.value || null })} />
          ) : (
            <div className="pt-1 text-sm font-medium tabular-nums">{dmy(t.txn_date) || '—'}</div>
          )}
          {t.statement_no && <div className="text-[11px] text-slate-400">Statement {t.statement_no}</div>}
        </div>
        <div className="min-w-0">
          {t.manual && editable ? (
            <Field value={t.description} onCommit={(v) => save({ description: v.trim() })} className="py-1 text-xs" />
          ) : (
            <div className="pt-1 text-sm">
              {t.description}
              {t.reference && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{t.reference}</span>}
            </div>
          )}
        </div>
        <div className="text-right">
          {t.manual && editable ? (
            <div className="flex gap-1">
              <select className={`${inputCls} w-16 px-1 py-1 text-xs`} value={t.direction} onChange={(e) => save({ direction: e.target.value as 'credit' | 'debit' })}>
                <option value="credit">In</option>
                <option value="debit">Out</option>
              </select>
              <Field
                money
                value={t.amount_lsl}
                className="py-1 text-xs"
                onCommit={(v) => {
                  const n = moneyPatch(v);
                  if (n !== undefined && n !== null) return save({ amount_lsl: Math.abs(n) });
                }}
              />
            </div>
          ) : (
            <div className={`pt-1 font-semibold tabular-nums ${t.direction === 'credit' ? 'text-brand-dark' : 'text-slate-800'}`}>
              {t.direction === 'credit' ? '+' : '−'}
              {acct(Number(t.amount_lsl), false)}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1">
          <select
            className={`${inputCls} py-1 text-xs disabled:bg-slate-50 ${t.kind === 'unclassified' ? 'border-amber-400' : ''}`}
            disabled={!editable}
            value={t.kind}
            onChange={(e) => {
              const k = e.target.value as TxnKind;
              save({ kind: k, ...(k !== 'payment' ? { line_id: null } : {}) });
            }}
          >
            {kinds.map((k) => (
              <option key={k.key} value={k.key}>
                {k.label}
              </option>
            ))}
          </select>
          {editable && t.manual && (
            <button
              onClick={async () => {
                if (confirm('Delete this entry?') && (await deleteTxn(t.id)) !== null) reload();
              }}
              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
              title="Delete entry"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      {isPay && (
        <div className="mt-2 grid gap-2 border-t border-dashed pt-2 md:grid-cols-[1fr_1fr_1fr_9rem]">
          <Label label="Supplier">
            <Field value={t.supplier} disabled={!editable} placeholder="Who was paid" onCommit={(v) => save({ supplier: v.trim() || null })} className="py-1 text-xs" />
          </Label>
          <Label label="Cashbook description">
            <Field value={t.cb_description} disabled={!editable} placeholder={t.reference ?? t.description} onCommit={(v) => save({ cb_description: v.trim() || null })} className="py-1 text-xs" />
          </Label>
          {t.kind === 'payment' ? (
            <Label label="Budget item">
              <select
                className={`${inputCls} py-1 text-xs disabled:bg-slate-50 ${!t.line_id ? 'border-amber-400' : ''}`}
                disabled={!editable}
                value={t.line_id ?? ''}
                onChange={(e) => save({ line_id: e.target.value || null })}
              >
                <option value="">— choose —</option>
                {lines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.section} · {l.item || '(unnamed)'}
                  </option>
                ))}
              </select>
            </Label>
          ) : (
            <div className="pt-5 text-xs text-slate-500">Listed under OTHERS; not eligible expenditure.</div>
          )}
          <Label label="Cashbook heading">
            <select className={`${inputCls} py-1 text-xs disabled:bg-slate-50`} disabled={!editable} value={t.section ?? ''} onChange={(e) => save({ section: (e.target.value || null) as Sec | null })}>
              <option value="">{sec ? `${SECTION[sec].cashbook} (from item)` : 'From item'}</option>
              {SECTIONS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.code} {s.cashbook}
                </option>
              ))}
            </select>
          </Label>
        </div>
      )}
      {t.kind === 'payment' && (
        <div className="mt-1.5 text-xs">
          {pop ? (
            <button onClick={openPop} className="inline-flex items-center gap-1 text-brand-dark hover:underline">
              <Receipt size={12} /> Proof of payment: {pop.pay.payee ?? '—'} · {dmy(pop.pay.date)}
              {pop.pay.authorised_by.length > 0 && <span className="text-slate-500"> · authorised by {pop.pay.authorised_by.join(', ')}</span>}
              <ExternalLink size={11} />
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-700">
              <AlertTriangle size={12} /> No proof of payment matched — upload it in section 3.
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 6. Preview / save / download / versions
// ---------------------------------------------------------------------------

type PreviewTab = 'cover' | 'summary' | 'cashbook' | 'fin' | 'recon';

async function loadAttachments(b: ReportBundle): Promise<{ files: Attachment[]; missing: string[] }> {
  const files: Attachment[] = [];
  const missing: string[] = [];
  for (const d of packDocs(b)) {
    const blob = await docBytes(d);
    if (!blob) missing.push(d.original_filename ?? 'file');
    else files.push({ name: d.original_filename ?? 'file', mime: d.mime_type ?? blob.type, bytes: await blob.arrayBuffer() });
  }
  return { files, missing };
}

function Finish({
  b, editable, canEdit, isAdmin, reload, onBack, userName,
}: {
  b: Bundle;
  editable: boolean;
  canEdit: boolean;
  isAdmin: boolean;
  reload: () => void;
  onBack: () => void;
  userName: (id: string | null) => string;
}) {
  const r = b.report;
  const model = useMemo(() => buildModel(b), [b]);
  const issues = readinessIssues(b);
  const [working, setWorking] = useState<string | null>(null);

  async function doSave() {
    if (issues.warnings.length && !confirm(`Save anyway?\n\n• ${issues.warnings.join('\n• ')}`)) return;
    setWorking('save');
    const v = await saveReport(r.id);
    setWorking(null);
    if (v !== null) {
      toast.ok(`Saved as version ${v}`);
      reload();
    }
  }
  async function doReopen() {
    if (!confirm(`Reopen for changes? The saved version ${r.version} is kept; edits go into version ${r.version + 1}.`)) return;
    setWorking('reopen');
    const v = await reopenReport(r.id);
    setWorking(null);
    if (v !== null) {
      toast.ok(`Reopened as version ${v}`);
      reload();
    }
  }
  async function doDelete() {
    if (!confirm('Delete this report, its documents and all saved versions? This cannot be undone.')) return;
    const paths = b.docs.map((d) => d.storage_path).filter(Boolean) as string[];
    if ((await deleteReport(r.id)) !== null) {
      if (paths.length) await supabase.storage.from('mgp-reports').remove(paths);
      onBack();
    }
  }
  async function dl(kind: 'pack' | 'fin' | 'word', bundle: ReportBundle, m: ReportModel) {
    setWorking(kind);
    try {
      if (kind === 'word') downloadWord(m);
      else {
        const { files, missing } = kind === 'pack' ? await loadAttachments(bundle) : { files: [], missing: [] };
        const skipped = await downloadPdf(m, files);
        const bad = [...missing, ...skipped];
        if (bad.length) toast.err(`Could not attach: ${bad.join(', ')}`);
      }
    } catch (e) {
      toast.err(`Download failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setWorking(null);
  }
  const draftName = (m: ReportModel): ReportModel => (r.status === 'draft' ? { ...m, fileName: `${m.fileName}_DRAFT` } : m);
  const attachCount = packDocs(b).length;

  return (
    <div className="space-y-4">
      <Preview m={model} />

      {r.status === 'draft' && (issues.blocking.length > 0 || issues.warnings.length > 0) && (
        <div className="space-y-2">
          {issues.blocking.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <div className="mb-1 font-medium">Before saving:</div>
              <ul className="list-disc space-y-0.5 pl-5">
                {issues.blocking.map((x, i) => <li key={i}>{x}</li>)}
              </ul>
            </div>
          )}
          {issues.warnings.length > 0 && (
            <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              <div className="mb-1 font-medium">Please check:</div>
              <ul className="list-disc space-y-0.5 pl-5">
                {issues.warnings.map((x, i) => <li key={i}>{x}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {editable && (
          <Button onClick={doSave} disabled={issues.blocking.length > 0 || working !== null}>
            {working === 'save' ? <Loader2 size={15} className="animate-spin" /> : <Lock size={15} />} Save report
          </Button>
        )}
        {canEdit && r.status === 'saved' && (
          <Button variant="secondary" onClick={doReopen} disabled={working !== null}>
            <Unlock size={15} /> Reopen for changes
          </Button>
        )}
        <Button variant="secondary" onClick={() => dl('pack', b, draftName(model))} disabled={working !== null} title="Cover, summary, financial forms, then the proofs of payment and bank statements">
          {working === 'pack' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Full report PDF{attachCount ? ` (+${attachCount} attachment${attachCount > 1 ? 's' : ''})` : ''}
        </Button>
        <Button variant="secondary" onClick={() => dl('fin', b, draftName(model))} disabled={working !== null}>
          {working === 'fin' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Forms only PDF
        </Button>
        <Button variant="secondary" onClick={() => dl('word', b, draftName(model))} disabled={working !== null} title="Opens in Word for last edits (no attachments)">
          {working === 'word' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Word (.doc)
        </Button>
        {r.status === 'draft' && <span className="text-xs text-slate-500">Drafts download with “DRAFT” in the file name.</span>}
        {isAdmin && (
          <Button variant="ghost" className="ml-auto text-red-600" onClick={doDelete} disabled={working !== null}>
            <Trash2 size={15} /> Delete
          </Button>
        )}
      </div>

      {b.versions.length > 0 && (
        <div>
          <div className="mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-700">
            <History size={15} /> Saved versions
          </div>
          <ul className="divide-y rounded-md border text-sm">
            {b.versions.map((v) => {
              const vm = buildModel(v.snapshot);
              return (
                <li key={v.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="font-medium">Version {v.version}</span>
                  <span className="text-slate-500">
                    saved by {userName(v.saved_by)} · {fmtDate(v.saved_at)}
                  </span>
                  <span className="ml-auto flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => dl('pack', v.snapshot, vm)} disabled={working !== null}>
                      <Download size={13} /> PDF
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => dl('word', v.snapshot, vm)} disabled={working !== null}>
                      <Download size={13} /> Word
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function Preview({ m }: { m: ReportModel }) {
  const [tab, setTab] = useState<PreviewTab>('cashbook');
  const f = useMemo(() => formsHtml(m), [m]);
  const tabs: [PreviewTab, string][] = [
    ['cover', 'Cover page'],
    ['summary', 'Executive summary'],
    ['cashbook', 'Cashbook'],
    ['fin', 'Financial report'],
    ['recon', 'Reconciliation'],
  ];
  const html =
    tab === 'cover' ? m.cover_html || '<p style="color:#94a3b8">No cover page pasted.</p>'
      : tab === 'summary' ? m.summary_html || '<p style="color:#94a3b8">No executive summary pasted.</p>'
      : tab === 'cashbook' ? f.cashbook
      : tab === 'fin' ? f.fin
      : f.recon;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-1 border-b">
        {tabs.map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-1.5 text-sm font-medium ${tab === k ? 'border-brand text-brand' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            {l}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto rounded-lg border bg-slate-100 p-3">
        <div
          className={`paper mx-auto bg-white p-6 text-black shadow ${tab === 'cashbook' || tab === 'fin' ? 'min-w-[1000px]' : 'max-w-[800px]'} ${tab === 'cover' || tab === 'summary' ? 'pasted' : ''}`}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}

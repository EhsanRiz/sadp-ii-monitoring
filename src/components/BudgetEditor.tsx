/**
 * Budget Allocation editor — one enterprise, one milestone.
 *
 *  1. Form details (header + signatories)
 *  2. Budget items (procurement plan figures, entered by the field officer)
 *  3. Quotations (upload → read automatically → check/correct)
 *  4. Allocation (proposed supplier per item, variance, comments)
 *  5. Preview of the printed form, Save (locks + versions), downloads
 *
 * Every field saves on blur. A saved allocation is read-only until reopened.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft, Upload, FileText, Image as ImageIcon, RefreshCw, Trash2, Plus, Lock, Unlock, Download, AlertTriangle,
  Loader2, CheckCircle2, Wand2, ExternalLink, History, Send, BadgeCheck, Undo2,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useData, fmtDate, fmtDateTime } from '../lib/data';
import {
  loadBundle, updateAllocation, addLine, updateLine, deleteLine, uploadQuotation, extractQuotation, updateQuotation,
  deleteQuotation, quotationUrl, saveAllocation, reopenAllocation, deleteAllocation, buildDocModel, readinessIssues,
  quotesForLine, proposedQuote, lineVariance, lineBase, draftComment, quoteAmount, quoteLabel, money, parseMoney,
  MILESTONE_LABEL, STATUS_META, isLocked, submitAllocation, recordDecision, diffBundles, versionBundle, CATEGORIES, quoteQuantity, type Category, type Milestone, type Allocation, type AllocationBundle, type BudgetLine, type Quotation, type VersionRow, type DocModel, type Change,
} from '../lib/budget';
import { downloadDocx, downloadPdf } from '../lib/budget-docs';
import { Button, Empty, Modal, inputCls, toast } from './ui';
import { MoneyInput, moneyText } from './MoneyInput';

type Bundle = AllocationBundle & { versions: VersionRow[] };

export function BudgetEditor({ id, onBack }: { id: string; onBack: () => void }) {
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

  // Live: a colleague's edits (or a quotation finishing) show up here.
  const timer = useRef<number | null>(null);
  useEffect(() => {
    reload();
    const later = () => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(reload, 400);
    };
    const ch = supabase
      .channel(`mgp-budget-${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_budget_allocations', filter: `id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_budget_lines', filter: `allocation_id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_quotations', filter: `allocation_id=eq.${id}` }, later)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mgp_budget_versions', filter: `allocation_id=eq.${id}` }, later)
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [id, reload]);

  if (loadErr) return <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">Could not load: {loadErr}</div>;
  if (!b) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;

  const a = b.allocation;
  const locked = isLocked(a);
  const editable = canEdit && !locked;

  // Local patch helpers keep the screen in step without waiting for realtime.
  const setAlloc = (x: Allocation | null) => x && setB((s) => (s ? { ...s, allocation: x } : s));
  const setLine = (x: BudgetLine | null) => x && setB((s) => (s ? { ...s, lines: s.lines.map((l) => (l.id === x.id ? x : l)) } : s));
  const setQuote = (x: Quotation | null) =>
    x && setB((s) => (s ? { ...s, quotations: s.quotations.some((q) => q.id === x.id) ? s.quotations.map((q) => (q.id === x.id ? x : q)) : [...s.quotations, x] } : s));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <button onClick={onBack} className="mb-1 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
            <ArrowLeft size={15} /> All budget allocations
          </button>
          <h2 className="text-lg font-bold">{a.beneficiary_name}</h2>
          <p className="text-sm text-slate-500">
            {MILESTONE_LABEL[a.milestone]} Budget Allocation · {a.district ?? '—'} · version {a.version}
          </p>
        </div>
        <StatusBadge a={a} userName={userName} />
      </div>

      <StatusBanner a={a} userName={userName} />

      <Section n={1} title="Form details" hint="Header and signatories as they appear on the form.">
        <HeaderFields a={a} editable={editable} onSaved={setAlloc} />
      </Section>

      <Section n={2} title="Budget items" hint="From the procurement plan. If part of an item was already used, enter the amount left — the variance is worked out from it.">
        <LinesEditor b={b} editable={editable} onLine={setLine} reload={reload} />
      </Section>

      <Section n={3} title="Quotations" hint="Upload PDFs or phone photos. Each one is read automatically — check the figures and the item it belongs to.">
        <QuotationsEditor b={b} editable={editable} onQuote={setQuote} reload={reload} />
      </Section>

      <Section n={4} title="Allocation" hint="Pick the proposed supplier for each item and check the comments.">
        <AllocationEditor b={b} editable={editable} onLine={setLine} />
      </Section>

      <Section n={5} title="Preview, save & download">
        <Finish b={b} editable={editable} canEdit={canEdit} isAdmin={isAdmin} reload={reload} onBack={onBack} userName={userName} />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function StatusBadge({ a, userName }: { a: Allocation; userName: (id: string | null) => string }) {
  const m = STATUS_META[a.status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${m.chip}`} title={`Last change by ${userName(a.status_by ?? a.updated_by)}`}>
      {isLocked(a) && <Lock size={13} />} {m.label} · v{a.version}
    </span>
  );
}

function StatusBanner({ a, userName }: { a: Allocation; userName: (id: string | null) => string }) {
  const box = 'flex items-start gap-2 rounded-md border px-3 py-2 text-sm';
  if (a.status === 'draft') {
    return a.version > 1 && a.reopen_reason ? (
      <div className={`${box} border-amber-200 bg-amber-50 text-amber-900`}>
        <History size={16} className="mt-0.5 shrink-0" />
        <span>
          <b>Version {a.version}</b> started by {userName(a.status_by ?? null)}
          {a.status_at ? ` on ${fmtDate(a.status_at)}` : ''}: “{a.reopen_reason}”
        </span>
      </div>
    ) : null;
  }
  const saved = `Version ${a.version} saved by ${userName(a.saved_by)} on ${a.saved_at ? fmtDateTime(a.saved_at) : '—'}.`;
  if (a.status === 'saved')
    return (
      <div className={`${box} border-brand/30 bg-brand-light text-brand-dark`}>
        <Lock size={16} className="mt-0.5 shrink-0" />
        <span>{saved} Locked — download it for signatures, then record when it is submitted to SADP (below).</span>
      </div>
    );
  if (a.status === 'submitted')
    return (
      <div className={`${box} border-sky-200 bg-sky-50 text-sky-900`}>
        <Send size={16} className="mt-0.5 shrink-0" />
        <span>
          {saved} Submitted to SADP on <b>{fmtDate(a.submitted_on ?? null)}</b> — record SADP’s decision when it comes back.
        </span>
      </div>
    );
  if (a.status === 'approved')
    return (
      <div className={`${box} border-emerald-300 bg-emerald-50 text-emerald-900`}>
        <BadgeCheck size={16} className="mt-0.5 shrink-0" />
        <span>
          <b>Approved by SADP</b> on {fmtDate(a.decision_on ?? null)} (submitted {fmtDate(a.submitted_on ?? null)}). This is the official version
          {a.sadp_comments ? <> — SADP: “{a.sadp_comments}”</> : null}.
        </span>
      </div>
    );
  return (
    <div className={`${box} border-red-200 bg-red-50 text-red-900`}>
      <Undo2 size={16} className="mt-0.5 shrink-0" />
      <span>
        <b>Returned by SADP</b> on {fmtDate(a.decision_on ?? null)}: “{a.sadp_comments}”. Start version {a.version + 1} below to address it.
      </span>
    </div>
  );
}

export function Section({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-baseline gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-white">{n}</span>
        <div>
          <h3 className="font-semibold">{title}</h3>
          {hint && <p className="text-xs text-slate-500">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

/** Text input that commits on blur / Enter when the value changed.
 *  Money fields show "M16,829.42" at rest and group thousands while typing. */
export function Field({
  value, onCommit, disabled, placeholder, multiline, className = '', money: isMoney,
}: {
  value: string | number | null;
  onCommit: (v: string) => void | Promise<unknown>;
  disabled?: boolean;
  placeholder?: string;
  multiline?: boolean;
  className?: string;
  money?: boolean;
}) {
  const atRest = (v: string | number | null) => (v === null || v === undefined ? '' : isMoney ? money(Number(v)) : String(v));
  const editing = (v: string | number | null) => (isMoney ? moneyText(v === null || v === undefined || v === '' ? null : Number(v)) : atRest(v));
  const [v, setV] = useState(atRest(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setV(atRest(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, focused]);
  const commit = () => {
    setFocused(false);
    if (v !== editing(value)) onCommit(v);
  };
  const cls = `${inputCls} disabled:bg-slate-50 disabled:text-slate-700 ${className}`;
  if (isMoney) {
    return (
      <MoneyInput
        value={v}
        disabled={disabled}
        placeholder={placeholder}
        className={cls}
        onFocus={() => {
          setFocused(true);
          setV(editing(value));
        }}
        onChange={setV}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    );
  }
  const props = {
    value: v,
    disabled,
    placeholder,
    onFocus: () => setFocused(true),
    onChange: (e: { target: { value: string } }) => setV(e.target.value),
    onBlur: commit,
    className: cls,
  };
  return multiline ? (
    <textarea rows={2} {...props} />
  ) : (
    <input {...props} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
  );
}

export function Label({ children, label }: { children: ReactNode; label: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

export const moneyPatch = (s: string) => {
  const n = parseMoney(s);
  if (s.trim() && n === null) {
    toast.err(`“${s}” is not an amount`);
    return undefined;
  }
  return n;
};

// ---------------------------------------------------------------------------
// 1. Header
// ---------------------------------------------------------------------------

function HeaderFields({ a, editable, onSaved }: { a: Allocation; editable: boolean; onSaved: (x: Allocation | null) => void }) {
  const save = async (patch: Partial<Allocation>) => onSaved(await updateAllocation(a.id, patch));
  const text = (k: keyof Allocation) => (v: string) => save({ [k]: v.trim() || null } as Partial<Allocation>);
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="sm:col-span-2">
        <Label label="Name of beneficiary">
          <Field value={a.beneficiary_name} disabled={!editable} onCommit={(v) => { if (v.trim()) return save({ beneficiary_name: v.trim() }); }} />
        </Label>
      </div>
      <Label label="District">
        <Field value={a.district} disabled={!editable} onCommit={text('district')} />
      </Label>
      <Label label="Project #">
        <Field value={a.project_number} disabled={!editable} onCommit={text('project_number')} placeholder="(left blank)" />
      </Label>
      <Label label="Milestone amount (M)">
        <Field
          money
          value={a.milestone_amount_lsl}
          disabled={!editable}
          placeholder="e.g. 200,000"
          onCommit={(v) => {
            const n = moneyPatch(v);
            if (n !== undefined) return save({ milestone_amount_lsl: n });
          }}
        />
      </Label>
      <Label label="Round">
        <Field value={a.round_label} disabled={!editable} onCommit={(v) => { if (v.trim()) return save({ round_label: v.trim() }); }} />
      </Label>
      <Label label="Milestone">
        <select
          className={`${inputCls} disabled:bg-slate-50 disabled:text-slate-700`}
          disabled={!editable}
          value={a.milestone}
          onChange={(e) => {
            const m = e.target.value as Milestone;
            if (m !== a.milestone && confirm(`Change this allocation to ${MILESTONE_LABEL[m]}? The form title and file name change with it.`)) save({ milestone: m });
          }}
        >
          <option value="m1">Milestone 1</option>
          <option value="m2">Milestone 2</option>
        </select>
      </Label>
      <div className="hidden lg:block" />
      <Label label="Beneficiary representative">
        <Field value={a.beneficiary_rep} disabled={!editable} onCommit={text('beneficiary_rep')} placeholder="Signs for the beneficiary" />
      </Label>
      <Label label="Service provider representative">
        <Field value={a.sp_rep} disabled={!editable} onCommit={text('sp_rep')} />
      </Label>
      <Label label="Checked by (SADP PFO)">
        <Field value={a.pfo_name} disabled={!editable} onCommit={text('pfo_name')} />
      </Label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Budget items
// ---------------------------------------------------------------------------

function LinesEditor({ b, editable, onLine, reload }: { b: Bundle; editable: boolean; onLine: (l: BudgetLine | null) => void; reload: () => void }) {
  const lines = [...b.lines].sort((x, y) => x.position - y.position);
  const totalBudget = lines.reduce((s, l) => s + (Number(l.budgeted_lsl) || 0), 0);

  async function add() {
    const pos = lines.length ? Math.max(...lines.map((l) => l.position)) + 1 : 0;
    if (await addLine(b.allocation.id, pos)) reload();
  }
  async function remove(l: BudgetLine) {
    if (!confirm(`Remove “${l.item || 'this item'}”? Quotations assigned to it stay, unassigned.`)) return;
    if ((await deleteLine(l.id)) !== null) reload();
  }
  const money1 = (l: BudgetLine, k: 'budgeted_lsl' | 'available_lsl') => async (v: string) => {
    const n = moneyPatch(v);
    if (n !== undefined) onLine(await updateLine(l.id, { [k]: n }));
  };

  return (
    <div className="space-y-2">
      {lines.length === 0 && <Empty>No budget items yet. Add the items from the procurement plan for this milestone.</Empty>}
      {lines.map((l, i) => (
        <div key={l.id} className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-[2rem_1fr_9rem_9rem_1fr_auto] sm:items-start">
          <span className="pt-2 text-sm font-semibold text-slate-400">{i + 1}.</span>
          <div className="space-y-1.5">
            <Label label="Budget item">
              <Field multiline value={l.item} disabled={!editable} placeholder="e.g. TRANSPORTATION OF RAMS AND EWES" onCommit={async (v) => onLine(await updateLine(l.id, { item: v.trim() }))} />
            </Label>
            <select
              className={`${inputCls} py-1.5 text-xs disabled:bg-slate-50 ${l.category ? '' : 'border-amber-300 text-amber-800'}`}
              disabled={!editable}
              value={l.category ?? ''}
              title="Category"
              onChange={async (e) => onLine(await updateLine(l.id, { category: (e.target.value || null) as Category | null }))}
            >
              <option value="">Category — choose…</option>
              {CATEGORIES.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </div>
          <Label label="Budgeted (M)">
            <Field money value={l.budgeted_lsl} disabled={!editable} onCommit={money1(l, 'budgeted_lsl')} />
          </Label>
          <Label label="Available (M)">
            <Field money value={l.available_lsl} disabled={!editable} placeholder="= budgeted" onCommit={money1(l, 'available_lsl')} />
          </Label>
          <Label label="Note under the amount">
            <Field multiline value={l.budget_note} disabled={!editable} placeholder="e.g. M88,170.58 used, M16,829.42 left" onCommit={async (v) => onLine(await updateLine(l.id, { budget_note: v.trim() || null }))} />
          </Label>
          {editable ? (
            <button onClick={() => remove(l)} className="mt-6 self-start rounded p-2 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Remove item">
              <Trash2 size={16} />
            </button>
          ) : (
            <span />
          )}
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {editable ? (
          <Button variant="secondary" size="sm" onClick={add}>
            <Plus size={14} /> Add budget item
          </Button>
        ) : (
          <span />
        )}
        {lines.length > 0 && (
          <span className="text-sm text-slate-600">
            Total budgeted <b>{money(totalBudget)}</b>
            {b.allocation.milestone_amount_lsl !== null && (
              <> of milestone amount <b>{money(Number(b.allocation.milestone_amount_lsl))}</b></>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Quotations
// ---------------------------------------------------------------------------

function QuotationsEditor({ b, editable, onQuote, reload }: { b: Bundle; editable: boolean; onQuote: (q: Quotation | null) => void; reload: () => void }) {
  const [busy, setBusy] = useState(0);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function handleFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setBusy((n) => n + list.length);
    // Upload all, then read two at a time.
    const uploaded: Quotation[] = [];
    for (const f of list) {
      const q = await uploadQuotation(b.allocation.id, f);
      if (q) {
        uploaded.push(q);
        onQuote(q);
      } else setBusy((n) => n - 1);
    }
    const queue = [...uploaded];
    const worker = async () => {
      for (let q = queue.shift(); q; q = queue.shift()) {
        onQuote({ ...q, extraction_status: 'extracting' });
        const done = await extractQuotation(q.id);
        setBusy((n) => n - 1);
        if (done) onQuote(done);
        else reload();
      }
    };
    await Promise.all([worker(), worker()]);
    toast.ok(uploaded.length === 1 ? 'Quotation read — please check it' : `${uploaded.length} quotations read — please check them`);
  }

  const sorted = [...b.quotations].sort((x, y) => x.created_at.localeCompare(y.created_at));
  const unassigned = sorted.filter((q) => !q.line_id);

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
          <span className="text-sm font-medium">{busy > 0 ? `Reading ${busy} quotation${busy > 1 ? 's' : ''}…` : 'Upload quotations'}</span>
          <span className="text-xs text-slate-500">PDF, JPG or PNG · drop files here, tap to choose, or take a photo</span>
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
      {sorted.length === 0 && !editable && <Empty>No quotations.</Empty>}
      {unassigned.length > 0 && b.lines.length > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-amber-700">
          <AlertTriangle size={14} /> {unassigned.length} quotation{unassigned.length > 1 ? 's are' : ' is'} not assigned to a budget item yet.
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {sorted.map((q) => (
          <QuoteCard key={q.id} q={q} lines={b.lines} editable={editable} onQuote={onQuote} reload={reload} />
        ))}
      </div>
    </div>
  );
}

function QuoteCard({ q, lines, editable, onQuote, reload }: { q: Quotation; lines: BudgetLine[]; editable: boolean; onQuote: (q: Quotation | null) => void; reload: () => void }) {
  const [rereading, setRereading] = useState(false);
  const reading = rereading || q.extraction_status === 'extracting' || q.extraction_status === 'pending';
  const items = q.line_items ?? [];
  const sortedLines = [...lines].sort((x, y) => x.position - y.position);

  const save = async (patch: Partial<Quotation>) => {
    const next = { ...q, ...patch };
    // amount follows the chosen line / share unless typed in directly
    if (!('amount_lsl' in patch) && ('selected_item_index' in patch || 'share_pct' in patch || 'line_items' in patch || 'quoted_total_lsl' in patch)) {
      patch.amount_lsl = quoteAmount(next);
    }
    onQuote(await updateQuotation(q.id, patch));
  };

  async function open() {
    const url = await quotationUrl(q);
    if (url) window.open(url, '_blank', 'noopener');
  }
  async function reread() {
    setRereading(true);
    const r = await extractQuotation(q.id);
    setRereading(false);
    if (r) onQuote(r);
    else reload();
  }
  async function remove() {
    if (!confirm(`Delete the quotation from ${quoteLabel(q)}?`)) return;
    if ((await deleteQuotation(q)) !== null) reload();
  }

  return (
    <div className={`rounded-lg border p-3 ${q.extraction_status === 'failed' ? 'border-red-200 bg-red-50/40' : 'border-slate-200'}`}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <button onClick={open} className="flex min-w-0 items-center gap-1.5 text-left text-xs text-slate-500 hover:text-brand" title="Open the uploaded file">
          {q.mime_type === 'application/pdf' ? <FileText size={14} className="shrink-0" /> : <ImageIcon size={14} className="shrink-0" />}
          <span className="truncate">{q.original_filename ?? 'file'}</span>
          <ExternalLink size={12} className="shrink-0" />
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {reading ? (
            <span className="inline-flex items-center gap-1 text-xs text-brand"><Loader2 size={13} className="animate-spin" /> Reading…</span>
          ) : q.extraction_status === 'done' ? (
            <span className="inline-flex items-center gap-1 text-xs text-brand-dark"><CheckCircle2 size={13} /> Read</span>
          ) : q.extraction_status === 'failed' ? (
            <span className="text-xs font-medium text-red-700">Not read</span>
          ) : null}
          {editable && !reading && (
            <>
              <button onClick={reread} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Read again">
                <RefreshCw size={14} />
              </button>
              <button onClick={remove} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Delete quotation">
                <Trash2 size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {q.extraction_status === 'failed' && q.extraction_notes && <p className="mb-2 text-xs text-red-700">{q.extraction_notes} You can type the details below.</p>}

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <Label label="Supplier">
            <Field value={q.supplier} disabled={!editable || reading} onCommit={(v) => save({ supplier: v.trim() || null })} />
          </Label>
        </div>
        <Label label="Quote date">
          <input
            type="date"
            className={`${inputCls} disabled:bg-slate-50`}
            disabled={!editable || reading}
            value={q.quote_date ?? ''}
            onChange={(e) => save({ quote_date: e.target.value || null })}
          />
        </Label>
        <Label label="Quote no.">
          <Field value={q.quote_number} disabled={!editable || reading} onCommit={(v) => save({ quote_number: v.trim() || null })} />
        </Label>
      </div>

      {items.length > 0 && (
        <div className="mt-2 overflow-hidden rounded-md border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                {items.length > 1 && <th className="w-8 px-2 py-1 text-left" title="Which line applies">Use</th>}
                <th className="px-2 py-1 text-left">Description</th>
                <th className="px-2 py-1 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {items.length > 1 && (
                <tr className="border-t">
                  <td className="px-2 py-1">
                    <input type="radio" disabled={!editable || reading} checked={q.selected_item_index === null} onChange={() => save({ selected_item_index: null })} />
                  </td>
                  <td className="px-2 py-1 italic text-slate-500">Whole quote</td>
                  <td className="px-2 py-1 text-right">{money(Number(q.quoted_total_lsl ?? items.reduce((s, x) => s + (Number(x.total) || 0), 0)))}</td>
                </tr>
              )}
              {items.map((it, i) => (
                <tr key={i} className={`border-t ${q.selected_item_index === i ? 'bg-brand-light' : ''}`}>
                  {items.length > 1 && (
                    <td className="px-2 py-1">
                      <input type="radio" disabled={!editable || reading} checked={q.selected_item_index === i} onChange={() => save({ selected_item_index: i })} />
                    </td>
                  )}
                  <td className="px-2 py-1">{it.description}</td>
                  <td className="whitespace-nowrap px-2 py-1 text-right">{it.total === null ? '—' : money(Number(it.total))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-2 grid grid-cols-[1fr_6rem_9rem] gap-2">
        <Label label="Budget item">
          <select
            className={`${inputCls} disabled:bg-slate-50`}
            disabled={!editable || reading}
            value={q.line_id ?? ''}
            onChange={(e) => save({ line_id: e.target.value || null })}
          >
            <option value="">— not assigned —</option>
            {sortedLines.map((l, i) => (
              <option key={l.id} value={l.id}>
                {i + 1}. {l.item.split('\n')[0] || '(unnamed)'}
              </option>
            ))}
          </select>
        </Label>
        <Label label="Share %">
          <Field
            value={Number(q.share_pct)}
            disabled={!editable || reading}
            onCommit={(v) => {
              const n = Number(v.replace('%', ''));
              if (!(n > 0 && n <= 100)) return toast.err('Share must be between 1 and 100');
              return save({ share_pct: n });
            }}
          />
        </Label>
        <Label label="Amount (M)">
          <Field
            money
            value={q.amount_lsl}
            disabled={!editable || reading}
            onCommit={(v) => {
              const n = moneyPatch(v);
              if (n !== undefined) return save({ amount_lsl: n });
            }}
          />
        </Label>
      </div>
      {q.suggested_item && !q.line_id && <p className="mt-1 text-xs text-slate-500">Looks like: {q.suggested_item}</p>}
      {q.extraction_status === 'done' && q.extraction_notes && <p className="mt-1 text-xs text-slate-500">{q.extraction_notes}</p>}
      {q.warnings?.length > 0 && (
        <ul className="mt-2 space-y-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          {q.warnings.map((w, i) => (
            <li key={i} className="flex gap-1.5">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Allocation
// ---------------------------------------------------------------------------

function AllocationEditor({ b, editable, onLine }: { b: Bundle; editable: boolean; onLine: (l: BudgetLine | null) => void }) {
  const { me } = useData();
  const userName = me?.full_name ?? null;
  const lines = [...b.lines].sort((x, y) => x.position - y.position);
  const [filling, setFilling] = useState(false);

  async function autofill() {
    setFilling(true);
    let changed = 0;
    for (const l of lines) {
      const qs = quotesForLine(l, b.quotations).filter((q) => q.amount_lsl !== null);
      let cur = l;
      if (!l.proposed_quotation_id && qs.length) {
        const r = await updateLine(l.id, { proposed_quotation_id: qs[0].id, ...(l.quantity === null && quoteQuantity(qs[0]) ? { quantity: quoteQuantity(qs[0]) } : {}) });
        if (r) {
          cur = r;
          onLine(r);
          changed++;
        }
      }
      if (!cur.comments?.trim() && cur.proposed_quotation_id) {
        const r = await updateLine(l.id, { comments: draftComment(cur, b.quotations) });
        if (r) {
          onLine(r);
          changed++;
        }
      }
    }
    setFilling(false);
    toast.ok(changed ? 'Draft filled in — please check it' : 'Nothing to fill in');
  }

  if (!lines.length) return <Empty>Add budget items first.</Empty>;

  return (
    <div className="space-y-3">
      {editable && (
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={autofill} disabled={filling}>
            {filling ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
            Fill in draft (cheapest quote + comments)
          </Button>
        </div>
      )}
      {lines.map((l, i) => {
        const qs = quotesForLine(l, b.quotations);
        const p = proposedQuote(l, b.quotations);
        const v = lineVariance(l, b.quotations);
        const base = lineBase(l);
        return (
          <div key={l.id} className="rounded-lg border border-slate-200 p-3">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <div className="font-semibold">
                {i + 1}. {l.item || <span className="text-slate-400">(unnamed item)</span>}
              </div>
              <div className="text-sm text-slate-600">
                {base !== null ? <>Available <b>{money(base)}</b></> : <span className="text-amber-700">No budgeted amount</span>}
                {v !== null && (
                  <span className={`ml-3 ${v < 0 ? 'font-semibold text-red-700' : ''}`}>
                    Variance <b>{v === 0 ? 'NIL' : money(v)}</b>
                  </span>
                )}
              </div>
            </div>
            {qs.length === 0 ? (
              <p className="text-sm text-slate-500">No quotations assigned to this item.</p>
            ) : (
              <div className="space-y-1">
                {qs.map((q) => (
                  <label key={q.id} className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm ${p?.id === q.id ? 'bg-brand-light' : 'hover:bg-slate-50'}`}>
                    <input
                      type="radio"
                      name={`prop-${l.id}`}
                      disabled={!editable}
                      checked={p?.id === q.id}
                      onChange={async () =>
                        onLine(await updateLine(l.id, { proposed_quotation_id: q.id, ...(l.quantity === null && quoteQuantity(q) ? { quantity: quoteQuantity(q) } : {}) }))
                      }
                    />
                    <span className="flex-1">{quoteLabel(q)}</span>
                    {Number(q.share_pct) < 100 && <span className="text-xs text-slate-500">{Number(q.share_pct)}% share</span>}
                    <span className="font-medium tabular-nums">{q.amount_lsl === null ? '—' : money(Number(q.amount_lsl))}</span>
                  </label>
                ))}
              </div>
            )}
            <div className="mt-2 grid grid-cols-[7rem_9rem_1fr] items-end gap-2">
              <Label label="Quantity">
                <Field
                  value={l.quantity}
                  disabled={!editable}
                  placeholder="—"
                  onCommit={async (v) => {
                    const n = v.trim() ? Number(v.replace(/,/g, '')) : null;
                    if (n !== null && !(n > 0)) return toast.err('Quantity must be a positive number');
                    onLine(await updateLine(l.id, { quantity: n }));
                  }}
                />
              </Label>
              <Label label="Unit">
                <Field value={l.unit} disabled={!editable} placeholder="e.g. bags, chicks" onCommit={async (v) => onLine(await updateLine(l.id, { unit: v.trim() || null }))} />
              </Label>
              <span className="pb-2 text-xs text-slate-500">
                {l.quantity && p?.amount_lsl != null ? <>Unit price <b>{money(Number(p.amount_lsl) / Number(l.quantity))}</b>{l.unit ? ` per ${l.unit.replace(/s$/, '')}` : ''}</> : 'Quantity is filled in from the quote when it shows one.'}
              </span>
            </div>
            <div className="mt-2">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600">Comments</span>
                <div className="flex items-center gap-3">
                  {editable && p && (
                    <button className="text-xs text-brand hover:underline" onClick={async () => onLine(await updateLine(l.id, { comments: draftComment(l, b.quotations) }))}>
                      Suggest comment
                    </button>
                  )}
                  <label
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${l.approved ? 'border-green-600 bg-green-50 text-green-800' : 'border-slate-300 text-slate-600'} ${editable ? 'cursor-pointer' : 'opacity-80'}`}
                    title={l.approved && l.approved_by_name ? `Approved by ${l.approved_by_name}${l.approved_at ? ` · ${fmtDateTime(l.approved_at)}` : ''}` : 'Tick when this item has been checked and approved'}
                  >
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-green-700"
                      checked={!!l.approved}
                      disabled={!editable}
                      onChange={async (e) => {
                        const on = e.target.checked;
                        onLine(await updateLine(l.id, { approved: on, approved_by_name: on ? userName : null, approved_at: on ? new Date().toISOString() : null }));
                      }}
                    />
                    {l.approved ? 'Approved' : 'Approve'}
                  </label>
                </div>
              </div>
              {l.approved && l.approved_by_name && (
                <div className="mb-1 text-[11px] text-green-800">
                  Approved by {l.approved_by_name}
                  {l.approved_at ? ` · ${fmtDateTime(l.approved_at)}` : ''}
                </div>
              )}
              <Field multiline value={l.comments} disabled={!editable} placeholder="Why this supplier; what happens to any balance" onCommit={async (val) => onLine(await updateLine(l.id, { comments: val.trim() || null }))} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. Preview / save / download / versions
// ---------------------------------------------------------------------------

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
  const a = b.allocation;
  const model = useMemo(() => buildDocModel(b), [b]);
  const issues = readinessIssues(b);
  const [working, setWorking] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | 'submit' | 'decision' | 'reopen'>(null);
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [decision, setDecision] = useState<'approved' | 'returned'>('approved');
  const [text, setText] = useState('');
  const [openDiff, setOpenDiff] = useState<number | null>(null);

  const versions = [...b.versions].sort((x, y) => y.version - x.version);
  const lastSaved = versions.find((v) => v.version < a.version) ?? null; // previous version, for "what changed"
  const changes = useMemo(() => {
    if (a.status !== 'draft') {
      const cur = versions.find((v) => v.version === a.version);
      const prev = versions.find((v) => v.version === a.version - 1);
      return cur && prev ? diffBundles(versionBundle(prev), versionBundle(cur)) : null;
    }
    return lastSaved ? diffBundles(versionBundle(lastSaved), b) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b]);

  function open(d: typeof dialog) {
    setDate(today);
    setDecision('approved');
    setText(d === 'reopen' && a.status === 'returned' ? `SADP returned it: ${a.sadp_comments ?? ''}` : '');
    setDialog(d);
  }

  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setWorking(key);
    const r = await fn();
    setWorking(null);
    if (r !== null && r !== false) {
      toast.ok(ok);
      setDialog(null);
      reload();
    }
  }
  const doSave = () => run('save', () => saveAllocation(a.id), `Saved as version ${a.version}`);
  const doSubmit = () => run('submit', () => submitAllocation(a.id, date), 'Recorded as submitted to SADP');
  const doDecision = () => {
    if (decision === 'returned' && !text.trim()) return toast.err('Enter SADP’s comments');
    return run('decision', () => recordDecision(a.id, decision, date, text.trim()), decision === 'approved' ? 'Recorded: approved by SADP' : 'Recorded: returned by SADP');
  };
  const doReopen = () => {
    if (!text.trim()) return toast.err('Give a reason for the new version');
    return run('reopen', () => reopenAllocation(a.id, text.trim()), `Version ${a.version + 1} started`);
  };
  async function doDelete() {
    if (!confirm(`Delete this budget allocation, its quotations and all saved versions? This cannot be undone.`)) return;
    for (const q of b.quotations) if (q.storage_path) await supabase.storage.from('mgp-quotations').remove([q.storage_path]);
    if ((await deleteAllocation(a.id)) !== null) onBack();
  }
  async function dl(kind: 'docx' | 'pdf', m: DocModel) {
    setWorking(kind);
    try {
      await (kind === 'docx' ? downloadDocx(m) : downloadPdf(m));
    } catch (e) {
      toast.err(`Download failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setWorking(null);
  }

  const draftName = (m: DocModel): DocModel => (a.status === 'draft' ? { ...m, fileName: `${m.fileName}_DRAFT` } : m);
  const spin = (k: string, icon: ReactNode) => (working === k ? <Loader2 size={15} className="animate-spin" /> : icon);

  return (
    <div className="space-y-4">
      <DocPreview m={model} />

      {a.status === 'draft' && issues.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <div className="mb-1 font-medium">Before saving:</div>
          <ul className="list-disc space-y-0.5 pl-5">
            {issues.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </div>
      )}

      {changes && (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
          <div className="mb-1 font-medium">
            What changed since version {a.status === 'draft' ? lastSaved?.version : a.version - 1}
            {changes.length === 0 && <span className="font-normal text-slate-500"> — nothing yet</span>}
          </div>
          <ChangeList changes={changes} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {editable && (
          <Button onClick={doSave} disabled={issues.length > 0 || working !== null}>
            {spin('save', <Lock size={15} />)} Save version {a.version}
          </Button>
        )}
        {canEdit && a.status === 'saved' && (
          <Button onClick={() => open('submit')} disabled={working !== null}>
            <Send size={15} /> Mark as submitted to SADP
          </Button>
        )}
        {canEdit && a.status === 'submitted' && (
          <Button onClick={() => open('decision')} disabled={working !== null}>
            <BadgeCheck size={15} /> Record SADP decision
          </Button>
        )}
        {canEdit && a.status === 'returned' && (
          <Button onClick={() => open('reopen')} disabled={working !== null}>
            <Unlock size={15} /> Start version {a.version + 1}
          </Button>
        )}
        {canEdit && (a.status === 'saved' || a.status === 'submitted' || a.status === 'approved') && (
          <Button variant="secondary" onClick={() => open('reopen')} disabled={working !== null}>
            <Unlock size={15} /> Reopen as version {a.version + 1}
          </Button>
        )}
        <Button variant="secondary" onClick={() => dl('docx', draftName(model))} disabled={working !== null}>
          {spin('docx', <Download size={15} />)} Word (.docx)
        </Button>
        <Button variant="secondary" onClick={() => dl('pdf', draftName(model))} disabled={working !== null}>
          {spin('pdf', <Download size={15} />)} PDF
        </Button>
        {a.status === 'draft' && <span className="text-xs text-slate-500">Drafts download with “DRAFT” in the file name.</span>}
        {isAdmin && (
          <Button variant="ghost" className="ml-auto text-red-600" onClick={doDelete} disabled={working !== null}>
            <Trash2 size={15} /> Delete
          </Button>
        )}
      </div>

      {versions.length > 0 && (
        <div>
          <div className="mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-700">
            <History size={15} /> Version history
          </div>
          <ul className="divide-y rounded-md border text-sm">
            {versions.map((v) => {
              const vb = versionBundle(v);
              const vm = buildDocModel(vb);
              const st = STATUS_META[v.status ?? 'saved'];
              const prev = versions.find((x) => x.version === v.version - 1);
              const superseded = v.version < a.version;
              return (
                <li key={v.id} className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">Version {v.version}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.chip}`}>{st.label}</span>
                    {superseded && <span className="text-[11px] text-slate-400">superseded by v{a.version}</span>}
                    <span className="ml-auto flex gap-1">
                      {prev && (
                        <Button size="sm" variant="ghost" onClick={() => setOpenDiff(openDiff === v.version ? null : v.version)}>
                          Changes
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => dl('docx', vm)} disabled={working !== null}>
                        <Download size={13} /> .docx
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => dl('pdf', vm)} disabled={working !== null}>
                        <Download size={13} /> PDF
                      </Button>
                    </span>
                  </div>
                  <div className="mt-0.5 space-y-0.5 text-xs text-slate-500">
                    <div>
                      Saved by {userName(v.saved_by)} · {fmtDate(v.saved_at)}
                      {v.submitted_on && <> · submitted {fmtDate(v.submitted_on)}</>}
                      {v.decision_on && <> · {v.status === 'approved' ? 'approved' : 'returned'} {fmtDate(v.decision_on)}</>}
                    </div>
                    {v.reopen_reason && <div>Started because: “{v.reopen_reason}”</div>}
                    {v.sadp_comments && <div className={v.status === 'returned' ? 'text-red-700' : ''}>SADP: “{v.sadp_comments}”</div>}
                  </div>
                  {openDiff === v.version && prev && (
                    <div className="mt-2 rounded bg-slate-50 px-2 py-1.5">
                      <ChangeList changes={diffBundles(versionBundle(prev), vb)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <Modal
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog === 'submit' ? 'Submitted to SADP' : dialog === 'decision' ? 'SADP decision' : `Start version ${a.version + 1}`}
      >
        <div className="space-y-3">
          {dialog === 'decision' && (
            <div className="flex gap-2">
              {(['approved', 'returned'] as const).map((d) => (
                <button
                  key={d}
                  onClick={() => setDecision(d)}
                  className={`flex-1 rounded-md border px-3 py-2 text-sm font-medium ${decision === d ? (d === 'approved' ? 'border-emerald-400 bg-emerald-50 text-emerald-900' : 'border-red-300 bg-red-50 text-red-800') : 'border-slate-200 text-slate-600'}`}
                >
                  {d === 'approved' ? 'Approved' : 'Returned with comments'}
                </button>
              ))}
            </div>
          )}
          {dialog !== 'reopen' && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">{dialog === 'submit' ? 'Date submitted' : 'Date of SADP’s decision'}</span>
              <input type="date" className={inputCls} value={date} max={today} min={dialog === 'decision' ? a.submitted_on ?? undefined : undefined} onChange={(e) => setDate(e.target.value)} />
            </label>
          )}
          {(dialog === 'reopen' || dialog === 'decision') && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">
                {dialog === 'reopen' ? 'Reason for the new version (required)' : decision === 'returned' ? 'SADP’s comments (required)' : 'SADP’s comments (optional)'}
              </span>
              <textarea
                rows={3}
                className={inputCls}
                value={text}
                placeholder={dialog === 'reopen' ? 'e.g. SADP query: use a cheaper pellet supplier' : 'What SADP said'}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          )}
          {dialog === 'reopen' && (
            <p className="text-xs text-slate-500">
              Version {a.version} stays in the history{a.status === 'approved' ? ' — note it is the SADP-approved version until the new one is approved' : ''}. Your changes go into version {a.version + 1}.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button onClick={dialog === 'submit' ? doSubmit : dialog === 'decision' ? doDecision : doReopen} disabled={working !== null}>
              {working && <Loader2 size={15} className="animate-spin" />}
              {dialog === 'submit' ? 'Record submission' : dialog === 'decision' ? 'Record decision' : `Start version ${a.version + 1}`}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function ChangeList({ changes }: { changes: Change[] }) {
  if (!changes.length) return <p className="text-xs text-slate-500">No differences.</p>;
  const sign = { added: '+', removed: '−', changed: '~' } as const;
  const color = { added: 'text-emerald-700', removed: 'text-red-700', changed: 'text-slate-700' } as const;
  return (
    <ul className="space-y-0.5 text-xs">
      {changes.map((c, i) => (
        <li key={i} className={`flex gap-1.5 ${color[c.kind]}`}>
          <span className="w-3 shrink-0 font-bold">{sign[c.kind]}</span>
          <span>{c.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** On-screen replica of the form's table (scrolls sideways on phones). */
function DocPreview({ m }: { m: DocModel }) {
  const red = 'text-[#EE0000]';
  return (
    <div className="overflow-x-auto rounded-lg border bg-white">
      <div className="min-w-[880px] p-4 font-serif text-[12px] font-bold leading-snug text-black">
        <div className="text-center text-[14px]">MINISTRY OF AGRICULTURE &amp; FOOD SECURITY</div>
        <div className="text-center text-[14px]">SMALLHOLDER AGRICULTURE DEVELOPMENT PROJECT (SADP) II</div>
        <div className="text-center">
          ROUND <span className={`${red} underline`}>{m.round}</span> MGP GRANT
        </div>
        <div className="mt-2 text-center">
          Milestone <span className={red}>{m.milestone_no}</span> Budget Allocation
        </div>
        <div className="text-center text-[10px] italic">{m.version_line}</div>
        <div className="mt-2 grid grid-cols-[11rem_1rem_1fr_auto] gap-y-1 px-4">
          <span>DISTRICT</span>
          <span>:</span>
          <span className="col-span-2">{m.district}</span>
          <span>NAME OF BENEFICIARY</span>
          <span>:</span>
          <span>{m.beneficiary}</span>
          <span>PROJECT # :{m.project_number}</span>
        </div>
        <table className="mt-2 w-full table-fixed border-collapse border border-black">
          <colgroup>
            {[1658, 1670, 1743, 2087, 2037, 1819, 4536].map((w, i) => (
              <col key={i} style={{ width: `${(w / 15550) * 100}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr className="bg-[#D9D9D9]">
              <td colSpan={7} className="border border-black px-2 py-1 text-center">
                Milestone Amount : <span className={red}>{m.milestone_amount || '—'}</span>
                <span className="ml-10">Milestone :</span>
                <span className={red}>{m.milestone_no}</span>
              </td>
            </tr>
            <tr className="bg-[#D9D9D9] text-left align-top">
              {['Budget Item', 'Budgeted Amount (Procurement Plan)', 'Actual Amount (Quotations)', 'Quoted Suppliers', 'Proposed Supplier', 'Variance (+/- if any)', 'Comments (if any)'].map((h) => (
                <th key={h} className="border border-black px-1.5 py-1 font-bold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.lines.length === 0 && (
              <tr className="bg-[#EEECE1]">
                <td colSpan={7} className="border border-black px-2 py-4 text-center font-normal text-slate-500">
                  Budget items appear here.
                </td>
              </tr>
            )}
            {m.lines.map((l, i) => (
              <tr key={i} className={`${l.approved ? 'bg-[#E2EFDA]' : 'bg-[#EEECE1]'} align-top`} title={l.approved ? 'Approved — printed with a light green fill' : undefined}>
                {[l.item, l.budgeted, l.quoted_amounts, l.quoted_suppliers, l.proposed, l.variance, l.comments].map((c, j) => (
                  <td key={j} className="whitespace-pre-line border border-black px-1.5 py-1">
                    {c}
                    {j === 6 && l.approved && (
                      <div className="mt-1 inline-flex items-center gap-1 rounded bg-green-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-green-800" title="Shown here only — not printed on the form">
                        <CheckCircle2 size={11} /> Approved
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-4 grid grid-cols-2 gap-x-10 gap-y-1 px-4 text-[11px]">
          <span>On Behalf of the Beneficiary: <i>{m.beneficiary_rep || '—'}</i></span>
          <span>On Behalf of the Service Provider: <i>{m.sp_rep || '—'}</i></span>
          <span>Checked by (SADP PFO): <i>{m.pfo || '—'}</i></span>
        </div>
      </div>
    </div>
  );
}

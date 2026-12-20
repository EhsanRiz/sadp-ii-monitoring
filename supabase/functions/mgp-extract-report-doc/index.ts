// deno-lint-ignore-file no-explicit-any
// ============================================================================
// mgp-extract-report-doc
// ----------------------------------------------------------------------------
// Reads one uploaded file for the tracker's Milestone Report module: bank
// statements, proofs of payment ("Notification of Payment") and their
// authorisation audit trails ("View Payment" / "Payment Preview"). One file may
// hold several of these (e.g. a scanned report pack).
//
// Fills mgp_report_docs.extracted with
//   { statements: [{statement_no, account_no, period_from, period_to,
//                   opening_balance, closing_balance,
//                   transactions: [{date, description, reference, amount,
//                                   direction, balance, kind, item_index}]}],
//     payments:   [{date, amount, payee, payee_bank, payee_account, reference,
//                   payment_name, trace_id, own_account, authorised_by,
//                   item_index}] }
// The app turns statement transactions into cashbook entries and matches the
// payments to them.
//
// Runs as the calling user (their JWT) — RLS decides access — except calls from
// mgp-inbound, which carry the shared INBOUND_EMAIL_SECRET. Body: { doc_id }
// ============================================================================
import { createClient } from '@supabase/supabase-js';
import Anthropic from '@anthropic-ai/sdk';

const BUCKET = 'mgp-reports';
const MODEL = 'claude-opus-5-5';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Structured outputs allow at most 16 nullable (union-typed) fields per schema.
// Only numbers where 0 would be wrong stay nullable; text and dates use "" for
// "not shown" (turned back into null below).
const n = (type: string, description?: string) => ({ type: [type, 'null'], ...(description ? { description } : {}) });
const str = (description?: string) => ({ type: 'string', description: (description ? description + '. ' : '') + 'Empty string if not shown' });

const KINDS = ['contribution', 'sadp', 'payment', 'bank_charge', 'interest', 'other_in', 'other_out'];

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['doc_type', 'statements', 'payments', 'warnings', 'summary'],
  properties: {
    doc_type: { type: 'string', enum: ['bank_statement', 'proof_of_payment', 'audit_trail', 'mixed', 'other'] },
    statements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['bank_name', 'statement_no', 'account_no', 'period_from', 'period_to', 'opening_balance', 'closing_balance', 'transactions'],
        properties: {
          bank_name: str('e.g. FNB LESOTHO, STANDARD LESOTHO BANK'),
          statement_no: str(),
          account_no: str(),
          period_from: str('YYYY-MM-DD'),
          period_to: str('YYYY-MM-DD'),
          opening_balance: n('number', 'Negative if overdrawn (Dr)'),
          closing_balance: n('number', 'Negative if overdrawn (Dr)'),
          transactions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['date', 'description', 'reference', 'amount', 'direction', 'balance', 'kind', 'item_index'],
              properties: {
                date: str('YYYY-MM-DD (use the statement period to get the year)'),
                description: { type: 'string' },
                reference: str('Text in the reference column'),
                amount: { type: 'number', description: 'Always positive' },
                direction: { type: 'string', enum: ['credit', 'debit'] },
                balance: n('number'),
                kind: { type: 'string', enum: KINDS },
                item_index: n('integer', '0-based budget item this payment is for; null if not a payment or unclear'),
              },
            },
          },
        },
      },
    },
    payments: {
      type: 'array',
      description: 'One entry per distinct payment found in proofs of payment / audit trails (merge the notification and its audit trail pages)',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['date', 'amount', 'payee', 'payee_bank', 'payee_account', 'reference', 'payment_name', 'trace_id', 'own_account', 'authorised_by', 'item_index'],
        properties: {
          date: str('Date actioned / execution date, YYYY-MM-DD'),
          amount: n('number'),
          payee: str('Recipient name as printed'),
          payee_bank: str(),
          payee_account: str(),
          reference: str('Reference shown to the payee'),
          payment_name: str('The payment name / "From:" own reference (e.g. "Bore Hole", "labour 50%")'),
          trace_id: str(),
          own_account: str(),
          authorised_by: { type: 'array', items: { type: 'string' }, description: 'People in the authorisation audit trail' },
          item_index: n('integer', '0-based budget item this payment is for, or null'),
        },
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string', description: 'One short line: what the file contains' },
  },
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'Not signed in' }, 401);
  if (!Deno.env.get('ANTHROPIC_API_KEY')) return json({ error: 'ANTHROPIC_API_KEY secret not set' }, 500);

  let docId: string;
  try {
    docId = (await req.json()).doc_id;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (!docId) return json({ error: 'doc_id is required' }, 400);

  // mgp-inbound (emailed documents) calls with the shared inbox secret and has
  // no user token: it gets a service client. Everyone else acts as themselves
  // (RLS decides what they may read and change).
  const inboundSecret = Deno.env.get('INBOUND_EMAIL_SECRET') ?? '';
  const internal = inboundSecret !== '' && req.headers.get('x-inbound-secret') === inboundSecret;
  const db = internal
    ? createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
    : createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: auth } },
        auth: { persistSession: false },
      });

  const { data: d, error: dErr } = await db.from('mgp_report_docs').select('*').eq('id', docId).maybeSingle();
  if (dErr) return json({ error: dErr.message }, 400);
  if (!d) return json({ error: 'Document not found' }, 404);
  if (!d.storage_path) return json({ error: 'Document has no file' }, 400);

  const [{ data: rep }, { data: lines }] = await Promise.all([
    db.from('mgp_reports').select('*').eq('id', d.report_id).single(),
    db.from('mgp_report_lines').select('id, item, section, planned_lsl, position').eq('report_id', d.report_id).order('position'),
  ]);
  if (!rep) return json({ error: 'Report not found' }, 404);
  if (rep.status === 'saved') return json({ error: 'This report is saved. Reopen it first.' }, 409);

  const { error: markErr } = await db.from('mgp_report_docs').update({ extraction_status: 'extracting', extraction_notes: null }).eq('id', d.id);
  if (markErr) return json({ error: markErr.message }, 403);

  const fail = async (msg: string, status = 500) => {
    await db.from('mgp_report_docs').update({ extraction_status: 'failed', extraction_notes: msg }).eq('id', d.id);
    return json({ error: msg }, status);
  };

  const dl = await db.storage.from(BUCKET).download(d.storage_path);
  if (dl.error || !dl.data) return fail('Could not download the file: ' + (dl.error?.message ?? 'unknown'));
  const bytes = new Uint8Array(await dl.data.arrayBuffer());
  const mime = (d.mime_type || dl.data.type || '').toLowerCase();
  const b64 = toBase64(bytes);
  let fileBlock: any;
  if (mime === 'application/pdf') fileBlock = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } };
  else if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime)) fileBlock = { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } };
  else return fail(`Unsupported file type ${mime || '(unknown)'} — upload a PDF, JPG, PNG or WEBP.`, 400);

  const items = (lines ?? []).map((l: any, i: number) => `${i}. ${l.item || '(unnamed)'}${l.planned_lsl != null ? ` — planned M${l.planned_lsl}` : ''}`);

  const prompt = `This file was uploaded for the ${String(rep.milestone).toUpperCase()} report of a Smallholder Agriculture Development Project (SADP II, Lesotho) matching-grant beneficiary.

Beneficiary: ${rep.beneficiary_name}
District: ${rep.district ?? 'unknown'}

The beneficiary's grant bank account receives: the beneficiary's own matching contribution, and grant money from SADP (often shown as "Ministry", "MOAFS", "SADP", "Milestone", "MGP" or a government deposit). It pays suppliers for the approved budget items.

Approved budget items (0-based):
${items.length ? items.join('\n') : '(none entered yet)'}

The file may contain one or more of:
- Bank statements: read every statement (statement number, account, period, opening/closing balance) and EVERY transaction row exactly as printed. Amounts are positive; direction is credit (money in, "Cr") or debit (money out). Put the text in the reference column (e.g. "Bore Hole", "Labour 50%") in reference.
- Proofs of payment ("Notification of Payment") and their authorisation audit trails ("View Payment", "Payment Preview"): return one entry per payment, combining the notification with its audit trail pages (same amount / trace / date).

For each statement transaction set kind:
- contribution: deposits made by the beneficiary (own contribution, cash deposits, account-opening deposit)
- sadp: grant money from SADP / the Ministry / PMU
- payment: payment to a supplier, contractor or worker
- bank_charge: account fees, service fees, OB fees, card fees, and refunds of fees (a credit)
- interest: interest received
- other_in / other_out: anything else
For payments, set item_index to the budget item it is for when the reference or payee makes it clear.

Return plain numbers (no currency symbols or separators). Dates as YYYY-MM-DD; when a statement row shows only day and month, take the year from the statement period. Do not invent values: leave text empty ("") and numbers null when not shown. Add short warnings for anything a reviewer must check (unreadable figures, balances that don't add up, a payment without a matching statement line in this file is fine — don't warn about that).`;

  const client = new Anthropic();
  const request: any = {
    model: MODEL,
    max_tokens: 32000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: prompt }] }],
  };

  let msg: any;
  try {
    const stream = client.beta.messages.stream({ ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    msg = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) {
      try {
        msg = await client.messages.stream(request).finalMessage();
      } catch (e2) {
        return fail('Reading the file failed: ' + (e2 instanceof Error ? e2.message : String(e2)), 502);
      }
    } else if (e instanceof Anthropic.RateLimitError) {
      return fail('The reader is busy right now — try again in a minute.', 429);
    } else {
      return fail('Reading the file failed: ' + (e instanceof Error ? e.message : String(e)), 502);
    }
  }

  if (msg.stop_reason === 'refusal') return fail('The reader could not process this file. Enter the details by hand.', 422);
  const text = (msg.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  let out: any;
  try {
    out = JSON.parse(text);
  } catch {
    return fail(msg.stop_reason === 'max_tokens' ? 'The file was too long to read in one go — split it into smaller files.' : 'The reader returned an unreadable answer.', 502);
  }

  const lineIds = (lines ?? []).map((l: any) => l.id);
  const okDate = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const statements = (Array.isArray(out.statements) ? out.statements : []).map((s: any) => ({
    bank_name: s.bank_name || null,
    statement_no: s.statement_no || null,
    account_no: s.account_no || null,
    period_from: okDate(s.period_from),
    period_to: okDate(s.period_to),
    opening_balance: num(s.opening_balance),
    closing_balance: num(s.closing_balance),
    transactions: (Array.isArray(s.transactions) ? s.transactions : [])
      .filter((t: any) => num(t.amount) !== null)
      .map((t: any) => ({
        date: okDate(t.date),
        description: String(t.description ?? ''),
        reference: t.reference || null,
        amount: Math.abs(t.amount),
        direction: t.direction === 'credit' ? 'credit' : 'debit',
        balance: num(t.balance),
        kind: KINDS.includes(t.kind) ? t.kind : null,
        line_id: Number.isInteger(t.item_index) ? lineIds[t.item_index] ?? null : null,
      })),
  }));
  const payments = (Array.isArray(out.payments) ? out.payments : []).map((p: any) => ({
    date: okDate(p.date),
    amount: num(p.amount),
    payee: p.payee || null,
    payee_bank: p.payee_bank || null,
    payee_account: p.payee_account || null,
    reference: p.reference || null,
    payment_name: p.payment_name || null,
    trace_id: p.trace_id || null,
    own_account: p.own_account || null,
    authorised_by: Array.isArray(p.authorised_by) ? p.authorised_by.filter((x: unknown) => typeof x === 'string') : [],
    line_id: Number.isInteger(p.item_index) ? lineIds[p.item_index] ?? null : null,
  }));

  // Check each statement adds up (opening + credits − debits = closing).
  const warnings: string[] = Array.isArray(out.warnings) ? out.warnings.filter((w: unknown) => typeof w === 'string') : [];
  for (const s of statements) {
    if (s.opening_balance === null || s.closing_balance === null) continue;
    const net = s.transactions.reduce((acc: number, t: any) => acc + (t.direction === 'credit' ? t.amount : -t.amount), 0);
    const diff = Math.round((s.opening_balance + net - s.closing_balance) * 100) / 100;
    if (Math.abs(diff) >= 0.01) warnings.push(`Statement ${s.statement_no ?? ''}: opening + transactions differs from the closing balance by M${diff.toFixed(2)} — check the rows.`);
  }

  const { data: saved, error: upErr } = await db
    .from('mgp_report_docs')
    .update({
      doc_type: out.doc_type ?? 'other',
      extracted: { statements, payments },
      warnings,
      extraction_status: 'done',
      extraction_notes: out.summary || null,
    })
    .eq('id', d.id)
    .select('*')
    .single();
  if (upErr) return json({ error: upErr.message }, 500);
  return json({ doc: saved });
});

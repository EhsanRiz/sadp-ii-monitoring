// deno-lint-ignore-file no-explicit-any
// ============================================================================
// mgp-inbound — documents emailed to the tracker
// ----------------------------------------------------------------------------
// Staff email an enterprise's quotations, procurement plan and bank documents
// (subject = enterprise name, optionally "M1"/"M2") to the tracker's address.
// Cloudflare Email Routing hands the message to workers/inbound-mail, which
// POSTs it here; the worker then sends the reply this function returns.
//
//   ?action=receive  (worker, x-inbound-secret)  store the email + attachments,
//                    match the enterprise, start reading each file
//   ?action=process  (internal, or a signed-in editor)  { file_id }
//                    sort one file and feed it into the draft budget allocation
//                    (quotation / procurement plan) or the milestone report
//                    (bank statement, proof of payment, audit trail)
//   ?action=assign   (signed-in editor)  { inbox_id, tracking_id, milestone }
//                    for an email whose enterprise could not be matched
//
// When an email's last file is done, quotations that aren't on a budget item
// yet are grouped into items (budgeted amounts left for staff to fill in) and
// the cheapest quote per item is proposed. Nothing is saved or submitted —
// staff check the drafts and save as usual.
// verify_jwt is off (the worker has no user token); every action checks the
// shared secret or the caller's tracker role itself.
// ============================================================================
import { createClient } from '@supabase/supabase-js';
import Anthropic from '@anthropic-ai/sdk';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SECRET = Deno.env.get('INBOUND_EMAIL_SECRET') ?? '';
const APP_URL = Deno.env.get('TRACKER_URL') ?? 'https://tracker.4dcs.co.za';
const STAFF_DOMAIN = '@4dclimatesolutions.com';
const MODEL = 'claude-opus-5-5';
const DEFAULT_PFO = 'Mopeli Mphoto';

const MIME_EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const EXT_MIME: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const db = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } });

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-inbound-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

class Skip extends Error {}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const action = new URL(req.url).searchParams.get('action') ?? 'receive';
  const internal = SECRET !== '' && req.headers.get('x-inbound-secret') === SECRET;

  try {
    if (action === 'receive') {
      if (!internal) return json({ error: 'Not allowed' }, 401);
      return json(await receive(await req.formData()));
    }
    if (!internal && !(await isEditor(req))) return json({ error: 'Not allowed' }, 401);
    const body = await req.json();
    if (action === 'process') {
      if (!body.file_id) return json({ error: 'file_id is required' }, 400);
      if (body.retry) await reopenFile(body.file_id);
      EdgeRuntime.waitUntil(processFile(body.file_id));
      return json({ ok: true }, 202);
    }
    if (action === 'assign') return json(await assign(body.inbox_id, body.tracking_id, body.milestone));
    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});

async function isEditor(req: Request): Promise<boolean> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return false;
  const { data: u } = await db.from('mgp_users').select('role, is_active').eq('auth_user_id', data.user.id).maybeSingle();
  return !!u && u.is_active && ['super_admin', 'admin', 'member'].includes(u.role);
}

// ---------------------------------------------------------------------------
// receive: store the email, match the enterprise, start reading
// ---------------------------------------------------------------------------

const MILESTONE_RE = /\b(?:m|milestone)\s*-?\s*([12])\b/i;

async function receive(form: FormData) {
  const from = String(form.get('from') ?? '').trim().toLowerCase();
  const fromName = String(form.get('from_name') ?? '').trim() || null;
  const subject = String(form.get('subject') ?? '').trim();
  const text = String(form.get('text') ?? '').slice(0, 4000) || null;
  if (!from.endsWith(STAFF_DOMAIN)) return { reply: null, ignored: 'sender not on the staff domain' };
  if (String(form.get('auth') ?? '') === 'fail') return { reply: null, ignored: 'sender authentication failed' };

  // Enterprise from the subject (falls back to the first line of the body).
  const probe = subject || (text ?? '').split('\n')[0];
  const { data: cands } = await db.rpc('mgp_match_enterprise', { p_subject: probe });
  const list = (cands ?? []) as any[];
  const top = list[0];
  const second = list[1];
  const margin = (top?.score ?? 0) - (second?.score ?? 0);
  const matched = top && ((top.score >= 0.5 && margin >= 0.25) || (top.score >= 0.9 && margin >= 0.1)) ? top : null;
  const msMatch = probe.match(MILESTONE_RE);
  const milestone = matched ? (msMatch ? `m${msMatch[1]}` : matched.lifecycle_stage === 'm1' ? 'm1' : 'm2') : null;

  const { data: inbox, error } = await db
    .from('mgp_inbox')
    .insert({
      from_email: from,
      from_name: fromName,
      subject,
      body_text: text,
      tracking_id: matched?.tracking_id ?? null,
      milestone,
      match_note: matched
        ? `Matched “${matched.name}” from the subject${msMatch ? '' : ` (milestone ${milestone!.toUpperCase()} = its current milestone)`}`
        : 'No clear enterprise in the subject',
      candidates: list.slice(0, 5).map((c) => ({ tracking_id: c.tracking_id, name: c.name, district: c.district, score: c.score })),
      status: matched ? 'processing' : 'unmatched',
    })
    .select('*')
    .single();
  if (error) throw error;

  // Store attachments as received.
  const files = form.getAll('files').filter((f): f is File => f instanceof File);
  const skipped: string[] = [];
  let pos = 0;
  const rows: any[] = [];
  for (const f of files) {
    const name = f.name || `attachment-${pos + 1}`;
    const ext = name.toLowerCase().split('.').pop() ?? '';
    const mime = MIME_EXT[f.type] ? f.type : EXT_MIME[ext] ?? f.type ?? '';
    const path = `${inbox.id}/${pos}-${name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)}`;
    const up = await db.storage.from('mgp-inbox').upload(path, f, { contentType: mime || 'application/octet-stream' });
    let kind = 'pending';
    let status = 'pending';
    let note: string | null = null;
    if (!MIME_EXT[mime]) {
      kind = 'unsupported';
      status = 'skipped';
      note = 'Not a PDF or photo — send quotes and bank documents as PDF, JPG or PNG.';
    } else if (mime.startsWith('image/') && f.size < 20_000) {
      kind = 'unsupported';
      status = 'skipped';
      note = 'Very small picture (probably a logo in the email signature) — ignored.';
    }
    if (up.error && status === 'pending') {
      status = 'failed';
      note = `Could not store the file: ${up.error.message}`;
    }
    if (status === 'skipped') skipped.push(name);
    rows.push({ inbox_id: inbox.id, position: pos++, filename: name, mime_type: mime, size_bytes: f.size, storage_path: up.error ? null : path, kind, status, note });
  }
  const { data: fileRows, error: fErr } = rows.length ? await db.from('mgp_inbox_files').insert(rows).select('id, status') : { data: [], error: null };
  if (fErr) throw fErr;
  const todo = (fileRows ?? []).filter((r: any) => r.status === 'pending');
  await db
    .from('mgp_inbox')
    .update({ files_total: rows.length, files_left: matched ? todo.length : 0, status: matched ? (todo.length ? 'processing' : 'done') : 'unmatched', updated_at: new Date().toISOString() })
    .eq('id', inbox.id);

  if (matched) await Promise.all(todo.map((r: any) => dispatch(r.id)));

  // Reply for the sender (sent by the worker).
  const link = `${APP_URL}/#budget/inbox`;
  const skippedNote = skipped.length ? `\n\nNot read: ${skipped.join(', ')} (not a PDF/photo, or an email-signature logo).` : '';
  if (!rows.length) {
    return { reply: `Nothing to read: the email “${subject}” had no attachments.\n\nAttach the quotations and/or bank documents (PDF or photos) and send it again.` };
  }
  if (!matched) {
    const names = list.slice(0, 3).filter((c) => c.score > 0.2).map((c) => `${c.name}${c.district ? ` (${c.district})` : ''}`);
    return {
      reply:
        `Received ${rows.length} file${rows.length > 1 ? 's' : ''}, but I couldn't tell which enterprise they are for from the subject “${subject}”.` +
        (names.length ? `\n\nClosest matches: ${names.join('; ')}.` : '') +
        `\n\nEither send them again with the enterprise name in the subject (for example “Masotsa M2”), or open the Inbox and choose the enterprise:\n${link}` +
        skippedNote,
    };
  }
  if (!todo.length) {
    return { reply: `Received the email for ${matched.name}, but none of its attachments could be read.${skippedNote}\n\nSend the quotations and bank documents as PDF, JPG or PNG.` };
  }
  return {
    reply:
      `Received ${todo.length} file${todo.length === 1 ? '' : 's'} for ${matched.name} — Milestone ${milestone!.slice(1)}.\n\n` +
      `They are being read now (a few minutes). Quotations and procurement plans go into the draft budget allocation; bank statements and proofs of payment go into the milestone report.\n\n` +
      `Check the figures here:\n${link}` +
      (msMatch ? '' : `\n\n(No milestone in the subject, so I used its current one, M${milestone!.slice(1)}. Add “M1” or “M2” to the subject to choose.)`) +
      skippedNote,
  };
}

/** Start reading one file in the background (separate invocation per file). */
async function dispatch(fileId: string) {
  try {
    await fetch(`${SB_URL}/functions/v1/mgp-inbound?action=process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-inbound-secret': SECRET, Authorization: `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify({ file_id: fileId }),
    });
  } catch (e) {
    await db.from('mgp_inbox_files').update({ status: 'failed', note: `Could not start reading: ${String(e)}` }).eq('id', fileId);
  }
}

// ---------------------------------------------------------------------------
// assign: choose the enterprise for an unmatched email
// ---------------------------------------------------------------------------

async function assign(inboxId: string, trackingId: string, milestone: string) {
  if (!inboxId || !trackingId || !['m1', 'm2'].includes(milestone)) throw new Error('inbox_id, tracking_id and milestone (m1/m2) are required');
  // readable files that haven't been put anywhere yet (unsupported ones stay skipped)
  const { data: files } = await db.from('mgp_inbox_files').select('id, status, kind').eq('inbox_id', inboxId);
  const todo = (files ?? []).filter((f: any) => f.kind !== 'unsupported' && (f.status === 'pending' || f.status === 'failed'));
  if (todo.length) await db.from('mgp_inbox_files').update({ status: 'pending', note: null }).in('id', todo.map((f: any) => f.id));
  await db
    .from('mgp_inbox')
    .update({
      tracking_id: trackingId,
      milestone,
      match_note: 'Enterprise chosen in the Inbox',
      status: todo.length ? 'processing' : 'done',
      files_left: todo.length,
      allocation_id: null,
      report_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', inboxId);
  await Promise.all(todo.map((f: any) => dispatch(f.id)));
  return { ok: true, files: todo.length };
}

async function reopenFile(fileId: string) {
  const { data: f } = await db.from('mgp_inbox_files').select('inbox_id, status').eq('id', fileId).single();
  if (!f || f.status === 'processing') return;
  await db.from('mgp_inbox_files').update({ status: 'pending', note: null }).eq('id', fileId);
  const { data: ib } = await db.from('mgp_inbox').select('files_left').eq('id', f.inbox_id).single();
  await db.from('mgp_inbox').update({ files_left: (ib?.files_left ?? 0) + 1, status: 'processing', updated_at: new Date().toISOString() }).eq('id', f.inbox_id);
}

// ---------------------------------------------------------------------------
// process: one file
// ---------------------------------------------------------------------------

async function processFile(fileId: string) {
  const { data: f } = await db.from('mgp_inbox_files').select('*').eq('id', fileId).single();
  if (!f || f.status !== 'pending') return;
  const { data: inbox } = await db.from('mgp_inbox').select('*').eq('id', f.inbox_id).single();
  if (!inbox?.tracking_id || !inbox.milestone) return;
  await setFile(f.id, { status: 'processing' });

  try {
    const dl = await db.storage.from('mgp-inbox').download(f.storage_path);
    if (dl.error || !dl.data) throw new Error(`Could not open the stored file: ${dl.error?.message ?? 'unknown'}`);
    const bytes = new Uint8Array(await dl.data.arrayBuffer());
    const ent = await enterprise(inbox.tracking_id);
    const kind = await classify(bytes, f.mime_type, ent.name);
    await setFile(f.id, { kind });

    if (kind === 'quotation') {
      const alloc = await draftAllocation(inbox, ent);
      // the same email sent twice must not add the same quotes twice
      const { data: same } = await db.from('mgp_quotations').select('id').eq('allocation_id', alloc.id).eq('original_filename', f.filename).eq('size_bytes', f.size_bytes).limit(1);
      if (same?.length) throw new Skip('Already in the budget allocation (the same file was sent before).');
      const path = `${alloc.id}/${crypto.randomUUID()}.${MIME_EXT[f.mime_type]}`;
      const up = await db.storage.from('mgp-quotations').upload(path, bytes, { contentType: f.mime_type });
      if (up.error) throw new Error(`Could not store the quotation: ${up.error.message}`);
      const { data: q, error } = await db
        .from('mgp_quotations')
        .insert({ allocation_id: alloc.id, storage_path: path, original_filename: f.filename, mime_type: f.mime_type, size_bytes: f.size_bytes })
        .select('id')
        .single();
      if (error) throw error;
      await setFile(f.id, { quotation_id: q.id });
      const r = await callFunction('mgp-extract-quotation', { quotation_id: q.id });
      // never leave the card stuck on "Reading…": staff can press "Read again"
      if (r.error) await db.from('mgp_quotations').update({ extraction_status: 'failed', extraction_notes: `Not read: ${r.error}` }).eq('id', q.id).in('extraction_status', ['pending', 'extracting']);
      await setFile(f.id, { status: 'done', note: r.error ? `Added to the budget allocation, but reading it failed: ${r.error}` : `Quotation from ${r.quotation?.supplier ?? 'unknown supplier'} added to the budget allocation` });
    } else if (kind === 'procurement_plan') {
      const alloc = await draftAllocation(inbox, ent);
      const n = await addPlanItems(alloc, bytes, f.mime_type, inbox.milestone, ent.name);
      await setFile(f.id, { status: 'done', note: n ? `${n} budget item${n > 1 ? 's' : ''} added from the procurement plan` : 'Procurement plan read — no new budget items for this milestone' });
    } else if (kind === 'bank_document') {
      const rep = await draftReport(inbox, ent);
      const { data: same } = await db.from('mgp_report_docs').select('id').eq('report_id', rep.id).eq('original_filename', f.filename).eq('size_bytes', f.size_bytes).limit(1);
      if (same?.length) throw new Skip('Already in the milestone report (the same file was sent before).');
      const path = `${rep.id}/${crypto.randomUUID()}.${MIME_EXT[f.mime_type]}`;
      const up = await db.storage.from('mgp-reports').upload(path, bytes, { contentType: f.mime_type });
      if (up.error) throw new Error(`Could not store the document: ${up.error.message}`);
      const { data: d, error } = await db
        .from('mgp_report_docs')
        .insert({ report_id: rep.id, storage_path: path, original_filename: f.filename, mime_type: f.mime_type, size_bytes: f.size_bytes })
        .select('id')
        .single();
      if (error) throw error;
      await setFile(f.id, { report_doc_id: d.id });
      const r = await callFunction('mgp-extract-report-doc', { doc_id: d.id });
      if (r.error) await db.from('mgp_report_docs').update({ extraction_status: 'failed', extraction_notes: `Not read: ${r.error}` }).eq('id', d.id).in('extraction_status', ['pending', 'extracting']);
      await setFile(f.id, { status: 'done', note: r.error ? `Added to the milestone report, but reading it failed: ${r.error}` : 'Added to the milestone report (the cashbook fills when the report is opened)' });
    } else {
      await setFile(f.id, { status: 'skipped', note: 'Not a quotation, procurement plan or bank document — left out.' });
    }
  } catch (e) {
    await setFile(f.id, e instanceof Skip ? { status: 'skipped', note: e.message } : { status: 'failed', note: e instanceof Error ? e.message : String(e) });
  } finally {
    const { data: left } = await db.rpc('mgp_inbox_file_finished', { p_inbox_id: f.inbox_id });
    if (left === 0) await finalize(f.inbox_id);
  }
}

async function setFile(id: string, patch: Record<string, unknown>) {
  await db.from('mgp_inbox_files').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
}

async function callFunction(name: string, body: unknown): Promise<any> {
  const res = await fetch(`${SB_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, 'x-inbound-secret': SECRET },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  return res.ok ? out : { error: out.error ?? `HTTP ${res.status}` };
}

// ---------------------------------------------------------------------------
// Enterprise, draft allocation, draft report
// ---------------------------------------------------------------------------

interface Ent {
  trackingId: string;
  name: string;
  organisation: string;
  district: string | null;
  place: string | null;
  serviceProvider: string | null;
}

async function enterprise(trackingId: string): Promise<Ent> {
  const { data: t, error } = await db
    .from('mgp_tracking')
    .select('id, custom_name, custom_district, enterprise:enterprises(beneficiary_short_name, applicant_organisation_name, service_provider_name, district:districts(name), cc:community_councils(name))')
    .eq('id', trackingId)
    .single();
  if (error || !t) throw new Error('Enterprise not found on the tracker');
  const e: any = t.enterprise;
  const name = e?.beneficiary_short_name || e?.applicant_organisation_name || t.custom_name || 'Unknown enterprise';
  const district = e?.district?.name ?? t.custom_district ?? null;
  return {
    trackingId,
    name,
    organisation: e?.applicant_organisation_name || t.custom_name || name,
    district,
    place: [e?.cc?.name, district].filter(Boolean).join(', ') || null,
    serviceProvider: (e?.service_provider_name ?? '').trim() || null,
  };
}

const MS_LABEL = (m: string) => `Milestone ${m.slice(1)}`;

async function draftAllocation(inbox: any, ent: Ent): Promise<any> {
  const find = () => db.from('mgp_budget_allocations').select('*').eq('tracking_id', ent.trackingId).eq('milestone', inbox.milestone).maybeSingle();
  let { data: a } = await find();
  if (!a) {
    const { data: prev } = await db.from('mgp_budget_allocations').select('beneficiary_rep, sp_rep, pfo_name').eq('tracking_id', ent.trackingId).limit(1).maybeSingle();
    const ins = await db
      .from('mgp_budget_allocations')
      .insert({
        tracking_id: ent.trackingId,
        milestone: inbox.milestone,
        beneficiary_name: ent.organisation,
        district: ent.district,
        beneficiary_rep: prev?.beneficiary_rep ?? null,
        sp_rep: prev?.sp_rep ?? ent.serviceProvider,
        pfo_name: prev?.pfo_name ?? DEFAULT_PFO,
      })
      .select('*')
      .single();
    a = ins.data ?? (await find()).data; // another file may have created it at the same moment
  }
  if (!a) throw new Error('Could not create the budget allocation');
  if (a.status !== 'draft') {
    throw new Skip(`The ${MS_LABEL(inbox.milestone)} budget allocation is ${a.status} (version ${a.version}). Reopen it in the tracker, then press “Process again”.`);
  }
  if (inbox.allocation_id !== a.id) await db.from('mgp_inbox').update({ allocation_id: a.id }).eq('id', inbox.id);
  return a;
}

const SECTION: Record<string, string> = { livestock: 'B', feed: 'B', labour: 'C', transport: 'D', other: 'F' };

async function draftReport(inbox: any, ent: Ent): Promise<any> {
  const find = () => db.from('mgp_reports').select('*').eq('tracking_id', ent.trackingId).eq('milestone', inbox.milestone).maybeSingle();
  let { data: r } = await find();
  if (!r) {
    const { data: alloc } = await db.from('mgp_budget_allocations').select('id, beneficiary_rep, sp_rep').eq('tracking_id', ent.trackingId).eq('milestone', inbox.milestone).maybeSingle();
    const ins = await db
      .from('mgp_reports')
      .insert({
        tracking_id: ent.trackingId,
        milestone: inbox.milestone,
        budget_allocation_id: alloc?.id ?? null,
        beneficiary_name: ent.organisation,
        district: ent.district,
        place_of_implementation: ent.place,
        report_number: inbox.milestone === 'm1' ? '1' : '2',
        reporting_date: new Date().toISOString().slice(0, 10),
        principal_applicant: alloc?.beneficiary_rep ?? null,
        service_provider: alloc?.sp_rep ?? ent.serviceProvider,
      })
      .select('*')
      .single();
    r = ins.data ?? (await find()).data;
  }
  if (!r) throw new Error('Could not create the milestone report');
  if (r.status !== 'draft') throw new Skip(`The ${MS_LABEL(inbox.milestone)} report is saved. Reopen it in the tracker, then press “Process again”.`);
  if (inbox.report_id !== r.id) await db.from('mgp_inbox').update({ report_id: r.id }).eq('id', inbox.id);
  return r;
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

const claude = new Anthropic();

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fileBlock(bytes: Uint8Array, mime: string): any {
  const data = toBase64(bytes);
  return mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data } };
}

async function ask(content: any[], schema: any, effort: 'low' | 'medium', maxTokens = 8000): Promise<any> {
  const request: any = {
    model: MODEL,
    max_tokens: maxTokens,
    output_config: { effort, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content }],
  };
  let msg: any;
  try {
    msg = await claude.beta.messages.create({ ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  } catch (e) {
    if (e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) msg = await claude.messages.create(request);
    else throw e;
  }
  if (msg.stop_reason === 'refusal') throw new Error('The reader could not process this file.');
  const text = (msg.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  return JSON.parse(text);
}

async function classify(bytes: Uint8Array, mime: string, entName: string): Promise<string> {
  const out = await ask(
    [
      fileBlock(bytes, mime),
      {
        type: 'text',
        text: `This file was emailed in for ${entName}, a beneficiary of a matching-grant programme (SADP II, Lesotho). What is it?
- quotation: a supplier's quote / quotation / pro-forma invoice / price list for goods or services
- procurement_plan: the beneficiary's procurement plan or budget (planned items with budgeted amounts)
- bank_document: a bank statement, a proof / notification of payment, or a payment authorisation audit trail
- other: anything else (letters, photos of the site, invoices already paid that aren't proofs of payment, ID documents…)`,
      },
    ],
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'reason'],
      properties: { kind: { type: 'string', enum: ['quotation', 'procurement_plan', 'bank_document', 'other'] }, reason: { type: 'string' } },
    },
    'low',
    2000,
  );
  return ['quotation', 'procurement_plan', 'bank_document'].includes(out.kind) ? out.kind : 'other';
}

const CATS = ['structure', 'livestock', 'feed', 'water', 'equipment', 'shade_net', 'transport', 'labour', 'other'];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

async function addPlanItems(alloc: any, bytes: Uint8Array, mime: string, milestone: string, entName: string): Promise<number> {
  const out = await ask(
    [
      fileBlock(bytes, mime),
      {
        type: 'text',
        text: `This is the procurement plan / budget of ${entName} (SADP II matching grant, Lesotho). List its budget items for ${MS_LABEL(milestone)}.
If the plan splits items by milestone, return only ${MS_LABEL(milestone)}'s; if it doesn't, return all items.
For each: the item as written, its budgeted amount in Maloti (plain number, null if not shown) and a category:
structure (structures, building materials), livestock (animals, chicks, seedlings), feed (feed and other inputs), water (borehole, tanks, irrigation), equipment, shade_net (shade nets, tunnels), transport, labour, other.`,
      },
    ],
    {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['item', 'budgeted', 'category'],
            properties: { item: { type: 'string' }, budgeted: { type: ['number', 'null'] }, category: { type: 'string', enum: CATS } },
          },
        },
      },
    },
    'medium',
  );
  const { data: lines } = await db.from('mgp_budget_lines').select('item, position').eq('allocation_id', alloc.id);
  const have = new Set((lines ?? []).map((l: any) => norm(l.item)));
  let pos = (lines ?? []).reduce((m: number, l: any) => Math.max(m, l.position + 1), 0);
  const rows = (out.items ?? [])
    .filter((x: any) => x.item?.trim() && !have.has(norm(x.item)))
    .map((x: any) => ({ allocation_id: alloc.id, position: pos++, item: x.item.trim(), budgeted_lsl: typeof x.budgeted === 'number' ? x.budgeted : null, category: x.category }));
  if (!rows.length) return 0;
  const { error } = await db.from('mgp_budget_lines').insert(rows);
  if (error) throw error;
  return rows.length;
}

// ---------------------------------------------------------------------------
// Wrap-up when an email's last file is done
// ---------------------------------------------------------------------------

async function finalize(inboxId: string) {
  const { data: inbox } = await db.from('mgp_inbox').select('*').eq('id', inboxId).single();
  if (!inbox) return;
  const notes: string[] = [];
  try {
    if (inbox.allocation_id) notes.push(...(await organiseAllocation(inbox.allocation_id)));
    if (inbox.report_id && inbox.allocation_id) notes.push(...(await linkReport(inbox.report_id, inbox.allocation_id)));
  } catch (e) {
    notes.push(`Could not finish organising the budget allocation: ${e instanceof Error ? e.message : String(e)}`);
  }
  const { data: files } = await db.from('mgp_inbox_files').select('kind, status').eq('inbox_id', inboxId);
  const count = (k: string) => (files ?? []).filter((f: any) => f.kind === k && f.status === 'done').length;
  const failed = (files ?? []).filter((f: any) => f.status === 'failed').length;
  const parts = [
    count('quotation') && `${count('quotation')} quotation${count('quotation') > 1 ? 's' : ''}`,
    count('procurement_plan') && 'procurement plan',
    count('bank_document') && `${count('bank_document')} bank document${count('bank_document') > 1 ? 's' : ''}`,
  ].filter(Boolean);
  const summary = [parts.length ? `Read: ${parts.join(', ')}.` : 'Nothing could be read.', ...notes, failed ? `${failed} file${failed > 1 ? 's' : ''} failed — see below.` : '']
    .filter(Boolean)
    .join(' ');
  await db.from('mgp_inbox').update({ status: failed && !parts.length ? 'failed' : 'done', summary, updated_at: new Date().toISOString() }).eq('id', inboxId);
}

/** Put every quotation on a budget item (new items get no budgeted amount) and propose the cheapest per item. */
async function organiseAllocation(allocationId: string): Promise<string[]> {
  const notes: string[] = [];
  const [{ data: a }, { data: lines }, { data: quotes }] = await Promise.all([
    db.from('mgp_budget_allocations').select('status').eq('id', allocationId).single(),
    db.from('mgp_budget_lines').select('*').eq('allocation_id', allocationId).order('position'),
    db.from('mgp_quotations').select('*').eq('allocation_id', allocationId).eq('extraction_status', 'done'),
  ]);
  if (!a || a.status !== 'draft') return notes;
  const ls = [...(lines ?? [])];
  const loose = (quotes ?? []).filter((q: any) => !q.line_id);

  if (loose.length) {
    const out = await ask(
      [
        {
          type: 'text',
          text: `Group these supplier quotations into budget items for an SADP II matching-grant budget allocation (Lesotho).
Use an existing budget item when a quote is for it; otherwise create a new item named the way a procurement plan would (short, upper case, e.g. "SHEEP STRUCTURE (Materials)", "TRANSPORTATION OF RAMS AND EWES"). Competing quotes for the same thing go on the same item.

Existing budget items (0-based):
${ls.length ? ls.map((l: any, i: number) => `${i}. ${l.item.replace(/\s+/g, ' ')}`).join('\n') : '(none)'}

Quotations (0-based):
${loose
  .map((q: any, i: number) => {
    const items = (q.line_items ?? []).map((x: any) => x.description).filter(Boolean).slice(0, 4).join('; ');
    return `${i}. ${q.supplier ?? 'Unknown supplier'} — M${q.amount_lsl ?? '?'} — ${q.extraction_notes ?? ''} ${items ? `[${items}]` : ''}`;
  })
  .join('\n')}`,
        },
      ],
      {
        type: 'object',
        additionalProperties: false,
        required: ['items'],
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['existing_index', 'name', 'category', 'quote_indexes'],
              properties: {
                existing_index: { type: ['integer', 'null'] },
                name: { type: 'string' },
                category: { type: 'string', enum: CATS },
                quote_indexes: { type: 'array', items: { type: 'integer' } },
              },
            },
          },
        },
      },
      'low',
    );
    let pos = ls.reduce((m: number, l: any) => Math.max(m, l.position + 1), 0);
    let created = 0;
    for (const it of out.items ?? []) {
      const qs = (it.quote_indexes ?? []).map((i: number) => loose[i]).filter(Boolean);
      if (!qs.length) continue;
      let line = Number.isInteger(it.existing_index) ? ls[it.existing_index] : undefined;
      if (!line) {
        const { data: nl, error } = await db
          .from('mgp_budget_lines')
          .insert({ allocation_id: allocationId, position: pos++, item: it.name.trim(), category: it.category })
          .select('*')
          .single();
        if (error) throw error;
        line = nl;
        ls.push(nl);
        created++;
      }
      await db.from('mgp_quotations').update({ line_id: line.id }).in('id', qs.map((q: any) => q.id));
      for (const q of qs) q.line_id = line.id;
    }
    if (created) notes.push(`${created} budget item${created > 1 ? 's' : ''} created from the quotations — enter the budgeted amounts.`);
  }

  // Propose the cheapest quote for items that have none yet.
  const all = quotes ?? [];
  let proposed = 0;
  for (const l of ls) {
    if (l.proposed_quotation_id) continue;
    const best = all
      .filter((q: any) => q.line_id === l.id && q.amount_lsl !== null)
      .sort((x: any, y: any) => Number(x.amount_lsl) - Number(y.amount_lsl))[0];
    if (!best) continue;
    await db.from('mgp_budget_lines').update({ proposed_quotation_id: best.id }).eq('id', l.id);
    proposed++;
  }
  if (proposed) notes.push(`Cheapest quote proposed for ${proposed} item${proposed > 1 ? 's' : ''} — check, and use “Fill in draft” for the comments.`);
  return notes;
}

/** A report created from the email gets the budget allocation's items. */
async function linkReport(reportId: string, allocationId: string): Promise<string[]> {
  const [{ data: r }, { data: rl }, { data: bl }] = await Promise.all([
    db.from('mgp_reports').select('status, budget_allocation_id').eq('id', reportId).single(),
    db.from('mgp_report_lines').select('item').eq('report_id', reportId),
    db.from('mgp_budget_lines').select('item, budgeted_lsl, category, position').eq('allocation_id', allocationId).order('position'),
  ]);
  if (!r || r.status !== 'draft') return [];
  if (!r.budget_allocation_id) await db.from('mgp_reports').update({ budget_allocation_id: allocationId }).eq('id', reportId);
  const have = new Set((rl ?? []).map((l: any) => norm(l.item)));
  let pos = (rl ?? []).length;
  const rows = (bl ?? [])
    .filter((x: any) => x.item.trim() && !have.has(norm(x.item)))
    .map((x: any) => ({ report_id: reportId, position: pos++, item: x.item.split('\n')[0].trim(), planned_lsl: x.budgeted_lsl, section: SECTION[x.category] ?? 'A' }));
  if (!rows.length) return [];
  const { error } = await db.from('mgp_report_lines').insert(rows);
  return error ? [] : [`${rows.length} budget item${rows.length > 1 ? 's' : ''} copied into the milestone report.`];
}

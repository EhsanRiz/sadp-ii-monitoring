// deno-lint-ignore-file no-explicit-any
// ============================================================================
// mgp-extract-quotation
// ----------------------------------------------------------------------------
// Reads one uploaded supplier quotation (PDF or photo) for the tracker's Budget
// Allocation module and fills mgp_quotations with: supplier, date, quote
// number, line items, grand total, which line applies, the amount to count
// against the budget, the budget item it most likely belongs to, and warnings
// for anything a person should check (typos in figures, rate cards, bad totals).
//
// Runs as the calling user (their JWT): RLS decides what they may read/write,
// and the storage download uses the same token. The one exception is
// mgp-inbound (emailed documents), which proves itself with the shared
// INBOUND_EMAIL_SECRET and gets a service client.
// Body: { quotation_id: uuid }
// ============================================================================
import { createClient } from '@supabase/supabase-js';
import Anthropic from '@anthropic-ai/sdk';

const BUCKET = 'mgp-quotations';
const MODEL = 'claude-opus-5-5';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

const nullable = (type: string) => ({ type: [type, 'null'] });

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'supplier', 'quote_date', 'quote_number', 'currency', 'line_items', 'grand_total',
    'alternatives', 'applicable_line_index', 'suggested_item_index', 'warnings', 'summary',
  ],
  properties: {
    supplier: { type: 'string', description: 'Business name of the supplier who issued the quote' },
    quote_date: { ...nullable('string'), description: 'Date on the quote as YYYY-MM-DD' },
    quote_number: nullable('string'),
    currency: { type: 'string', description: 'LSL (Maloti, M), ZAR (Rand, R) or other ISO code' },
    line_items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'qty', 'unit_price', 'total'],
        properties: {
          description: { type: 'string' },
          qty: nullable('number'),
          unit_price: nullable('number'),
          total: nullable('number'),
        },
      },
    },
    grand_total: { ...nullable('number'), description: 'Correct total of the quote (recomputed if the printed one is wrong)' },
    alternatives: {
      type: 'boolean',
      description: 'True when the lines are alternative options/prices (e.g. a rate card per destination) rather than items to be added up',
    },
    applicable_line_index: {
      ...nullable('integer'),
      description: 'When alternatives is true, the 0-based index of the line that applies to this beneficiary; otherwise null',
    },
    suggested_item_index: {
      ...nullable('integer'),
      description: '0-based index into the budget items list of the item this quote is for, or null if none fits',
    },
    warnings: { type: 'array', items: { type: 'string' }, description: 'Short notes a reviewer must check' },
    summary: { type: 'string', description: 'One short line describing what is being quoted' },
  },
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'Not signed in' }, 401);
  if (!Deno.env.get('ANTHROPIC_API_KEY')) return json({ error: 'ANTHROPIC_API_KEY secret not set' }, 500);

  let quotationId: string;
  try {
    quotationId = (await req.json()).quotation_id;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (!quotationId) return json({ error: 'quotation_id is required' }, 400);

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

  const { data: q, error: qErr } = await db.from('mgp_quotations').select('*').eq('id', quotationId).maybeSingle();
  if (qErr) return json({ error: qErr.message }, 400);
  if (!q) return json({ error: 'Quotation not found' }, 404);
  if (!q.storage_path) return json({ error: 'Quotation has no file' }, 400);

  const [{ data: alloc }, { data: lines }, { data: others }] = await Promise.all([
    db.from('mgp_budget_allocations').select('*').eq('id', q.allocation_id).single(),
    db.from('mgp_budget_lines').select('id, item, budgeted_lsl, position').eq('allocation_id', q.allocation_id).order('position'),
    db.from('mgp_quotations').select('supplier, line_items, line_id').eq('allocation_id', q.allocation_id).neq('id', q.id).eq('extraction_status', 'done'),
  ]);
  if (!alloc) return json({ error: 'Budget allocation not found' }, 404);
  if (alloc.status === 'saved') return json({ error: 'This budget allocation is saved. Reopen it first.' }, 409);

  // Mark as in progress (also proves the caller may edit).
  const { error: markErr } = await db.from('mgp_quotations').update({ extraction_status: 'extracting', extraction_notes: null }).eq('id', q.id);
  if (markErr) return json({ error: markErr.message }, 403);

  const fail = async (msg: string, status = 500) => {
    await db.from('mgp_quotations').update({ extraction_status: 'failed', extraction_notes: msg }).eq('id', q.id);
    return json({ error: msg }, status);
  };

  const dl = await db.storage.from(BUCKET).download(q.storage_path);
  if (dl.error || !dl.data) return fail('Could not download the file: ' + (dl.error?.message ?? 'unknown'));
  const bytes = new Uint8Array(await dl.data.arrayBuffer());
  const mime = (q.mime_type || dl.data.type || '').toLowerCase();
  const b64 = toBase64(bytes);

  let fileBlock: any;
  if (mime === 'application/pdf') {
    fileBlock = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } };
  } else if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime)) {
    fileBlock = { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } };
  } else {
    return fail(`Unsupported file type ${mime || '(unknown)'} — upload a PDF, JPG, PNG or WEBP.`, 400);
  }

  const items = (lines ?? []).map((l: any, i: number) => `${i}. ${l.item || '(unnamed)'}${l.budgeted_lsl != null ? ` — budgeted M${l.budgeted_lsl}` : ''}`);
  const lineIndexById = new Map((lines ?? []).map((l: any, i: number) => [l.id, i]));
  const otherQuotes = (others ?? []).map((o: any) => {
    const desc = (o.line_items ?? []).map((li: any) => li.description).filter(Boolean).slice(0, 3).join('; ');
    const idx = o.line_id ? lineIndexById.get(o.line_id) : undefined;
    return `- ${o.supplier ?? 'Unknown supplier'}: ${desc}${idx != null ? ` (assigned to item ${idx})` : ''}`;
  });

  const prompt = `This is a supplier quotation submitted for a Smallholder Agriculture Development Project (SADP II, Lesotho) matching-grant budget allocation.

Beneficiary: ${alloc.beneficiary_name}
District: ${alloc.district ?? 'unknown'}
Milestone: ${alloc.milestone.toUpperCase()}

Budget items on this allocation (0-based):
${items.length ? items.join('\n') : '(none entered yet)'}

Other quotations already read for this allocation:
${otherQuotes.length ? otherQuotes.join('\n') : '(none)'}

Read the quotation and return the fields in the schema. Notes:
- Amounts are usually in Maloti (M, LSL); Rand (R, ZAR) is equal in value. Return plain numbers, no currency symbols or thousands separators.
- Quotes are often typed in a hurry. If a figure looks mistyped (e.g. "1 5000.00" meaning 15000.00, "M37,00.00" in a list of tens of thousands), use the most plausible value and add a warning saying what you read and what you assumed.
- If the printed subtotal/total does not equal the sum of the lines, or a total sits in the wrong box (e.g. under "Sales Tax"), return the correct total and add a warning.
- Some suppliers send a rate card: several alternative routes/options with separate prices. Set alternatives=true and pick applicable_line_index for the option that matches this beneficiary (use their location and the other quotations for context); warn the reviewer to confirm the choice. If no option clearly applies, leave it null and warn.
- suggested_item_index: the budget item this quote is for, judged from what is being quoted. Null if nothing fits.
- Keep warnings short and specific. Do not invent values that are not on the document; use null instead.`;

  const client = new Anthropic();
  const request: any = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: prompt }] }],
  };

  let msg: any;
  try {
    // Server-side fallback: if the model declines, the API reruns on a fallback model.
    msg = await client.beta.messages.create({ ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  } catch (e) {
    if (e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) {
      try {
        msg = await client.messages.create(request);
      } catch (e2) {
        return fail('Reading the quotation failed: ' + (e2 instanceof Error ? e2.message : String(e2)), 502);
      }
    } else if (e instanceof Anthropic.RateLimitError) {
      return fail('The reader is busy right now — try again in a minute.', 429);
    } else {
      return fail('Reading the quotation failed: ' + (e instanceof Error ? e.message : String(e)), 502);
    }
  }

  if (msg.stop_reason === 'refusal') return fail('The reader could not process this file. Enter the details by hand.', 422);
  const text = (msg.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  let out: any;
  try {
    out = JSON.parse(text);
  } catch {
    return fail(msg.stop_reason === 'max_tokens' ? 'The quotation was too long to read in one go.' : 'The reader returned an unreadable answer.', 502);
  }

  const lineItems = Array.isArray(out.line_items) ? out.line_items : [];
  const idx = out.alternatives && Number.isInteger(out.applicable_line_index) && lineItems[out.applicable_line_index]
    ? out.applicable_line_index
    : null;
  const sum = lineItems.reduce((s: number, li: any) => s + (typeof li.total === 'number' ? li.total : 0), 0);
  const base = idx != null ? lineItems[idx].total : (out.grand_total ?? (sum || null));
  const share = Number(q.share_pct) || 100;
  const amount = typeof base === 'number' ? Math.round(base * share) / 100 : null;

  const warnings: string[] = Array.isArray(out.warnings) ? out.warnings.filter((w: unknown) => typeof w === 'string') : [];
  if (out.currency && !['LSL', 'ZAR', 'M', 'R'].includes(String(out.currency).toUpperCase())) {
    warnings.push(`Quote is in ${out.currency}, not Maloti/Rand — convert before using.`);
  }

  const suggested = Number.isInteger(out.suggested_item_index) ? (lines ?? [])[out.suggested_item_index] : undefined;
  const patch: Record<string, unknown> = {
    supplier: out.supplier || null,
    quote_date: /^\d{4}-\d{2}-\d{2}$/.test(out.quote_date ?? '') ? out.quote_date : null,
    quote_number: out.quote_number || null,
    quoted_total_lsl: typeof out.grand_total === 'number' ? out.grand_total : null,
    line_items: lineItems,
    selected_item_index: idx,
    amount_lsl: amount,
    suggested_item: suggested?.item ?? null,
    warnings,
    extraction_status: 'done',
    extraction_notes: out.summary || null,
  };
  if (!q.line_id && suggested) patch.line_id = suggested.id;

  const { data: saved, error: upErr } = await db.from('mgp_quotations').update(patch).eq('id', q.id).select('*').single();
  if (upErr) return json({ error: upErr.message }, 500);
  return json({ quotation: saved });
});

// Cloudflare Email Worker — the MGP Tracker's document inbox.
//
// Staff email quotations, procurement plans and bank documents to the inbox
// address with the enterprise name in the subject (e.g. "Masotsa M2"). This
// worker:
//   1. accepts mail only from the staff domain, and only when the sender's
//      domain authentication (DKIM / SPF / DMARC) did not fail;
//   2. forwards sender, subject, text and attachments to the Supabase edge
//      function mgp-inbound (which stores them and starts reading them);
//   3. replies to the sender with what was received and a link to check it.
import PostalMime from 'postal-mime';
import { createMimeMessage } from 'mimetext';
import { EmailMessage } from 'cloudflare:email';

/** "fail" if the receiving server recorded a failed DKIM/SPF/DMARC check, else "pass"/"unknown". */
export function authVerdict(headers) {
  const res = [headers.get('authentication-results'), headers.get('arc-authentication-results')].filter(Boolean).join('; ').toLowerCase();
  if (!res) return 'unknown';
  if (/\bdmarc=fail\b/.test(res)) return 'fail';
  if (/\bdkim=pass\b/.test(res) || /\bspf=pass\b/.test(res) || /\bdmarc=pass\b/.test(res)) return 'pass';
  if (/\bdkim=fail\b/.test(res) && /\bspf=(fail|softfail)\b/.test(res)) return 'fail';
  return 'unknown';
}

/** Build the multipart body for mgp-inbound from a parsed email. */
export function buildForm(parsed, envelopeFrom, auth) {
  const form = new FormData();
  form.set('from', (parsed.from?.address || envelopeFrom || '').toLowerCase());
  form.set('from_name', parsed.from?.name || '');
  form.set('subject', parsed.subject || '');
  form.set('text', (parsed.text || '').slice(0, 4000));
  form.set('auth', auth);
  for (const a of parsed.attachments || []) {
    // inline pictures inside the email body (signatures) are kept out by size in mgp-inbound
    const name = a.filename || `attachment.${(a.mimeType || 'bin').split('/').pop()}`;
    form.append('files', new File([a.content], name, { type: a.mimeType || 'application/octet-stream' }));
  }
  return form;
}

export default {
  async email(message, env) {
    const staffDomain = `@${env.STAFF_DOMAIN || '4dclimatesolutions.com'}`;
    const raw = await new Response(message.raw).arrayBuffer();
    const parsed = await PostalMime.parse(raw);
    const from = (parsed.from?.address || message.from || '').toLowerCase();

    // Not staff: drop quietly (no reply, so no back-scatter to strangers).
    if (!from.endsWith(staffDomain)) return;
    const auth = authVerdict(message.headers);
    if (auth === 'fail') return;

    let reply;
    try {
      const res = await fetch(env.INBOUND_URL, {
        method: 'POST',
        headers: { 'x-inbound-secret': env.INBOUND_SECRET },
        body: buildForm(parsed, message.from, auth),
      });
      const out = await res.json().catch(() => ({}));
      reply = res.ok ? out.reply : `Sorry — the tracker could not take these documents (${out.error || `HTTP ${res.status}`}). Please upload them in the tracker instead, or try again later.`;
    } catch (e) {
      reply = `Sorry — the tracker could not be reached (${e}). Please try again later, or upload the documents in the tracker.`;
    }
    if (!reply) return;

    const msg = createMimeMessage();
    msg.setSender({ name: 'MGP Tracker', addr: message.to });
    msg.setRecipient(message.from);
    msg.setSubject(/^re:/i.test(parsed.subject || '') ? parsed.subject : `Re: ${parsed.subject || 'your documents'}`);
    const mid = message.headers.get('Message-ID');
    if (mid) {
      msg.setHeader('In-Reply-To', mid);
      msg.setHeader('References', mid);
    }
    msg.addMessage({ contentType: 'text/plain', data: reply });
    await message.reply(new EmailMessage(message.to, message.from, msg.asRaw()));
  },
};

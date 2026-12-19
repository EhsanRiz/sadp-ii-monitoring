// Offline check of the worker's parsing + form building with a sample email.
import assert from 'node:assert';
import PostalMime from 'postal-mime';

const { authVerdict, buildForm } = await import('./worker-under-test.mjs');

const boundary = 'XYZ';
const pdf = Buffer.from('%PDF-1.4 fake quotation').toString('base64');
const raw = [
  'From: Tlali M <tlali@4dclimatesolutions.com>',
  'To: docs@in.4dcs.co.za',
  'Subject: Masotsa M2 quotes',
  'Message-ID: <abc@mail.gmail.com>',
  'MIME-Version: 1.0',
  `Content-Type: multipart/mixed; boundary="${boundary}"`,
  '',
  `--${boundary}`,
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Please find the quotes attached.',
  `--${boundary}`,
  'Content-Type: application/pdf; name="Super Hardware quote.pdf"',
  'Content-Disposition: attachment; filename="Super Hardware quote.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  pdf,
  `--${boundary}--`,
  '',
].join('\r\n');

const parsed = await PostalMime.parse(raw);
const form = buildForm(parsed, 'bounce@x', 'pass');
assert.equal(form.get('from'), 'tlali@4dclimatesolutions.com');
assert.equal(form.get('subject'), 'Masotsa M2 quotes');
assert.match(form.get('text'), /quotes attached/);
const files = form.getAll('files');
assert.equal(files.length, 1);
assert.equal(files[0].name, 'Super Hardware quote.pdf');
assert.equal(files[0].type, 'application/pdf');
assert.equal(Buffer.from(await files[0].arrayBuffer()).toString(), '%PDF-1.4 fake quotation');

const h = (v) => new Headers(v ? { 'authentication-results': v } : {});
assert.equal(authVerdict(h('mx.cloudflare.net; dkim=pass header.d=4dclimatesolutions.com; spf=pass; dmarc=pass')), 'pass');
assert.equal(authVerdict(h('mx.cloudflare.net; dkim=fail; spf=fail; dmarc=fail')), 'fail');
assert.equal(authVerdict(h(null)), 'unknown');
console.log('worker parse/form/auth tests passed');

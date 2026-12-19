# MGP Tracker — tracker.4dcs.co.za

A web tool for the SADP II Matching Grants (MGP) team to track each enterprise's
M1 report through the **approval workflow** and its **M1 → M2 → Graduation
lifecycle**. Central Region (Maseru, Berea, Thaba-Tseka), 4D Climate Solutions.

The app is a React + Vite SPA at the repo root. It uses the SADP-II Supabase
project (see `supabase/`) and is otherwise self-contained.

## Screens

- **Summary** — whiteboard table by district, change since baseline, milestone &
  contributions/funds rollups, print.
- **Board** — drag cards between approval stages.
- **Enterprises** — filterable list (approval stage + milestone), CSV export.
- **Actions** — SADP queries + action items by person / due date.
- **Budgets** — Milestone Budget Allocations (see below).
- **Reports** — Milestone (M1/M2) financial reports from bank statements (see below).
- **Activity** — who moved which enterprise, when.
- **Bulk add** — place enterprises from the 4D enterprise list (admins can add missing ones).
- **Users** — admins add people (name, phone), issue PINs.

## Two axes per enterprise

**1. Approval workflow** (`mgp_tracking.stage`) — where the M1 report sits:

| Ref | Stage | Key |
|---|---|---|
| 1 | Approved | `approved` |
| 2 | At SADP – pending approval | `at_sadp` |
| 3(a)(i) | Resolving SADP queries | `sadp_queries` |
| 3(a)(ii) | Under 4D review | `under_review` |
| 3(b) | With ISPs | `with_isp` |
| 3(c) | Borehole / shadenet | `blocked_infra` |

**2. Lifecycle milestone** (`mgp_tracking.lifecycle_stage`) — `m1` → `m2` →
`graduated`, with per-milestone money in `stage_finances` (farmer & SADP
contribution, budget allocation, fund depletion, report). Approving the M2
report auto-graduates the enterprise.

## Budget allocations (`#budget`)

Builds the SADP **“Milestone N Budget Allocation”** form for an enterprise from
supplier quotations, then exports it as the original Word form (.docx) or a PDF
in the same A4-landscape layout for printing and signatures.

1. **New budget allocation** — pick the enterprise and milestone, enter the
   milestone amount. Signatories carry over from the enterprise's other
   allocation; the PFO defaults to Mopeli Mphoto. Project # is left blank.
2. **Budget items** — typed in from the procurement plan (budgeted amount, an
   optional “available” amount when part was already used, and the note shown
   under the amount).
3. **Quotations** — upload PDFs or phone photos. The `mgp-extract-quotation`
   edge function reads each one with Claude (supplier, date, number, lines,
   total, which line of a rate card applies, the matching budget item) and
   flags anything to check (mistyped figures, totals in the wrong box). Every
   field can be corrected; a cost share % (e.g. 50% of a shared truck) sets the
   amount counted.
4. **Allocation** — choose the proposed supplier per item; *Fill in draft*
   picks the cheapest and drafts comments. Variance = available (or budgeted)
   − proposed; 0 prints as NIL.
5. **Save → Submit → SADP decision.** Saving locks the allocation as version N
   (snapshot in `mgp_budget_versions`). Then record the date it was **submitted
   to SADP**, and SADP's **decision** (approved, or returned with comments). A
   returned — or any locked — allocation is **reopened as version N+1 with a
   required reason**; the editor shows *what changed* since the previous
   version, and every version (status, dates, SADP comments, reason) stays in
   the history and can be downloaded again. The form prints
   "Version N · <date saved>" under the title (drafts: "(DRAFT)" + today).
   Migration `510_mgp_budget_versions_flow.sql`; RPCs `mgp_budget_save`,
   `mgp_budget_submit`, `mgp_budget_decision`, `mgp_budget_reopen(id, reason)`.

Tables: `mgp_budget_allocations`, `mgp_budget_lines`, `mgp_quotations`,
`mgp_budget_versions`; files in the private `mgp-quotations` bucket
(migration `480_mgp_budget_allocations.sql`). The Word template
`public/templates/budget-allocation.docx` is generated from the SADP form by
`scripts/budget_template/make_template.py` (re-run it if the form changes).
The edge function needs the `ANTHROPIC_API_KEY` secret (already used by the
M1/ESMP extractors).

### Purchases & suppliers (`#budget/purchases`, `#budget/suppliers`)

What each enterprise is buying, from whom, for how much — for internal monitoring.

- Every budget item has a **category** (structure, livestock/planting material,
  feed & inputs, water, equipment, shade nets, transport, labour, other). The
  database guesses it from the item name (`mgp_budget_guess_category`); people
  can change it. **Quantity / unit** are filled in from the chosen quote when it
  shows one, giving a unit price.
- Quotations are linked to a **supplier register** (`mgp_suppliers`) by
  normalised name; other spellings are kept as aliases. Admins merge likely
  duplicates on the Suppliers tab (`mgp_supplier_merge`).
- **Purchases** groups items by enterprise, category, supplier or district, with
  spend-by-category, single-quote flags and CSV export. Which version counts:
  *SADP-approved* (approved versions only), *Saved & approved* (the approved
  version, else the latest saved/submitted one — never a returned one), or
  *Include drafts* (current working copies).
- Admins can **clean up unused files** left in the quotations bucket.

Migration `490_mgp_purchases.sql`.

### Emailed documents (`#budget/inbox`)

Staff can email documents instead of uploading them: send to **docs@in.4dcs.co.za** from an
`@4dclimatesolutions.com` address, with the enterprise name (and `M1`/`M2`) in the subject,
e.g. `Masotsa M2`, and the quotations, procurement plan and/or bank documents attached.

- Cloudflare Email Routing (4dcs.co.za) → Email Worker `workers/inbound-mail` → edge function
  `mgp-inbound` (`?action=receive`, shared secret `INBOUND_EMAIL_SECRET`). The worker sends the
  function's reply back to the sender.
- `mgp-inbound` matches the enterprise (`mgp_match_enterprise`), stores the files in bucket
  `mgp-inbox`, and reads each one separately: quotations → draft budget allocation (then
  `mgp-extract-quotation`), procurement plan → budget items, bank documents → milestone report
  (then `mgp-extract-report-doc`). When the last file is done, loose quotes are grouped into
  budget items (budgeted amounts left blank for staff) and the cheapest quote is proposed.
- Nothing is saved or submitted automatically. Unmatched emails wait in the Inbox tab for
  someone to choose the enterprise; failed files can be processed again there.
- 4dcs.co.za's own mail is on Zoho, so Email Routing is enabled only for the subdomain
  `in.4dcs.co.za` (Email Routing → Settings → Subdomains); Zoho's MX records stay untouched.
- Setup: Email Routing address → "Send to Worker" `mgp-inbound-mail`; GitHub secrets
  `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `INBOUND_EMAIL_SECRET` (same value as the
  edge-function secret) — `.github/workflows/deploy-inbound-mail.yml` deploys the worker.

## Milestone reports (`#reports`)

Builds the financial part of an enterprise's milestone report: the **Cashbook**,
the **Financial Report** (the "Format for Financial Reports" with its source-of-funds
split) and the **Reconciliation of Grant Bank Statement**. The cover page and
executive summary are pasted in and printed with them. Anyone who can edit the
tracker can upload and edit.

1. **New report**: pick the enterprise and milestone. The details are filled in
   from the enterprise, and the approved budget items are copied from its budget
   allocation if there is one. Otherwise, type them in.
2. **Cover page & executive summary**: paste from Word or Google Docs. Paragraphs,
   headings, lists, tables and bold/italic text are kept. *Use the standard
   Project Summary Form* fills in a ready-made cover table.
3. **Documents**: upload bank statements, proofs of payment and their audit
   trails as PDFs or photos. One file may hold several. The
   `mgp-extract-report-doc` edge function reads each one with Claude: every
   statement row, opening/closing balances and each payment with its payee and
   reference. It checks that each statement adds up. *Update cashbook* turns
   statement rows into cashbook entries (statements that overlap are de-duplicated)
   and matches each payment to its proof of payment by amount and date.
4. **Cashbook entries**: each row is a contribution, an SADP deposit, a payment,
   a bank charge or interest, or is left out. Every payment needs a budget item;
   the supplier and description come from the proof of payment. The cashbook
   heading can be overridden per row (e.g. labour paid from a structure item).
   Rows can also be added by hand.
5. **Check & download**: preview the three forms. Blocking problems are listed
   (unclassified rows, payments without an item, cashbook ≠ bank balance); warnings
   do not stop saving. **Save** locks the report and stores a snapshot in
   `mgp_report_versions`; **Reopen** starts the next version, as with budgets.
   Downloads:
   - the full PDF pack: cover, summary, cashbook, financial report and
     reconciliation, then the uploaded proofs of payment and statements;
   - the forms alone;
   - a Word (.doc) copy for editing.

How the figures are worked out:
- Bank charges are shown net of fee refunds.
- Difference = planned − incurred.
- The reallocation row splits the total as follows:
  - IFAD = SADP received × 20/80;
  - IDA = SADP received × 60/80;
  - the beneficiary's share is the rest.
- Reconciliation: (contributions + SADP) − eligible expenditure, compared with
  the bank balance. Opening balance, own deposits, interest and bank charges
  explain the difference.

Tables: `mgp_reports`, `mgp_report_lines`, `mgp_report_docs`, `mgp_report_txns` and
`mgp_report_versions`. Files are kept in the private `mgp-reports` bucket
(migration `500_mgp_milestone_reports.sql`). The edge function uses the same
`ANTHROPIC_API_KEY` secret.

## Install as an app (PWA)

The tracker is installable: on Android/Chrome use *Install app*; on iPhone use
Share → *Add to Home Screen*. `public/sw.js` caches only the app shell; data
always comes live from Supabase.

## Login

Phone number + password. An admin adds a user (name, phone, role) and gets a
one-time 6-digit PIN (valid 14 days, 5 attempts) to send by WhatsApp. The user
picks **First time / Reset**, enters phone + PIN and creates a password.
Forgotten password → admin issues a new PIN.

Each user is a Supabase auth user `266XXXXXXXX@tracker.4dcs.co.za` created by the
`mgp-activate` edge function (verify_jwt off; the PIN is the credential). No
`role` metadata is set, so no `user_profiles` row is created.

Roles: `super_admin`, `admin` (users + baseline), `member` (edit), `viewer` (read-only).

## Database (`supabase/migrations/`)

Tracker tables are prefixed `mgp_`: `mgp_users`, `mgp_tracking` (approval stage +
lifecycle + finances), `mgp_stage_history` (trigger-written), `mgp_actions`,
`mgp_settings` (`baseline_at`), `mgp_excluded`. Enterprise names come from
`mgp_enterprise_catalog()` (SECURITY DEFINER, 4D enterprises only). RLS everywhere
via `mgp_is_member()` / `mgp_can_edit()` / `mgp_is_admin()`. Key migrations:
`400_mgp_tracker.sql`, `410_mgp_lifecycle.sql`.

## Deploy (Cloudflare Pages)

- Root directory: **repo root — leave empty**
- Build command: `npm run build`
- Output directory: `dist`
- Production branch: `main`
- Env vars: none required (the publishable Supabase URL/key are defaults in
  `src/lib/supabase.ts`; `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` override them)
- Custom domain: `tracker.4dcs.co.za` (Pages → Custom domains).

## Local dev

```bash
npm install && npm run dev
```

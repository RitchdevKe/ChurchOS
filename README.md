# Church OS

Multi-tenant finance, administration and operations platform for Catholic dioceses in Kenya
(Diocese → optional Deanery → Parish → Outstation). Source of truth: *Church OS Product & System
Blueprint v0.1* (4 Dec 2026).

> Register once. Operate across modules. Configure centrally. Account for each financial entity
> correctly. Report everywhere the user is authorised.

## Refactor of 2026-12-23

The owner's 15 points replace the blueprint's scope. Phase 1 (foundation) is built:

- **Mobile first.** Phones get a bottom bar and a slide-over menu; Home (`/home`) shows an action tile for each thing the person may do.
- **Shorter menu.** Assets, Operations, HR & Payroll, Communications, Reports and association leasing are marked `retired` in
  `src/lib/modules.ts`. Their code and records are kept. Asset and leasing pages still open by direct link for people with the permission.
- **Two approval levels for vehicle requests.** Head of the requesting department (`fleet.trip.verify`), then the transport office
  (`fleet.trip.approve`). Requester and both approvers must be three different people; the database enforces it (migration 0023).
- **Bookable vehicles.** A person's own unit's vehicles plus the diocesan pool, with the reason when one is not free. See `src/lib/fleet/booking.ts`.
- **Notifications.** In-app pop-up and badges (checked every 20 seconds), plus email through Resend when `RESEND_API_KEY`, a sender and the
  app address are set. Emails carry no names, destinations or reasons.
- **Two-step verification is off** (Settings > Roles > Security). Turn it on before real data goes in.
- **New roles and units.** Head of department, assistant manager, secretariat officer, priest, department staff; secretariat and presbytery.
  The assistant manager's powers and the open diocesan pool are assumptions the Diocese has to confirm.

`npm run test:parallel` runs every test in six parts, each with its own local database. `npm run db:seed:departments` adds the demo
head of department, initiator and pool car to an existing demo database.

Phase 2 (vehicles and insurance) adds:

- **Premium payments** (Fleet > Insurance > Premiums & payments): each payment has a date, amount, method and reference; the balance is the
  policy's premium less payments that are not void. The database refuses overpayment and repeated references. Payments are recorded, not made,
  and are not posted to the accounts. Policies from before migration 0024 have no due date and show as "Payments not tracked".
- **Digital workbook** (Fleet > Trips & workbook): time, odometer and fuel level (eighths of a tank) when a vehicle leaves and returns, then a
  one-time sign-off by the requesting department's head (`fleet.trip.verify`), who cannot be the requester.
- **Sidebar** grouped by the work people do (`MENU_GROUPS` in `src/lib/modules.ts`); a test keeps every page in it exactly once. Each module's pages are always listed below it. **Dashboard** holds Overview, where everyone lands after signing in, and Quick stats (`/home`, with My requests,
  Department desk, Approvals and Notifications as tabs; also the landing page for anyone without the Dashboard). Back buttons return to the page a person set out from.
- **Overview** (`src/lib/dashboard-pulse.ts`): decisions waiting, cash, collections, money owed both ways, what needs attention, what is due in 30 days, vehicles out and
  priests. Figures count back from today, not from the 1st. Each panel needs its module's permission and can be hidden per role under Settings > Widgets.

Phase 3 (priests' portal, clergy status, allowances) adds:

- **Service requests** (`/requests`, Department desk at `/requests/desk`): received, pending (assigned), under review, then approved or rejected.
  The department's head assigns, the assigned person appraises (findings, recommendation, cost), and someone other than the requester and the
  appraiser decides. Notes are for the department only unless shared; the requester never sees the appraisal. Rules in
  `src/lib/requests/service.ts`; the database enforces them again (migration 0025). History is append-only.
- **Priests & allowances** (Welfare): dated status per priest (ministry, studies, sabbatical, leave, retired), monthly allowances approved by a
  second person, and a month's list as CSV for HR. Church OS does not pay allowances.
- **Death of a priest**: one person reports, another confirms. Confirming closes the login, roles, appointments, studies, cover and allowances,
  returns vehicles to the pool, sends back requests they were handling, and lists what a person still has to do (`src/lib/clergy/closure.ts`).
  The steps are assumptions the Diocese has to confirm.

`npm run db:seed:clergy` adds this demo data to an existing demo database (needs the welfare demo data); `asst.stjoseph@mwangaza.demo` gets the Priest role.

### Bank statements

- **Load** (`/accounting/cash-bank`): a CSV saved from internet banking. The headings are found by name, dates are read day first, and the file must add up from its opening to its closing balance. A statement must follow on from the last one. Payers' phone numbers are partly hidden before saving.
- **Match**: clear pairs (the same amount with the same reference, or the only one of that amount within a week) are offered together; a person always confirms. One bank line can cover several entries.
- **Missing entries**, such as bank charges, are sent as a journal for a second person's approval, then matched.
- **Sign-off**: every line matched and the books agreeing with the bank, then a second person signs. After that the database refuses changes. A wrong file is withdrawn, never deleted.
- Entries from before the first statement count as already through the bank unless marked otherwise.
- `npm run db:seed:bank` adds a demo statement to an existing demo diocese. Migration 0029.
- Church OS only reads statements. It never moves money. A direct bank link is not included. The column names are common ones, not checked against a real Equity file.

### Phase 4: invoices, bills, budgets and QuickBooks files

- **Invoices** (`/finance/receivables`): prepared by one person, approved by another. Approval posts Dr receivable, Cr income. Lines can charge part of a period, by days. Receipts post at once; debts are followed up with notes, or written off with a second approval.
- **Bills** (`/finance/payables`): entered from registered suppliers, approved (posts Dr expense, Cr payable), then a payment is requested, approved by someone who did not touch the bill, and recorded once the money has been sent. Church OS never moves money.
- **Ageing and statements**: by days past due, compared with the ledger's control account; `/finance/accounts` is one party's running account.
- **Yearly budgets** (`/finance/budgets`): spread by month, optionally reduced for months left out. Approving an expense budget creates the monthly limits that spending requests are checked against.
- **Insurance premiums** are entered in the books from Bills to pay > Insurance to post.
- **QuickBooks** (`/accounting/journals?tab=quickbooks`): posted journals as an Online CSV or a Desktop IIF file. Not yet tried in a real QuickBooks company.
- Each set of books must name its receivable, payable and insurance accounts under Chart of accounts > Posting mappings. `npm run db:seed:posting` does this for the demo.
- Posted invoices and payments are never edited: void them, which posts the opposite entry in an open month.
- Not included: VAT and withholding tax, sending invoices to eTIMS (the number is typed in), other currencies, advance payments, and revising an approved budget.

## Outside organisations (no loose names)

Insurers, garages, fuel stations, schools, hospitals, tenants, dealers and payees are registered once under
**People & records > Outside organisations** and chosen from a list everywhere else.

- Eight tables carry a `party_id` link to Registration (migration 0027). The database refuses a new record from the app that
  names an organisation without one, or uses one registered for something else.
- The name is also copied onto the record, so old records still read as they did at the time.
- Records typed before this rule are listed under **All records > Traceability checks**, where a diocesan role links each name.
- Still typed: outside people who hire a vehicle, valuers, issuers, brokers and study sponsors.
- `npm run db:seed:parties` registers and links the names in an existing *demo* diocese only.

## Running on Render

Build with `npm ci --include=dev && npm run build` and start with `npm run start`. The start command listens on
`0.0.0.0` and on the port Render gives in `PORT` (10000 by default; do not fix another one). Pages load on their
first visit (`preloadEntriesOnStart: false`), which keeps startup light on small plans. Never put migrations or the
local `db:start` in the start command: apply migrations to Supabase before pushing.

## Status before the refactor: Phase 1 (Foundation) built; Phase 2 started (accounting core, collections)

| Area | State |
|---|---|
| App shell: 12 modules in fixed order (the blueprint's 10 plus Assets and Fleet) (about 5 submodules each, features as tabs), rounded header and sidebar, brand palette | Built |
| Tenants with Postgres row-level security (forced), restricted `churchos_app` DB role | Built |
| Org hierarchy with effective-dated relationships and history-safe transfers | Built |
| Legal owners, financial entities and org units kept as separate concepts | Built |
| Fund registry with restriction rules (Canon 1267 §3) | Built |
| People kept separate from users; governance (appointments, councils) | Built |
| Roles + scope + approval limit + delegation; maker-checker helper | Built |
| Sign-in (scrypt), sessions (hashed tokens), TOTP MFA for privileged roles | Built |
| Append-only, hash-chained audit trail with verification | Built |
| **Settings module, end to end** (below) | Built |
| **Assets: properties, schools, health facilities, other institutions, end to end** (below) | Built |
| **Fleet: Vehicles, Insurance, Trips & logistics, Fuel & servicing, end to end** (below) | Built |
| **Accounting core: chart of accounts, QuickBooks import, journals, ledger, trial balance, periods** (below) | Built |
| **Collections: outstation capture (works offline), parish verification, posting to the parish books** (below) | Built |
| **Registry: every record registered once, with an owning unit and steward; database change log; traceability checks** (below) | Built |
| Cross-tenant isolation, authorisation, settings, assets, fleet (with trips and upkeep), accounting, collections and registry tests | Written |
| Phase 2 next: allocation and remittance, budgets, cash and bank, first reports | Next |

### Accounting (Phase 2 core)

| Submodule | Features | Key rules |
|---|---|---|
| Chart of accounts | Accounts per set of books (financial entity) with headers and sub-accounts, church chart template, account details and edit, **QuickBooks import** | Codes stay fixed; types: assets, liabilities, funds & net assets, income, expenses. Headers group and take no entries. An account with entries cannot change type; one with a balance cannot be archived. Accounts are never deleted |
| Journals & ledger | Journals (draft → submitted → posted), line editor with running totals, journal details and trail, general ledger with running balance, trial balance as at any date | Every journal balances (enforced in the database when posting). Whoever prepares a journal cannot approve it. Posted journals are numbered, immutable and corrected only by a reversal, which is approved the same way. Journals are never deleted; a draft is discarded and kept |
| Financial statements | Income statement for any dates (with last year or the period before, and by fund) and balance sheet as at any date; print or download | Posted journals only, one set of books at a time. Income and expense accounts are not closed to the funds, so the balance sheet works out this year's and earlier years' surplus. Not built: cash flow statement and consolidation across books |
| Month-end close | Monthly periods per financial year (any start month), close in order, reopen with a reason, close history | Posting needs an open period that contains the date. A period cannot close while journals in it await approval. Reopening needs the Diocesan Financial Administrator and a recorded reason |

**Moving from QuickBooks.** Export the *Account List* and the *Trial Balance* (as at the day before go-live) to CSV from
QuickBooks Online or Desktop and import them under Chart of accounts > QuickBooks import. Accounts keep their QuickBooks names,
numbers and "Parent:Child" hierarchy and are linked back, so importing again matches instead of duplicating. With an opening
balance date, the balances arrive as a journal awaiting a second person's approval; any difference goes to Opening balance
equity, as in QuickBooks, for review.

**Demo values to confirm (decision D-07).** The account types, detail types and the church chart template are demo
configuration. Each Diocese confirms its chart and accounting basis.

An existing demo database can get the accounting demo data without a reset:

```powershell
npm run db:seed:accounting
```

### Collections (Finance)

| Feature | What it does | Key rules |
|---|---|---|
| Capture | Outstation or parish officer records a collection: date, service, who counted, lines by category and how it was received (cash, M-Pesa, bank, cheque) | Works offline: entries are kept on the device and sent when the connection returns, each showing whether it is saved on the device, synced, submitted, verified or posted. A device reference makes sending twice harmless. The same unit, date and service is flagged as a possible duplicate; a batch the parish already has is never overwritten. Submitting needs a connection |
| Verification | The parish office checks each submitted batch against the deposit slip or M-Pesa statement, then verifies, returns it with a note, or posts it | Whoever captured or submitted a batch cannot verify it (enforced in the database). Verification records the deposit reference. Lines are frozen once submitted; a returned batch is corrected and submitted again. Batches are cancelled, never deleted, and every step is kept in the batch history |
| Posting | A verified batch becomes a posted journal in the parish books: money received by method against each category's account | Uses the posting mappings (Accounting > Chart of accounts > Posting mappings), never typed lines. A category tied to a restricted fund (e.g. building, charity) always posts to that fund (Canon 1267 §3). Money held for others (Peter's Pence) posts to a liability. The journal links back to the batch. Closed periods refuse it |
| Consolidation | Totals by unit and status, and by category and method, for a date range | Diocesan staff see every parish but cannot verify or post |
| Categories | The Diocese's collection categories and any fund each must go to | Categories are archived, never deleted |

Outstations have no expenditure capability. **Demo values to confirm:** the categories and mappings are demo configuration.

An existing demo database can get the collections demo data without a reset:

```powershell
npm run db:seed:collections
```

### Registry (Registration)

Every master record (unit, person, login, legal owner, financial entity, fund, vehicle, property, institution,
driver) is registered once and gets a registration number (e.g. `REG-VEH-00002`), an **owning unit** that answers for
keeping it right, and a named **steward**. The owning unit is not the legal or canonical owner, which stays a separate field.

- **Registered automatically.** A deferred database trigger registers every new master record when it is saved, so none
  can exist unregistered. The default owner is the record's home or custodian unit (the Diocese for vehicles, legal owners
  and logins); the default steward is that unit's parish priest, or the system administrator for the Diocese.
  ASSUMPTION: these defaults are for the Diocese to confirm. Either can be changed on the record, with a reason, and the
  change is kept in the registration history.
- **Traceable.** Registration > Registry lists every registered record. Each record's page shows everything that refers to it
  (trips, fuel, journals, custody and so on), its change history and its audit trail. Vehicle, property, institution
  and trip pages link back to their registrations. Every table declares how it traces back to Registration
  (`src/lib/registry/catalog.ts`), and a test fails if a new table doesn't.
- **Auditable.** The database writes a change log for every business table (insert, change and delete, with who made the
  change). Passwords and secrets are never copied into it, and nobody can write to or edit it, the app included. The
  migrator attaches the log to new tables automatically. **Traceability checks** confirms all of this stays true.
- **People** are registered once in People & users > People and reused by every module. Only what operations need is kept.

**Diocesan Super Administrator.** A role holding every permission, including live tracking and personal data. The account
in `.env` (`ADMIN_EMAIL`) is given it at seeding, and the migrator grants it any permission added later. Maker-checker rules
are enforced by the database and still apply: nobody approves their own records.

### Settings (role-based administration)

| Submodule | Features | Key rules |
|---|---|---|
| Profile | Diocese profile, branding (logo), locale & terminology | Logo: PNG/JPEG/WebP only, type checked from the file bytes, 512 KB max |
| Roles | Role matrix, assignments, delegations, security & MFA | Nobody can change a role they hold, assign themselves, or delegate to themselves |
| Permissions | Per-role permissions; per-person restrictions | Access administrators cannot hold money approval rights; privileged roles require MFA when it is switched on |
| Widgets | Dashboard panels per role | Display only: data access is still decided by permissions and scope |
| Rules & rates | Approval thresholds, statutory rates, document numbering | Versioned and effective-dated; a second person must approve (enforced in the database); statutory rates must cite their source |
| Integrations | M-Pesa, bank feeds, SMS, email, WhatsApp | Only non-secret settings and a secrets-manager reference are stored; secrets are refused |
| Audit trail | Filters, tamper check, CSV export | Viewing and exporting are themselves audited |

### Assets

| Submodule | Features | Key rules |
|---|---|---|
| Overview | Portfolio figures, map of every property and institution, expiring documents | Values are the latest valuation, not book value (that belongs to Accounting) |
| Properties | Register, valuations, leases & tenancies, title & documents, details page | Title holder (legal owner), books (financial entity) and custodian are separate fields. One title number, one property. Title gaps (allotment letter, sale agreement, no documents, disputed) are flagged. Valuations are never edited. The lease register is not rent invoicing (that belongs to Finance) |
| Schools, Health facilities, Other institutions | Register, compliance coverage, aggregate indicators, details page | Owner, sponsor, operator and reporting unit are separate fields. School-only and health-only fields (curriculum, KEPH level, beds, SHA status) are enforced per kind in the database. Indicators are counts per term, quarter or year, never student or patient records |
| Equipment & movables | Planned (Phase 4) | |

Documents (title deeds, licences, certificates) are never deleted or edited: a renewal is a new record that replaces the old one, which stays as history.
Registers, leases and indicators are never deleted either; their status changes instead. Parishes and institution administrators see only what reports
to their unit; diocesan read access does not grant edit rights.

An existing demo database can get the assets demo data without a reset:

```powershell
npm run db:seed:assets
```

### Fleet

| Submodule | Features | Key rules |
|---|---|---|
| Vehicles | Live map of Kenya, vehicle register and details, valuations, custody, tracking devices | Diocese controls the register, custody and insurance; parishes see only vehicles in their custody. Legal owner, books and custodian are separate fields. Custody, valuations and GPS positions are never rewritten. Live location is sensitive: only fleet roles see it, and viewing it is audited |
| Insurance | Overview, policies, renewals & expected premiums, claims, premium rates | Expected premium = approved rate × latest valuation (minimum premium applies) + extensions + training levy + PCF levy + stamp duty, every line shown. Rates are versioned, cite their source and need a second approver. Policies are cancelled, never edited, and cannot overlap. Whoever reports a claim cannot accept its settlement (enforced in the database) |
| Trips & logistics | Trip requests and approvals, trip log (start and finish with odometer readings), drivers and licences | The parish requests and logs; the parish priest (or vicar general for Curia vehicles) approves, and whoever requested a trip cannot approve it. Approval checks the driver's licence class, that insurance (and any required inspection) covers the whole trip, and that neither vehicle nor driver is already booked. Double booking and expired licences are refused by the database. A completed trip cannot change |
| Associations & leasing | Associations (CMA, CWA, PMC, YASA, Catholic Youth) and the vehicles they hold, leases and hire-outs, charges and receipts | See below |
| Fuel & servicing | Fuel log with km per litre and unusual fills flagged, servicing schedule and due list (by km or months, whichever comes first), inspection and documents (NTSA, speed governor, PSV, county permits) | Odometer readings across trips, fuel and services must agree in time order (a service has a date but no time, so it is compared with other days only). Fuel, service and document records are never edited or deleted: a wrong entry is voided with a reason, once. A price per litre outside KES 50 to 500 is refused as a likely misplaced decimal point |

**Tracking API.** The provider pushes positions to `POST /api/fleet/positions` with the diocese id in
`X-ChurchOS-Tenant` and `Authorization: Bearer <key>`; body `{ "positions": [{ "device_id", "recorded_at", "lat", "lng",
"speed_kph", "heading", "ignition" }] }`, at most 500 per call. The key stays out of the database: Settings > Integrations >
Vehicle tracking stores only `env://FLEET_TRACKING_KEY`, read from `.env`. A repeated device + timestamp is ignored. Map tiles
default to OpenStreetMap (with attribution); set `NEXT_PUBLIC_MAP_TILE_URL` for production traffic.

**Demo values to verify.** The seeded premium rates (e.g. 4% private comprehensive, minimum KES 37,500), training levy
(0.2%), PCF levy (0.25%) and stamp duty (KES 40) are placeholders. Replace them with the insurer's quotation and the current
IRA notices before relying on expected premiums.

**Demo values to verify (trips and upkeep).** Which licence classes may drive which vehicle (motorcycle A, car and pickup B,
lorry C, minibus and bus D1/D2/D3 by seats) and which documents each use requires (commercial: NTSA inspection; PSV: inspection,
speed governor and PSV licence) are assumptions to confirm against current NTSA rules and diocesan policy.

**Who holds a vehicle.** Custody is held by a unit (parish, outstation, office), by an **institution** (e.g. a school bus), or
nobody: **unallocated** (a new vehicle awaiting allocation, or the custodian died, was transferred or left the country).
An institution's vehicle answers to the unit the institution reports to, so that parish (its priest, fleet officer and
financial administrator) and the Diocesan Financial Administrator keep oversight. The parish financial administrator sees
the parish's vehicles and their insurance read-only, with no live locations. An unallocated vehicle returns to the Diocese and cannot be booked for trips (enforced by the
database). Fleet > Vehicles > Custody shows both lists. Custody history is never rewritten.

**Associations and leasing.** Diocesan and parish associations are registered once (`ASSOC-…` in the registry) and can be
recorded as a vehicle's custodian. The vehicle stays on the diocesan register, insured and inspected, and answers to the
association's unit, so the Financial Administrator (or the parish) keeps oversight. Leasing goes **both ways**. This is an
assumption, since the Diocese has not said which applies: the Diocese or a parish leases a vehicle *to* an association, and an
association *hires out* a vehicle it holds to another association, a parish or an outside party. A lease is numbered `LSE-…`,
requested by a fleet officer and approved by someone else (the Financial Administrator for diocesan vehicles, the parish priest
for parish ones); approval needs insurance in force for the whole period. The database refuses a lease that overlaps another
lease or an approved trip, and a trip while the vehicle is leased out. Handover and return record the odometer (checked against
trips, fuel and services); the charge is computed per day, per km, per month, fixed or free, plus any extras with a reason.
Deposits, payments and refunds carry an M-Pesa code or slip number and are voided rather than edited. A lease **closes only when
the money received equals the amount due**. **Demo rules to confirm:** a part day counts as a day; a month is 30 days and a part
month counts as a month. A closed lease is **posted to the books** of the unit it answers to by an accountant (see
*Posting to the books* below).

**Live map in the demo.** Seeded positions are a fixed snapshot, so after a day vehicles show "No signal 24h+" and nothing
moves until a tracking provider (or a test script) posts to the tracking API. The map needs `fleet.tracking.view` (fleet roles);
the tenant administrator sees a notice instead.

An existing demo database can get the fleet demo data without a reset:

```powershell
npm run db:seed:fleet
npm run db:seed:fleet-ops
npm run db:seed:custody
npm run db:seed:associations
```

### Welfare

The education and health of priests and seminarians, overseen by the Diocesan Financial Administrator.

| Submodule | Features | Key rules |
|---|---|---|
| Education | Students (priests furthering their studies and seminarians in formation, in Kenya or abroad), fees & expenses, scholarships & reports | A study programme names the institution, country, level, field and who funds it (the Diocese, an external scholarship, or both); a scholarship must name its sponsor and what it covers. One open programme per person. Reports expected by sponsors, the Bishop or the institution have due dates; overdue ones are flagged, and a received report cannot change |
| Health insurance | Cover register (every active priest and seminarian, gaps first), schemes, medical bills | Schemes are the public scheme, private insurers, a diocesan medical fund and overseas cover for students abroad, with the limits and premium in the Diocese's contract (no statutory rates assumed). Cover never overlaps per scheme and is ended, never rewritten. Only the bill, payee and amount are kept, never a diagnosis |

**Welfare expenses** (school fees, upkeep, accommodation, travel, visas, medical bills) are numbered `WEL-…` and kept in the
bill's own currency with the exchange rate used, so the KES amount is known. What the Diocese pays is requested by one person,
approved by another within their approval limit (above the Financial Administrator's limit, the Bishop decides) and paid by a
third, who records the reference; the database refuses the same person in two of those steps. Each expense carries the books
that pay it. What a sponsor or a scheme pays directly is recorded for oversight without approval. Opening a student's file or an
expense is audited (sensitive personal data). A paid expense is **posted to the books** by an accountant (see below).

**Posting to the books (welfare and leasing).** Like collections, these post through posting mappings set per books under
Accounting > Chart of accounts > Posting mappings, so nobody types journal lines. A paid welfare expense debits the account
for its category (in KES, at the bill's rate) and credits the account it was paid from; what a sponsor or scheme paid directly
is not posted. A closed lease debits the accounts its money came into, net of refunds, and credits lease income: one account
for vehicles the Diocese or a parish holds, another (with an optional fund) for vehicles an association holds, so the
association's money stays apart. Posting is a separate step, by someone who may post journals in those books (the Diocesan
or parish accountant); each record posts once, in an open period, and its journal links back to it. A posted journal is
corrected only by reversal. The church chart template now includes 2050 Association money held, 4065 Vehicle hire income,
5110 Clergy education & formation and 5120 Clergy medical care & insurance; the demo maps them in the Curia (and St. Joseph,
for leasing) books. An existing demo database can get them with `npm run db:seed:posting`.

Roles: the **Clergy Welfare Officer** keeps the records and raises expenses; the **Diocesan Financial Administrator** and the
**Bishop** approve; the **Diocesan Accountant** records payments; the Vicar General and auditors view. Parish roles see nothing here.

**Demo values to verify.** Exchange rates, scheme limits and premiums, and the people, institutions and sponsors are fictional.
An existing demo database can get the welfare demo data without a reset:

```powershell
npm run db:seed:welfare
```

## Stack

Next.js 15 (App Router, TypeScript) · Tailwind CSS 4 · PostgreSQL 17 (`postgres` driver, plain SQL
migrations) · Vitest. Modular monolith per blueprint §10.1.

## Palette (60 / 30 / 10)

| Role | Colour | Use |
|---|---|---|
| Main 60% | Ice blue `#E6F0FA` | Page background, cards |
| Secondary 30% | Ocean `#174A7C` | Header, sidebar, borders, headings, primary buttons, scrollbar |
| Accent 10% | Mint `#2FD3A0` | Active items, status dots, highlights |

Mint has low contrast on light backgrounds, so it is used as a fill with dark text, or as text only
on the dark Ocean surfaces.

## Setup (Windows)

Development uses PostgreSQL 17 from the `embedded-postgres` npm package, so there is nothing to
install system-wide and no admin rights are needed. Its data lives in
`%LOCALAPPDATA%ChurchOSpgdata`, outside this OneDrive folder, because OneDrive syncing a live
database can corrupt it. (Override with `PGDATA_DIR` in `.env`.)

1. Copy `.env.example` to `.env` and fill in the values (the file explains each one).
2. Install dependencies, then start the database in its own terminal and leave it running:

   ```powershell
   npm install
   ```

   ```powershell
   npm run db:start
   ```

3. In a second terminal, create the schema and demo data, then start the app:

   ```powershell
   npm run db:migrate
   ```

   ```powershell
   npm run db:seed
   ```

   ```powershell
   npm run dev
   ```

4. Open http://localhost:3000 and sign in with a demo account (below).

Run the tests (they use the separate `church_os_test` database and wipe it each run):

```powershell
npm test
```

`npm run db:reset` drops and recreates the development schema and demo data.

### Hosted database (Supabase)

The hosted database is a Supabase Postgres project (region eu-west-1, Ireland). Its connection
settings live in `.env.supabase.local` (never committed): `DATABASE_ADMIN_URL` (the `postgres` user
over the **session pooler**, port 5432), `APP_DB_PASSWORD`, and `DATABASE_URL` (the restricted
`churchos_app` user, written `churchos_app.<project-ref>` on the pooler). Values in that file take
precedence over `.env`, so the same scripts run against Supabase:

```powershell
npx tsx --env-file=.env.supabase.local scripts/migrate.ts
```

```powershell
npx tsx --env-file=.env.supabase.local scripts/seed.ts
```

Church OS does not use Supabase's Data API or its keys: the app connects to Postgres directly, under
row-level security. Migration 0015 removes the schema and object grants Supabase gives the API roles
(`anon`, `authenticated`, `service_role`), so nothing in `public` is reachable through the API even
with a project key. Migration 0016 hashes the audit chain with core `sha256()` because Supabase keeps
pgcrypto in a schema the app user cannot use. Never run `npm test` against Supabase: the tests wipe
the database they use.

### Changing the demo password

The built-in demo password is in the project code, so change it on any database others can reach. The
command asks for the new password (it is never shown or saved), sets it on every login ending in
`.demo`, and signs those logins out. Other logins are not touched. `demo:password` does the same locally.

```powershell
npm run demo:password:live
```

Running a seed script again can add new demo logins with the built-in password; run this again afterwards.

## Demo data (fictional)

Two dioceses: **Diocese of Murang'a** (with invented parishes, people and figures) and the fictional **Tumaini (Demo)**, the second used to prove
isolation. The demo password is set by `SEED_DEMO_PASSWORD` in `.env`, or the default in
`scripts/lib/seeder.ts`. Accounts in Murang'a (sign-in emails still end in `@mwangaza.demo`):

| Email | Role | Scope | MFA |
|---|---|---|---|
| `admin@mwangaza.demo` | Diocesan System Administrator | Whole diocese | Yes |
| `bishop@mwangaza.demo` | Bishop | Whole diocese | Yes |
| `dfa@mwangaza.demo` | Diocesan Financial Administrator | Whole diocese (view), KES 500,000 limit | Yes |
| `accountant@mwangaza.demo` | Diocesan Accountant | Diocesan Curia books only | Yes |
| `auditor@mwangaza.demo` | Auditor (read-only, 90 days) | Whole diocese | Yes |
| `priest.stjoseph@mwangaza.demo` | Parish Priest | St. Joseph Parish | Yes |
| `asst.stjoseph@mwangaza.demo` | (delegated parish priest authority, 14 days) | St. Joseph Parish | Yes |
| `finance.stjoseph@mwangaza.demo` | Parish Financial Administrator | St. Joseph Parish | Yes |
| `finance.holyfamily@mwangaza.demo` | Parish Financial Administrator | Holy Family Parish | Yes |
| `kambi@mwangaza.demo` | Outstation Collection Officer | Kambi Outstation only | No |
| `fleet@mwangaza.demo` | Diocesan Fleet / Asset Officer | Whole diocese | Yes |
| `welfare@mwangaza.demo` | Clergy Welfare Officer (studies, scholarships, medical cover; requests welfare expenses) | Whole diocese | Yes |
| `fleet.stjoseph@mwangaza.demo` | Parish Fleet / Operations Officer (requests and logs trips, fuel and servicing; the parish priest approves trips) | St. Joseph Parish (and its outstations) | Yes |
| `institutions.stjoseph@mwangaza.demo` | Institution Administrator (compliance and indicators) | Works reporting to St. Joseph Parish | No |
| `accounts.stjoseph@mwangaza.demo` | Parish Accountant (prepares journals; the parish priest approves) | St. Joseph Parish books | Yes |
| `collections.stjoseph@mwangaza.demo` | Outstation Collection Officer (parish Masses; the parish office verifies) | St. Joseph Parish and its outstations | No |

Privileged accounts are asked to set up an authenticator app on first sign-in.

Mto Outstation moved from St. Monica to Holy Family on 1 June 2026, which shows that history is kept.

## Project layout

```
db/migrations/        SQL migrations (schema, RLS, triggers, functions)
scripts/              migrate / seed CLIs and their shared libraries
src/lib/modules.ts    the 12 modules, their submodules and features (tabs)
src/app/(app)/        signed-in pages: one folder per module, _sections/ holds tab content
src/app/login, mfa/   sign-in and two-step verification
src/components/shell  header, sidebar, app shell
src/lib/db.ts         withTenant(): every tenant query runs with app.tenant_id set
src/lib/rbac/         permission + role catalogue, scoped authorisation
src/lib/auth/         passwords, sessions, MFA, encryption
src/lib/audit/        audit logging
tests/                isolation and authorisation tests
```

## Non-negotiable rules

See the blueprint and `church-os-build-rules`. In short: tenant_id + RLS everywhere; never merge
tenant, org unit, legal owner and financial entity; effective-dated history, never rewritten; no
hardcoded allocation percentages or statutory rates; maker-checker; no hard deletes of posted or
audit data; money as integer minor units; Africa/Nairobi and KES by default.

## Open decisions (blueprint §15)

Demo values stand in for D-01 (hierarchy), D-02 (owners and financial entities), D-04 (funds),
D-07 (accounting basis, shown as "to confirm"), and D-08 (role permissions and approval limits).
All of these are configuration that a real Diocese must validate.

# Remote Shop Control System
## V1 Product & Engineering Specification

**Status:** Ready for V1 specification baseline
**Owner:** AVYL Digital Labs
**Scope:** One retail shop in the Eastern Cape, operated locally by a worker and managed remotely by its owner in Bloemfontein
**Specification principle:** This document defines product behavior and engineering constraints. It does not lock a specific framework, cloud provider, database vendor, or repository layout.

---

## 1. Product summary

The Remote Shop Control System gives the owner a reliable, auditable view of a small shop she cannot observe in person every day. It records what was sold, how it was paid for, what stock should remain, what cash should exist, what was spent, what was banked, what customers owe, and where recorded and physical totals differ.

V1 serves one shop with approximately 35 physical products, one primary worker, and an owner who needs remote oversight. It consists of two role-focused experiences:

- **Worker App:** a simple, visual, offline-capable tool for running the shop on an Android tablet.
- **Owner Dashboard:** a responsive view for reviewing activity, managing products and rules, investigating exceptions, and understanding the business remotely.

The system is an operational control and record-keeping product. It is not a general-purpose enterprise POS or a replacement for formal accounting software.

### 1.1 Outcomes

V1 is successful when:

1. The worker can continue recording ordinary sales during temporary connectivity loss and can tell whether records are waiting to sync.
2. The owner can review sales, stock, cash, expenses, deposits, customer credit, and discrepancies from a remote device.
3. Recorded stock and cash changes have traceable causes; completed transactions cannot silently disappear or be rewritten.
4. Daily closing captures a blind count of every active physical product and a physical cash total, then shows variances.
5. The worker can complete routine shop actions quickly with minimal typing and without access to owner-only pricing or configuration controls.
6. The product can be configured for the shop's real units, prices, suppliers, credit rules, banking routine, and starting balances before launch.

---

## 2. Users and operating context

### Owner
Lives in Bloemfontein and manages the Eastern Cape shop remotely. The owner needs a trustworthy operational picture and control over product prices, business rules, suppliers, user access, and customer credit policy.

### Worker
Runs the shop on an Android tablet. The worker records sales, payments, receipts, expenses, credit activity, counts, cash close, and deposits. V1 has no separate Helper role. Anyone who receives system access must use an attributable individual account.

### Environment
The tablet has Wi-Fi and SIM connectivity, but either connection can fail. Electricity is considered reliable. Sales cannot depend on a live network round trip. The system should work well on a tablet and remain usable by the owner on a phone or laptop.

---

## 3. V1 scope

### Included

- Secure owner and worker sign-in, shop membership, and role-enforced permissions.
- Shop opening and closing records.
- Visual product catalogue and fast sale entry.
- Cash, card, customer-credit, and mixed payment allocations.
- Digital-service sales for airtime, electricity, and betting vouchers sold through the Flash machine.
- Product price and cost history; owner-controlled standard prices; explicit discounts.
- Stock ledger, purchase records, in-transit stock, goods receipt, local emergency purchases, stock loss/damage, repacking/conversion, daily blind counts, and discrepancy review.
- Supplier records, purchase evidence, supplier spend, purchase-price history, and transport costs.
- Customer credit accounts, partial repayments, balances, ageing, eligibility, and owner visibility.
- Cash movement records, daily reconciliation, expenses, petty cash target, bank deposits, and deposit-slip evidence.
- Same-day sale correction and exceptional linked refunds, with immutable audit history.
- Offline-capable Worker App, durable local transactions, retry-safe synchronization, and visible sync status.
- Owner dashboard, operational reports, low-stock and exception notifications, and audit history.
- Shop rules/policy page maintained by the owner and visible to the worker.
- Initial configuration and migration of products, suppliers, opening stock, and optionally existing customer balances.

### Explicitly out of scope

- Multiple branches, e-commerce, loyalty programmes, payroll, complex HR, accounting-suite replacement, tax filing, demand forecasting, barcode hardware, receipt printers, dedicated on-premises servers, sophisticated supplier ordering, and direct Flash-machine integration.
- Native iOS or Android applications; V1 uses a Progressive Web App (PWA).
- Customer-facing printed receipts. Every sale still has an internal digital record.
- Routine returns processing. Refunds are exceptional and linked to the original sale.
- A separate Helper role or Helper Mode. The base UI should nevertheless favor imagery, large controls, and minimal text. If real usage later requires independent helper access, that is a later product decision; anyone given access must have an attributable individual account.

---

## 4. Core domain rules

### 4.1 Product and unit behavior

The catalogue must support configurable product behavior rather than special-case screens for each item:

- **Stocked goods:** purchased and sold in the same base unit.
- **Measured goods:** for example paraffin, bought and sold by litre, with fractional quantities only if the shop requires them.
- **Bulk and repacked goods:** purchasing in one unit and producing saleable units through an explicit conversion/repacking action. The conversion records source quantity consumed, output quantity produced, actor, time, and any loss. It must not silently create stock.
- **Digital services:** airtime, electricity, and betting vouchers. These are sale lines with revenue and cost/markup information but no physical stock movement.

Each physical product has a base unit, active state, standard selling price, cost basis, optional image, category, and configurable low-stock threshold. Actual product units, fractional precision, and conversion recipes are deployment/configuration inputs to confirm against the shop catalogue. A conversion transfers the value assigned to consumed input into its output and records declared loss separately; the same cost cannot remain assigned to both consumed input and produced output. The exact costing algorithm is an architecture decision.

### 4.2 Sales and pricing

- A sale contains one or more line items and one or more payment allocations.
- The transaction records the actor, business day, local time, line quantities, unit prices, discounts, and cost basis used for the transaction.
- Prices and cost basis are snapshotted on the sale line. Later catalogue edits do not alter historical transactions or reported historical margins.
- Only the owner can change standard prices and business pricing rules.
- Worker discounts use an explicit discounted-sale action under an owner-controlled policy. The action preserves catalogue price, actual selling price, discount amount, actor, and transaction history. It does not modify the catalogue price or create a general promotion engine.
- V1 does not integrate with the external card terminal. The worker must process the amount on that terminal and explicitly confirm in the Worker App that the terminal showed an approved transaction before a card allocation can complete a sale. A declined, cancelled, unavailable, or uncertain terminal transaction is not recorded as a successful card payment; the worker may choose another valid payment method or cancel/modify the pending sale. App internet connectivity and terminal connectivity are separate. V1 does not claim automated terminal or bank verification.
- Cash increases expected shop cash. Card counts as a sale payment but not physical till cash. Credit increases the selected customer's receivable. A mixed sale allocates exact amounts across payment methods; allocation totals must equal the sale total.
- Monetary values use an exact representation suitable for South African rand and cents; binary floating-point arithmetic must not be used for money.
- A sale must be committed as one logical operation: its header, lines, allocations, and resulting stock, cash, and credit effects must either all be accepted or none be accepted.
- Card payment confirmation is required whether the Worker App is online or offline. A pending sale with unconfirmed card tender is not a completed sale and must not create sale, stock, cash, or card-payment ledger effects.

### 4.3 Inventory

Inventory is an explainable movement ledger, not an editable quantity field. Movements include opening balance, receipt, sale, return/restoration, damage, expiry, repacking conversion, count adjustment, and correction/reversal. Each movement records product, quantity and unit, source event, actor, time, and relevant reference.

- Stock purchased by the owner before travel is recorded as purchased/in transit and is not available for sale until physically received at the shop. A purchase line may be received across one or more receipt events; only the quantity physically received becomes available, and the remaining quantity stays in transit/unreceived.
- Purchase payment and physical receipt are distinct events. Paid-but-unreceived stock remains in transit and is not saleable. Merchandise purchase cost is recorded against purchase lines; transport is separately recorded and visible in expense reporting and relevant profitability views. Supplier evidence is linked to the purchase. Worker-entered emergency purchases become shop stock only when physically received, with payment source and evidence recorded where available; cash payment reduces physical cash, and non-cash payment does not. Emergency purchase cost and any related transport remain traceable without treating receipt itself as a second cash outflow.
- A physical count never silently overwrites expected stock. A discrepancy creates a pending variance; it does not change expected inventory. Only the owner may approve or reject the resulting adjustment. An approved adjustment creates a movement linked to the count, variance, and approval.
- The tablet's local expected-stock projection starts from the latest synchronized authoritative position and includes locally accepted pending stock-affecting operations. If a proposed sale exceeds that local quantity, the Worker App warns the worker. It does not block a legitimate physical sale solely because software expects insufficient stock; the worker may proceed after acknowledging the warning. The sale remains a real sale during synchronization and is not rejected or rewritten solely because expected stock was insufficient. The resulting negative expected-stock position remains traceable and flags the product for reconciliation. Later receipts, corrections, counts, or owner-approved adjustments may explain it. The system must not fabricate a receipt to prevent a negative expected quantity.
- Current quantity is derived from the movement history or a rebuildable projection; the ledger remains the source of truth.
- Inventory valuation must disclose its cost basis and be labeled as an estimate when costs are incomplete.

### 4.4 Daily stock count

At close, the worker enters Closing Mode and counts every active physical product. Ordinary sale entry, stock receipt, and conversion are paused so movements cannot race the final count. The entry flow is blind: it must not reveal expected quantities before submission. Expected quantity is the ledger balance at the count's recorded effective time when Closing Mode began. After submission, the worker and owner can see expected quantity, counted quantity, and variance. If trading must resume before completion, the count is paused and invalidated for final reconciliation; a new Closing Mode count begins after trading stops, using the then-current ledger balance. No movement during a paused/invalidated count is hidden or assigned to the count. The count records its business-day session, effective time, actor, completion state, and per-product values. Digital services are excluded. A resulting adjustment remains pending until owner approval and references the count result.

V1 requires a full daily count. The worker records the count but cannot apply its adjustment. The owner reviews and approves or rejects each proposed stock adjustment with a reason; unresolved variances remain visible and do not alter stock.

### 4.5 Cash, close, and deposits

Cash is recorded through a ledger and reconciliations. Each cash period opens with opening physical cash: for the first period this is the configured opening float; subsequently it is the prior period's worker-entered counted cash (actual cash carried forward), adjusted only by explicitly recorded movements between periods. Expected cash is opening physical cash plus cash sales and cash credit repayments, less cash refunds, cash-paid expenses/emergency purchases, and actual bank deposits recorded during that period, plus/minus other explicitly recorded physical cash movements. Card receipts and expected deposits are excluded. The close preserves expected cash, counted cash, and variance (counted minus expected). The counted amount is the actual physical cash basis for the next period; the prior variance remains permanently attached to its reconciliation and is not erased by carry-forward.

- The worker enters the total physically counted cash; no denomination-counting UI is required.
- The system preserves expected amount, counted amount, variance, actor, and time. The worker cannot edit the expected amount to force a match.
- The normal retained petty-cash target is **R150**. The bankable amount is a calculated expectation from actual physical cash available immediately before banking, less the retained-cash target, floored at zero; cash expenses already reflected in that available amount are not deducted again. It is an expectation only and does not reduce physical cash.
- Cash banking normally occurs on **Wednesdays and Saturdays**. An actual deposit is recorded against the cash period/business-day session it draws from. Physical cash leaves shop custody only when the actual deposit is recorded; that actual amount is a cash-ledger outflow. If expected deposit is R2,000 and actual deposit is R1,950, the outflow is R1,950 and the R50 difference is a deposit variance. The system accepts deposit-slip evidence linked to the actual deposit. An actual deposit is reflected once in the applicable cash reconciliation and is not also subtracted as a separate expected deposit at close.
- Permitted offline cash-affecting activity updates the tablet's local expected-cash projection immediately, including cash sales, cash-paid expenses, till-funded emergency purchases, cash credit repayments, permitted cash refunds, and actual physical bank deposits. These records remain visibly pending until server acknowledgement; synchronization must reconcile each once without duplicating its effect. The local projection distinguishes pending from server-synchronized activity.
- A cash or deposit discrepancy remains visible and is not auto-corrected. An authorized explanation or adjustment is a separate record. Closing cash, carried-forward actual cash, retained-cash target, expected bankable amount, actual deposit, and deposit variance are separately inspectable and traceable to movements.

### 4.6 Expenses and purchases

An expense records amount, category, description, payment source, actor, time, and optional evidence. A cash-paid expense reduces expected physical cash. An expense associated with purchasing stock is linked to the purchase where appropriate. Transport is separately visible from the merchandise cost while included in expense reporting and relevant profitability views.

Supplier purchases record supplier, date, lines, ordered quantities, unit costs, each receipt event and quantity, evidence, creator, transport cost, and logistics status. Purchase line history is the source of purchase-price history. Supplier purchases are normally paid immediately; supplier-credit workflow is out of scope. Reports distinguish cash/payment date from receipt date and show paid-but-unreceived quantity as in transit rather than available inventory.

### 4.7 Customer credit

Credit is limited to known, registered customers. Initial configured policy:

- Maximum outstanding balance: **R200 per customer**.
- Repayment term: **90 days**.
- Partial repayments are supported.
- The customer profile includes name, surname, phone number, and South African ID number. V1 retains the ID number for registered credit customers as an owner-required credit-control field. V1 does not store photographs or digital copies of ID documents. During registration, the worker may inspect an original ID or copy; the system records that identity was verified, verification time, and verifying actor.
- A customer may use mixed payment, such as cash plus credit, within policy.
- Worker and owner may approve credit sales only while online, if the customer is registered and eligible. The R200 limit applies to the resulting outstanding credit balance after the proposed transaction; only the credit-funded portion of a mixed payment counts toward it. The owner receives notification of credit activity and approvals.
- Balances, purchases, repayments, corrections, and opening balances are represented as ledger entries, not manually overwritten totals.
- Ageing is based on each unpaid credit obligation and its remaining amount, not merely the customer's most recent transaction.

Each individual credit amount is due 90 calendar days from the date that amount was created. An unpaid obligation past its due date makes the customer overdue and blocks new credit for 90 calendar days from the first overdue date. Repayment reduces the oldest outstanding obligation first (FIFO). Repayment during the ban does not remove it early. When the ban period ends, eligibility is recalculated using the current balance and all other credit rules. For migrated balances, preserve known original dates for ageing. Amounts with unknown dates are represented as legacy opening balances, not as new credit issued on migration day; the business configuration must provide a cutover due date or explicitly select the ageing treatment for those balances.

ID numbers are sensitive personal information. Workers may see only identity details required to register or serve credit customers; the owner has appropriate business access. Server-side authorization protects sensitive reads and writes, including direct service/API requests. Cached sensitive data must be cleared or rendered inaccessible after sign-out or access revocation, according to the eventual architecture. Evidence upload and read access is authorization-controlled. V1 does not store ID-document images. Retention implementation and exact privacy mechanics remain architecture and legal/operational decisions; applicable obligations and retention policy must be confirmed before launch.

### 4.8 Corrections, discounts, and refunds

- Completed sales are never deleted. Corrections create linked reversal/correction records and audit events.
- Same-business-day worker corrections are allowed and always audited; they do not require a mandatory free-text reason. Completed transactions are never deleted. Where practical, a correction is represented as a linked reversal plus corrected replacement, preserving the original transaction and all affected ledger effects. A targeted correction is permitted only when it produces equally explicit linked effects.
- Corrections may address item, quantity, or payment method. Each correction adjusts only the relevant ledgers; changing cash to card changes payment and cash effects but not stock. After a business day is closed, ordinary worker corrections are not allowed. Closed-day corrections require an owner-controlled adjustment/reversal workflow with a reason and authorization.
- An exceptional refund must reference the original sale and cannot exceed the remaining refundable amount. It must reverse the relevant original payment-method effects. If the original amount was credit-funded, the refund reduces the outstanding credit obligation rather than creating fictional cash. Partial refunds are supported only where resulting payment, credit, and stock effects remain explicitly traceable. Related stock must be classified as returned to sellable stock, damaged, expired/written off, or not returned.

### 4.9 Digital services and profit

Flash-machine activity is manually recorded per sale; V1 does not integrate with the Flash device. Digital service lines contribute to sales and payment totals but do not change physical stock. The owner records an underlying service cost or markup basis so gross profit can be estimated.

Reports define **revenue** as net completed sales after relevant refunds, with assumptions stated. **Estimated gross profit** is revenue less recorded/snapshotted cost of goods or services, adjusted for relevant discounts and refunds according to approved transaction records. **Recorded expenses** are explicit expense records, including transport where appropriate. Damage, expiry, and approved count loss remain separately visible and do not disappear into ordinary merchandise purchasing. **Estimated operating result** is estimated gross profit less recorded operating expenses and other included loss categories. It must not be labelled “net profit”. Reports disclose incomplete or missing cost assumptions.

### 4.10 Business-day session

The shop timezone is **Africa/Johannesburg**. A business day is an explicit operational session with lifecycle **OPEN → ACTIVE → CLOSING → CLOSED**, not a midnight-to-midnight date range. Opening creates the session and establishes its opening physical cash from the configured initial float or the prior session's counted cash, plus explicitly recorded intervening movements. **OPEN** means the session has been created and prepared; **ACTIVE** means ordinary shop operations are enabled; **CLOSING** means final count and reconciliation are in progress; **CLOSED** means the session is complete, including any explicitly authorized close exception. The tablet may progress its local session lifecycle while offline, and only one local session may be open at a time. Only an ACTIVE session permits ordinary sales. During CLOSING, ordinary sales are paused according to the final-count rules. After CLOSED, ordinary sales are not permitted; a new session must be explicitly opened before trading resumes. A complete, permitted close may be recorded locally while offline; an incomplete close or unresolved issue requiring an owner-authorized exception cannot be finalized without that authorization. Only one session may be OPEN, ACTIVE, or CLOSING at a time on the server as well. The session may continue after midnight; midnight does not close it or reassign transactions. Each operation is permanently assigned to the session in which it was created locally, and synchronization later preserves that session and creation time.

Closing Mode pauses ordinary sale entry, receipts, and conversions while final stock count and cash reconciliation are performed. If trading resumes, the in-progress count is paused and invalidated for final reconciliation; a fresh count is required after trading stops. A worker cannot silently bypass required close steps. Unsynced operations do not by themselves prevent a complete local close; they remain queued and retain the session identity. If required work is incomplete or an issue remains unresolved, only an explicit owner-authorized close exception can close the session. The exception records the authorizing owner, timestamp, reason, and incomplete or unresolved items. A late sync never moves an operation to a different session. The server validates session-transition chronology during synchronization and preserves legitimate local assignments; an invalid transition is retained for resolution rather than silently reassigned. The exact representation of lifecycle state and synchronization is an architecture decision, subject to these product rules.

---

## 5. Roles and authorization

Permissions are enforced in both the user interface and the trusted server/data layer. Hiding a control in the UI is not authorization.

| Capability | Owner | Worker |
|---|---:|---:|
| View shop activity, sales, stock, cash, credit, reports, and audit history | Yes | Operational views only |
| Create sales, record payments, repayments, expenses, counts, close, and deposits | Yes | Yes |
| Correct same-day sales | Yes | Own sales, same business day |
| Change standard prices and business rules | Yes | No |
| Manage suppliers, catalogue, users, thresholds, and notifications | Yes | No |
| Create/receive purchases and record emergency stock | Yes | Emergency purchase and physical receipt |
| Review and approve/reject stock adjustment after a count | Yes | No |
| Edit or delete a completed transaction or ledger event | No silent edits/deletes | No |
| Adjust a closed business day | Authorized adjustment workflow | No |

Owner and worker access must be attributable to individual accounts. Shared credentials are not acceptable. A worker may correct their own sales during the same business day, but cannot correct closed-day transactions or apply stock adjustments.

---

## 6. Offline and synchronization requirements

Offline-first behavior is foundational for the Worker App.

- The installed PWA keeps the catalogue, last successfully synchronized prices, required operational configuration, and only the customer data needed for permitted operations locally available. New credit sales are not permitted offline, and the worker interface clearly states that new credit requires connectivity. Cash and card sales may continue offline. Credit repayments are queued offline as append-only repayment activity with stable operation identity and no destructive allocation of server obligations; final allocation is made against the authoritative server ledger using FIFO when synchronized.
- Offline-capable worker actions are: opening a business-day session; cash sales; card sales after the worker explicitly confirms external-terminal approval; expenses; emergency stock purchases; physical stock receipts; credit repayments; stock counts; entering Closing Mode; completing a permitted local close; recording an actual bank deposit; and eligible same-business-day corrections of locally available transactions. Each action is durably recorded locally, receives a stable operation ID, updates the appropriate local operational projection where applicable, and remains queued until server acknowledgement. The UI clearly distinguishes locally recorded/pending activity from synchronized activity. An action requiring server-current information that is unavailable must not be presented as final. New customer credit sales are never permitted offline.
- A sale must be saved durably on the tablet and confirmed to the worker without waiting for the network.
- Every locally created operation has a stable unique ID before synchronization. The server rejects duplicate application of the same operation, including retries after timeouts or app restarts.
- Sync is ordered where business dependencies require it and records a clear state: **Synced**, **Waiting to sync**, or **Needs attention**. Failed operations remain available for retry and are not silently discarded.
- The worker can see the count and age of unsynced operations. The app warns and blocks risky actions such as sign-out or local reset while unsynced activity exists, except through an explicit recovery/override flow that records the risk. Offline records are locally durable but are not remotely backed up until server acknowledgement. If the tablet is lost or destroyed before upload, remote recovery is not guaranteed. The PWA must state this limitation clearly; its storage and recovery mechanisms are architecture decisions.
- The tablet maintains local expected stock from the latest synchronized authoritative position plus locally accepted pending stock-affecting operations. When a proposed sale exceeds local expected quantity, it warns the worker; the worker may proceed after acknowledging the warning if the goods are physically present. The sale is a real transaction and is not silently rejected or rewritten during synchronization solely because expected stock was insufficient. Negative expected quantity remains traceable and flags the product for reconciliation. The system must not fabricate stock receipts to avoid a negative position.
- The tablet may progress its local business-day session while offline. Only one local session may be open at a time. Operations keep the session in which they were created locally, including after late synchronization; the server validates transition chronology and does not reassign valid operations based on receipt time. Ordinary sales are paused during CLOSING and blocked during CLOSED until a new session is explicitly opened. A permitted complete close may be queued locally; an incomplete close requiring owner authorization cannot be presented as closed without that authorization.
- The Worker App's internet status does not indicate external card-terminal status. A card-funded sale completes only after explicit worker confirmation that the external terminal showed approval. Declined, cancelled, unavailable, or uncertain tender does not create a completed card allocation. The worker may choose another valid tender or cancel/modify the pending sale. V1 does not verify terminal approval automatically.
- Permitted offline cash-affecting operations immediately update the local expected-cash projection: cash sales, cash-paid expenses, till-funded emergency purchases, cash credit repayments, permitted cash refunds, and actual bank deposits. Their pending status remains visible, and server synchronization applies each effect once. Offline repayment remains pending until the server authoritatively allocates it FIFO to current obligations.
- Server-side processing validates permissions, business rules, references, and idempotency before applying an operation. Related sale effects are committed atomically.
- Offline sales preserve the price and other transaction snapshots shown and charged at creation; synchronization never rewrites the historical transaction to a newer catalogue price. The owner-set price applies on the device once updated configuration synchronizes. Stale product configuration, discount policy, or customer/credit policy is evaluated against server rules: a valid historical transaction snapshot may be accepted; an invalid operation is rejected with its original local record retained; an operation requiring investigation is marked **Needs attention** with a resolution path. The system never silently mutates an original operation. New offline credit is blocked, so stale customer credit balances cannot authorize offline credit sales.
- Concurrent edits to master data use explicit conflict handling. Business activity is append-oriented; the client must not resolve a conflict by overwriting ledger history.
- The owner dashboard is primarily online. It must identify the last successful synchronization time so remote data is not presented as current when it is stale.

Offline support must be tested on the target Android tablet, including prolonged disconnection, browser/app restart, duplicate retry, reconnection, and recoverable sync failure.

---

## 7. Logical information model

The implementation should preserve these domain concepts, regardless of physical schema:

- **Business, shop, membership, user, role, device, and business-day session** with lifecycle and local creation time.
- **Product/service, category, unit, price/cost history, conversion definition, and low-stock configuration.**
- **Supplier, purchase, purchase line, partial logistics/receipt events, and evidence reference.**
- **Sale, sale line, payment allocation, discount, correction/refund reference.**
- **Inventory movement, stock-count session, and stock-count item.**
- **Cash movement, cash reconciliation, expense, bank deposit, and deposit evidence.**
- **Customer, credit obligation/ledger entry, repayment allocation, eligibility/ban state, and legacy opening balance with explicit ageing treatment.**
- **Audit event, notification, synchronization operation, and protected media/evidence metadata.**

Ledger and transaction records should be append-only from normal application flows. Derived balances and dashboard summaries must be reproducible from source records. Evidence files should be stored separately from transactional records with access-controlled references and metadata.

---

## 8. Owner and worker experiences

### Worker App

Primary actions: **Sell**, **Receive Stock**, **Expense / Emergency Purchase**, **Credit Customers**, **Stock Count**, **Bank Deposit**, **Close Shop**, and **Shop Rules**. Offline-capable actions include opening a business-day session, cash sales, card sales after explicit external-terminal approval, expenses, emergency stock purchases, physical stock receipts, credit repayments, stock counts, entering Closing Mode, completing a permitted local close, actual bank-deposit recording, and eligible same-business-day corrections of locally available transactions. Each is recorded durably on the tablet with a stable operation ID, updates the appropriate local operational projection, and remains queued until server acknowledgement. The UI distinguishes pending local activity from synchronized records. New customer credit sales require connectivity and are clearly identified as unavailable offline. If an action depends on server-current information that is unavailable, the app must not present it as final.

The sales flow uses large touch targets, visual product selection, clear quantity controls, minimal typing, and an obvious payment allocation. It should expose connection/sync status without technical jargon. Avoid accounting terminology in operational flows.

Closing is a guided sequence: enter Closing Mode, complete the blind count of all active physical products, enter total physical cash, review expected versus actual amounts and variances, record relevant notes or actual deposit details, then close the business-day session. Closing Mode pauses ordinary sale entry, receipt, and conversion. A count paused because trading resumes is invalidated for final reconciliation and must be restarted after trading stops. A worker cannot silently bypass required steps. Unsynced activity may remain queued when all required close work is complete and a permitted local close is recorded. If required work or unresolved issues prevent close, only an explicit owner-authorized close exception can close the session; the exception records what was incomplete or unresolved, the authorizing owner, time, and reason. Only one business-day session may be OPEN, ACTIVE, or CLOSING at a time. The business timezone is Africa/Johannesburg. A session is an explicit operational period and may continue after midnight; midnight alone does not close or reassign it. Transactions belong to the session in which they were created locally, even when synchronized later. After CLOSED, ordinary sales are blocked until a new session is explicitly opened.

### Owner Dashboard

The landing view prioritizes what was sold, sales totals, estimated stock value, cash position, revenue, and estimated profit. It also surfaces actionable exceptions: cash and stock discrepancies, low stock, credit nearing due date or overdue, purchases in transit, deposit status, and sync freshness.

Every important summary should drill into its supporting transactions or ledger entries. Notifications should be reserved for shop opened/closed, cash discrepancy, low stock, deposit recorded, credit activity, and other owner-configured critical exceptions. Routine sale-by-sale activity is visible in the dashboard without generating notification overload.

The owner maintains the shop rules/policy page. V1 stores and displays shop guidance; it is not an HR or disciplinary case-management system.

---

## 9. Reporting and notifications

Reports are derived from source transactions and ledgers, not separately edited totals.

- **Daily:** sales and transaction totals by payment method; expenses; expected/counted/carried-forward cash and variance; stock-count variances; expected and actual deposits with variance; credit activity; sync state.
- **Weekly:** revenue, estimated gross profit, expenses, best-selling products, purchases, and cash/stock variance trends.
- **Monthly:** revenue trend, estimated profit with assumptions, stock valuation, category performance, supplier spend, and expense breakdown.

Low-stock alerts use owner-configured product thresholds. Opening/closing and exception notifications include shop, business date/time, relevant amount or product, and a link to supporting detail. Repeated alerts for the same unresolved exception should be deduplicated or grouped.

---

## 10. Security, privacy, and reliability

- Use secure authentication and enforce least-privilege authorization at every trusted boundary.
- Protect customer identifiers, phone numbers, financial records, and uploaded evidence in transit and at rest. Customer South African ID numbers are required sensitive fields; do not store ID-document images. Workers see only identity details needed to register or serve credit customers, and the owner has appropriate business access. Server-side authorization protects sensitive reads and writes; hiding UI controls is insufficient. Cached sensitive data must be cleared or inaccessible after sign-out or access revocation under the eventual architecture. Evidence upload and read access is authorization-controlled.
- Do not place secrets in the client application or repository. Keep operational logs useful for diagnosis while excluding unnecessary sensitive customer data.
- Record security-relevant and financially meaningful actions in an audit history with actor, event, timestamp, affected record, original record reference, correction/reversal reference, before/after values or affected ledger effects, authorization where required, and reason where required. Same-day worker correction needs no free-text reason but always has system-generated audit linkage.
- Establish backup, restore, and retention procedures before live use. The owner must be able to retrieve business records and evidence if a device is lost or service changes.
- The system must not report an offline transaction as synchronized until server acknowledgement is received.
- The product must clearly distinguish zero from unavailable, incomplete, stale, or estimated financial information.
- Before launch, confirm applicable privacy obligations and retention policy for customer identity data and evidence with the business owner.

---

## 11. Acceptance criteria

V1 is ready for shop acceptance when all of the following are demonstrated with realistic data on the target Android tablet and owner devices:

1. A worker opens a business-day session; only one session can be active at a time. A session can cross midnight, and transactions created locally remain assigned to that session after late synchronization.
2. A worker records cash/card/credit and mixed-payment sales while online and sees the local result immediately. New credit attempted offline is clearly blocked; cash and card sales remain available.
3. Each sale's payment, stock, cash, and credit effects are applied exactly once. An induced failure midway through server processing leaves no partial ledger effects; duplicate retry does not duplicate effects.
4. An offline sale created at the last synchronized price retains that price after a newer owner price synchronizes. Stale or invalid policy/configuration produces accepted snapshot, rejection, or Needs Attention as specified, never silent mutation.
5. A disconnected tablet records sales, survives app restart with queued operations, reconnects, and synchronizes without lost or duplicated records. Unsynced count/age is visible, and risky sign-out/reset warns or blocks.
6. A worker cannot change standard prices, delete completed transactions, erase movements, bypass server authorization, or alter calculated expected cash through UI or direct service/API requests.
7. Same-day worker correction preserves the original, links reversal/corrected effects, and records actor/time/audit details. Closed-day correction is owner-controlled and auditable.
8. A refund cannot exceed the remaining refundable amount, references its sale, and correctly handles cash, card, credit, and supported mixed-payment cases. Credit-funded refund reduces the obligation; returned goods are classified sellable, damaged, expired/written off, or not returned.
9. Blind count hides expected stock until submission, covers every active physical product, and produces a variance against the defined ledger state. Attempted sale/receipt/conversion during Closing Mode is paused or refused. Trading resumption invalidates the in-progress final count; a new count is required. Owner approval applies or rejects an adjustment linked to the count; pending variance does not change expected stock.
10. Cash close preserves expected, counted, variance, and carried-forward actual cash. A shortage or overage remains on the prior reconciliation after the next session opens from actual cash.
11. A Wednesday/Saturday deposit shows an expected amount without reducing cash. Recording an actual deposit reduces shop custody by exactly that amount, links the cash period and deposit-slip evidence, and leaves any expected/actual difference explicit (for example, expected R2,000 and actual R1,950 records R1,950 outflow and R50 variance).
12. Partial purchase receipt across multiple events makes only physically received quantities saleable; remaining quantity stays in transit. Payment and receipt dates/effects remain distinct.
13. Conversion/repacking consumes input quantity and value, allocates value to output, and records declared loss separately; value is not duplicated. Damage, expiry, and approved count loss remain separately visible.
14. Credit mixed payment near the R200 limit evaluates only the credit-funded portion and resulting outstanding balance. Tests prove due-date ageing, overdue ban, no early ban removal after repayment, FIFO partial repayment, and eligibility recalculation at ban end.
15. Known-date migrated credit uses original dates; unknown-date legacy opening balances use the configured cutover due date or explicit ageing treatment, not a fabricated migration-date sale.
16. Digital-service sales affect revenue/payment totals without physical inventory. Revenue, estimated gross profit, recorded expenses, losses, and estimated operating result are reproducible from supporting records and disclose missing cost assumptions.
17. Owner summaries trace to supporting sales, movements, expenses, credit entries, counts, and deposits; stale synchronization is visible.
18. Owner and worker permissions are independently verified, including direct unauthorized service/API reads and writes. Customer ID-number access is restricted by role, evidence reads/uploads are authorized, and ID-document images are not stored.
19. Worker and owner complete role-specific acceptance walkthroughs and confirm the daily operating flow is understandable and practical.
20. While offline, the worker can open a session; record cash sales, approved-terminal card sales, expenses, emergency purchases, physical receipts, credit repayments, counts, Closing Mode, a permitted complete close, actual deposits, and eligible same-business-day corrections of locally available transactions. Each action has a stable operation ID, updates its required local projection, survives app restart, and remains visibly pending until server acknowledgement. An action needing unavailable server-current information is not falsely shown as final.
21. An offline sale exceeding locally expected stock shows a warning; acknowledging it permits the physical sale. The sale syncs as a real transaction, may produce a traceable negative expected-stock position, flags the product for reconciliation, and does not create a fabricated receipt or get silently rewritten.
22. A session opened and progressed locally while offline retains its identity and each operation's original local session after delayed synchronization. Sales are blocked in CLOSING and CLOSED; a new session must be explicitly opened after CLOSED. A complete permitted local close can sync later, while an incomplete close requiring owner authorization is not presented as closed without that authorization.
23. A card sale cannot complete from selecting CARD alone. Explicit worker confirmation of external-terminal approval is required. Declined, cancelled, unavailable, or uncertain terminal outcomes create no completed card payment; changing tender or cancelling leaves no false successful card allocation. The app does not claim automated terminal verification.
24. An offline cash-paid expense immediately reduces the tablet's local expected cash. Offline cash sales, till-funded emergency purchases, cash repayments, permitted cash refunds, and actual deposits likewise update local expected cash immediately, remain marked pending, and reconcile after synchronization without duplicate effects. An actual deposit reduces cash by its actual amount only.
25. An offline credit repayment remains visibly pending and is allocated by the server to current outstanding obligations using FIFO when synchronized; retries do not allocate or apply it twice. A new credit sale attempted offline is blocked with a clear connectivity message.
26. The Owner Dashboard exposes the last successful shop synchronization time and clearly presents stale remote data as stale rather than current.

---

## 12. Launch preparation and rollout

Before live operation:

1. Verify the product catalogue, units, images, prices, cost basis, thresholds, supplier associations, and conversion/repacking rules against the real shop inventory.
2. Enter suppliers, opening stock, business settings, worker/owner accounts, and current credit customers/balances if migration is desired. Mark migrated balances as opening balances, not new sales.
3. Confirm deployment inputs: actual catalogue, units, conversion recipes, opening values, migration/cutover date, supplier details, and launch cost data. Approved credit, discount, offline, adjustment, identity, and close rules are fixed in this specification.
4. Install the PWA on the Android tablet and verify Wi-Fi, SIM, offline use, restart recovery, and synchronization.
5. Train the worker on selling, corrections, credit, repayments, emergency purchases, expenses, counting, closing, deposits, and shop rules. Train the owner on prices, purchasing, oversight, reports, alerts, and discrepancy investigation.
6. Run a short parallel-control period against existing shop records. Reconcile discrepancies and fix operational friction before relying on the system as the sole record.
7. After initial stabilization, prioritize changes based on real usage and define V1.1 separately.

---

## 13. Deployment and configuration inputs

The product decisions from review are approved and specified in Sections 4–6 and 8–12. They are not open implementation questions. The remaining launch work is confirmation of real shop configuration and operational inputs:

1. Verify the actual product and supplier catalogues, product units, fractional precision, and conversion recipes against shop practice.
2. Confirm opening physical cash, opening stock quantities and valuation inputs, existing credit balances, known historical credit dates, and migration/cutover date.
3. For unknown-date legacy credit, configure the migration/cutover due date or select the explicit ageing treatment used by the system.
4. Confirm launch acquisition cost for paraffin and other products whose cost data is incomplete, along with the shop's supplied price/markup inputs.
5. Configure initial prices, discount policy values, low-stock thresholds, supplier associations, and evidence/record retention policy in line with the approved product rules and applicable obligations.
6. Confirm whether anyone besides the primary worker will receive individual system access. V1 does not require a separate Helper role.

These are deployment and configuration inputs, not reasons to leave product behavior or architecture ambiguous. The approved credit due date and ban semantics, FIFO allocation, offline-credit prohibition, stock-adjustment authority, discount behavior, ID-number handling, partial receipt, correction/refund behavior, owner-authorized close exception, offline action set, offline stock warning behavior, local session lifecycle, card confirmation, and pending local cash projection are fixed product rules.

---

## 14. Engineering constraints and architecture decision boundary

The specification commits V1 to a PWA for the Android worker tablet, a responsive owner experience, durable local operation capture, retry-safe synchronization, a coherent source of truth, exact money handling, server-enforced permissions, protected evidence storage, and auditable append-oriented business records. Product rules define business-day sessions, ledger effects, cash/deposit behavior, stock receipt and conversion, and immutable transaction snapshots; they do not prescribe physical schema or sync implementation.

The framework, hosting provider, database vendor, physical schema, repository layout, PWA local storage mechanism, service-worker strategy, sync protocol, idempotency and ordering implementations, retry/backoff design, encryption implementation, evidence storage provider, authentication provider, deployment topology, and caching/projection implementation remain decisions for the Senior Engineer during architecture. None is an approved product requirement. Compare options against offline reliability, transactional integrity, security, supportability, cost, and delivery capacity before locking them.

# RMS: UI Flows

Status: agreed, 25 November 2026; simplified 27 November 2026. Covers Foundation and MVP. Read with [SCOPE.md](SCOPE.md) and [SCHEMA.md](SCHEMA.md).

## 1. Principles

- Mobile-first for staff and approvers; desktop-first for Finance and configuration.
- Every detail page answers: what is this, what is its status, who acts next, what can I do?
- One primary action per screen. Unavailable actions are hidden, unless the reason helps ("You can't approve your own request").
- Drafts save automatically. Failed uploads can be retried without losing the form.
- Every action ends with visible feedback: a toast for success or failure, with errors also kept beside the form. A message that must not disappear, such as an invitation link, stays on the page.
- Return, reject, void and waive require a reason. Final actions show a confirmation summary.
- Status uses text and icon as well as colour. Target WCAG 2.2 AA.
- Amounts show as ₦12,500.00; dates as 24 Nov 2026.

## 2. Navigation

| Section | Visible to |
|---|---|
| Dashboard, My requests, My expenses, Notifications | Everyone who can create |
| Approvals | Anyone eligible to approve; badge shows pending count |
| Department (expense inbox, reports) | HOD, deputy |
| Finance (payments, report review, periods) | Holders of the matching permission |
| Analytics | Anyone with department or org viewing scope |
| Admin (users, configuration, audit) | Admins; auditors see audit only |

The top of the sidebar (and the phone header) shows the organisation's logo and name, or its initials when it has no logo; for people in several organisations it opens a list to switch. A small box above the account at the bottom of the sidebar reads "Powered by space17 · Software and AI". Admins upload the logo in Settings → Organisation: any PNG, JPG or WebP is fitted into a 256-pixel square PNG in the browser, kept private and shown only to members; it also heads report PDFs. Pages outside an organisation keep the space17 logo. A public **privacy notice** at `/privacy` is linked under every sign-in and join screen, on the Account page and in every email footer. **Dark mode:** a sun or moon button beside the account (sidebar and phone header) switches between light and dark; Account → Appearance also offers Match my device, which is the default. The choice is saved on the device and applied before the page draws, so there is no flash. The header has search, notifications and profile. Mobile uses a bottom bar: Home, Requests, Add (+), Expenses, More. Navigation follows permissions, not role names. Auditors see read-only views.

## 3. Access and onboarding

**New organisation**
1. Superadmin enters the email and sends an invite.
2. Recipient opens the link, sets a password and verifies MFA.
3. Dashboard checklist: two-step verification → departments → invite people → a head for every department → two people who record payments. Categories are optional; a starter set adds common ones.
4. Only organisation details are required to enter; the checklist tracks the rest.
5. Warnings: a department with fewer than two people who can approve (nobody approves their own request), no head, or fewer than two payers. Each links to the fix.

**Invited staff:** open link → set password, or sign in if the account exists → confirm name → dashboard.

**Join code:** enter code, name and email → verify email → "Awaiting approval" → admin assigns department and role → email with account link.

**Recovery codes:** Account → Security → **Create recovery codes** shows ten one-time codes once, with Copy and Download. The dashboard reminds anyone with two-step verification and no codes. On the two-step page, **Lost your phone? Use a recovery code** accepts a code (any case, with or without the dash), signs out every other session, and asks them to set up their authenticator again. Five wrong tries wait 15 minutes. Every use is audited.

**Bot check:** when Turnstile keys are set, sign-in, forgot password, join with a code and request access show a small Cloudflare check.

**Problem states:** expired, revoked or used link; wrong email; suspended member; suspended organisation. Each says what to do next. Join and reset forms never reveal whether an email is registered.

## 4. Staff

**Create a request**
Written for anyone, including kitchen staff and children.
1. The dashboard's large **Ask for something** button opens one short form: what do you need, why, how much (a best guess, or items listed separately), and an optional photo. The department fills itself in when the person has one.
2. The form says who will approve it ("Amaka will approve this") and warns before typing if nobody can.
3. **More options** holds needed-by date, category, where to buy it and a quotation. On phones and tablets, every upload also offers **Take photo**.
4. The draft saves once something is typed. **Send request**; the number and timeline appear.

**How it is provided:** the form asks **How should we get it to you?**
- **Provide it for me:** the organisation gives one it has, or buys one. Nothing is paid through the app; whoever buys it adds the purchase as an expense linked to the request, so it is in the monthly report (personal money is paid back like any expense). The amount is an optional estimate. Approved → Finance, the head or an approver marks it **handed over** → the requester taps **I've got it** → Done.
- **Give me the money:** the money flow below, accounted for with expenses.

**Track a request:** detail page shows status, next actor, items, payments, timeline and a **Conversation**: chat bubbles, open to everyone who can see the request. Anyone but the requester can send a message as a question; the requester gets a notification and email, a banner with **Answer it**, and a dashboard count until they reply. New messages appear while the page is open. Available actions: edit (draft/returned), withdraw (pending), confirm receipt (paid), add expenses (received).

**Add an expense**
1. Category and department, what it was for, date and how it was paid; seller and items.
2. **Receipt:** choose **I have a receipt** or **No receipt available**.
   - With a receipt: say which it is, **Seller's receipt** or **Our voucher** (the numbered vouchers the head of department hands out for markets without receipts), add the voucher's number if it's ours, and add a photo.
   - From the set amount (₦20,000 to start, in Settings → Receipts) a receipt is required. Below it a receipt is optional, but a reason is always required when there is none.
3. Optionally link a request, then submit to the HOD.

Likely duplicates show a warning and a link to the match. A voucher number already used in the department is refused.

**Voucher numbers:** when the head sends the monthly report, any missing numbers in the department's vouchers (for example 102 to 103 between 101 and 104) are listed on the report. The head says what happened to each (spoiled, cancelled, a new booklet) before it can go to Finance, who see the reasons. Finance checks the receipts and vouchers themselves.

**Add from Excel:** Expenses → **Add from Excel**.
1. **Download template**: an .xlsx with one row per expense (date, what it was for, seller, optional phone, category, amount, paid with, has a receipt, why no receipt). Category, paid with and receipt are dropdowns; a Department column appears only for people in several departments. A second sheet explains each column.
2. Upload the filled sheet (up to 200 rows). Nothing is saved yet: every row is listed with its problems in plain words ("Add the amount."). Rows with problems are left out.
3. **Add N expenses** saves the good rows as drafts in one go, all or none.
4. A checklist of the new drafts: **Add receipt** (or take a photo) on rows marked as having one; rows without a receipt show the reason. **Send N to head** sends every complete row; the rest stay as drafts.

## 5. Approver

Who approves: the department's head or deputy, anyone given the Approver role for that department, or an org admin as backup. Admins are only alerted when the department has nobody else. One approval is enough.

1. The inbox lists pending items, oldest first, with requester, category, amount and age.
2. Detail shows the request, attachments, policy flags and earlier decisions.
3. Choose **Approve**, **Return** or **Reject**. Approve allows item amounts to be reduced.
4. Confirm and move to the next item.

If someone else has already acted, the page refreshes and explains. There is no bulk approval in MVP.

## 6. HOD and deputy

**Expense inbox:** review submitted lines → accept, return or reject. Bulk accept is allowed only for lines with a vendor receipt and no flags.

**Monthly report**
1. Open the month; accepted lines are already there.
2. The header shows total, totals by category, evidence coverage and due date.
3. Add own lines, add a summary, resolve missing evidence.
4. Completeness check → submit. Missing evidence is a warning listing each line.
5. Respond to Finance queries on individual lines; resubmit if returned.

## 7. Finance

**Payments:** tabs are Requests, **Pay back** (accepted expenses paid with personal money) and History. Repayments go to the person who paid, who confirms; nobody repays themselves; the person's bank details are revealed only on request and recorded. Open an item → review approved, paid and balance → enter amount, date, method, reference and proof → record. Overpayment is blocked. Bank details are hidden until **Reveal**, which is audited.

**Report review**
1. Compliance list: departments by submitted, late and missing.
2. Split view on desktop: lines on the left, evidence on the right. Stacked on mobile.
3. Ask about a line from its row: a side panel with the line's conversation. The head (or the person who entered it) answers there; the reviewer marks it resolved. Then approve (a note is required if any line has no receipt) or return with what needs to change. Approved lines are locked. Approving or returning needs two-step verification. Issuing internal receipts comes next.
4. Open queries block approval; missing evidence requires a written reason.

**Close month:** Reports → **Close a month**: each department's report for the month; excuse a department that had nothing to report (with a reason); close once all are approved or excused. Lines lock and late expenses go to the next open month. A closed month can be reopened with a reason.

**Correction:** on an approved report, **Propose a correction** (amount to add or take away, and why); a different reviewer approves or rejects it. Approved corrections show beside the total.

**Export:** people with Export data get **Download Excel** on Expenses (with the filters on screen) and Payments → History, and **Download PDF** / **Download Excel** on each monthly report. Files are built on the spot from what that person can already see (up to 5,000 rows), cells that look like formulas are written as text, and every download is recorded in the audit log.

## 8. Admin

| Area | Flow |
|---|---|
| Users | Invite one or CSV (preview errors before sending), assign, suspend, offboard |
| Offboard | List pending work → choose replacements → deactivate |
| Roles | Permission grid with scope per row; warns before removing the last admin |
| Categories | Name only: add, rename, archive. Optional labels for reports |
| Join requests | Approve with department and role, or reject |
| Audit log | Filter by person, action, date and record; export |

MVP field types: short text, long text, number, money, date, dropdown, checkbox, file.

## 9. Superadmin

Organisations list, invite, suspend and limits; access request queue; usage totals without content. Support access: choose organisation → enter reason → timed read-only session with a permanent banner. Organisation admins are notified at the start and end.

## 10. Dashboards

| User | Shows |
|---|---|
| Staff | Open requests, returned items, awaiting confirmation, expenses to submit |
| Approver | Pending count, oldest item |
| HOD | Expense inbox, report due date, month spend, evidence coverage |
| Finance | Payments due, reports by status, queries, missing evidence |
| Admin | Setup checklist, pending joins, active users |
| Auditor | Spend, evidence coverage by department, waived reports |

**Spending page:** Spending in the menu for anyone who can view reports (heads see their own departments; Finance, admins and auditors see all). Last 3, 6 or 12 months: this month and last month, the period's total, the share of expenses with a receipt, a column chart by month (with a table view), and bars by department and by category. Counts accepted expenses only.

**Organisation address:** Platform → each organisation has **Copy link**; Settings shows the organisation's address with a Copy button.

## 11. Notifications

| Event | Recipient | Channel |
|---|---|---|
| Approval needed | Eligible approvers | In-app, email |
| Returned, rejected, approved, paid | Requester | In-app, email |
| Expense submitted | HOD, deputy | In-app, daily digest |
| Expense returned or rejected | Enterer | In-app, email |
| Report due in 3 days, due today, late | HOD, deputy | In-app, email |
| Report submitted | Reviewers | In-app, email |
| Line queried or answered | HOD or reviewer | In-app, email |
| Internal receipt issued or voided | Enterer, HOD | In-app |
| Join request | Admins | In-app, email |
| Support access start/end | Admins | In-app, email |

Security and support notices cannot be turned off.

## 12. Shared states

Lists share one data view: the page header holds Add; the toolbar holds search, filters, sort and a list (table) or grid (cards) toggle that is remembered. Add and edit open in a side panel. Each list has loading, empty, no-results, error and no-permission states. Filters stay in the URL. Short lists filter in the browser; people, requests, expenses and the full audit history use server pagination, search, filters and sorting. Tables hide secondary columns on mobile. An edit conflict shows the newer version before the user retries.

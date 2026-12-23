# Campaign performance

Admin dashboard: `/dashboard`, **Campaigns & spend**. Existing delivery operations remain in their own tab.

## Definitions

- Cohort: non-deleted, non-test `inbound_leads` received within the selected IST calendar dates. No 10,000-row cap.
- Submissions: all intake records. Unique contacts: normalized email + mobile pair (a record ID is used when both are absent).
- Attribution: stable Meta campaign ID when recorded; otherwise a separate group for original campaign, current campaign, source, medium and intake connection. Renaming a campaign does not link it to a Meta campaign by guesswork.
- Delivery: only attempts explicitly linked through `extra_data.inbound_lead_id`. For each contact/campaign/university, any recorded success wins; otherwise use its most recent result. Manual uploads without an intake link are not assigned to a campaign.
- Accepted: distinct contacts with success at one or more universities. Failed/duplicate may overlap with accepted at other universities. Global unique totals are deduplicated across campaigns; filtered summaries explicitly show campaign-level unique counts.
- Cost per received lead: Meta spend / LMS submissions for the same campaign ID and date selection. Missing spend is not zero. Meta lead actions are not summed across overlapping aggregate/subtype metrics.
- Meta reports use the account timezone and attribution settings. CRM intake uses IST. A difference is not by itself proof of missing leads. No revenue or ROAS is inferred.

## Meta connection

The dashboard first reuses existing server Meta credentials in memory for the owner-provided DekhoCampus ad account and discovers other connected Page accounts from recorded campaign IDs. This does not copy or change credentials. Page access alone does not guarantee Marketing API reporting access; each report checks actual account access. Admins can open **Meta reporting**, enter one or more ad account IDs and a user/system-user token with `ads_read` and account access, then **Verify and connect**. Each account's Insights permission is checked before saving. Alternatively set server-only `META_ADS_ACCESS_TOKEN` and `META_AD_ACCOUNT_IDS` (comma separated).

The token is stored in a private collection excluded from generic record APIs and ordinary data exports, never returned to the frontend. Protect database backups as credentials. Reporting requests are read-only and do not touch webhook configuration, ads, budgets, or lead delivery. Expired/revoked tokens show an actionable error. Different currencies are never added into one amount.

CRM aggregates cache for 60 seconds; Meta insights for 5 minutes. Up to 365 days per report, 10 ad accounts per connection. Meta pagination is bounded and errors explicitly instead of truncating totals. At very high intake volumes, move these cohort aggregations to indexed analytical tables/materialized summaries; this feature is not a million-lead load certification.

## Validation

42 targeted backend tests passed (report access/date bounds, Meta pagination and error redaction, action counts, existing access/webhook/attribution/report tests). Production read-only preflight for 16–22 December 2026: 576 submissions, 414 unique contacts, 306 accepted at a university; ~2.8 seconds uncached. Production build passed; existing AllLeadsPage type errors remain unrelated.

## Plain-language paid campaign view

Dashboard now defaults to **Paid campaigns**, with **All campaigns**, **Not classified**, and **Unpaid campaigns** available beside it. Meta campaign IDs and explicit paid/cpc/ppc mediums indicate paid activity; uncertain campaigns stay in Not classified until an admin classifies them. A website source is not assumed to be free.

The main table shows a human-readable campaign name, provider, money spent, enquiries, cost per enquiry, university results and a suggested next action. Original short codes remain visible. Technical connection details live under a collapsed settings section.

**Add campaign / cost** lets an admin give an existing report group a clearer display name, choose paid/unpaid, or register another provider's campaign before connecting it. These reporting labels do not modify lead attribution or automation settings. New standalone campaigns have no automatic lead matching: choose an existing intake group if its leads are already in the LMS.

Actual manual costs are recorded per campaign and IST date. Saving again replaces that date's amount, with an audit record of the previous value, timestamp and user; no additive retry double-counting. Manual data is labeled as entered costs, including how many dates were entered. Automatic platform spend takes precedence where available, never summed on top of the same campaign's manual cost. Missing costs are never silently zero. Different currencies remain separate.

These new reporting collections are excluded from the generic records/export allowlist and exposed only through admin-checked reporting routes. Existing campaign aggregations, lead intake and university push logic are unchanged.

## Quality-first green / red summary

The top summary ranks cost per unique accepted contact, with accepted, failed/review and duplicate counts and rates; enquiry and unique-contact totals; acceptance rate; confirmed-result coverage; repeat enquiries; and contacts not yet accepted. Counts across university result categories overlap and are explicitly labeled. A contact accepted at multiple universities counts once in the campaign's accepted denominator.

Green requires at least two comparable campaigns in one currency, each with five accepted contacts, complete positive costs and confirmed outcomes for at least 80% of its unique contacts. Ties remain ties. Red highlights spending with no matched enquiries as a mapping/connection check, or no acceptances after enough outcomes, or accepted-contact cost at least 1.5 times peers' weighted accepted-contact cost. Red comparisons require five unique contacts and 80% confirmed-result coverage. Pending, Needs_Review, archive errors and daily-limit blocks do not establish confirmed-result coverage unless that contact has an actual accepted/duplicate/fail outcome elsewhere.

The ordinary enquiry-cost comparison remains as supporting context. Manual costs must cover every selected date; missing, partial, zero and mixed-currency costs are not ranked. Acceptance means a university accepted the contact, not an admission, payment, profit or independently verified lead quality. Different university routing and requirements affect these metrics. No ad budgets or ads are changed.

The full comparison table and CSV also include cost per accepted contact, acceptance rate, confirmed-result count and contacts waiting for a confirmed result.

## Automatic server sync

The server runs an hourly Meta spend sync without requiring a dashboard visit. It uses all existing reporting connections, including DekhoCampus and MyCollegeApply, and refreshes the most recent 28 calendar dates to capture delayed reporting adjustments. New campaigns with Meta-reported activity appear automatically through the account-wide Insights queries; no campaign IDs must be manually registered. Older report ranges remain available on demand.

Per-account/day snapshots are replaced, not added, in private `_meta_spend_daily` records. The last successful time for each account and the next attempt are shown on the dashboard. Failures preserve previous successful status and retry after 15 minutes; revoked/expired permissions still require reconnection. A durable next-run time allows restart catch-up, and a dedicated MySQL advisory lock prevents concurrent servers from running the same background job. Billing availability is separate: this does not add prepaid receipt/payment support.

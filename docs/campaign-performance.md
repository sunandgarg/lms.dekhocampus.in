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

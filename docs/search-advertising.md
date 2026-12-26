# Google Ads and Microsoft Advertising reporting

Open `/dashboard` → Paid campaigns → Google Ads & Microsoft Advertising. Admins can connect up to 30 accounts in total. A saved account is **verification pending**, not connected, until its first real report succeeds.

## One-time account setup

For each account, enter an internal label, advertising account ID, OAuth client ID and secret, authorized refresh token and API developer token. Google customer IDs have 10 digits; add the manager login customer ID when using manager-account access. Microsoft also requires the owning customer/manager ID. These are API application credentials, not an advertising login password.

- Google: https://developers.google.com/google-ads/api/docs/get-started/introduction and https://developers.google.com/google-ads/api/rest/auth. Authorize the `https://www.googleapis.com/auth/adwords` scope with offline access. The application/developer token must have production reporting access to the selected customer.
- Microsoft: https://learn.microsoft.com/en-us/advertising/guides/get-started and https://learn.microsoft.com/en-us/advertising/guides/authentication-oauth-get-tokens. Authorize `https://ads.microsoft.com/msads.manage offline_access` for a user who can access the advertising account.

This release accepts already-authorized OAuth credentials; it does not implement a browser OAuth consent callback or automatically reuse Chrome sign-ins. Do not paste secrets in shared documents. Private server collections are excluded from generic record APIs and exports. Protect database backups because they contain credentials.

## Automatic refresh

The backend checks due accounts every minute and refreshes the latest 28 days hourly. This also discovers newly active campaigns and corrects late conversion data. It runs with the browser closed. Each date is replaced transactionally rather than added again, preventing duplicate spend. One failed account does not discard another account’s results. Failures retry after 15 minutes; expired/revoked access and overdue syncs show an account-specific red warning. “Sync selected dates” queues a historical range, up to 365 days. Large reports require shorter ranges.

Google reports retain the account timezone. Microsoft reports request India time. LMS intake dates use India time. Today is provisional. Partial or stale costs are labeled and excluded from best/worst campaign recommendations. Google API version defaults to v24 and can be configured with GOOGLE_ADS_API_VERSION.

## Match website leads precisely

The existing inbound lead API accepts these additional scalar fields alongside its existing authentication and lead fields:

```json
{
  "ad_platform": "google",
  "ad_account_id": "1234567890",
  "ad_campaign_id": "123456789"
}
```

Use `microsoft` for Bing. Capture the actual account and campaign IDs in the landing-page integration and retain them with each submission. These fields identify the report, not a replacement for original source, medium or campaign. A click ID alone is not treated as a campaign ID. Native Google/Bing webhooks also retain configured account IDs and supplied campaign IDs. Legacy leads without these IDs can be explicitly linked using “Link an existing LMS campaign”; matching names are never guessed. Links affect the report and its drilldowns, not the stored lead attribution.

## What the report means

Spend, impressions, clicks, CTR, CPC and platform conversions come from advertising reports. Enquiries and unique contacts come from the LMS. Cost per enquiry divides spend by LMS submissions; cost per accepted contact divides it by distinct contacts accepted by at least one university. University outcome counts can overlap across universities. A platform conversion may represent a call or another goal and is not assumed to be an LMS lead. Missing spend is not zero; currencies remain separate. Campaigns with spend but no matched LMS leads remain visible for investigation. Advertising spend excludes invoice payments, separately charged taxes and credit transactions. This is not a billing reconciliation or revenue/ROAS report.

## Validation

Targeted tests cover provider pagination, OAuth error redaction, report archive parsing, fractional conversions, account isolation, replacement snapshots, missing/partial costs and campaign identity. Reporting SQL was exercised read-only against the live database. Real provider authorization must still be verified with the owner's account credentials; fixture tests do not certify account access.

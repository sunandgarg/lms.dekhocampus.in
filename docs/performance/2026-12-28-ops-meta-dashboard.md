# Operations Meta dashboard

Operations users with `lead-push`, `lead-push.upload`, or `*` permission can open Dashboard. Their dashboard mounts a separate Meta-only component. Counsellor-only and Pronto-only navigation is unchanged; administrators retain the existing full dashboard.

The dedicated GET `/api/analytics/meta-stats` endpoint checks Lead Push permission and reads saved `_meta_spend_daily` snapshots. It returns only allowlisted account/campaign statistics, synchronization status, and date range. It does not call billing APIs or return student data, credentials, invoices, other advertising providers, university delivery reports, or editing controls. Existing admin analytics routes still require an administrator role.

The page defaults to today, with Yesterday, Last 7 days, Last 28 days, custom dates, account selection and campaign search. Spend and cost-per-lead are kept separate by currency. Missing Meta lead counts are labelled incomplete, rather than assumed zero. Dates follow the ad account timezone, as stored by the existing sync.

Live verification using an existing approved Operations account and a temporary verification session:

- Meta statistics: HTTP 200, nine campaign rows, about 1.0 seconds.
- Full campaign performance: HTTP 403.
- Campaign student results: HTTP 403.
- The temporary session was revoked after verification. No leads were submitted.

The backend release passed quiet-window checks before restart: no active HTTP requests, in-flight deliveries, ready queue batches, recent retry operations or schedules due within five minutes. Queued items remained 38,373 before and after deployment, and saved schedules matched exactly. The frontend asset and public Dashboard route were verified.

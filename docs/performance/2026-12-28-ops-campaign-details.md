# Operations campaign detail access

Operations / Lead Push dashboard uses the same campaign comparison and quality calculations as the administrator dashboard in read-only mode. Includes costs, enquiries, unique contacts, accepted/failed/duplicate counts, acceptance rate, cost per accepted contact, daily spending, date/account/source/medium filters, highlights and paginated university-result details.

All dashboard CSV actions are removed for Operations: summary, daily Meta spend, daily search-ad spend and result popup. Export-format requests to campaign analytics are rejected for non-admins. Admin-only cost writes, connection settings and report downloads remain protected by their existing server authorization. Operations result details preserve mobile masking and expose no retry/assignment controls in this dashboard. Billing is omitted from their campaign response and UI.

This blocks the application's download features; information permitted for display can still be copied by a user. No claim of preventing screenshots or saving browser-visible content is made.

Validation: production build and 49 campaign/access tests passed. Server-rendered role checks confirmed Operations has no report download, cost edit or billing controls while administrator controls remain present. No leads sent or changed during checks.

Deployment: live after DSU completed. Four consecutive quiet-window samples passed. Queued items stayed at 38,373 and scheduled batch timestamps matched exactly before and after restart. Frontend assets and API health verified; temporary SSH rule restored. Live Operations session verification returned HTTP 200 for summary and result details, HTTP 403 for download/CSV requests, and HTTP 403 for cost editing. Temporary verification session revoked. Browser verified marketing@dekhocampus.com sees campaign costs, accepted/failed/duplicate counts, acceptance rates and cost per accepted contact with no download/edit buttons. First uncached report took 88.2 seconds: campaign reporting remains a performance limitation. Auto-refresh now waits until loading finishes before starting its one-minute timer, preventing slow reports from being repeatedly aborted.

## Meta-only scope correction

Operations is now restricted to Meta Ads campaign performance and related university outcomes. The intake cohort, daily totals and cached aggregates are scoped server-side to Meta campaign IDs; the admin aggregate cache is separate. Non-Meta cost entries/profiles and Google/Bing reports are omitted. Direct non-Meta result requests return 403. The page hides platform and all-campaign category controls. Existing exports/editing restrictions and mobile masking remain. Administrator reporting remains unchanged. Production build and 51 targeted tests passed.

The Meta-only correction was deployed after four quiet samples. Queue count stayed 43,396 and saved schedules matched before/after restart. Frontend assets and API health passed verification; temporary SSH access restored. Admin reporting remains unrestricted.

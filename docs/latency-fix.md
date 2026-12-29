# Delivery and dashboard latency fix

Live diagnosis, 28 December 2026: the four-connection application pool had campaign aggregation (~40s), retry scan (~44s at OFFSET 7000), and location correction (~24s) reads running simultaneously. The instance has approximately 909 MiB usable RAM; disk was 38% used. Clearing caches is not the remedy for repeated unindexed reads. AWS metrics also showed burst capacity around 0.0077% and CPU usage pinned to the 10% baseline; vmstat sampled 64–70% stolen CPU time and swap reads. No hosting-plan change was made.

Changes:
- Index the exact existing automatic-retry eligibility and location-correction predicates.
- Index inbound delivery references; use indexed lookups in campaign summaries and drilldowns.
- Share concurrent aggregation requests for the same database, dates, and access scope. Failed requests are evicted and can retry.
- Keep the current dashboard visible during same-date refreshes. Refresh every five minutes only in a visible tab, and do not refresh while a result popup is open. Date changes still show loading, avoiding mismatched old results.

Deployment order: run `addDeliveryPerformanceIndexes` from `backend/migrations/delivery-performance-index.mjs` using a dedicated connection, then deploy backend modules and schema. The deployed queries require records_inbound and records_retry_scan. Location checks use the inbound-reference index plus their unchanged filters; the more selective records_location_retry index is optional and may be completed in a later maintenance window. Do not deploy before the two required indexes exist. Migration is additive, `ALGORITHM=INPLACE, LOCK=NONE`, with a two-second metadata lock timeout and no blocking fallback. Use a quiet delivery window; retain all queue and scheduled-batch data. The frontend can be published independently without restarting delivery workers.

Validation: 71 targeted tests passed; production Vite build passed. The frontend is live (commit `2bbe373`). Live index migration started after three idle checks and no schedules due within 15 minutes. The first lock attempt aborted safely; bounded online retries retain the two-second lock timeout. The inbound-reference and automatic-retry indexes completed. A new active batch stopped the final location-retry index attempt; the guard restored SSH rules. The final location-specific index was deferred as a scheduled batch approached. Location checks now reuse the completed inbound-reference index, preserving their original filtering without requiring that third index. The backend deployment guard passed four consecutive idle checks with no schedule due within five minutes. No lead data is modified by this migration.

Deployment verified, 29 December 2026: live campaign-performance.mjs and retry.mjs hashes match commit 8a59f62; systemd reports active/running. No second restart was necessary. Original SSH firewall rule restored after each verification. Live schema.sql was preserved; the two required indexes already exist in the database.

Read-only benchmark on the same consistent database snapshot (today, Meta only, six campaigns): original campaign report 19,520 ms; indexed report 127 ms; full normalized results match. Retry scan at offset 7,000: 23 ms; location-correction candidate scan: 547 ms. Full-table retry eligibility comparison matched.

Authenticated normal Operations API measurements: dashboard 675 ms; accepted/failed/duplicate popup queries 53/24/26 ms; universities 14 ms; today's upload batch list 24 ms; today's inbound lead list 10 ms. All returned HTTP 200. Meta-only access checks passed (no non-Meta campaigns, billing, search ads or credential fields). These are individual server-side measurements, not browser end-to-end guarantees or load-test results. No test lead was sent.

Remaining capacity constraint: approximately 1 GiB RAM and exhausted CPU burst credits were observed during the original incident. Query improvements substantially reduce load but are not evidence of readiness for a million daily leads. No paid instance upgrade was performed.

Dated history verification: the actual history_window API query returned HTTP 200 with 80 rows in 63 ms. Repeat dashboard request used the cache (50 ms); repeated outcome popups took 48–238 ms. Temporary session was signed out and SSH rule restored.

# University retry pacing — 30 December 2026

All Leads retries previously issued pairs of requests without upload-rate pacing. Amity is configured at 80 leads/minute and has the fallback cap of 15 leads/5 seconds. The browser now spaces requests by the stricter university interval. The backend change adds transactional, university-wide spacing across batches, using the latest saved configuration; daily quotas remain separate.

The live 500 exception was `Incoming lead was removed before retry delivery` in retry.mjs. The old update required the parent batch in inbound batch_ids even though the persisted delivery already identifies its incoming lead. The fix retains missing/deleted/test guards and removes that stale parent-list requirement. Unavailable incoming records return 409 instead of 500.

Throttled retry batches also lacked is_paused/is_cancelled fields, so the queue worker could not claim them. New queue handoffs initialize absent flags without overriding explicit pause/cancel choices. Existing queued records were not changed or replayed.

Validation: 47 targeted tests passed (mock partners only); production frontend build passed. The pre-existing legacy test expecting a 25-error pause was excluded. No leads were sent for testing.

Deployment completed on 30 December 2026 after DSU finished and four consecutive quiet checks passed. There were no in-flight deliveries, runnable queued batches, recent processing batches, active API connections, or schedules due within five minutes. All four deployed backend module hashes match the tested local files. Service and public API health passed; the frontend asset was verified. The queued item count remained 48,440 before and after deployment, and all scheduled batch IDs and dates were unchanged. Existing null-flag retry batches were left untouched. The original SSH rule was restored.

Amity verification used its live saved configuration with the deployed pacing helper: 80 leads/minute, default 15 leads/5 seconds, minimum interval 750 ms. A simulated immediate second request is blocked, and becomes eligible after that interval. This was a no-send verification; no test or genuine lead was manually triggered. The prior 47 mocked tests cover processing and queue behavior.

Deployment evidence: ../work/retry-rate-release-final.log. Code commits eec6314 and 1a659cd are on main. The deployment follow-up is complete and can be removed.

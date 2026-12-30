# University retry pacing — 30 December 2026

All Leads retries previously issued pairs of requests without upload-rate pacing. Amity is configured at 80 leads/minute and has the fallback cap of 15 leads/5 seconds. The browser now spaces requests by the stricter university interval. The backend change adds transactional, university-wide spacing across batches, using the latest saved configuration; daily quotas remain separate.

The live 500 exception was `Incoming lead was removed before retry delivery` in retry.mjs. The old update required the parent batch in inbound batch_ids even though the persisted delivery already identifies its incoming lead. The fix retains missing/deleted/test guards and removes that stale parent-list requirement. Unavailable incoming records return 409 instead of 500.

Throttled retry batches also lacked is_paused/is_cancelled fields, so the queue worker could not claim them. New queue handoffs initialize absent flags without overriding explicit pause/cancel choices. Existing queued records were not changed or replayed.

Validation: 47 targeted tests passed (mock partners only); production frontend build passed. The pre-existing legacy test expecting a 25-error pause was excluded. No leads were sent for testing.

Deployment: backend restart was blocked by the safe-window guard. Read-only inspection showed an active DSU browser upload and 12 queued retry batches with absent pause/cancel flags. Backend files remain staged only. Browser pacing was published and its public asset and API health verified, with no backend restart. The original SSH rule was restored. Deployment logs are in ../work/retry-rate-release.log and ../work/retry-rate-frontend.log. Commits eec6314 and 1a659cd are on main. Resume backend deployment with ../work/retry-rate-release.py once processing is quiet; its manifest is ../work/retry-rate-base.json. The guard may need to distinguish the documented non-claimable null-flag batches from actually runnable work, without relaxing in-flight/browser/schedule checks.

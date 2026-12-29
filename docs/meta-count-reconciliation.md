# Meta campaign count correction — 29 December 2026

Campaign `JEE_Main_27_CityWise_23Nov` (120250952298520307), today in India time: Meta Insights returned 13 leads; the LMS held 13 inbound records but excluded two as test leads, displaying 11.

The archived submissions for the two excluded records contain a non-Latin name and an emoji-only name. Neither original submission matches the configured test rules. Name normalization generated `Student`; the normalized-name test then matched the placeholder rule. A later record write replaced the original classification reason with a generic explicit-test reason.

Corrections:
- Classify the original submitted name, including during automation matching, delivery checks and delivery-history persistence; do not treat the generated fallback as proof of test data.
- Keep the original reason on repeated test marking.
- Show total received, usable submissions and test exclusions separately. Quality metrics and cost per usable lead continue excluding test leads. Normal Operations users retain Meta-only access and no downloads.
- Restored only the two verified records, preserving source, medium and campaign. Private audit entries in `_test_classification_corrections` record the correction. No test leads were submitted.

Validation: 64 intake/classification/reporting/routing tests and 13 delivery tests pass; production build passes. The legacy test expecting a default pause after 25 results already fails against the unchanged HEAD (the configured behaviour was previously changed); it is unrelated to this correction and was excluded from the focused delivery run.

Meta form-list access returned a permission error, so this investigation did not claim a successful per-form lead-ID reconciliation. The evidence is the live Meta Insights count, same-campaign dated inbound records, and the two archived original submissions.

Live correction verified: the campaign report now shows 14 usable submissions (one more arrived during investigation); both original records are no longer marked test. The staged receipt-count SQL was also verified against the live database: 14 received, 14 usable, zero excluded. Two additional mocked delivery tests verify original names survive through stored university history without adding metadata to the partner payload.

Deployment status: the prevention release is staged but the idle guard is blocked by the active 1,500-lead CTPL VGU browser batch. Do not restart during this batch. Frontend/reporting display changes and the prevention code must not be described as live until the guarded release completes. The data correction above is already live and does not require a restart.

Deployment completed on 29 December 2026 during four verified idle checks. All pending backend modules are now live, the frontend was republished, and Nginx reloaded. 72 combined regression tests passed. Queued leads remained 48,428 before and after; schedules were unchanged. Live Meta campaign verification returned 16 received, 16 usable, zero excluded. History API returned HTTP 200 in 90 ms; normal Operations APIs passed. Temporary SSH access was restored. No test leads were sent.

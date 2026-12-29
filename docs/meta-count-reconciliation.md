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

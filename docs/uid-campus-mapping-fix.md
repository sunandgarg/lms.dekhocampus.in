# UID CSV campus precedence

The supplied ADTU_sample.csv contains Campus=Ahmedabad, Course=UG, and Specialization=B.Design (Hons.) Fashion Design & Technology. UID - 2027 had the unrelated saved default campus=12th Standard / Diploma. Upload mapping seeded defaults before CSV fields; case-sensitive merging kept both campus and Campus, and canonical payload construction preferred the lowercase default.

Live correction: removed only UID's incorrect default_values.campus, preserving other configuration and recording `_university_config_corrections/uid-campus-default-20261229`. Verified the supplied sample against the live payload builder: campus Ahmedabad, course UG, specialization as uploaded. No lead was sent. Published the rebuilt frontend and verified public asset and health response; restored SSH rule. Existing upload previews must be cleared and the CSV re-uploaded after refresh.

Frontend now maps CSV fields first and applies alias-aware defaults only to genuinely missing values. A shared helper also fixes backend fixed/university-default handling; that defensive backend change still needs the next safe service deployment alongside the pending Meta original-name correction. It was not hot-loaded into the currently running service. UID's immediate correction was validated using the existing live backend.

Six mapping/payload regression tests and the production build passed. No batch was restarted or resubmitted.

Deployment completed on 29 December 2026 during four verified idle checks. All pending backend modules are now live, the frontend was republished, and Nginx reloaded. 72 combined regression tests passed. Queued leads remained 48,428 before and after; schedules were unchanged. Live Meta campaign verification returned 16 received, 16 usable, zero excluded. History API returned HTTP 200 in 90 ms; normal Operations APIs passed. Temporary SSH access was restored. No test leads were sent.

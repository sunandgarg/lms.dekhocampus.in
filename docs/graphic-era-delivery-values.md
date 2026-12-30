# Graphic Era delivery values

The university payload field metadata `enforceOnDelivery: true` pins a nonempty static value to the server-saved university mapping. The shared delivery configuration replaces conflicting saved, incoming, automation, Pronto, and retry mappings for those targets. Source student data and inbox attribution are unchanged. Other universities and ordinary route overrides retain their previous behavior.

Graphic Era University uses source `dekhocampus`, medium and campaign `DCM100`, `campus=Computer Science Engineering`, `course=UG`, `specialization=B.Tech CSE`, and `cf_course_type=Regular`. The partner field names were verified against archived successful requests; `course` is the level in this integration.

Graphic Era Hill uses the same tracking values with `cf_campus=GEHUDDN`, `cf_course=B.Tech CSE`, `cf_department=Computer Science Engineering`, and `cf_level=UG`.

Both destinations retain a maximum of 10 leads per 5 seconds, alongside their lower existing minute limits. Changes use the existing shared pacing mechanism.

The admin field editor preserves the fixed-delivery flag when saving fields, displays that it applies across delivery methods, and clears it if an admin deliberately changes the field away from a static value.

Validation: 64 targeted payload, retry, pacing, defaults, and processor tests passed; production build passed. No live test leads are needed for rollout verification.

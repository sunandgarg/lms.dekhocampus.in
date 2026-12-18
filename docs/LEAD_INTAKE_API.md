# Send leads into DekhoCampus LMS

Use this endpoint from your **server**, webhook handler, or automation platform. Send one student per request.

```text
POST https://lms.dekhocampus.com/api/inbound/generic-lead
Content-Type: application/json
```

Use the private key provided by the LMS administrator. The simplest option is an `api_key` property in the JSON body. `Authorization: Bearer <key>` also works. Keep the key in your server's secret storage; never put it in browser JavaScript, a public page, or a URL. The browser endpoint does not offer cross-origin CORS for client-side submissions.

## JSON body

```json
{
  "api_key": "YOUR_PRIVATE_KEY",
  "external_id": "your-system-lead-12345",
  "name": "Aman Sharma",
  "email": "aman@example.com",
  "mobile": "9876543210",
  "state": "Delhi",
  "city": "New Delhi",
  "course": "B.Tech",
  "source": "Partner Website",
  "medium": "organic",
  "campaign": "December Admissions"
}
```

`email` **or** `mobile` is required. Send both when you have them. `name`, `state`, `city`, `course`, `source`, `medium`, and `campaign` are optional, but sending them improves routing and reporting. If `source` is omitted, the connection's default source label is used. Additional simple text or number fields are saved with the lead and can be used in mappings. Nested provider fields need to be mapped in **Connections → Generic Lead API → Edit**.

Use a stable `external_id` for each lead. Retrying the **same ID with the same body** returns `duplicate: true` without creating another lead. Reusing an ID with changed data returns HTTP 409. You can also send the ID in an `Idempotency-Key` header. If both are present, the header wins. The ID is optional, but recommended for safe retries.

## Server-side example

```js
const response = await fetch('https://lms.dekhocampus.com/api/inbound/generic-lead', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    api_key: process.env.DEKHOCAMPUS_LMS_API_KEY,
    external_id: student.id,
    name: student.name,
    email: student.email,
    mobile: student.mobile,
    state: student.state,
    city: student.city,
    course: student.course,
    source: 'Partner Website',
    medium: 'organic',
    campaign: 'December Admissions',
  }),
});
const result = await response.json();
if (!response.ok) throw new Error(result.error || `LMS HTTP ${response.status}`);
console.log(result.lead_id, result.queued_destinations);
```

## Responses and routing

An accepted request returns HTTP **202** with `accepted: true`, `lead_id`, `duplicate`, `matched_rules`, `queued_destinations`, and `batch_ids`. HTTP 202 means the LMS **received** the lead; it does not mean a university accepted it. `queued_destinations: 0` means no active routing rule matched, so the lead stays in All Leads without a university push.

Configure destinations in **All Leads → Lead push automation**. Choose Source, Medium, Campaign, State, City, or other conditions and select the universities. Check **All Leads** for receipt and **Lead Push History** for university outcomes. Existing attribution rules may rename source, medium, or campaign. In particular, the LMS currently converts the literal source `Website` to campaign `DORG100`; use a distinct source if you need to preserve the campaign supplied in the request.

If the LMS returns HTTP 400, fix the lead fields. HTTP 401 means the key is invalid or paused. HTTP 409 means an `external_id` was reused with different data. Retry temporary network errors and HTTP 5xx with the same ID and body. Never retry a 202 response just because university processing is still pending.

The original inbound JSON is archived privately. Lead Push History records the mapped lead values, the payload sent to each university, and the partner result. The full private intake key is shown only when its connection is created; it is stored as a hash afterward.

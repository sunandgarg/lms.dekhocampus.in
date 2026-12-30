const normalize = field => String(field).toLowerCase().replace(/[^a-z0-9]/g, '');
const mobileFields = new Set(['candidatemobile', 'candidatephone', 'phone', 'phonenumber', 'mobilenumber', 'contact', 'contactnumber', 'mobile', 'mobileno', 'nationalnumber']);
export const isUploadMobileField = field => mobileFields.has(normalize(field));

// Keep partner fields intact; canonical contacts are used by preview, validation
// and test-lead checks. An explicitly populated canonical value always wins.
export function mirrorUploadContact(lead, field, value) {
  const key = normalize(field);
  if (!lead.mobile && isUploadMobileField(field)) lead.mobile = value;
  if (!lead.email && ['candidateemail', 'candidateemailid', 'emailid', 'emailaddress', 'email', 'emailaddress1'].includes(key)) lead.email = value;
  if (!lead.name && ['candidatename', 'fullname', 'studentname', 'firstname', 'name', 'studentname1'].includes(key)) lead.name = value;
  return lead;
}

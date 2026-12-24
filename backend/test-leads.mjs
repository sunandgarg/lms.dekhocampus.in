const truth=value=>[true,1,'true','1'].includes(value);
export function testLeadReason(lead={}){
 if(truth(lead.is_test_lead)||truth(lead.extra_data?.is_test_lead)||truth(lead.extraData?.is_test_lead))return 'Explicitly marked as a test lead';
 const values=Object.fromEntries(Object.entries(lead).map(([k,v])=>[k.toLowerCase().replace(/_/g,''),v]));
 const name=String(lead.extra_data?.original_name||values.originalname||values.name||values.fullname||values.firstname||'').trim().toLowerCase();
 const email=String(values.email||values.emailaddress||'').trim().toLowerCase();
 if(/^[^@\s]+@[^@\s]+\.edu$/.test(email))return 'Email ends in .edu (configured test-lead rule)';
 if(/<test lead: dummy data/.test(name)||/\b(?:test|dummy)\b.*\bdo not contact\b/.test(name))return 'Explicit test / do-not-contact name';
 if(/^(?:test|dummy|sample)(?:[\s_-]*\d+)?$/.test(name)||/^testdc\d*$/.test(name))return 'Explicit test or dummy name';
 if(/^(?:test|dummy)\s*[-:]\s*\S/.test(name))return 'Explicit test name prefix';
 if(/\b(?:test|dummy|sample)\b/.test(name)&&(/(?:^|[._+-])(?:test|dummy|fixture|integration)(?:[._+\d-]|@)/.test(email)||/@(?:example\.(?:com|org|net)|test\.com)$/.test(email)))return 'Test name and matching test email';
 return '';
}
export const isTestLead=lead=>Boolean(testLeadReason(lead));
export function markTestLead(lead){const reason=testLeadReason(lead);return reason?{...lead,extra_data:{...lead.extra_data,is_test_lead:true,test_lead_reason:reason}}:lead;}

// Preserve raw audit archives, but do not offer mixed test/student batches as downloads.
export async function batchContainsTestLeads(db, batchId) {
  for (const query of [
    "SELECT data AS value FROM lms_records WHERE collection = 'leads' AND record_batch_id = ? ORDER BY id LIMIT 500 OFFSET ?",
    "SELECT task AS value FROM lms_lead_queue WHERE batch_id = ? ORDER BY lead_index LIMIT 500 OFFSET ?",
  ]) {
    for (let offset = 0; ; offset += 500) {
      const [rows] = await db.execute(query, [batchId, offset]);
      for (const row of rows) {
        const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
        if (isTestLead(value?.leadData || value || {})) return true;
      }
      if (rows.length < 500) break;
    }
  }
  return false;
}

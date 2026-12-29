const placeholderWords = new Set('test dummy sample fixture user guest admin unknown edu pro school college university student study work write learn tech my apply dunia dekho shiskha shiksha name love xxx abc xyz ghost lol gaming boy bro www glow zomb communication sss world wooden applicant exclusive advocate null email none undefined anonymous demo testing mail chairman director admission admissions admissionhead head principal dean registrar office helpdesk noreply donotreply'.split(' '));
// Match complete words, including common numbered placeholders such as guest123.
// Never substring-match real names such as Priyanka, Testa or Prem.
function placeholderWord(value) {
 return String(value).toLowerCase().split(/[^\p{L}]+/u).find(word=>placeholderWords.has(word));
}
const truth=value=>[true,1,'true','1'].includes(value);
export function testLeadReason(lead={}){
 if(truth(lead.is_test_lead)||truth(lead.extra_data?.is_test_lead)||truth(lead.extraData?.is_test_lead))return String(lead.extra_data?.test_lead_reason || lead.extraData?.test_lead_reason || lead.test_lead_reason || 'Explicitly marked as a test lead').slice(0,500);
 const values=Object.fromEntries(Object.entries(lead).map(([k,v])=>[k.toLowerCase().replace(/[^a-z0-9]/g,''),v]));
 const name=String(lead.extra_data?.original_name??values.originalname??values.name??values.fullname??values.studentname??values.firstname??'').trim().toLowerCase();
 const email=String(values.email||values.emailaddress||'').trim().toLowerCase();
 const digits=String(values.mobile||values.phone||values.phonenumber||values.mobilenumber||'').replace(/\D/g,'');
 const mobile=/^(?:91\d{10}|0\d{10})$/.test(digits)?digits.slice(-10):digits;
 if(email==='vivrana87@gmail.com')return 'Email matches an admin-designated test contact';
 if(mobile==='9557773397')return 'Mobile matches an admin-designated test contact';
 if(/(\d)\1{5,}/.test(mobile))return 'Mobile contains six or more identical consecutive digits';
 if(/012345|123456|234567|345678|456789|987654|876543|765432|654321|543210/.test(mobile))return 'Mobile contains six or more consecutive ascending or descending digits';
 if(/^[^@\s]+@[^@\s]+\.edu$/.test(email))return 'Email ends in .edu (configured test-lead rule)';
 if(/<test lead: dummy data/.test(name)||/\b(?:test|dummy)\b.*\bdo not contact\b/.test(name))return 'Explicit test / do-not-contact name';
 if(/^(?:test|dummy|sample)(?:[\s_-]*\d+)?$/.test(name)||/^testdc\d*$/.test(name))return 'Explicit test or dummy name';
 if(/^(?:test|dummy)\s*[-:]\s*\S/.test(name))return 'Explicit test name prefix';
 if(/\b(?:test|dummy|sample)\b/.test(name)&&(/(?:^|[._+-])(?:test|dummy|fixture|integration)(?:[._+\d-]|@)/.test(email)||/@(?:example\.(?:com|org|net)|test\.com)$/.test(email)))return 'Test name and matching test email';
 const nameWord=placeholderWord(name);
 if(nameWord)return `Placeholder word in name: ${nameWord}`;
 const emailWord=placeholderWord(email.split('@')[0]);
 if(emailWord)return `Placeholder word in email username: ${emailWord}`;
 const domainWord=placeholderWord(email.split('@')[1]||'');
 if(domainWord)return `Placeholder word in email domain: ${domainWord}`;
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

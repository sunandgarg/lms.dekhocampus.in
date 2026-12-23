import { createHash } from 'node:crypto';
import { isAdmin, partnerResponseSummary } from './access.mjs';
import { counsellorEntry } from './counsellor-entry.mjs';
import { queueSelectedLeads } from './all-leads-push.mjs';
const parse = v => typeof v === 'string' ? JSON.parse(v) : v || {};
const bad = (message, status=400) => { throw Object.assign(new Error(message),{status}); };
export function deliveryContact(lead, work, variant) {
  if (!['primary','alternate'].includes(variant)) bad('Choose primary or alternate details');
  const value = variant === 'alternate' ? {name:work.alternate_name || lead.name,email:work.alternate_email,mobile:work.alternate_mobile} : lead;
  const contact = {name:String(value.name||'').trim(),email:String(value.email||'').trim().toLowerCase(),mobile:String(value.mobile||'').replace(/\D/g,'').slice(-10)};
  if (!contact.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email) || contact.mobile.length!==10) bad('Save a valid name, email and 10-digit mobile before sending');
  if(variant==='alternate' && contact.email===String(lead.email||'').trim().toLowerCase() && contact.mobile===String(lead.mobile||'').replace(/\D/g,'').slice(-10)) bad('Alternate details match the primary contact');
  return contact;
}
export function summarizeSheetDeliveries(rows) {
  const groups=new Map();
  for(const row of rows){
    const b=parse(row.batch), a=parse(row.attempt), u=parse(row.university);
    const variant=b.contact_variant==='alternate'?'alternate':'primary';
    const key=b.university_id+':'+variant;
    const current=groups.get(key);
    const status=a.status||b.status||'Pending';
    // Accepted history remains visible even if a later request was duplicate.
    if(current && (current.status==='Success'||status!=='Success')) continue;
    groups.set(key,{university_id:b.university_id,university:u.name||'University',variant,status,message:partnerResponseSummary(a.api_response||b.error_message||''),at:row.created_at});
  }
  const values=[...groups.values()];
  return values.map(row=>({...row,badge:row.status==='Success'?(row.variant==='alternate'?'Alternate primary':'Primary'):row.status==='Duplicate'?'Already registered':['Fail','failed','DLL_Blocked'].includes(row.status)?'Details required':'In progress / review'}));
}
export async function counsellorDelivery(db,user,input={}) {
  if(!/^[0-9a-f-]{36}$/i.test(input.lead_id||'')) bad('Choose a student');
  const [rows]=await db.execute("SELECT l.data AS `lead`,w.data AS work FROM lms_records l LEFT JOIN lms_records w ON w.collection='counsellor_work' AND w.id=l.id WHERE l.collection='inbound_leads' AND l.id=? AND JSON_EXTRACT(l.data,'$.deleted_at') IS NULL",[input.lead_id]);
  const lead=parse(rows[0]?.lead),work=parse(rows[0]?.work);
  if(!rows.length||(!isAdmin(user)&&work.assigned_to!==user.id)) bad('This student is not assigned to you',403);
  if(lead.extra_data?.is_test_lead) bad('Testing leads cannot be pushed',409);
  if(!['view','send'].includes(input.action)) bad('Unknown action');
  const ids=Array.isArray(lead.batch_ids)?lead.batch_ids.filter(id=>/^[0-9a-f-]{36}$/i.test(id)):[];
  const history=[];
  for(let start=0;start<ids.length;start+=500){
    const part=ids.slice(start,start+500);
    const [items]=await db.execute(`SELECT b.data AS batch,a.data AS attempt,u.data AS university,b.created_at FROM lms_records b LEFT JOIN lms_records a ON a.collection='leads' AND a.record_batch_id=b.id LEFT JOIN lms_records u ON u.collection='universities' AND u.id=JSON_UNQUOTE(JSON_EXTRACT(b.data,'$.university_id')) WHERE b.collection='upload_batches' AND b.id IN (${part.map(()=>'?').join(',')}) ORDER BY b.created_at DESC,a.created_at DESC`,part);
    history.push(...items.filter(row=>{
      const b=parse(row.batch),a=parse(row.attempt);
      const contact=b.contact_variant==='alternate'?{email:work.alternate_email,mobile:work.alternate_mobile}:lead;
      const email=String(contact.email||'').trim().toLowerCase(),mobile=String(contact.mobile||'').replace(/\D/g,'').slice(-10);
      if(b.contact_key && b.contact_key!==createHash('sha256').update(email+'|'+mobile).digest('hex'))return false;
      return !a.status || (String(a.email||'').trim().toLowerCase()===email && String(a.mobile||'').replace(/\D/g,'').slice(-10)===mobile);
    }));
  }
  history.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  const results=summarizeSheetDeliveries(history);
  const options=await counsellorEntry(db,user,{action:'options'});
  const enabled=options.tracking?options.universities.filter(u=>options.tracking.university_ids.includes(u.id)):options.universities;
  const targets=followUpTargets(work,results);
  const universities=work.follow_up_request&&!isAdmin(user)?enabled.filter(university=>targets.some(target=>target.university_id===university.id)):enabled;
  if(input.action==='send') {
    if(!Array.isArray(input.university_ids)||!input.university_ids.length||input.university_ids.some(id=>!universities.some(u=>u.id===id))) bad('Choose only an enabled university assigned for this follow-up');
    const contact=deliveryContact(lead,work,input.variant);
    return queueSelectedLeads(db,user,{lead_ids:[input.lead_id],university_ids:input.university_ids},{contact,variant:input.variant,owner:user.id});
  }
  return {universities,results,follow_up_targets:targets};
}


export function followUpTargets(work, results=[]) {
  if(!work.follow_up_request) return [];
  let saved=[];try {saved=JSON.parse(work.follow_up_targets||'[]');} catch {}
  if(Array.isArray(saved)&&saved.length) return saved.filter(target=>target&&/^[0-9a-f-]{36}$/i.test(target.university_id||''));
  // Assignments made before explicit target storage retain their recorded failed destinations.
  return results.filter(row=>['Fail','failed','DLL_Blocked','Needs_Review','Archive_Error'].includes(row.status))
    .map(row=>({university_id:row.university_id,university:row.university,reason:row.message,status:row.status}));
}

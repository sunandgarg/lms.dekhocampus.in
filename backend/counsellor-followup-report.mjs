import { isAdmin, partnerResponseSummary } from './access.mjs';
const parse = value => typeof value === 'string' ? JSON.parse(value) : value || {};
const idPattern = /^[0-9a-f-]{36}$/i;
const stamp = value => value instanceof Date ? value.toISOString() : value ? String(value).replace(' ', 'T').replace(/Z?$/, 'Z') : '';
export const followupStates = ['awaiting_details', 'details_saved', 'retry_pending', 'success', 'failed', 'duplicate'];
const failed = status => ['Fail','failed','DLL_Blocked','Needs_Review','Archive_Error','Retried'].includes(status);
function check(user, input) {
  if (!isAdmin(user)) throw Object.assign(new Error('Admin access required'), {status:403});
  if (input.followup_status && !['all', ...followupStates].includes(input.followup_status)) throw Object.assign(new Error('Choose a follow-up status'), {status:400});
}
export function followupRows(record, audits, deliveries, people) {
  const lead=parse(record.lead_data), work=parse(record.work_data), assignedAt=work.follow_up_requested_at;
  const person=id=>people.get(id)||{id,email:id||'',full_name:''};
  const owner=person(work.assigned_to);
  const alternateAudit=audits.filter(a=>['alternate_name','alternate_email','alternate_mobile'].some(k=>Object.hasOwn(a.changes||{},k))).sort((a,b)=>b.at.localeCompare(a.at))[0];
  const hasAlternate=Boolean(work.alternate_email && work.alternate_mobile);
  let targets=[];try {targets=JSON.parse(work.follow_up_targets||'[]');} catch {}
  targets=Array.isArray(targets)?targets.filter(target=>target&&idPattern.test(target.university_id||'')):[];
  if(!targets.length) {
    const prior=new Map();
    for(const delivery of [...deliveries].sort((a,b)=>b.at.localeCompare(a.at))) if(delivery.at<=assignedAt&&!prior.has(delivery.university_id)) prior.set(delivery.university_id,delivery);
    targets=[...prior.values()].filter(row=>failed(row.status)).map(row=>({...row,reason:row.reason}));
  }
  // Legacy assignments without a recorded destination remain visible for review.
  if(!targets.length)targets=[{university_id:'',university:'University not recorded',reason:'Review the original failure history to confirm the destination.'}];
  const unique=new Map(targets.map(target=>[target.university_id,target]));
  return [...unique.values()].map(target=>{
    const retry=deliveries.filter(row=>row.university_id===target.university_id&&row.at>=assignedAt).sort((a,b)=>b.at.localeCompare(a.at)||b.updated_at.localeCompare(a.updated_at)||b.id.localeCompare(a.id))[0];
    const state=retry ? retry.status==='Success'?'success':retry.status==='Duplicate'?'duplicate':failed(retry.status)?'failed':'retry_pending' : hasAlternate?'details_saved':'awaiting_details';
    const saver=alternateAudit?person(alternateAudit.by):null, sender=retry?person(retry.owner):null;
    const remarks=Array.from({length:10},(_,i)=>({text:work[`remark_${i+1}`]||'',at:work[`remark_${i+1}_at`]||'',by:work[`remark_${i+1}_by`]||''})).filter(r=>r.text).sort((a,b)=>b.at.localeCompare(a.at));
    return {id:record.id+':'+target.university_id,lead_id:record.id,name:lead.name||'',email:lead.email||'',mobile:lead.mobile||'',
      owner:work.assigned_to||'',counsellor:owner.full_name||owner.email||'Unassigned',counsellor_email:owner.email,
      assigned_at:assignedAt,university_id:target.university_id,university:target.university||'University',original_reason:target.reason||'',state,
      followup_status:work.status||'New',next_follow_up:work.next_follow_up||'',latest_remark:remarks[0]?.text||'',
      alternate_added_by:saver?(saver.full_name||saver.email):hasAlternate?'Saved earlier (author unavailable)':'',alternate_added_email:alternateAudit?.email||saver?.email||'',alternate_added_at:alternateAudit?.at||'',
      alternate_email:work.alternate_email||'',alternate_mobile:work.alternate_mobile||'',retry_at:retry?.at||'',retry_by:sender?.full_name||sender?.email||'',retry_email:sender?.email||'',
      result:retry?.status||'Not retried',reason:retry?.reason||'',contact_used:retry?.variant||'',alternate_primary:retry?.variant==='alternate'&&retry?.status==='Success'};
  });
}
async function* rows(db, config) {
  const {range,owner,university}=config;
  const [users]=await db.execute('SELECT id,full_name,email FROM lms_users',[]);
  const people=new Map(users.map(user=>[user.id,user]));
  let cursor='';
  while(true) {
    const [records]=await db.execute(`SELECT w.id,w.data AS work_data,i.data AS lead_data FROM lms_records w
      JOIN lms_records i ON i.collection='inbound_leads' AND i.id=w.id
      WHERE w.collection='counsellor_work' AND w.id>? AND JSON_EXTRACT(w.data,'$.follow_up_request') IS NOT NULL
      ${config.lead_ids?`AND w.id IN (${config.lead_ids.map(()=>'?').join(',')})`:"AND JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.follow_up_requested_at'))>=? AND JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.follow_up_requested_at'))<?"}
      AND JSON_EXTRACT(i.data,'$.deleted_at') IS NULL
      AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(i.data,'$.extra_data.is_test_lead')),'false') NOT IN ('true','1')
      ${owner==='all'?'':owner==='unassigned'?"AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assigned_to')),'') IN ('','null')":"AND JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assigned_to'))=?"}
      ORDER BY w.id LIMIT 250`,[cursor,...(config.lead_ids?config.lead_ids:[stamp(range.start),stamp(range.end)]),...(['all','unassigned'].includes(owner)?[]:[owner])]);
    if(!records.length)break;
    const ids=records.map(r=>r.id),marks=ids.map(()=>'?').join(',');
    const [auditRows]=await db.execute(`SELECT data FROM lms_records WHERE collection='counsellor_work_audit' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.lead_id')) IN (${marks}) AND (JSON_EXTRACT(data,'$.changes.alternate_email') IS NOT NULL OR JSON_EXTRACT(data,'$.changes.alternate_mobile') IS NOT NULL OR JSON_EXTRACT(data,'$.changes.alternate_name') IS NOT NULL)`,ids);
    const audits=auditRows.map(r=>parse(r.data));
    const batchOwners=new Map();
    for(const record of records)for(const id of parse(record.lead_data).batch_ids||[])if(idPattern.test(id)){const list=batchOwners.get(id)||[];list.push(record.id);batchOwners.set(id,list);}
    const batchIds=[...batchOwners.keys()],deliveries=new Map(ids.map(id=>[id,[]]));
    for(let start=0;start<batchIds.length;start+=250){
      const part=batchIds.slice(start,start+250);
      const [attempts]=await db.execute(`SELECT b.id,b.data AS batch,b.created_at AS pushed_at,a.id AS attempt_id,a.data AS attempt,a.created_at AS attempted_at,u.data AS university
        FROM lms_records b LEFT JOIN lms_records a ON a.collection='leads' AND a.record_batch_id=b.id AND JSON_EXTRACT(a.data,'$.deleted_at') IS NULL
        LEFT JOIN lms_records u ON u.collection='universities' AND u.id=b.record_university_id
        WHERE b.collection='upload_batches' AND b.id IN (${part.map(()=>'?').join(',')})`,part);
      for(const row of attempts){
        const batch=parse(row.batch),attempt=parse(row.attempt),uni=parse(row.university);
        for(const leadId of batchOwners.get(row.id)||[]){
          // A shared upload batch must not attribute another student's result to this follow-up.
          const original=parse(records.find(record=>record.id===leadId).lead_data);
          const linked=attempt.extra_data?.inbound_lead_id;
          if(row.attempt_id && (linked ? linked!==leadId : String(attempt.email||'').trim().toLowerCase()!==String(original.email||'').trim().toLowerCase() || String(attempt.mobile||'').replace(/\D/g,'').slice(-10)!==String(original.mobile||'').replace(/\D/g,'').slice(-10)))continue;
          deliveries.get(leadId).push({id:row.attempt_id||row.id,university_id:batch.university_id,university:uni.name||'University',owner:batch.user_id,
            variant:batch.contact_variant||'primary',at:stamp(row.pushed_at),updated_at:stamp(row.attempted_at),status:attempt.status||batch.status||'Pending',reason:partnerResponseSummary(attempt.api_response||batch.error_message||'')});
        }
      }
    }
    for(const record of records)for(const row of followupRows(record,audits.filter(a=>a.lead_id===record.id),deliveries.get(record.id),people))if(!university.length||university.includes(row.university_id))yield row;
    cursor=records.at(-1).id;
    if(records.length<250)break;
  }
}
export async function counsellorFollowupReport(db,user,input,config) {
  check(user,input);
  const connection=await db.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.beginTransaction();
    return await collectReport(connection,input,config);
  } finally {try {await connection.rollback();} finally {connection.release();}}
}
async function collectReport(db,input,config) {
  const summaries=new Map(),selected=[];let total=0;
  const page=Math.max(0,Math.min(100000,Math.floor(Number(input.page)||0)));
  for await(const row of rows(db,config)){
    const summary=summaries.get(row.owner)||{id:row.owner,name:row.counsellor,email:row.counsellor_email,assigned:0,alternate_added:0,...Object.fromEntries(followupStates.map(s=>[s,0]))};
    summary.assigned++;summary[row.state]++;if(row.alternate_email&&row.alternate_mobile)summary.alternate_added++;summaries.set(row.owner,summary);
    if(!input.followup_status||input.followup_status==='all'||row.state===input.followup_status){if(total>=page*25&&selected.length<25)selected.push(row);total++;}
  }
  return {range:{from:config.range.from,to:config.range.to},counsellors:[...summaries.values()].sort((a,b)=>a.name.localeCompare(b.name)),rows:selected,total};
}
const csvCell=v=>{const s=String(v??'');return '"'+(/^[\s]*[=+\-@]|^[\t\r\n]/.test(s)?"'"+s:s).replaceAll('"','""')+'"';};
export async function* counsellorFollowupCsv(db,user,input,config){
  check(user,input);
  const columns={counsellor:'Assigned counsellor',counsellor_email:'Counsellor login',assigned_at:'Follow-up assigned at (IST)',name:'Student',email:'Email',mobile:'Mobile',university:'University',original_reason:'Original failure reason',state:'Follow-up progress',followup_status:'Counsellor status',next_follow_up:'Next follow-up date',latest_remark:'Latest remark',alternate_added_by:'Alternate details saved by',alternate_added_email:'Saved by login',alternate_added_at:'Alternate saved at (IST)',alternate_email:'Alternate email',alternate_mobile:'Alternate mobile',retry_by:'Retry by',retry_email:'Retry login',retry_at:'Retry at (IST)',result:'Latest retry result',reason:'Retry reason',contact_used:'Contact used',alternate_primary:'Alternate primary'};
  const connection=await db.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.beginTransaction();
    yield '\uFEFF'+Object.values(columns).map(csvCell).join(',')+'\r\n';
    const labels={awaiting_details:'Need details',details_saved:'Details saved',retry_pending:'Retry pending',success:'Success',failed:'Failed again',duplicate:'Duplicate'};
    for await(const row of rows(connection,config))if(!input.followup_status||input.followup_status==='all'||row.state===input.followup_status)yield Object.keys(columns).map(key=>csvCell(key.endsWith('_at')&&row[key]?new Date(Date.parse(row[key])+330*60000).toISOString().slice(0,19).replace('T',' '):key==='state'?labels[row.state]:key==='alternate_primary'?(row[key]?'Yes':'No'):row[key])).join(',')+'\r\n';
  } finally {try {await connection.rollback();} finally {connection.release();}}
}

export async function assertFollowupReassignment(db, followups, previousOwner) {
  const expected=new Set(followups.map(row=>row.lead_id+':'+row.university_id));
  const ids=[...new Set(followups.map(row=>row.lead_id))];
  for await(const row of rows(db,{lead_ids:ids,owner:'all',university:[]})) {
    if(!expected.has(row.id))continue;
    if(row.owner!==(previousOwner==='unassigned'?'':previousOwner))throw Object.assign(new Error('A selected lead was reassigned already. Refresh the report and select again.'),{status:409});
    if(!['awaiting_details','details_saved','retry_pending','failed'].includes(row.state))throw Object.assign(new Error('A selected follow-up is no longer pending or failed. Refresh the report and select again.'),{status:409});
    expected.delete(row.id);
  }
  if(expected.size)throw Object.assign(new Error('A selected follow-up is unavailable. Refresh the report and select again.'),{status:409});
}

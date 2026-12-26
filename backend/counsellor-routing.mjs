import { randomUUID } from 'node:crypto';
import { isAdmin, partnerResponseSummary } from './access.mjs';
const parse=v=>typeof v==='string'?JSON.parse(v):v||{};
const ID=/^[0-9a-f-]{36}$/i;
const CONFIG='counsellor-auto-routing';
const teamSQL=`SELECT DISTINCT u.id,u.email,u.full_name FROM lms_users u JOIN lms_records p ON p.collection='user_permissions' AND p.record_user_id=u.id WHERE u.is_approved=1 AND JSON_UNQUOTE(JSON_EXTRACT(p.data,'$.permission'))='crm.counsellor'`;
const defaults={enabled:false,mode:'round_robin',priority:'failed_first',users:[],rules:[],include_existing:false};
export function chooseRouting(config, failures, universityIds, eligible){
 if(config.priority==='failed_only'&&!failures.length)return null;
 if(config.mode==='university')return config.rules.find(r=>universityIds.includes(r.university_id)&&eligible.includes(r.user_id))?.user_id||null;
 const pool=config.users.filter(id=>eligible.includes(id));
 return pool.length?pool[(config.turn||0)%pool.length]:null;
}
export async function routingSettings(db,user,input={}){
 if(!isAdmin(user))throw Object.assign(new Error('Admin access required'),{status:403});
 const [users]=await db.execute(teamSQL);
 const [universities]=await db.execute("SELECT id,JSON_UNQUOTE(JSON_EXTRACT(data,'$.name')) AS name FROM lms_records WHERE collection='universities' ORDER BY name");
 if(input.action==='save'){
 const c=input.config;
 if(!c||typeof c.enabled!=='boolean'||typeof c.include_existing!=='boolean'||!['round_robin','university'].includes(c.mode)||!['failed_first','failed_only','newest'].includes(c.priority)||!Array.isArray(c.users)||!Array.isArray(c.rules)||c.users.length>100||c.rules.length>200||c.users.some(id=>!ID.test(id)||!users.some(u=>u.id===id))||c.rules.some(r=>!r||!users.some(u=>u.id===r.user_id)||!universities.some(u=>u.id===r.university_id))||new Set(c.rules.map(r=>r.university_id)).size!==c.rules.length||c.enabled&&!(c.mode==='round_robin'?c.users.length:c.rules.length))throw Object.assign(new Error('Choose valid counsellors and unique university rules'),{status:400});
 const config={enabled:c.enabled,mode:c.mode,priority:c.priority,users:[...new Set(c.users)],rules:c.rules.map(({user_id,university_id})=>({user_id,university_id})),include_existing:c.include_existing,turn:0,cursor:'',saved_at:new Date().toISOString(),saved_by:user.id,saved_email:user.email};
 await db.execute("INSERT INTO lms_records(collection,id,data) VALUES('counsellor_routing',?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)",[CONFIG,JSON.stringify(config)]);
 }
 const [saved]=await db.execute("SELECT data FROM lms_records WHERE collection='counsellor_routing' AND id=?",[CONFIG]);
 return {config:{...defaults,...parse(saved[0]?.data)},users,universities};
}
export async function runCounsellorRouting(db){
 const conn=await db.getConnection();
 try{
 await conn.beginTransaction();
 const [settings]=await conn.execute("SELECT data FROM lms_records WHERE collection='counsellor_routing' AND id=? FOR UPDATE",[CONFIG]);
 const c=parse(settings[0]?.data);if(!c.enabled){await conn.commit();return;}
 const [people]=await conn.execute(teamSQL);const eligible=people.map(u=>u.id);
 const [leads]=await conn.execute(`SELECT l.id,l.data FROM lms_records l LEFT JOIN lms_records w ON w.collection='counsellor_work' AND w.id=l.id WHERE l.collection='inbound_leads' AND l.id>? AND JSON_EXTRACT(l.data,'$.deleted_at') IS NULL AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.data,'$.extra_data.is_test_lead')),'false') NOT IN ('true','1') AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assigned_to')),'') IN ('','null') ${c.include_existing?'':"AND l.created_at>=?"} ORDER BY l.id LIMIT 50`,[c.cursor||'',...(c.include_existing?[]:[c.saved_at.slice(0,23).replace('T',' ')])]);
 const candidates=[];
 for(const row of leads){
 const lead=parse(row.data), batches=(lead.batch_ids||[]).filter(id=>ID.test(id)).slice(-100);
 let attempts=[];
 if(batches.length){[attempts]=await conn.execute(`SELECT a.data,u.data AS university,a.created_at FROM lms_records a LEFT JOIN lms_records u ON u.collection='universities' AND u.id=a.record_university_id WHERE a.collection='leads' AND a.record_batch_id IN (${batches.map(()=>'?').join(',')}) AND JSON_EXTRACT(a.data,'$.deleted_at') IS NULL ORDER BY a.created_at DESC,a.id DESC`,batches);}
 const latest=new Map();
 for(const a of attempts){const d=parse(a.data);if(d.extra_data?.inbound_lead_id?d.extra_data.inbound_lead_id!==row.id:String(d.email||'').trim().toLowerCase()!==String(lead.email||'').trim().toLowerCase()||String(d.mobile||'').replace(/\D/g,'').slice(-10)!==String(lead.mobile||'').replace(/\D/g,'').slice(-10))continue;if(!ID.test(d.university_id||'')||latest.has(d.university_id))continue;latest.set(d.university_id,{lead_id:row.id,university_id:d.university_id,university:parse(a.university).name||'University',status:d.status,reason:partnerResponseSummary(d.api_response||''),retry_at:new Date(a.created_at).toISOString()});}
 const failures=[...latest.values()].filter(a=>['Fail','failed','Duplicate','Needs_Review'].includes(a.status)&&!/rate.?limit|daily.?limit|quota|too many requests/i.test(a.reason));
 const universityIds=[...failures.map(f=>f.university_id),...latest.keys(),lead.university_id].filter(Boolean);
 candidates.push({row,failures,universityIds});
 }
 if(c.priority==='failed_first')candidates.sort((a,b)=>Number(Boolean(b.failures.length))-Number(Boolean(a.failures.length)));
 let assigned=0;
 for(const {row,failures,universityIds} of candidates){
 const owner=chooseRouting(c,failures,universityIds,eligible);if(!owner)continue;
 // Match manual assignment's lead lock, then recheck ownership before writing.
 await conn.execute("SELECT id FROM lms_records WHERE collection='inbound_leads' AND id=? FOR UPDATE",[row.id]);
 const [work]=await conn.execute("SELECT data FROM lms_records WHERE collection='counsellor_work' AND id=?",[row.id]);
 const before=parse(work[0]?.data);if(before.assigned_to)continue;
 const contact=parse(row.data);
 if(contact.email&&contact.mobile){
 const [otherOwners]=await conn.execute(`SELECT w.id FROM lms_records l JOIN lms_records w ON w.collection='counsellor_work' AND w.id=l.id WHERE l.collection='inbound_leads' AND l.record_email=? AND l.record_mobile=? AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(w.data,'$.assigned_to')),'') NOT IN ('','null') LIMIT 1`,[String(contact.email).trim().toLowerCase(),String(contact.mobile).replace(/\D/g,'').slice(-10)]);
 if(otherOwners.length)continue;
 }
 const now=new Date().toISOString();const patch={assignment_bucket:failures.length?'recovery':'bulk',assigned_to:owner,updated_at:now,updated_by:c.saved_by,assignment_method:c.mode,auto_assigned:true,...(failures.length?{follow_up_request:'Confirm genuine student details or collect alternate contact details for the recorded university response.',follow_up_requested_at:now,follow_up_requested_by:c.saved_email,follow_up_targets:JSON.stringify(failures)}:{})};
 await conn.execute("INSERT INTO lms_records(collection,id,data) VALUES('counsellor_work',?,?) ON DUPLICATE KEY UPDATE data=JSON_MERGE_PATCH(data,VALUES(data))",[row.id,JSON.stringify(patch)]);
 await conn.execute("INSERT INTO lms_records(collection,id,data) VALUES('counsellor_work_audit',?,?)",[randomUUID(),JSON.stringify({lead_id:row.id,by:c.saved_by,email:c.saved_email,at:now,before:{assigned_to:before.assigned_to||null},changes:patch})]);
 c.turn=(c.turn||0)+1;assigned++;
 }
 c.cursor=leads.length===50?leads.at(-1).id:'';c.last_run=new Date().toISOString();c.last_assigned=assigned;c.total_assigned=(c.total_assigned||0)+assigned;
 await conn.execute("UPDATE lms_records SET data=? WHERE collection='counsellor_routing' AND id=?",[JSON.stringify(c),CONFIG]);await conn.commit();
 }catch(error){await conn.rollback();throw error;}finally{conn.release();}
}

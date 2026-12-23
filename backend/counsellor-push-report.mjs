import { counsellorFollowupReport, counsellorFollowupCsv } from './counsellor-followup-report.mjs';
import { isAdmin, partnerResponseSummary } from './access.mjs';
const metrics = {
  pushed: '1=1', success: "status='Success'", failed: "status IN ('Fail','failed','DLL_Blocked','Needs_Review','Archive_Error','Retried')",
  duplicate: "status='Duplicate'", alternate_primary: "status='Success' AND variant='alternate'",
};
export function pushReportRange(input, now=new Date()) {
  const today=new Date(+now+330*60000).toISOString().slice(0,10);
  const from=input.from ?? today, to=input.to ?? today;
  for(const day of [from,to]) if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day) throw Object.assign(new Error('Choose valid dates'),{status:400});
  if(from>to||to>today)throw Object.assign(new Error('Choose dates in order through today'),{status:400});
  const sqlDate=value=>new Date(value).toISOString().slice(0,23).replace('T',' ');
  return {from,to,start:sqlDate(Date.parse(from)-330*60000),end:sqlDate(Date.parse(to)+86400000-330*60000)};
}
const team=`SELECT u.id,u.full_name,u.email FROM lms_users u WHERE EXISTS
 (SELECT 1 FROM lms_records p WHERE p.collection='user_permissions' AND p.record_user_id=u.id AND JSON_UNQUOTE(JSON_EXTRACT(p.data,'$.permission'))='crm.counsellor')`;
// Attribute delivery to the batch creator, never the student's current assignee.
// One contact/university batch is one push; transport retries within that batch count once.
const history=university=>`WITH ranked AS (
 SELECT a.id,a.data,b.record_university_id AS university_id,b.record_user_id AS owner_id,b.created_at AS pushed_at,
 COALESCE(JSON_UNQUOTE(JSON_EXTRACT(u.data,'$.name')),'University') AS university,
 COALESCE(JSON_UNQUOTE(JSON_EXTRACT(b.data,'$.contact_variant')),JSON_UNQUOTE(JSON_EXTRACT(a.data,'$.extra_data.contact_variant')),'primary') AS variant,
 a.record_status AS status,
 ROW_NUMBER() OVER(PARTITION BY b.id,LOWER(TRIM(COALESCE(a.record_email,''))),COALESCE(a.record_mobile,a.id) ORDER BY a.created_at DESC,a.id DESC) AS delivery_rank
 FROM lms_records b JOIN lms_records a ON a.collection='leads' AND a.record_batch_id=b.id
 JOIN (${team}) t ON t.id=b.record_user_id
 LEFT JOIN lms_records u ON u.collection='universities' AND u.id=b.record_university_id
 LEFT JOIN lms_records i ON i.collection='inbound_leads' AND i.id=JSON_UNQUOTE(JSON_EXTRACT(a.data,'$.extra_data.inbound_lead_id'))
 WHERE b.collection='upload_batches' AND b.created_at>=? AND b.created_at<?${university.length?' AND b.record_university_id IN ('+university.map(()=>'?').join(',')+')':''}
 AND JSON_EXTRACT(a.data,'$.deleted_at') IS NULL
 AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(i.data,'$.extra_data.is_test_lead')),'false') NOT IN ('true','1')
), deliveries AS (SELECT * FROM ranked WHERE delivery_rank=1)`;
function universityFilter(input) {
 const raw=input.university||'';
 if(typeof raw!=='string')throw Object.assign(new Error('Choose valid universities'),{status:400});
 const values=[...new Set(raw.split(',').filter(Boolean))];
 if(values.length>100||values.some(value=>!/^[0-9a-f-]{36}$/i.test(value)))throw Object.assign(new Error('Choose valid universities'),{status:400});
 return values;
}
export async function counsellorPushReport(db,user,input={}) {
  if(!isAdmin(user))throw Object.assign(new Error('Admin access required'),{status:403});
  if(input.action==='followup_report') return counsellorFollowupReport(db,user,input,pushExportInput(input));
  const range=pushReportRange(input), university=universityFilter(input), dates=[range.start,range.end,...university];
  if(input.action==='push_overview') {
    const counters=Object.entries(metrics).map(([key,where])=>`SUM(CASE WHEN ${where} THEN 1 ELSE 0 END) AS ${key}`).join(',');
    const [rows]=await db.execute(`${history(university)}, totals AS (SELECT owner_id,${counters} FROM deliveries GROUP BY owner_id)
     SELECT t.id,t.full_name,t.email,${Object.keys(metrics).map(k=>`COALESCE(n.${k},0) AS ${k}`).join(',')}
     FROM (${team}) t LEFT JOIN totals n ON n.owner_id=t.id ORDER BY t.full_name,t.email`,dates);
    const [universities]=await db.execute("SELECT id,JSON_UNQUOTE(JSON_EXTRACT(data,'$.name')) AS name FROM lms_records WHERE collection='universities' ORDER BY name,id",[]);
    const [by_university]=await db.execute(`${history(university)} SELECT owner_id,university_id,${counters} FROM deliveries GROUP BY owner_id,university_id`,dates);
    return {range:{from:range.from,to:range.to},university,universities,counsellors:rows,by_university};
  }
  if(input.action!=='push_leads'||!Object.hasOwn(metrics,input.metric)||typeof input.owner!=='string'||!/^[0-9a-f-]{36}$/i.test(input.owner))throw Object.assign(new Error('Choose a counsellor and result'),{status:400});
  const page=Math.max(0,Math.min(100000,Math.floor(Number(input.page)||0))),size=25;
  const where=`owner_id=? AND (${metrics[input.metric]})`, params=[...dates,input.owner];
  const [counts]=await db.execute(`${history(university)} SELECT COUNT(*) AS total FROM deliveries WHERE ${where}`,params);
  const [rows]=await db.execute(`${history(university)} SELECT id,data,university,university_id,status,variant,pushed_at FROM deliveries WHERE ${where} ORDER BY pushed_at DESC,id DESC LIMIT ${size} OFFSET ${page*size}`,params);
  return {total:Number(counts[0].total),rows:rows.map(row=>{
    const data=typeof row.data==='string'?JSON.parse(row.data):row.data;
    return {id:row.id,inbound_id:data.extra_data?.inbound_lead_id||'',name:data.name||'',email:data.email||'',mobile:data.mobile||'',university:row.university,university_id:row.university_id,status:row.status,variant:row.variant,pushed_at:row.pushed_at instanceof Date?row.pushed_at.toISOString():String(row.pushed_at).replace(' ','T')+'Z',reason:partnerResponseSummary(data.api_response||'')};
  })};
}

export function pushExportInput(input={}) {
 const range=pushReportRange(input),owner=input.owner||'all',metric=input.metric||'pushed';
 if((owner!=='all'&&!(owner==='unassigned'&&(input.followup==='1'||input.action==='followup_report'))&&!/^[0-9a-f-]{36}$/i.test(owner))||!Object.hasOwn(metrics,metric))throw Object.assign(new Error('Choose a counsellor and result'),{status:400});
 return {range,owner,metric,university:universityFilter(input)};
}
function csvCell(value) {
 const text=String(value??'');const safe=/^[\s]*[=+\-@]|^[\t\r\n]/.test(text)?"'"+text:text;
 return '"'+safe.replaceAll('"','""')+'"';
}
export async function* counsellorPushCsv(db,user,input={}) {
 if(!isAdmin(user))throw Object.assign(new Error('Admin access required'),{status:403});
 if(input.followup==='1'){yield* counsellorFollowupCsv(db,user,input,pushExportInput(input));return;}
 const {range,owner,metric,university}=pushExportInput(input);
 if(input.summary==='1') {
  const report=await counsellorPushReport(db,user,{...input,action:'push_overview'});
  const columns=report.universities.filter(u=>university.length?university.includes(u.id):report.by_university.some(row=>row.university_id===u.id));
  const labels={pushed:'Pushed',success:'Success',failed:'Failed / review',duplicate:'Duplicate',alternate_primary:'Alternate primary'};
  yield '\uFEFF'+['Counsellor','Counsellor login',...columns.flatMap(u=>Object.values(labels).map(label=>u.name+' - '+label))].map(csvCell).join(',')+'\r\n';
  for(const person of report.counsellors.filter(p=>owner==='all'||p.id===owner)) {
   const values=columns.flatMap(u=>{const row=report.by_university.find(r=>r.owner_id===person.id&&r.university_id===u.id);return Object.keys(labels).map(key=>Number(row?.[key]||0));});
   yield [person.full_name||person.email,person.email,...values].map(csvCell).join(',')+'\r\n';
  }
  return;
 }
 const conn=await db.getConnection();
 try {
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await conn.beginTransaction();
  const where=`(${metrics[metric]})${owner==='all'?'':' AND owner_id=?'}`;
  const params=[range.start,range.end,...university,...(owner==='all'?[]:[owner])];
  let offset=0;
  while(true){
   const [rows]=await conn.execute(`${history(university)} SELECT d.*,t.full_name AS counsellor_name,t.email AS counsellor_email FROM deliveries d JOIN (${team}) t ON t.id=d.owner_id WHERE ${where} ORDER BY pushed_at DESC,d.id DESC LIMIT 1000 OFFSET ${offset}`,params);
   const lines=[];
   if(offset===0)lines.push('\uFEFF'+['Counsellor','Counsellor login','Pushed at (IST)','Student name','Email','Mobile','University','Status','Reason','Contact used','Alternate primary','Delivery ID'].map(csvCell).join(','));
   for(const row of rows){
    const data=typeof row.data==='string'?JSON.parse(row.data):row.data;
    const utc=row.pushed_at instanceof Date?row.pushed_at:new Date(String(row.pushed_at).replace(' ','T')+'Z');
    const at=new Date(+utc+330*60000).toISOString().slice(0,19).replace('T',' ');
    lines.push([row.counsellor_name||row.counsellor_email,row.counsellor_email,at,data.name,data.email,data.mobile,row.university,row.status,partnerResponseSummary(data.api_response||''),row.variant==='alternate'?'Alternate':'Primary',row.variant==='alternate'&&row.status==='Success'?'Yes':'No',row.id].map(csvCell).join(','));
   }
   if(lines.length)yield lines.join('\r\n')+'\r\n';
   if(rows.length<1000)break;
   offset+=rows.length;
  }
  await conn.commit();
 } finally {try {await conn.rollback();} finally {conn.release();}}
}

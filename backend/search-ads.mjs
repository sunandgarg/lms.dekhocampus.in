import { createHash, randomUUID } from 'node:crypto';
import { isAdmin } from './access.mjs';
import { reportRange } from './university-delivery-report.mjs';
import { PROVIDERS, validateSearchConnection, refreshSearchToken, googleReport, microsoftReport, safeAdsError } from './search-ads-providers.mjs';
const CREDS='_search_ads_credentials', STATUS='_search_ads_status', DAILY='_search_ads_daily', LINKS='_search_ads_links';
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,32);
const save=(db,table,id,data)=>db.execute('INSERT INTO lms_records(collection,id,data) VALUES(?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)',[table,id,JSON.stringify(data)]);
function admin(user){if(!isAdmin(user))throw Object.assign(new Error('Admin access required'),{status:403});}
const today=()=>new Date(Date.now()+19800000).toISOString().slice(0,10);
const days=(from,to)=>{const result=[];for(let day=from;day<=to;day=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10))result.push(day);return result;};
const defaultWindow=()=>({from:new Date(Date.parse(today()+'T00:00:00Z')-27*86400000).toISOString().slice(0,10),to:today()});
export async function connectSearchAds(db,user,input){
 admin(user);const c=validateSearchConnection(input);
 const [rows]=await db.execute('SELECT id FROM lms_records WHERE collection=?',[CREDS]);if(rows.length>=30&&!rows.some(r=>r.id===c.id))throw Object.assign(new Error('Up to 30 reporting accounts can be connected.'),{status:400});
 const tx=await db.getConnection();try{await tx.beginTransaction();
 await save(tx,CREDS,c.id,{...c,updated_by:user.id,updated_at:new Date().toISOString()});
 const [old]=await tx.execute('SELECT data FROM lms_records WHERE collection=? AND id=?',[STATUS,c.id]);
 await save(tx,STATUS,c.id,{...parse(old[0]?.data),id:c.id,provider:c.provider,account_id:c.account_id,name:c.name,status:'pending',message:'Credentials saved. Waiting for the server to verify reporting access.',next_attempt_at:null});
 await save(tx,'_search_ads_audit',randomUUID(),{action:'connect',account:c.id,name:c.name,by:user.id,at:new Date().toISOString()});await tx.commit();
 }catch(e){await tx.rollback();throw e;}finally{tx.release();}
 return {ok:true,id:c.id,status:'pending',message:'Connection saved. Verification and the first 28-day sync start automatically within one minute.'};
}
export async function requestSearchSync(db,user,input){
 admin(user);const {from,to}=input;reportRange(from,to);if(to>today())throw Object.assign(new Error('Choose today or an earlier date.'),{status:400});
 const [records]=await db.execute('SELECT id,data FROM lms_records WHERE collection=?',[CREDS]);
 for(const r of records){if(input.id&&input.id!==r.id)continue;const [existing]=await db.execute('SELECT data FROM lms_records WHERE collection=? AND id=?',[STATUS,r.id]);const c=parse(r.data);await save(db,STATUS,r.id,{...parse(existing[0]?.data),id:r.id,provider:c.provider,account_id:c.account_id,name:c.name,requested_range:{from,to},next_attempt_at:null});}
 return {ok:true,message:'Requested date range queued for background sync.'};
}
export async function linkSearchCampaign(db,user,input){
 admin(user);if(!/^local:[a-f0-9]{64}$/.test(input?.local_g||'')||! /^(google|microsoft):\d{1,18}:\d{1,30}$/.test(input?.g||''))throw Object.assign(new Error('Choose an LMS campaign and a connected advertising campaign.'),{status:400});
 const [reports]=await db.execute("SELECT data FROM lms_records WHERE collection=? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.account'))=?",[DAILY,input.g.split(':').slice(0,2).join(':')]);
 if(!reports.some(r=>(parse(r.data).rows||[]).some(c=>c.g===input.g)))throw Object.assign(new Error('Sync this advertising campaign before linking leads.'),{status:400});
 await save(db,LINKS,hash(input.local_g),{local_g:input.local_g,g:input.g,by:user.id,at:new Date().toISOString()});
 return {ok:true,message:'Reporting link saved. Original source, medium and campaign stay unchanged. Refresh after one minute.'};
}
export async function syncSearchAds(db,{now=new Date(),fetcher=fetch,providers={google:googleReport,microsoft:microsoftReport}}={}) {
 const lock=await db.getConnection();let acquired=false;
 try {
  const [locks]=await lock.execute("SELECT GET_LOCK('lms_search_ads_sync',0) acquired");acquired=Number(locks[0]?.acquired)===1;if(!acquired)return;
  const [connections]=await db.execute('SELECT id,data FROM lms_records WHERE collection=?',[CREDS]);
  for(const record of connections){
   const c=parse(record.data);const [states]=await db.execute('SELECT data FROM lms_records WHERE collection=? AND id=?',[STATUS,c.id]);const previous=parse(states[0]?.data)||{};
   if(Date.parse(previous.next_attempt_at)>now.getTime())continue;
   const range=previous.requested_range||defaultWindow();const attempted_at=new Date().toISOString();
   try{
    const auth=await refreshSearchToken(c,fetcher);
    if(auth.refresh_token!==c.refresh_token){c.refresh_token=auth.refresh_token;await save(db,CREDS,c.id,c);}
    const result=await providers[c.provider](c,auth.access_token,range.from,range.to,fetcher);
    const tx=await db.getConnection();try{await tx.beginTransaction();
     for(const day of days(range.from,range.to))await save(tx,DAILY,hash(`${c.id}:${day}`),{account:c.id,day,synced_at:attempted_at,rows:result.rows.filter(r=>r.day===day)});
     await save(tx,STATUS,c.id,{id:c.id,provider:c.provider,account_id:c.account_id,name:c.name,provider_name:result.account.name,currency:result.account.currency,timezone:result.account.timezone,status:'ok',message:'Automatic reporting is up to date.',attempted_at,last_success_at:attempted_at,next_attempt_at:new Date(Date.now()+3600000).toISOString(),from:range.from,to:range.to});
     await tx.commit();
    }catch(e){await tx.rollback();throw e;}finally{tx.release();}
   }catch(e){await save(db,STATUS,c.id,{...previous,id:c.id,provider:c.provider,account_id:c.account_id,name:c.name,status:'needs_attention',message:safeAdsError(e),attempted_at,next_attempt_at:new Date(Date.now()+15*60000).toISOString()});}
  }
 }finally{try{if(acquired)await lock.execute("SELECT RELEASE_LOCK('lms_search_ads_sync')");}finally{lock.release();}}
}
export async function searchAdsPerformance(db,from,to){
 reportRange(from,to);
 const [states]=await db.execute('SELECT data FROM lms_records WHERE collection=?',[STATUS]);
 const [reports]=await db.execute("SELECT data FROM lms_records WHERE collection=? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.day'))>=? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.day'))<=?",[DAILY,from,to]);
 const accounts=states.map(r=>{const a=parse(r.data);return a.status==='ok'&&Date.now()-Date.parse(a.last_success_at)>3*3600000?{...a,status:'needs_attention',message:'Automatic reporting is overdue. Check the connection and sync again.'}:a;});const daily=reports.map(r=>parse(r.data));const expected=days(from,to).length;const groups=new Map();
 for(const snapshot of daily)for(const r of snapshot.rows||[]){const existing=groups.get(r.g)||{...r,spend:0,clicks:0,impressions:0,conversions:0};for(const key of ['spend','clicks','impressions','conversions'])existing[key]+=Number(r[key]);groups.set(r.g,existing);}
 const campaigns=[...groups.values()].map(c=>{const account=accounts.find(a=>a.id===`${c.provider}:${c.account_id}`);const coverage=daily.filter(d=>d.account===account?.id);const fresh=account?.status==='ok'&&Date.now()-Date.parse(account.last_success_at)<3*3600000;
  return {...c,account_name:account?.name||c.account_id,complete:coverage.length===expected,fresh,covered_days:coverage.length,expected_days:expected};});
 const [links]=await db.execute('SELECT data FROM lms_records WHERE collection=?',[LINKS]);
 return {accounts,campaigns,links:links.map(r=>parse(r.data)),daily:daily.flatMap(d=>d.rows||[]),expected_days:expected};
}

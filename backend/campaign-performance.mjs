import { searchAdsPerformance } from './search-ads.mjs';
import { campaignCosts } from './campaign-costs.mjs';
import { shortPartnerReason, reportRange } from './university-delivery-report.mjs';
import { maskMobile, maskContactText } from './mask-contact.mjs';
import { isAdmin, canUpload } from './access.mjs';

const cache = new WeakMap();
const pending = new WeakMap();
const metaCache = new Map();
const PRIVATE_COLLECTION = '_meta_reporting_credentials'; // Deliberately absent from records/export allowlists.
const clean = (value) => String(value ?? '').trim();
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function admin(user) { if (!isAdmin(user)) fail('Admin access required', 403); }
const j = (alias, path) => `NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(${alias}.data,'$.${path}')),'null'),'')`;
const alive = (a) => `(${j(a, 'deleted_at')} IS NULL AND COALESCE(${j(a, 'extra_data.is_test_lead')},'false') <> 'true')`;

// Filter the intake cohort first; never fetch every lead into the browser or truncate at 10,000.
function cohort(metaOnly=false, includeTests=false) {
  return `WITH raw AS (
    SELECT i.id, i.created_at, COALESCE(${j('i','extra_data.is_test_lead')},'false')='true' is_test, ${j('i','source')} source, ${j('i','campaign')} campaign,
      ${j('i','connection_name')} connection_name, ${j('i','extra_data.attribution_medium')} medium,
      ${j('i','extra_data.incoming_campaign')} original_campaign,
      CASE WHEN ${j('i','extra_data.ad_platform')} IN ('google','microsoft') AND ${j('i','extra_data.ad_account_id')} REGEXP '^[0-9]{1,18}$' AND ${j('i','extra_data.ad_campaign_id')} REGEXP '^[0-9]{1,30}$' THEN CONCAT(${j('i','extra_data.ad_platform')},':',${j('i','extra_data.ad_account_id')},':',${j('i','extra_data.ad_campaign_id')}) END search_g,
      CASE WHEN COALESCE(${j('i','extra_data.ad_platform')},'') NOT IN ('google','microsoft') AND ${j('i','extra_data.campaign_id')} REGEXP '^[0-9]{5,30}$' THEN ${j('i','extra_data.campaign_id')} END campaign_id,
      CASE WHEN COALESCE(i.record_email,'') = '' AND COALESCE(i.record_mobile,'') = '' THEN i.id
        ELSE SHA2(CONCAT(LOWER(TRIM(COALESCE(i.record_email,''))),'|',
          CASE WHEN REGEXP_REPLACE(COALESCE(i.record_mobile,''),'[^0-9]','') REGEXP '^91[0-9]{10}$'
            THEN RIGHT(REGEXP_REPLACE(i.record_mobile,'[^0-9]',''),10)
            ELSE REGEXP_REPLACE(COALESCE(i.record_mobile,''),'[^0-9]','') END),256) END student
    FROM lms_records i WHERE i.collection='inbound_leads' AND i.created_at >= ? AND i.created_at < ? AND ${includeTests ? `${j('i','deleted_at')} IS NULL` : alive('i')}
  ), unlinked AS (
    SELECT raw.*, COALESCE(search_g,IF(campaign_id IS NOT NULL,CONCAT('meta:',campaign_id),CONCAT('local:',SHA2(CAST(JSON_ARRAY(source,medium,campaign,original_campaign,connection_name) AS CHAR),256)))) raw_g FROM raw
  ), base AS (SELECT unlinked.*, COALESCE(${j('mapping','g')},unlinked.raw_g) g FROM unlinked LEFT JOIN lms_records mapping ON mapping.collection='_search_ads_links' AND mapping.id=LEFT(SHA2(unlinked.raw_g,256),32) ${metaOnly ? `WHERE COALESCE(${j('mapping','g')},unlinked.raw_g) LIKE 'meta:%'` : ''})`;
}
function outcomes() {
  return `, ranked AS (
    SELECT b.g,b.student,l.record_university_id university_id,l.record_status,
      FIRST_VALUE(l.id) OVER(PARTITION BY b.g,b.student,l.record_university_id ORDER BY (LOWER(l.record_status)='success') DESC,l.created_at DESC,l.id DESC) result_id,
      MAX(LOWER(l.record_status)='success') OVER(PARTITION BY b.g,b.student,l.record_university_id) accepted,
      ROW_NUMBER() OVER(PARTITION BY b.g,b.student,l.record_university_id ORDER BY l.created_at DESC,l.id DESC) rn
    FROM base b JOIN lms_records l FORCE INDEX (records_inbound) ON l.collection='leads' AND b.id=l.record_inbound_id
    WHERE l.collection='leads' AND ${alive('l')}
  ), results AS (
    SELECT g,student,university_id,result_id,CASE WHEN accepted=1 THEN 'success'
      WHEN LOWER(record_status)='duplicate' THEN 'duplicate'
      WHEN LOWER(record_status) IN ('fail','failed','needs_review','archive_error','dll_blocked','retried') THEN 'failed'
      ELSE 'pending' END status,
      CASE WHEN accepted=1 OR LOWER(record_status) IN ('success','duplicate','fail','failed') THEN 1 ELSE 0 END confirmed
    FROM ranked WHERE rn=1
  )`;
}

export async function intakePerformance(db, from, to, metaOnly=false) {
  const range = reportRange(from,to);
  const key = `${from}|${to}|${metaOnly}`;
  let entries=cache.get(db); if(!entries){entries=new Map();cache.set(db,entries);}
  let flights=pending.get(db); if(!flights){flights=new Map();pending.set(db,flights);}
  const hit=entries.get(key); if(hit && hit.until>Date.now()) return hit.value;
  if(flights.has(key))return flights.get(key);
  const work=(async()=>{
  const [campaigns] = await db.execute(`${cohort(metaOnly,true)} SELECT g,
    MAX(campaign_id) campaign_id, GROUP_CONCAT(DISTINCT campaign SEPARATOR ' · ') campaign,
    GROUP_CONCAT(DISTINCT original_campaign SEPARATOR ' · ') original_campaign,
    GROUP_CONCAT(DISTINCT source SEPARATOR '|||') sources,GROUP_CONCAT(DISTINCT medium SEPARATOR '|||') mediums,
    GROUP_CONCAT(DISTINCT connection_name SEPARATOR ' · ') connection_name,
    COUNT(*) received_total,SUM(is_test) test_excluded,SUM(is_test=0) submissions,COUNT(DISTINCT CASE WHEN is_test=0 THEN student END) unique_leads
    FROM base GROUP BY g`,range);
  const [delivery] = await db.execute(`${cohort(metaOnly)} ${outcomes()}
    SELECT r.g, r.university_id, MAX(${j('u','name')}) university, r.status,COUNT(DISTINCT r.student) n
    FROM results r LEFT JOIN lms_records u ON u.collection='universities' AND u.id=r.university_id
    GROUP BY r.g,r.university_id,r.status`,range);
  const [summary] = await db.execute(`${cohort(metaOnly)} ${outcomes()}
    SELECT b.g,COUNT(DISTINCT b.student) unique_leads,COUNT(DISTINCT CASE WHEN r.status='success' THEN b.student END) accepted,
      COUNT(DISTINCT CASE WHEN r.status='failed' THEN b.student END) failed,
      COUNT(DISTINCT CASE WHEN r.status='duplicate' THEN b.student END) duplicate,
      COUNT(DISTINCT CASE WHEN r.student IS NOT NULL THEN b.student END) attempted,
      COUNT(DISTINCT CASE WHEN r.confirmed=1 THEN b.student END) resolved
    FROM base b LEFT JOIN results r ON r.g=b.g AND r.student=b.student GROUP BY b.g
    UNION ALL SELECT '__total__',COUNT(DISTINCT b.student),COUNT(DISTINCT CASE WHEN r.status='success' THEN b.student END),
      COUNT(DISTINCT CASE WHEN r.status='failed' THEN b.student END),COUNT(DISTINCT CASE WHEN r.status='duplicate' THEN b.student END),
      COUNT(DISTINCT CASE WHEN r.student IS NOT NULL THEN b.student END),
      COUNT(DISTINCT CASE WHEN r.confirmed=1 THEN b.student END)
    FROM base b LEFT JOIN results r ON r.g=b.g AND r.student=b.student`,range);
  const [daily] = await db.execute(`${cohort(metaOnly)} SELECT DATE_FORMAT(DATE_ADD(created_at,INTERVAL 330 MINUTE),'%Y-%m-%d') day,COUNT(*) submissions,COUNT(DISTINCT student) unique_leads FROM base GROUP BY day ORDER BY day`,range);
  const value = { campaigns: campaigns.map(c=>({accepted:0,failed:0,duplicate:0,attempted:0,resolved:0,...c,...summary.find(s=>s.g===c.g), universities:delivery.filter(d=>d.g===c.g),
    sources:(c.sources||'').split('|||').filter(Boolean),mediums:(c.mediums||'').split('|||').filter(Boolean)})),
    totals:summary.find(s=>s.g==='__total__'), daily, generated_at:new Date().toISOString() };
  if(entries.size>=20)entries.delete(entries.keys().next().value);
  entries.set(key,{until:Date.now()+60000,value}); return value;
  })();
  flights.set(key,work);
  try{return await work;}finally{flights.delete(key);}
}

export function metaErrorReason(error, status) {
  if (error?.code === 190) return 'Meta reporting token expired or invalid. Reconnect this account.';
  if (status === 429 || [4, 17, 32, 613, 80004].includes(error?.code)) return 'Meta request limit reached. Automatic sync will retry; no reconnection is needed.';
  if (error?.is_transient || status >= 500) return 'Meta is temporarily unavailable. Automatic sync will retry.';
  return 'Meta reporting access unavailable. Reconnect this account with reporting permission.';
}
export async function graphRows(path, params, token, fetcher=fetch) {
  const rows=[]; let after=''; const seen=new Set();
  for(let page=0;page<50;page++) {
    const url=new URL(`https://graph.facebook.com/v27.0/${path}`);
    for(const [k,v] of Object.entries({...params,limit:'500',...(after?{after}:{})}))url.searchParams.set(k,String(v));
    const response=await fetcher(url,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(15000),redirect:'error'});
    const body=await response.json();
    if(!response.ok||body.error) fail(metaErrorReason(body.error,response.status),502);
    if(!Array.isArray(body.data))fail('Meta returned an incomplete report. Please retry.',502);
    rows.push(...body.data);
    if(!body.paging?.next)return rows;
    after=body.paging?.cursors?.after;
    if(!after||seen.has(after))fail('Meta report pagination is incomplete. Please narrow the date range.',502);
    seen.add(after);
  }
  fail('Meta report is too large. Please narrow the date range.',502);
}
export function metaLeadCount(actions=[]) {
  // Aggregate lead overlaps its subtypes. Never add both together.
  const byType=new Map(actions.map(a=>[a.action_type,Number(a.value)||0]));
  if(byType.has('lead'))return byType.get('lead');
  if(byType.has('onsite_conversion.lead_grouped'))return byType.get('onsite_conversion.lead_grouped');
  return byType.get('onsite_conversion.lead')??null;
}
async function config(db) {
  const [rows]=await db.execute('SELECT data FROM lms_records WHERE collection=? AND id=?',[PRIVATE_COLLECTION,'reporting']);
  const data=rows[0]?.data; return typeof data==='string'?JSON.parse(data):data||null;
}
export async function connectMetaReporting(db,user,input) {
  admin(user);
  const token=clean(input.token); const ids=[...new Set(clean(input.account_ids).split(/[\s,]+/).map(s=>s.replace(/^act_/,'')))];
  if(token.length<30||token.length>4096||ids.length>10||!ids.length||ids.some(id=>!/^\d{5,30}$/.test(id)))fail('Enter a Meta reporting token and valid ad account IDs (up to 10).');
  const today=new Date().toISOString().slice(0,10);
  // Validate actual insight access before saving; no ad changes or lead submission.
  for(const id of ids)await graphRows(`act_${id}/insights`,{fields:'account_id',time_range:JSON.stringify({since:today,until:today})},token);
  for (const id of ids) await db.execute('INSERT INTO lms_records(collection,id,data) VALUES(?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)',[PRIVATE_COLLECTION,`account:${id}`,JSON.stringify({token,account_id:id,updated_by:user.id,updated_at:new Date().toISOString()})]);
  await db.execute("UPDATE lms_records SET data=JSON_REMOVE(data,'$.next_attempt_at') WHERE collection='_meta_spend_sync' AND id='status'");
  metaCache.clear();return {ok:true};
}
let discoveredAccounts;
async function existingReportingAccounts(db) {
  if (discoveredAccounts && discoveredAccounts.until > Date.now()) return discoveredAccounts.value;
  const accounts = new Map();
  // Existing DekhoCampus ad account supplied by the owner. Reuse its server token in memory only.
  if (process.env.META_ACCESS_TOKEN) accounts.set('3847208532189248', process.env.META_ACCESS_TOKEN);
  let pageTokens = {};
  try { pageTokens = JSON.parse(process.env.META_PAGE_TOKENS || '{}'); } catch { /* Report other available accounts. */ }
  if (Object.keys(pageTokens).length) {
    const [seeds] = await db.execute(`SELECT ${j('i','extra_data.meta_page_id')} page_id,
      MAX(${j('i','extra_data.campaign_id')}) campaign_id FROM lms_records i
      WHERE i.collection='inbound_leads' AND ${j('i','extra_data.meta_page_id')} IS NOT NULL
      GROUP BY page_id LIMIT 10`);
    for (const seed of seeds) {
      const token = pageTokens[seed.page_id];
      if (!token || !/^\d{5,30}$/.test(seed.campaign_id || '')) continue;
      try {
        const response = await fetch(`https://graph.facebook.com/v27.0/${seed.campaign_id}?fields=account_id`, {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000), redirect: 'error',
        });
        const data = await response.json();
        if (response.ok && /^\d{5,30}$/.test(data.account_id || '') && !accounts.has(data.account_id)) accounts.set(data.account_id, token);
      } catch { /* The main known account still reports independently. */ }
    }
  }
  const value = [...accounts].map(([id, token]) => ({id, token}));
  discoveredAccounts = { value, until: Date.now() + 600000 };
  return value;
}
export function mergeReportingConnections(...groups) {
  const accounts=new Map();
  for(const group of groups)for(const c of group)if(/^\d{5,30}$/.test(c.id||'')&&c.token)accounts.set(c.id,c);
  return [...accounts.values()];
}
export async function metaBillingStatus(id,name,token,from,to,fetcher=fetch) {
  const result={account_id:id,account_name:name,checked_at:new Date().toISOString(),invoices:[],status:'unavailable'};
  try {
    const r=await fetcher(`https://graph.facebook.com/v27.0/act_${id}?fields=business,is_prepay_account`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(15000),redirect:'error'});
    const body=await r.json();
    if(!r.ok||body.error)return {...result,message:'Billing access unavailable. Reconnect this account with business access.'};
    result.prepaid=body.is_prepay_account===true;
    if(!/^\d{5,30}$/.test(body.business?.id||''))return {...result,message:'Meta did not return a billing business for this account.'};
    const rows=await graphRows(`${body.business.id}/business_invoices`,{start_date:from,end_date:to,fields:'id,invoice_id,invoice_date,currency,payment_status,ad_account_ids'},token,fetcher);
    // Business-wide invoices can include other accounts. Never attribute them without an explicit account match.
    result.invoices=rows.filter(r=>Array.isArray(r.ad_account_ids)&&r.ad_account_ids.map(String).includes(id)).map(r=>({id:String(r.id||''),invoice_id:String(r.invoice_id||''),date:String(r.invoice_date||''),currency:String(r.currency||''),payment_status:String(r.payment_status||'Not reported')}));
    return {...result,status:'checked',message:result.prepaid?'Prepaid account: Meta’s monthly-invoice API does not supply the prepaid payment receipts seen in Billing. Charges, taxes and top-ups are not synced.':result.invoices.length?'Monthly invoice records checked. Payment amounts and tax details are not included.':'No account-matched monthly invoices returned for these dates. This does not mean no payments were made.'};
  } catch {return {...result,message:'Billing check failed. No payment or invoice totals have been assumed.'};}
}
export async function metaPerformance(db,from,to,{force=false}={}) {
  const saved=await config(db);
  const token=saved?.token||process.env.META_ADS_ACCESS_TOKEN;
  const ids=saved?.account_ids||clean(process.env.META_AD_ACCOUNT_IDS).split(/[\s,]+/).filter(Boolean).map(s=>s.replace(/^act_/,''));
  const base=await existingReportingAccounts(db);
  const [connections]=await db.execute('SELECT data FROM lms_records WHERE collection=? AND id LIKE ?',[PRIVATE_COLLECTION,'account:%']);
  const credentials=mergeReportingConnections(base,token&&ids.length?ids.map(id=>({id,token})):[],connections.map(r=>typeof r.data==='string'?JSON.parse(r.data):r.data).filter(Boolean).map(c=>({id:c.account_id,token:c.token})));
  if(!credentials.length)return {connected:false,accounts:[],campaigns:[],errors:[],message:'Connect Meta reporting to see spend. Your existing lead intake stays connected.'};
  const key=`${from}|${to}`;const hit=metaCache.get(key);if(!force&&hit&&hit.until>Date.now())return hit.value;
  const accounts=[],campaigns=[],errors=[],daily=[],daily_errors=[],billing=[];
  for(const {id,token} of credentials){
    try{
      const url=`https://graph.facebook.com/v27.0/act_${id}?fields=id,name,currency,timezone_name`;
      const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(15000),redirect:'error'});
      const account=await response.json();if(!response.ok||account.error)fail(metaErrorReason(account.error,response.status),502);
      const rows=await graphRows(`act_${id}/insights`,{level:'campaign',fields:'campaign_id,campaign_name,spend,impressions,clicks,actions,account_currency',time_range:JSON.stringify({since:from,until:to}),use_account_attribution_setting:'true'},token);
      accounts.push({id,name:account.name,currency:account.currency,timezone:account.timezone_name});
      billing.push(await metaBillingStatus(id,account.name,token,from,to));
      for(const r of rows)campaigns.push({campaign_id:r.campaign_id,campaign:r.campaign_name,account_id:id,account_name:account.name,currency:r.account_currency||account.currency,spend:Number(r.spend),impressions:Number(r.impressions),clicks:Number(r.clicks),meta_leads:metaLeadCount(r.actions)});
      try {
        const days=await graphRows(`act_${id}/insights`,{level:'campaign',time_increment:'1',fields:'date_start,campaign_id,campaign_name,spend,impressions,clicks,actions,account_currency',time_range:JSON.stringify({since:from,until:to}),use_account_attribution_setting:'true'},token);
        for(const r of days)daily.push({day:r.date_start,campaign_id:r.campaign_id,campaign:r.campaign_name,account_id:id,account_name:account.name,currency:r.account_currency||account.currency,spend:Number(r.spend),impressions:Number(r.impressions),clicks:Number(r.clicks),meta_leads:metaLeadCount(r.actions)});
      } catch (error) { daily_errors.push({account_id:id,message:error.status?error.message:'Daily spending temporarily unavailable. Automatic sync will retry.'}); }

    }catch(e){errors.push({account_id:id,message:e.status?e.message:'Meta reporting timed out. Retry shortly.'});}
  }
  const value={connected:true,accounts,campaigns,errors,daily,daily_errors,billing,fetched_at:new Date().toISOString()};
  if(metaCache.size>=20)metaCache.delete(metaCache.keys().next().value);
  metaCache.set(key,{until:Date.now()+300000,value});return value;
}
export async function requireCampaignViewer(db,user,input={}) {
  if ((!isAdmin(user) && !user.id) || !await canUpload(db,user)) fail('Lead Push access required',403);
  if (!isAdmin(user) && (input.download || input.export || (input.format && input.format!=='json'))) fail('Dashboard downloads are admin only',403);
}
export async function campaignPerformance(db,user,input) {
  await requireCampaignViewer(db,user,input);reportRange(input.from,input.to);
  const [intake,meta,costs,search_ads]=await Promise.all([intakePerformance(db,input.from,input.to,!isAdmin(user)),metaPerformance(db,input.from,input.to),campaignCosts(db,input.from,input.to),isAdmin(user)?searchAdsPerformance(db,input.from,input.to):Promise.resolve(undefined)]);
  const [syncRows]=await db.execute('SELECT data FROM lms_records WHERE collection=? AND id=?',['_meta_spend_sync','status']);
  const sync=syncRows[0]?.data;
  return {...intake,search_ads,meta:{...meta,...(!isAdmin(user)?{billing:undefined}:{}),auto_sync:typeof sync==='string'?JSON.parse(sync):sync||null},costs:isAdmin(user)?costs:{profiles:costs.profiles.filter(p=>/^meta:\d+$/.test(p.g)).map(p=>({...p,channel:'Facebook / Instagram'})),entries:costs.entries.filter(e=>/^meta:\d+$/.test(e.g))},from:input.from,to:input.to};
}

// Uses the same cohort and outcome resolution as the summary, including success precedence.
export async function campaignResultLeads(db,user,input) {
  await requireCampaignViewer(db,user,input);
  const range=reportRange(input.from,input.to);
  if(!isAdmin(user)&&!/^meta:[0-9]{5,30}$/.test(input.g||'')) fail('Meta campaign access only',403);
  if(!/^((?:google|microsoft):[0-9]{1,18}:[0-9]{1,30}|meta:[0-9]{5,30}|local:[a-f0-9]{64})$/.test(input.g||'')) fail('Choose a valid campaign');
  if(!['success','failed','duplicate'].includes(input.status)) fail('Choose a valid result');
  const offset=Number(input.offset||0);
  if(!Number.isSafeInteger(offset)||offset<0) fail('Invalid page');
  const prefix=`${cohort(!isAdmin(user))} ${outcomes()}`;
  const args=[...range,input.g,input.status];
  const [totals]=await db.execute(`${prefix} SELECT COUNT(*) total,COUNT(DISTINCT student) contacts FROM results WHERE g=? AND status=?`,args);
  const [rows]=await db.execute(`${prefix} SELECT r.student,r.university_id,r.status,r.result_id lead_id,l.record_status original_status,
    ${j('l','extra_data.inbound_lead_id')} inbound_id,
    COALESCE(${j('u','name')},'University unavailable') university,
    ${j('l','name')} name,${j('l','email')} email,${j('l','mobile')} mobile,
    ${j('l','api_response')} response,l.created_at responded_at
    FROM results r JOIN lms_records l ON l.collection='leads' AND l.id=r.result_id
    LEFT JOIN lms_records u ON u.collection='universities' AND u.id=r.university_id
    WHERE r.g=? AND r.status=? ORDER BY r.student,r.university_id LIMIT 100 OFFSET ${offset}`,args);
  return {total:Number(totals[0]?.total||0),contacts:Number(totals[0]?.contacts||0),
    rows:rows.map(({response,...row})=>({...row,...(!isAdmin(user)?{mobile:maskMobile(row.mobile),student:row.lead_id}:{}),reason:isAdmin(user)?shortPartnerReason(response)||'No reason recorded':maskContactText(shortPartnerReason(response)||'No reason recorded'),retryable:isAdmin(user)&&row.status==='failed'&&['Fail','failed','DLL_Blocked','Needs_Review','Archive_Error'].includes(row.original_status)})),
    next:offset+rows.length<Number(totals[0]?.total||0)?offset+rows.length:null};
}

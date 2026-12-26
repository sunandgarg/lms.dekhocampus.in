import { inflateRawSync } from 'node:zlib';
import { reportRange } from './university-delivery-report.mjs';
export const PROVIDERS = { google: 'Google Ads', microsoft: 'Microsoft Advertising (Bing)' };
const fail = (message, status=400) => { throw Object.assign(new Error(message), {status, safeReportingError:true}); };
const id = v => String(v??'').replace(/[-\s]/g,'');
export function validateSearchConnection(input) {
  if (!PROVIDERS[input?.provider]) fail('Choose Google Ads or Microsoft Advertising.');
  const c={provider:input.provider,account_id:id(input.account_id),name:String(input.name||'').trim().slice(0,120),customer_id:id(input.customer_id),login_customer_id:id(input.login_customer_id)};
  if(!(c.provider==='google'?/^\d{10}$/:/^\d{1,18}$/).test(c.account_id)||!c.name) fail('Enter an account name and valid advertising account ID.');
  if(c.provider==='microsoft'&&!/^\d{1,18}$/.test(c.customer_id)) fail('Enter the Microsoft customer (manager) ID.');
  if(c.login_customer_id&&!/^\d{10}$/.test(c.login_customer_id)) fail('Google manager ID must have 10 digits.');
  for(const key of ['client_id','client_secret','refresh_token','developer_token']) {
    const value=String(input[key]||'').trim();if(!value||value.length>8192||/[\r\n]/.test(value))fail('Enter the OAuth application credentials, refresh token and developer token.');c[key]=value;
  }
  c.id=`${c.provider}:${c.account_id}`;return c;
}
export function safeAdsError(e) {return e?.safeReportingError?e.message:'Reporting could not complete. Check account access and try syncing again.';}
async function responseBytes(res) {
  const parts=[];let size=0;
  for await(const part of res.body){size+=part.length;if(size>32*1024*1024)fail('Report is too large. Use a smaller reporting range.',502);parts.push(part);}
  return Buffer.concat(parts);
}
async function json(url,init,fetcher) {
  let r;try{r=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(30000)});}catch{fail('Advertising service is unavailable or timed out. Sync will retry.',502);}
  let body;try{body=JSON.parse((await responseBytes(r)).toString());}catch(e){if(e.safeReportingError)throw e;fail('Advertising service returned an unreadable report.',502);}
  if(!r.ok||body.error||body.Errors||body.OperationErrors){
    const code=String(body.error?.status||body.error||'');
    if(r.status===401||code==='invalid_grant'||code==='UNAUTHENTICATED')fail('Authorization expired or was revoked. Reconnect this account.',401);
    if(r.status===403)fail('Reporting access was denied. Check account permissions and developer-token approval.',403);
    if(r.status===429)fail('Advertising reporting rate limit reached. Sync will retry.',429);
    fail(`Reporting request failed (HTTP ${r.status}). Check the account IDs, developer token and API access.`,502);
  }
  return body;
}
export async function refreshSearchToken(c,fetcher=fetch) {
  const url=c.provider==='google'?'https://oauth2.googleapis.com/token':'https://login.microsoftonline.com/common/oauth2/v2.0/token';
  const form={client_id:c.client_id,client_secret:c.client_secret,refresh_token:c.refresh_token,grant_type:'refresh_token'};
  if(c.provider==='microsoft')form.scope='https://ads.microsoft.com/msads.manage offline_access';
  const r=await json(url,{method:'POST',body:new URLSearchParams(form)},fetcher);
  if(!r.access_token)fail('No access token returned. Reconnect this account.',401);
  return {access_token:r.access_token,refresh_token:r.refresh_token||c.refresh_token};
}
const metric = value => {const n=Number(value??0);if(!Number.isFinite(n)||n<0)fail('The provider returned an invalid metric.',502);return n;};
export async function googleReport(c,token,from,to,fetcher=fetch) {
  reportRange(from,to);
  const version=process.env.GOOGLE_ADS_API_VERSION||'v24';if(!/^v\d+$/.test(version))fail('Invalid server Google Ads API version.',500);
  const headers={'Content-Type':'application/json',Authorization:`Bearer ${token}`,'developer-token':c.developer_token};if(c.login_customer_id)headers['login-customer-id']=c.login_customer_id;
  const query=`SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}'`;
  const rows=[];let pageToken;const seen=new Set();let account=null;
  for(let page=0;page<100;page++) {
    const body=await json(`https://googleads.googleapis.com/${version}/customers/${c.account_id}/googleAds:search`,{method:'POST',headers,body:JSON.stringify({query,...(pageToken?{pageToken}:{})})},fetcher);
    for(const r of body.results||[]) {
      if(String(r.customer?.id)!==c.account_id||!/^\d+$/.test(String(r.campaign?.id))||!/^\d{4}-\d{2}-\d{2}$/.test(r.segments?.date)||r.segments.date<from||r.segments.date>to||!/^[A-Z]{3}$/.test(r.customer.currencyCode))fail('Google returned an unexpected account or reporting date.',502);
      account={currency:r.customer.currencyCode,timezone:r.customer.timeZone,name:r.customer.descriptiveName||c.name};
      if(rows.length>=250000)fail('Report is too large. Use a smaller reporting range.',502);
      rows.push({g:`google:${c.account_id}:${r.campaign.id}`,provider:'google',account_id:c.account_id,campaign_id:String(r.campaign.id),campaign:r.campaign.name,day:r.segments.date,currency:account.currency,spend:metric(r.metrics?.costMicros)/1e6,clicks:metric(r.metrics?.clicks),impressions:metric(r.metrics?.impressions),conversions:metric(r.metrics?.conversions)});
    }
    if(!body.nextPageToken)return {rows,account:account||{name:c.name,timezone:'Google account timezone',currency:null}};
    if(seen.has(body.nextPageToken))fail('Google returned a repeated report page. No partial report was saved.',502);
    seen.add(body.nextPageToken);pageToken=body.nextPageToken;
  }
  fail('Google report exceeded the page limit. No partial report was saved.',502);
}
export function unzipReport(buf) {
  // Read one bounded CSV from the ZIP central directory; never extract files to disk.
  let end=-1;for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--)if(buf.readUInt32LE(i)===0x06054b50){end=i;break;}
  if(end<0||buf.readUInt16LE(end+10)!==1)fail('Unexpected Microsoft report archive.',502);
  const p=buf.readUInt32LE(end+16);if(p+46>buf.length||buf.readUInt32LE(p)!==0x02014b50)fail('Invalid report archive.',502);
  const method=buf.readUInt16LE(p+10),size=buf.readUInt32LE(p+20),expanded=buf.readUInt32LE(p+24),start=buf.readUInt32LE(p+42);
  if(buf.readUInt16LE(p+8)&1||expanded>32*1024*1024||start+30>buf.length)fail('Unsupported report archive.',502);
  const offset=start+30+buf.readUInt16LE(start+26)+buf.readUInt16LE(start+28);if(offset+size>buf.length)fail('Incomplete report archive.',502);
  const packed=buf.subarray(offset,offset+size);const data=method===0?packed:method===8?inflateRawSync(packed,{maxOutputLength:32*1024*1024}):null;
  if(!data||data.length!==expanded)fail('Incomplete report data.',502);return data.toString('utf8').replace(/^\uFEFF/,'');
}
export function parseReportCsv(text) {
  const rows=[];let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}else if(c===','&&!quoted){row.push(field);field='';}else if(c==='\n'&&!quoted){row.push(field.replace(/\r$/,''));if(row.some(Boolean))rows.push(row);row=[];field='';}else field+=c;}
  if(quoted)fail('Incomplete CSV report.',502);if(field||row.length){row.push(field.replace(/\r$/,''));rows.push(row);}return rows;
}
export function microsoftRows(csv,c,from,to) {
  const data=parseReportCsv(csv);if(!data.length)return [];
  const header=data.shift().map(x=>x.trim());const required=['TimePeriod','AccountId','CampaignId','CampaignName','CurrencyCode','Spend','Clicks','Impressions','Conversions'];
  if(required.some(k=>!header.includes(k)))fail('Microsoft report is missing required columns.',502);
  return data.map(r=>{const v=Object.fromEntries(header.map((k,i)=>[k,r[i]]));let day=v.TimePeriod;
    if(/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(day)){const [m,d,y]=day.split('/');day=`${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;}
    if(v.AccountId!==c.account_id||!/^\d+$/.test(v.CampaignId)||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<from||day>to||!/^[A-Z]{3}$/.test(v.CurrencyCode))fail('Microsoft returned an unexpected account, currency or date.',502);
    return {g:`microsoft:${c.account_id}:${v.CampaignId}`,provider:'microsoft',account_id:c.account_id,campaign_id:v.CampaignId,campaign:v.CampaignName,day,currency:v.CurrencyCode,spend:metric(v.Spend),clicks:metric(v.Clicks),impressions:metric(v.Impressions),conversions:metric(v.Conversions)};
  });
}
export async function microsoftReport(c,token,from,to,fetcher=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms))) {
  reportRange(from,to);const headers={'Content-Type':'application/json',Authorization:`Bearer ${token}`,DeveloperToken:c.developer_token,CustomerId:c.customer_id,CustomerAccountId:c.account_id};
  const date=s=>{const [Year,Month,Day]=s.split('-').map(Number);return {Year,Month,Day};};
  const endpoint='https://reporting.api.bingads.microsoft.com/Reporting/v13/GenerateReport/';
  const body=await json(endpoint+'Submit',{method:'POST',headers,body:JSON.stringify({ReportRequest:{Type:'CampaignPerformanceReportRequest',ReportName:'LMS daily campaign performance',Format:'Csv',FormatVersion:'2.0',ExcludeReportHeader:true,ExcludeReportFooter:true,ExcludeColumnHeaders:false,ReturnOnlyCompleteData:false,Aggregation:'Daily',Columns:['TimePeriod','AccountId','CampaignId','CampaignName','CurrencyCode','Spend','Clicks','Impressions','Conversions'],Scope:{AccountIds:[c.account_id]},Time:{CustomDateRangeStart:date(from),CustomDateRangeEnd:date(to),ReportTimeZone:'ChennaiKolkataMumbaiNewDelhi'}}})},fetcher);
  if(!body.ReportRequestId)fail('Microsoft did not return a reporting job ID.',502);
  for(let i=0;i<12;i++) {
    const poll=await json(endpoint+'Poll',{method:'POST',headers,body:JSON.stringify({ReportRequestId:body.ReportRequestId})},fetcher);const result=poll.ReportRequestStatus;
    if(result?.Status==='Success') {
      if(!result.ReportDownloadUrl)return {rows:[],account:{name:c.name,timezone:'Asia/Kolkata',currency:null}};
      const url=new URL(result.ReportDownloadUrl);if(url.protocol!=='https:'||url.username||url.password||!(url.hostname.endsWith('.bingads.microsoft.com')||url.hostname.endsWith('.blob.core.windows.net')))fail('Microsoft returned an unsupported report-download host.',502);
      const r=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(30000)});if(!r.ok)fail('Microsoft report download failed.',502);
      const rows=microsoftRows(unzipReport(await responseBytes(r)),c,from,to);return {rows,account:{name:c.name,timezone:'Asia/Kolkata',currency:rows[0]?.currency||null}};
    }
    if(result?.Status!=='Pending')fail('Microsoft could not generate the report. Sync will retry.',502);
    await sleep(5000);
  }
  fail('Microsoft is still generating the report. Sync will retry.',503);
}

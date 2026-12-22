export type Counts = { unique_leads:number; accepted:number; failed:number; duplicate:number; attempted:number };
export type Delivery = { university_id:string; university:string; status:string; n:number };
export type Campaign = Counts & { g:string; campaign_id:string|null; campaign:string; original_campaign:string; connection_name:string; sources:string[]; mediums:string[]; submissions:number; universities:Delivery[] };
export type MetaCampaign = { campaign_id:string; campaign:string; account_id:string; account_name:string; currency:string; spend:number; impressions:number; clicks:number; meta_leads:number|null };
export type Profile = {g:string;name:string;channel:string;kind:'paid'|'unpaid'|'unknown'};
export type CostEntry = {g:string;day:string;amount:number;currency:string};
export type Report = { campaigns:Campaign[]; totals:Counts; daily:{day:string;submissions:number;unique_leads:number}[]; generated_at:string; costs?:{profiles:Profile[];entries:CostEntry[]}; meta:{connected:boolean;message?:string;fetched_at?:string;accounts:{id:string;name:string;currency:string;timezone:string}[];campaigns:MetaCampaign[];errors:{account_id:string;message:string}[]} };
export type CampaignRow = Campaign & {meta?:MetaCampaign;name:string;channel:string;kind:Profile['kind'];costs:{currency:string;amount:number}[];costOrigin:'automatic'|'entered'|'missing';enteredDays:number;ignoredEntries:boolean};
const empty:Counts={unique_leads:0,accepted:0,failed:0,duplicate:0,attempted:0};
export function campaignRows(report:Report):CampaignRow[] {
  const list=report.campaigns.map(c=>({...c,meta:report.meta.campaigns.find(m=>m.campaign_id===c.campaign_id)}));
  for(const m of report.meta.campaigns)if(!list.some(c=>c.campaign_id===m.campaign_id))list.push({...empty,g:`meta:${m.campaign_id}`,campaign_id:m.campaign_id,campaign:m.campaign,original_campaign:m.campaign,connection_name:'Meta Ads',sources:[],mediums:[],submissions:0,universities:[],meta:m});
  for(const p of report.costs?.profiles||[])if(!list.some(c=>c.g===p.g))list.push({...empty,g:p.g,campaign_id:null,campaign:p.name,original_campaign:'',connection_name:p.channel,sources:[],mediums:[],submissions:0,universities:[],meta:undefined});
  return list.map(c=>{
    const profile=report.costs?.profiles.find(p=>p.g===c.g);
    const entries=(report.costs?.entries||[]).filter(e=>e.g===c.g);
    const amounts:Record<string,number>={};
    for(const e of entries)amounts[e.currency]=(amounts[e.currency]||0)+Number(e.amount);
    const automatic=!!c.meta;
    const paidSignal=!!c.campaign_id||c.mediums.some(m=>/^(paid|cpc|ppc|paid_social|paid_search)$/i.test(m));
    return {...c,name:profile?.name||c.original_campaign||c.meta?.campaign||c.campaign||'Unnamed campaign',channel:profile?.channel||(c.campaign_id||c.meta?'Facebook / Instagram':c.connection_name||c.sources.join(' / ')||'Not specified'),
      kind:automatic||entries.length?'paid':profile?.kind||(paidSignal?'paid':'unknown'),
      costs:automatic?[{currency:c.meta!.currency,amount:c.meta!.spend}]:Object.entries(amounts).map(([currency,amount])=>({currency,amount})),
      costOrigin:automatic?'automatic':entries.length?'entered':'missing',enteredDays:new Set(entries.map(e=>e.day)).size,ignoredEntries:automatic&&entries.length>0};
  });
}
export function nextAction(c:CampaignRow) {
  if(c.submissions===0&&c.costs.some(v=>v.amount>0))return {tone:'amber',text:'Check lead connection',detail:'Money is recorded, but no matching enquiries are recorded here for these dates. Check campaign mapping and delivery before treating this as lost leads.'};
  if(Number(c.failed)>0)return {tone:'red',text:`Review ${c.failed} failed responses`,detail:'Open the university results below and check the failed leads in All Leads.'};
  const waiting=Number(c.unique_leads)-Number(c.attempted);
  if(waiting>0)return {tone:'amber',text:`Check ${waiting} contacts without results`,detail:'No linked university attempt is recorded for these contacts.'};
  if(c.kind==='paid'&&!c.costs.length)return {tone:'amber',text:'Add campaign cost',detail:'We have lead results, but need spending data to calculate the cost per enquiry.'};
  if(Number(c.duplicate)>0)return {tone:'amber',text:'Review existing registrations',detail:'At least one university said these contacts were already registered. A contact may still be accepted elsewhere.'};
  if(Number(c.accepted)>0)return {tone:'green',text:'Continue student follow-up',detail:'University acceptance means the lead was accepted, not that admission or payment is complete.'};
  return {tone:'neutral',text:'No results yet',detail:'Check back when enquiries arrive or university results are recorded.'};
}
export function moneyByCurrency(rows:CampaignRow[]) {
  const sums:Record<string,number>={};for(const row of rows)for(const c of row.costs)sums[c.currency]=(sums[c.currency]||0)+c.amount;return sums;
}

/** Compare complete, positive costs within one currency. Five enquiries is an early signal, not a quality guarantee. */
export function campaignHighlights(rows:CampaignRow[], periodDays:number) {
  const paid=rows.filter(c=>c.kind==='paid');
  const eligible=paid.filter(c=>c.costs.length===1&&Number.isFinite(c.costs[0].amount)&&c.costs[0].amount>0&&
    Number.isInteger(Number(c.submissions))&&Number(c.submissions)>=0&&
    (c.costOrigin==='automatic'||(c.costOrigin==='entered'&&c.enteredDays===periodDays)));
  const currencies=[...new Set(eligible.map(c=>c.costs[0].currency))].sort();
  return {excluded:paid.length-eligible.length,groups:currencies.map(currency=>{
    const group=eligible.filter(c=>c.costs[0].currency===currency);
    const established=group.filter(c=>Number(c.submissions)>=5);
    const cpl=(c:CampaignRow)=>c.costs[0].amount/Number(c.submissions);
    const lowest=established.length>=2?Math.min(...established.map(cpl)):null;
    const best=lowest==null?[]:established.filter(c=>Math.abs(cpl(c)-lowest)<1e-9);
    const noLeads=group.filter(c=>Number(c.submissions)===0).sort((a,b)=>b.costs[0].amount-a.costs[0].amount);
    const expensive=established.map(c=>{
      const peers=established.filter(p=>p.g!==c.g);
      const peerLeads=peers.reduce((sum,p)=>sum+Number(p.submissions),0);
      const peerCost=peers.reduce((sum,p)=>sum+p.costs[0].amount,0);
      const peerCpl=peerLeads?peerCost/peerLeads:null;
      return {campaign:c,cpl:cpl(c),peerCpl,ratio:peerCpl?cpl(c)/peerCpl:0};
    }).filter(c=>c.ratio>=1.5).sort((a,b)=>b.ratio-a.ratio);
    return {currency,best,lowest,check:noLeads.length?{campaign:noLeads[0],reason:'no_leads' as const,cpl:null,peerCpl:null,ratio:null}:
      expensive.length?{...expensive[0],reason:'expensive' as const}:null,
      early:group.filter(c=>Number(c.submissions)>0&&Number(c.submissions)<5).length,compared:established.length};
  })};
}

import { CircleCheck, TriangleAlert } from 'lucide-react';
import { campaignHighlights, type CampaignRow } from './campaign-report-model';
const number=(v:number)=>v.toLocaleString('en-IN');
const money=(v:number,currency:string)=>new Intl.NumberFormat('en-IN',{style:'currency',currency,maximumFractionDigits:2}).format(v);
export function CampaignHighlights({rows,from,to}:{rows:CampaignRow[];from:string;to:string}) {
  const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
  const summary=campaignHighlights(rows,days);
  return <section aria-label="Campaign performance summary" className="space-y-3">
    <div><h2 className="text-lg font-semibold">Which campaigns are working better?</h2><p className="text-sm text-muted-foreground">A quick comparison of lead costs for your selected dates and filters.</p></div>
    {!summary.groups.length&&<div className="rounded-xl border p-4 text-sm text-muted-foreground">There isn’t enough spending information to compare these campaigns yet. Add costs for the full selected period or connect the ad account.</div>}
    {summary.groups.map(group=><div key={group.currency} className="grid gap-3 md:grid-cols-2">
      <div className={`rounded-xl border p-5 ${group.best.length?'border-green-300 bg-green-50 text-green-950':'bg-muted/30 text-muted-foreground'}`}>
        <h3 className="font-bold flex items-center gap-2"><CircleCheck className="h-5 w-5"/>{group.best.length?'Best lead cost':'Still gathering results'}{summary.groups.length>1?` · ${group.currency}`:''}</h3>
        {group.best.length?<><p className="font-semibold mt-2 break-words">{group.best.map(c=>c.name).join(' / ')}</p><p className="text-2xl font-bold mt-2">{money(group.lowest!,group.currency)} <span className="text-sm font-normal">per lead</span></p>{group.best.map(c=><p key={c.g} className="text-sm mt-1">{group.best.length>1?`${c.name}: `:''}{money(c.costs[0].amount,group.currency)} spent → {number(Number(c.submissions))} leads · {number(Number(c.accepted))} contacts accepted by a university.</p>)}<p className="text-sm mt-3">{group.best.length>1?'Joint lowest':'Lowest'} lead cost among {group.compared} comparable campaigns. Check student quality and university results before increasing the budget.</p></>:<p className="text-sm mt-2">We need at least two campaigns in this currency with complete spending and 5 or more leads each to name a cost leader.</p>}
      </div>
      <div className={`rounded-xl border p-5 ${group.check?'border-red-300 bg-red-50 text-red-950':'bg-muted/30 text-muted-foreground'}`}>
        <h3 className="font-bold flex items-center gap-2"><TriangleAlert className="h-5 w-5"/>{group.check?'Check this campaign':'No high-cost flag'}{summary.groups.length>1?` · ${group.currency}`:''}</h3>
        {group.check?<><p className="font-semibold mt-2 break-words">{group.check.campaign.name}</p>{group.check.reason==='no_leads'?<><p className="text-2xl font-bold mt-2">{money(group.check.campaign.costs[0].amount,group.currency)} <span className="text-sm font-normal">spent · 0 recorded leads</span></p><p className="text-sm mt-3">Check whether its leads are reaching the LMS and matching this campaign. This could be a connection issue, not poor ad performance.</p></>:<><p className="text-2xl font-bold mt-2">{money(group.check.cpl!,group.currency)} <span className="text-sm font-normal">per lead</span></p><p className="text-sm mt-1">{money(group.check.campaign.costs[0].amount,group.currency)} spent → {number(Number(group.check.campaign.submissions))} leads.</p><p className="text-sm mt-3">Each lead costs {group.check.ratio!.toFixed(1)}× the other comparable campaigns’ average of {money(group.check.peerCpl!,group.currency)}. Review the ad, audience and lead quality before adding more money.</p></>}</>:<p className="text-sm mt-2">No campaign with enough data is costing 50% more per lead than its peers, and none shows spending with zero recorded leads. This is not a profit or admission rating.</p>}
      </div>
      {!!group.early&&<p className="text-xs text-muted-foreground md:col-span-2">{group.early} campaign(s) have fewer than 5 leads. They need more data before a fair comparison.</p>}
    </div>)}
    <p className="text-xs text-muted-foreground">“Best” means lower cost per enquiry, not more admissions. Comparison needs at least 5 leads per campaign; currencies are compared separately.{summary.excluded>0?` ${summary.excluded} paid campaign(s) are excluded because costs are missing, partial, zero or in multiple currencies.`:''}</p>
  </section>;
}

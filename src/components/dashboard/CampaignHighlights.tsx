import { CircleCheck, TriangleAlert } from 'lucide-react';
import { campaignQualityHighlights, qualityMetrics, type CampaignRow } from './campaign-report-model';
const number=(v:number)=>v.toLocaleString('en-IN');
const money=(v:number,currency:string)=>new Intl.NumberFormat('en-IN',{style:'currency',currency,maximumFractionDigits:2}).format(v);
const percent=(v:number|null)=>v==null?'Not available':`${(v*100).toFixed(1)}%`;

function OutcomeDetails({campaign:c}:{campaign:CampaignRow}) {
  const q=qualityMetrics(c),cost=c.costs[0];
  return <div className="mt-3 space-y-3">
    <p className="text-sm">{money(cost.amount,cost.currency)} spent → <strong>{number(Number(c.submissions))} enquiries</strong> · {number(q.unique)} unique contacts.</p>
    <div className="grid grid-cols-3 gap-2 text-center text-sm">
      <div className="rounded-lg border border-green-200 bg-green-50 p-2 text-green-900"><strong className="block text-xl">{number(q.accepted)}</strong>Accepted<span className="block text-xs">{percent(q.acceptanceRate)} of contacts</span></div>
      <div className="rounded-lg border border-red-200 bg-red-50 p-2 text-red-900"><strong className="block text-xl">{number(Number(c.failed))}</strong>Failed / review<span className="block text-xs">{percent(q.unique?Number(c.failed)/q.unique:null)} of contacts</span></div>
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-900"><strong className="block text-xl">{number(Number(c.duplicate))}</strong>Duplicate<span className="block text-xs">{percent(q.unique?Number(c.duplicate)/q.unique:null)} of contacts</span></div>
    </div>
    <p className="text-xs">Counts can overlap: the same contact may be accepted at one university and fail or be a duplicate at another.</p>
    <div className="grid grid-cols-2 gap-3 rounded-lg border border-current/15 bg-white/50 p-3 text-sm">
      <div><span className="block">Cost per accepted contact</span><strong>{q.accepted?money(cost.amount/q.accepted,cost.currency):'No accepted contacts yet'}</strong></div>
      <div><span className="block">Acceptance rate</span><strong>{percent(q.acceptanceRate)}</strong><span className="block text-xs">{number(q.accepted)} of {number(q.unique)} unique contacts</span></div>
      <div><span className="block">Cost per enquiry</span><strong>{c.submissions?money(cost.amount/Number(c.submissions),cost.currency):'No recorded enquiries'}</strong></div>
      <div><span className="block">Awaiting a confirmed result</span><strong>{q.waiting==null?'Not available':number(q.waiting)}</strong><span className="block text-xs">{percent(q.coverage)} have a confirmed result</span></div>
    </div>
    <p className="text-xs">{number(q.notAccepted)} contacts are not accepted anywhere yet (including those waiting). {number(q.repeats)} repeat enquiries were removed from contact counts.</p>
  </div>;
}
export function CampaignHighlights({rows,from,to}:{rows:CampaignRow[];from:string;to:string}) {
  const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
  const summary=campaignQualityHighlights(rows,days);
  return <section aria-label="Campaign performance summary" className="space-y-3">
    <div><h2 className="text-lg font-semibold">Which campaigns give better university results?</h2><p className="text-sm text-muted-foreground">Compare cost per accepted contact, acceptance rate and responses—not only cheap enquiries.</p></div>
    {!summary.groups.length&&<div className="rounded-xl border p-4 text-sm text-muted-foreground">Add complete spending for the selected period to compare accepted-lead costs.</div>}
    {summary.groups.map(group=><div key={group.currency} className="space-y-3">
      <div className="grid gap-3 xl:grid-cols-2">
        <div className={`rounded-xl border p-5 ${group.best.length?'border-green-300 bg-green-50 text-green-950':'bg-muted/30 text-muted-foreground'}`}>
          <h3 className="font-bold flex items-center gap-2"><CircleCheck className="h-5 w-5"/>{group.best.length?'Best accepted-lead cost':'Waiting for a fair comparison'}{summary.groups.length>1?` · ${group.currency}`:''}</h3>
          {group.best.length?<><p className="text-2xl font-bold mt-3">{money(group.lowest!,group.currency)} <span className="text-sm font-normal">per accepted contact</span></p>{group.best.map(c=><div key={c.g} className="mt-3"><p className="font-semibold break-words">{c.name}</p><OutcomeDetails campaign={c}/></div>)}<p className="text-sm mt-3">{group.best.length>1?'Joint lowest':'Lowest'} accepted-lead cost among {group.compared} comparable campaigns. Review the university mix and student follow-up before increasing spend.</p></>:<p className="text-sm mt-2">We need two campaigns in this currency with at least 5 accepted contacts each, complete spending, and confirmed results for at least 80% of their contacts.</p>}
        </div>
        <div className={`rounded-xl border p-5 ${group.check?'border-red-300 bg-red-50 text-red-950':'bg-muted/30 text-muted-foreground'}`}>
          <h3 className="font-bold flex items-center gap-2"><TriangleAlert className="h-5 w-5"/>{group.check?'Check before adding more money':'No poor-value flag yet'}{summary.groups.length>1?` · ${group.currency}`:''}</h3>
          {group.check?<><p className="font-semibold mt-3 break-words">{group.check.campaign.name}</p><OutcomeDetails campaign={group.check.campaign}/><p className="text-sm mt-3">{group.check.reason==='no_leads'?'Spending is recorded but no enquiries match this campaign. Check the connection and campaign mapping first.':group.check.reason==='no_accepted'?'There are recorded results, but no contact has been accepted. Check university responses, duplicate registrations and field mapping before judging the ad.':`Each accepted contact costs ${group.check.ratio!.toFixed(1)}× the comparable campaigns’ average of ${money(group.check.peerCost!,group.currency)}. Review rejection reasons, targeting and the university mix.`}</p></>:<p className="text-sm mt-2">No sufficiently checked campaign currently has zero acceptances or an accepted-lead cost 50% above its peers. Small samples and missing results can still hide problems.</p>}
        </div>
      </div>
      {group.cheapest&&<p className="rounded-lg border p-3 text-sm"><strong>Cheapest enquiries:</strong> {group.cheapest.name} · {money(group.cheapest.costs[0].amount/Number(group.cheapest.submissions),group.currency)} per enquiry. Its acceptance rate is {percent(qualityMetrics(group.cheapest).acceptanceRate)}. Low enquiry cost alone does not make it the best campaign.</p>}
      {!!group.notReady&&<p className="text-xs text-muted-foreground">{group.notReady} campaign(s) need more contacts or university results before comparing accepted-lead value.</p>}
    </div>)}
    <details className="rounded-lg border p-3 text-sm"><summary className="cursor-pointer font-semibold">How these recommendations work</summary><div className="mt-2 space-y-2 text-muted-foreground"><p>Cost per accepted contact = campaign spending ÷ unique contacts accepted by at least one university. A contact accepted by three universities counts once. Acceptance rate = accepted contacts ÷ all unique contacts in that campaign.</p><p>Green needs at least 5 accepted contacts per campaign and 80% result coverage. Red cost comparisons need at least 5 unique contacts and 80% coverage, and flag costs at least 50% above peer average. Pending results are not failures.</p><p>Failed / review and duplicate counts can overlap with accepted contacts across universities. Different university requirements and routing affect these results. Acceptance shows delivery value—not admission, revenue, profit or independently verified student quality.</p><p>Partial, missing, zero and mixed-currency costs are excluded from ranking. Currencies stay separate. {summary.excluded} paid campaign(s) are currently excluded for cost coverage.</p></div></details>
  </section>;
}

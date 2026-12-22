import type { ResultSelection } from './CampaignLeadResults';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { campaignQualityHighlights, qualityMetrics, type CampaignRow } from './campaign-report-model';

const number = (value: number) => value.toLocaleString('en-IN');
const money = (value: number, currency: string) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency, maximumFractionDigits: 2,
}).format(value);
const percent = (value: number | null) => value == null ? 'Not available' : `${(value * 100).toFixed(1)}%`;
const name = (campaign: CampaignRow) => campaign.name.replace(/_/g, ' ');

function CampaignResult({ campaign, action, onResult }: { campaign: CampaignRow; action: string; onResult: (value: ResultSelection) => void }) {
  const q = qualityMetrics(campaign);
  const cost = campaign.costs[0];
  return <div className="mt-3 space-y-3">
    <p className="font-semibold break-words">{name(campaign)}</p>
    <div>
      <p className="text-2xl font-bold">{q.accepted ? money(cost.amount / q.accepted, cost.currency) : 'No accepted leads yet'}</p>
      {q.accepted > 0 && <p className="text-sm text-muted-foreground">per accepted lead</p>}
    </div>
    <div className="grid grid-cols-3 gap-2 border-y py-3 text-sm">
      {([{status:'success',count:q.accepted,label:'Accepted',color:'text-green-700'},{status:'failed',count:Number(campaign.failed),label:'Failed / review',color:'text-red-700'},{status:'duplicate',count:Number(campaign.duplicate),label:'Duplicate',color:'text-amber-700'}] as const).map(item=><button key={item.status} onClick={()=>onResult({campaign,status:item.status})} className="rounded-md p-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary" aria-label={`Show ${item.label} leads for ${name(campaign)}`}><span className={`block text-lg font-bold underline decoration-dotted underline-offset-4 ${item.color}`}>{number(item.count)}</span>{item.label}</button>)}
    </div>
    <p className="text-sm">{action}</p>
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">More details</summary>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-muted-foreground">
        <div><dt>Money spent</dt><dd className="font-medium text-foreground">{money(cost.amount, cost.currency)}</dd></div>
        <div><dt>Leads received</dt><dd className="font-medium text-foreground">{number(Number(campaign.submissions))}</dd></div>
        <div><dt>Acceptance rate</dt><dd className="font-medium text-foreground">{percent(q.acceptanceRate)} · {number(q.accepted)} of {number(q.unique)} unique contacts</dd></div>
        <div><dt>Cost per enquiry</dt><dd className="font-medium text-foreground">{campaign.submissions ? money(cost.amount / Number(campaign.submissions), cost.currency) : 'No enquiries yet'}</dd></div>
        <div><dt>Waiting for a result</dt><dd className="font-medium text-foreground">{q.waiting == null ? 'Not available' : number(q.waiting)} · {percent(q.coverage)} checked</dd></div>
        <div><dt>Repeat enquiries</dt><dd className="font-medium text-foreground">{number(q.repeats)}</dd></div>
      </dl>
      <p className="mt-3 text-muted-foreground">Campaign code: {campaign.campaign || 'Not set'}. {number(q.notAccepted)} contacts are not accepted anywhere yet, including those waiting.</p>
    </details>
  </div>;
}

export function CampaignHighlights({ rows, from, to, onResult }: { rows: CampaignRow[]; from: string; to: string; onResult: (value: ResultSelection) => void }) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const summary = campaignQualityHighlights(rows, days);
  return <section aria-label="Campaign performance summary" className="space-y-3">
    <h2 className="text-lg font-semibold">Campaign summary</h2>
    {!summary.groups.length && <p className="rounded-xl border p-4 text-sm text-muted-foreground">Add complete campaign costs to see which campaigns give better value.</p>}
    {summary.groups.map(group => <div key={group.currency} className="grid gap-3 lg:grid-cols-2">
      <article className={`rounded-xl border bg-background p-5 ${group.best.length ? 'border-green-300' : ''}`}>
        <h3 className={`font-bold flex items-center gap-2 ${group.best.length ? 'text-green-700' : 'text-muted-foreground'}`}>
          <CircleCheck className="h-5 w-5" />{group.best.length ? (group.best.length > 1 ? 'Joint best value' : 'Best value') : 'More results needed'}{summary.groups.length > 1 ? ` · ${group.currency}` : ''}
        </h3>
        {group.best.length ? group.best.map(campaign => <CampaignResult onResult={onResult} key={campaign.g} campaign={campaign} action="Lowest cost per accepted lead. Check student follow-up before increasing spend." />) :
          <p className="mt-3 text-sm text-muted-foreground">There aren’t enough completed results to choose a fair winner yet.</p>}
      </article>
      <article className={`rounded-xl border bg-background p-5 ${group.check ? 'border-red-300' : ''}`}>
        <h3 className={`font-bold flex items-center gap-2 ${group.check ? 'text-red-700' : 'text-muted-foreground'}`}>
          <TriangleAlert className="h-5 w-5" />{group.check ? 'Needs checking' : 'No issue flagged yet'}{summary.groups.length > 1 ? ` · ${group.currency}` : ''}
        </h3>
        {group.check ? <CampaignResult onResult={onResult} campaign={group.check.campaign} action={group.check.reason === 'no_leads'
          ? 'Spending is recorded, but no matching leads appear here. Check the connection and mapping.'
          : group.check.reason === 'no_accepted'
            ? 'No leads accepted yet. Check university responses and duplicate registrations.'
            : `Accepted leads cost ${group.check.ratio!.toFixed(1)}× the other campaigns’ average. Review before spending more.`} /> :
          <p className="mt-3 text-sm text-muted-foreground">No clear cost issue in the available results. Small samples may need more time.</p>}
      </article>
    </div>)}
    <p className="text-xs text-muted-foreground">Counts can overlap across universities. Accepted means the lead was accepted—not a completed admission.</p>
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">How we compare · extra insights</summary>
      <div className="mt-3 space-y-2 text-muted-foreground">
        {summary.groups.map(group => <div key={group.currency}>
          {group.cheapest && <p><strong>Cheapest enquiries:</strong> {name(group.cheapest)} · {money(group.cheapest.costs[0].amount / Number(group.cheapest.submissions), group.currency)} per enquiry. Acceptance rate: {percent(qualityMetrics(group.cheapest).acceptanceRate)}. Cheap enquiries do not always mean better accepted-lead value.</p>}
          {group.notReady > 0 && <p>{group.notReady} campaign(s) need more contacts or confirmed results.</p>}
          {group.check?.reason === 'expensive_accepted' && <p>Other comparable campaigns average {money(group.check.peerCost!, group.currency)} per accepted contact.</p>}
        </div>)}
        <p>Accepted-lead cost = spending ÷ unique contacts accepted by at least one university. A contact accepted by several universities counts once.</p>
        <p>Best value needs two campaigns with at least 5 accepted contacts each and confirmed results for 80% of contacts. Cost warnings need 5 unique contacts, 80% result coverage and an accepted-lead cost at least 50% above peers. Pending results are not failures.</p>
        <p>Different university requirements affect results. Acceptance does not prove student quality, admission, revenue or profit. {summary.excluded} paid campaign(s) are excluded because costs are missing, partial, zero or in multiple currencies. Currencies are compared separately.</p>
      </div>
    </details>
  </section>;
}

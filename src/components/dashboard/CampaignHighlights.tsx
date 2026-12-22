import { CircleCheck, TriangleAlert } from 'lucide-react';
import { campaignQualityHighlights, qualityMetrics, type CampaignRow } from './campaign-report-model';

const number = (value: number) => value.toLocaleString('en-IN');
const money = (value: number, currency: string) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency, maximumFractionDigits: 2,
}).format(value);
const percent = (value: number | null) => value == null ? 'Not available' : `${(value * 100).toFixed(1)}%`;
const name = (campaign: CampaignRow) => campaign.name.replace(/_/g, ' ');

function CampaignResult({ campaign, action }: { campaign: CampaignRow; action: string }) {
  const q = qualityMetrics(campaign);
  const cost = campaign.costs[0];
  return <div className="mt-3 space-y-3">
    <p className="font-semibold break-words">{name(campaign)}</p>
    <div>
      <p className="text-2xl font-bold">{q.accepted ? money(cost.amount / q.accepted, cost.currency) : 'No accepted leads yet'}</p>
      {q.accepted > 0 && <p className="text-sm text-muted-foreground">per accepted lead</p>}
    </div>
    <dl className="grid grid-cols-3 gap-2 border-y py-3 text-sm">
      <div><dd className="text-lg font-bold text-green-700">{number(q.accepted)}</dd><dt>Accepted</dt></div>
      <div><dd className="text-lg font-bold text-red-700">{number(Number(campaign.failed))}</dd><dt>Failed / review</dt></div>
      <div><dd className="text-lg font-bold text-amber-700">{number(Number(campaign.duplicate))}</dd><dt>Duplicate</dt></div>
    </dl>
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

export function CampaignHighlights({ rows, from, to }: { rows: CampaignRow[]; from: string; to: string }) {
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
        {group.best.length ? group.best.map(campaign => <CampaignResult key={campaign.g} campaign={campaign} action="Lowest cost per accepted lead. Check student follow-up before increasing spend." />) :
          <p className="mt-3 text-sm text-muted-foreground">There aren’t enough completed results to choose a fair winner yet.</p>}
      </article>
      <article className={`rounded-xl border bg-background p-5 ${group.check ? 'border-red-300' : ''}`}>
        <h3 className={`font-bold flex items-center gap-2 ${group.check ? 'text-red-700' : 'text-muted-foreground'}`}>
          <TriangleAlert className="h-5 w-5" />{group.check ? 'Needs checking' : 'No issue flagged yet'}{summary.groups.length > 1 ? ` · ${group.currency}` : ''}
        </h3>
        {group.check ? <CampaignResult campaign={group.check.campaign} action={group.check.reason === 'no_leads'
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

import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import type { Report } from './campaign-report-model';
const cash=(n:number,c:string)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:c,maximumFractionDigits:2}).format(n);
const csv=(v:unknown)=>'"'+String(v??'').replace(/^[\s]*[=+\-@]/,"'$&").replace(/"/g,'""')+'"';
export function MetaDailySpend({meta,from,to,readOnly=false}:{readOnly?:boolean;meta:Report['meta'];from:string;to:string}){
 const rows=meta.daily||[];
 const groups=useMemo(()=>{
  const map=new Map<string,{day:string;currency:string;spend:number;rows:typeof rows}>();
  for(const r of rows){const key=r.day+r.currency;const g=map.get(key)||{day:r.day,currency:r.currency,spend:0,rows:[]};g.spend+=r.spend;g.rows.push(r);map.set(key,g);}
  return [...map.values()].sort((a,b)=>b.day.localeCompare(a.day)||a.currency.localeCompare(b.currency));
 },[rows]);
 const totals=useMemo(()=>{const sums=new Map<string,number>();for(const r of meta.campaigns)sums.set(r.currency,(sums.get(r.currency)||0)+r.spend);return [...sums];},[meta.campaigns]);
 function download(){if(readOnly)return;
  const lines=[['Date (ad account timezone)','Account','Campaign','Campaign ID','Currency','Ad spend','Impressions','Clicks','Meta leads','Cost per Meta lead','Cost per click','Cost per 1000 impressions'].map(csv).join(','),
  ...rows.map(r=>[r.day,r.account_name,r.campaign,r.campaign_id,r.currency,r.spend,r.impressions,r.clicks,r.meta_leads,r.meta_leads?r.spend/r.meta_leads:'',r.clicks?r.spend/r.clicks:'',r.impressions?r.spend*1000/r.impressions:''].map(csv).join(','))];
  const url=URL.createObjectURL(new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=`Meta-daily-spend-${from}-to-${to}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 return <section className="rounded-xl border p-4 space-y-3" aria-label="Meta daily spending">
  <div className="flex flex-wrap justify-between gap-3"><div><h2 className="text-lg font-semibold">Meta spending, day by day</h2><p className="text-sm text-muted-foreground">All campaigns with reported spend in connected accounts—including campaigns with no LMS leads.</p></div>{!readOnly&&<Button variant="outline" disabled={!rows.length} onClick={download}>Download daily spending</Button>}</div>
  {meta.auto_sync?.enabled&&<div className="rounded-lg border p-3 text-sm space-y-1" aria-label="Automatic cost sync"><strong className={meta.auto_sync.status==='ok'?'text-green-700':'text-amber-800'}>{meta.auto_sync.status==='ok'?'Automatic cost sync is running':'Automatic cost sync needs attention'}</strong><p>Runs on the server every hour, even when this page is closed. New campaigns appear automatically once Meta reports activity. Recent 28 days are refreshed to catch reporting adjustments.</p>{Object.entries(meta.auto_sync.accounts||{}).map(([id,a])=><p key={id}>{a.name} · Last saved {new Date(a.last_success_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST · {a.campaigns} campaigns</p>)}{meta.auto_sync.errors?.map((e,i)=><p key={i} role="alert" className="text-amber-800">{e.message}</p>)}{meta.auto_sync.next_attempt_at&&<p className="text-muted-foreground">Next check: {new Date(meta.auto_sync.next_attempt_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</p>}</div>}
  <p className="text-2xl font-bold">{totals.length?totals.map(([c,n])=>cash(n,c)).join(' · '):'No spend reported'}<span className="block text-sm font-normal text-muted-foreground">Ad spend for {from} to {to}</span></p>
  {meta.accounts.map(a=><p key={a.id} className="text-xs text-muted-foreground">{a.name} · {a.currency} · Daily dates use {a.timezone}</p>)}
  {meta.errors.map(e=><p key={e.account_id} role="alert" className="text-amber-800">{e.message} Totals may be incomplete.</p>)}
  {meta.daily_errors?.map(e=><p key={e.account_id} role="alert" className="text-amber-800">{e.message}</p>)}
  <details><summary className="cursor-pointer font-medium">View daily breakdown ({groups.length} day/currency rows)</summary><div className="mt-3 max-h-[420px] overflow-y-auto space-y-2">
   {!groups.length&&<p className="text-sm">No daily spending returned for these dates.</p>}
   {groups.map(g=><details key={g.day+g.currency} className="rounded-lg border p-3"><summary className="cursor-pointer"><strong>{g.day} · {cash(g.spend,g.currency)}</strong><span className="ml-2 text-sm text-muted-foreground">{g.rows.length} campaign entries</span></summary><div className="overflow-x-auto"><table className="w-full text-sm mt-2"><thead><tr>{['Campaign / account','Spent','Meta leads','Cost / Meta lead','Clicks'].map(h=><th className="p-2 text-left" key={h}>{h}</th>)}</tr></thead><tbody>{g.rows.map(r=><tr key={r.account_id+r.campaign_id} className="border-t"><td className="p-2">{r.campaign}<span className="block text-xs text-muted-foreground">{r.account_name}</span></td><td className="p-2">{cash(r.spend,r.currency)}</td><td className="p-2">{r.meta_leads??'Not reported'}</td><td className="p-2">{r.meta_leads?cash(r.spend/r.meta_leads,r.currency):'—'}</td><td className="p-2">{r.clicks}</td></tr>)}</tbody></table></div></details>)}
  </div></details>
  {!readOnly&&<div className="border-t pt-3 text-sm space-y-3"><strong>Billing connection</strong>
   {!meta.billing?.length&&<p className="text-muted-foreground">Billing has not been checked. Ad spend is not a payment or invoice.</p>}
   {meta.billing?.map(b=><div key={b.account_id} className="rounded-lg border p-3 space-y-2"><div className="flex flex-wrap justify-between gap-2"><strong>{b.account_name}</strong><span className={b.status==='checked'?'text-green-700':'text-amber-800'}>{b.status==='checked'?'API access verified':'Access needs checking'}</span></div><p>{b.message}</p><p className="text-xs text-muted-foreground">Checked {new Date(b.checked_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST · Selected dates {from} to {to}</p>{b.invoices.length>0&&<details><summary className="cursor-pointer">Monthly invoice references ({b.invoices.length})</summary>{b.invoices.map(i=><p key={i.id}>{i.invoice_id||i.id} · {i.date} · {i.payment_status}</p>)}</details>}<a className="text-primary underline" href={`https://business.facebook.com/billing_hub/payment_activity?asset_id=${b.account_id}&payment_account_id=${b.account_id}`} target="_blank" rel="noreferrer">View actual payments and receipts in Meta</a></div>)}
  </div>}
  <p className="text-xs text-muted-foreground">Refresh reads connected reports; cached Meta data refreshes within 5 minutes. Other accounts and platforms need their own connection. Meta lead counts can differ from LMS unique contacts.</p>
 </section>;
}

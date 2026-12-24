import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
export type BulkStudent={row:number;name:string;email:string;mobile:string;error?:string;raw?:string};
type Outcome={university_id:string;university?:string;status:string;message?:string};
type Submission={index:number;error?:string;result?:{lead_id:string;batch_ids:string[];queued:number;review_required?:boolean;already_delivered:number;in_progress_or_review:number;previous_results?:Outcome[]}};
async function api(body:Record<string,unknown>){const response=await fetch('/api/counsellor-entry',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.error||'Could not complete the batch');return result;}
export function ProntoBulkPaste({rows,universities,campaign,onBusy}:{rows:BulkStudent[];universities:{id:string;name:string}[];campaign:string;onBusy:(value:boolean)=>void}){
 const [submitted,setSubmitted]=useState<Submission[]|null>(null),[outcomes,setOutcomes]=useState<Record<number,Outcome[]>>({}),[busy,setBusy]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 const valid=rows.filter(row=>!row.error);
 useEffect(()=>{
  if(!submitted)return;let active=true,timer:ReturnType<typeof setTimeout>;let polls=0;
  const tracking=submitted.filter(row=>row.result?.batch_ids?.length);
  async function poll(){
   try{const result=await api({action:'bulk_results',rows:tracking.map(row=>({lead_id:row.result!.lead_id,batch_ids:row.result!.batch_ids}))});if(!active)return;
    const next:Record<number,Outcome[]>={};let pending=false;
    for(const entry of result.rows){const original=tracking[entry.index];if(!original)continue;if(entry.error){setError('Some results could not refresh. Use Refresh results.');pending=true;continue;}next[original.index]=entry.results;pending ||= entry.results.length<original.result!.batch_ids.length||entry.results.some((r:Outcome)=>['processing','uploading','pending','scheduled','queued','rate_limited'].includes(r.status.toLowerCase()));}
    setOutcomes(previous=>({...previous,...next}));if(pending&&++polls<60)timer=setTimeout(poll,4000);
   }catch{if(active){setError('Results could not refresh. Queued deliveries continue on the server.');if(++polls<60)timer=setTimeout(poll,5000);}}
  }
  if(tracking.length)void poll();return()=>{active=false;clearTimeout(timer);};
 },[submitted,refresh]);
 async function apply(){setBusy(true);onBusy(true);setError('');try{const result=await api({action:'bulk_send',rows:valid.map(({name,email,mobile})=>({name,email,mobile})),university_ids:universities.map(u=>u.id),campaign});setSubmitted(result.rows);}catch(e){setError(String(e)+' Check Pronto or lead history before resubmitting: some rows may already be queued.');}finally{setBusy(false);onBusy(false);}}
 const submissions=new Map(valid.map((row,index)=>[row.row,submitted?.find(item=>item.index===index)]));
 return <section className="space-y-3 rounded-xl border p-4" aria-label="Multiple student applications"><div><h3 className="font-semibold">{rows.length} students pasted</h3><p className="text-sm text-muted-foreground">{valid.length} ready · {rows.length-valid.length} need correction or are repeated. Selected universities apply to every valid student.</p></div>
 <div className="max-h-[55vh] overflow-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="p-2">Row</th><th className="p-2">Student</th><th className="p-2">Status / university response</th></tr></thead><tbody>{rows.map(row=>{const submission=submissions.get(row.row),result=submission?.result;const results=result?(outcomes[submission!.index]||result.previous_results||[]):[];return <tr key={row.row} className="border-b align-top"><td className="p-2">{row.row}</td><td className="p-2"><strong>{row.name||'Check row'}</strong><div className="break-all">{row.email} · {row.mobile}</div>{row.raw&&<div className="max-w-sm break-all text-muted-foreground">{row.raw}</div>}</td><td className="space-y-1 p-2">{row.error||submission?.error?<p className="text-red-700">{row.error||submission?.error}</p>:!result?<p>{busy?'Preparing…':'Ready'}</p>:<><p>{result.review_required?'Previous results found — review genuine details before retrying.':`${result.queued} queued · ${result.already_delivered} already delivered · ${result.in_progress_or_review} in progress / review`}</p>{results.map(r=><p key={r.university_id} className={r.status==='Success'?'text-green-700':r.status==='Duplicate'?'text-amber-700':['Fail','failed','DLL_Blocked','Needs_Review'].includes(r.status)?'text-red-700':'text-blue-700'}><strong>{universities.find(u=>u.id===r.university_id)?.name||r.university||'University'} · {r.status}</strong>{r.message&&<span> — {r.message}</span>}</p>)}</>}</td></tr>;})}</tbody></table></div>
 {error&&<p role="alert" className="text-red-700">{error}</p>}
 {!submitted?<Button disabled={busy||!valid.length||!universities.length} onClick={()=>void apply()}>{busy?'Queuing students…':`Apply ${valid.length} students to ${universities.length} universities`}</Button>:<Button variant="outline" onClick={()=>{setError('');setRefresh(value=>value+1);}}>Refresh results</Button>}
 <p className="text-xs text-muted-foreground">Nothing is sent when you paste. Keep this page open until the batch is queued; university delivery then continues on the server using existing limits and defaults. Reset to paste another batch. For a row needing review, use the single-student form.</p>
 </section>;
}

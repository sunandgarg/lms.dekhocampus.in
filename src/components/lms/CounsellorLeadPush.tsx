import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
type Props={id:string;name:string;work:Record<string,string>;save:(id:string,changes:Record<string,string>)=>Promise<void>};
type Result={university:string;university_id:string;variant:string;status:string;message:string;badge:string;at?:string};
function deliveryLabel(result?:Result){
 if(!result)return {label:'Not sent',color:'bg-slate-100 text-slate-700',rank:0};
 const status=result.status.toLowerCase();
 if(status==='success')return {label:'Accepted',color:'bg-green-100 text-green-800',rank:5};
 if(status==='duplicate')return {label:'Duplicate',color:'bg-amber-100 text-amber-900',rank:4};
 if(['fail','failed','dll_blocked','needs_review','archive_error'].includes(status))return {label:status==='dll_blocked'?'Daily limit':'Failed / review',color:'bg-red-100 text-red-800',rank:3};
 return {label:'Pending',color:'bg-blue-100 text-blue-800',rank:2};
}
async function api(body:Record<string,unknown>){const r=await fetch('/api/counsellor-sheet-delivery',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(data.error||'Could not complete request');return data;}
export function CounsellorLeadPush({id,name,work,save}:Props){
 const [loading,setLoading]=useState(true);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [unis,setUnis]=useState<{id:string;name:string}[]>([]),[selected,setSelected]=useState<string[]>([]),[results,setResults]=useState<Result[]>([]);
 const alternateSection=useRef<HTMLDetailsElement>(null);
 const [alternateOpen,setAlternateOpen]=useState(false);
 const [followUp,setFollowUp]=useState<{university_id:string;university:string;reason:string}[]>([]);
 const [draft,setDraft]=useState({alternate_name:work.alternate_name||'',alternate_email:work.alternate_email||'',alternate_mobile:work.alternate_mobile||''});
 useEffect(()=>{setDraft({alternate_name:work.alternate_name||'',alternate_email:work.alternate_email||'',alternate_mobile:work.alternate_mobile||''});},[work.alternate_name,work.alternate_email,work.alternate_mobile]);
 useEffect(()=>{if(!open)return;setLoading(true);let active=true;const load=async()=>{try{const d=await api({action:'view',lead_id:id});if(active){setUnis(d.universities);setResults(d.results);setFollowUp(d.follow_up_targets||[]);setSelected(current=>current.filter(id=>d.universities.some(u=>u.id===id)));setError('');}}catch(e){if(active)setError(String(e));}finally{if(active)setLoading(false);}};void load();const timer=setInterval(load,5000);return()=>{active=false;clearInterval(timer);};},[open,id]);
 const universitySummary = [...new Map([...unis.map(u=>[u.id,u.name] as const),...results.map(r=>[r.university_id,r.university] as const)]).entries()].map(([university_id,university])=>{
   const history=results.filter(r=>r.university_id===university_id).sort((a,b)=>deliveryLabel(b).rank-deliveryLabel(a).rank);
   return {university_id,university,result:history[0],...deliveryLabel(history[0])};
 }).sort((a,b)=>a.university.localeCompare(b.university));
 const dirty=Object.entries(draft).some(([key,value])=>value!==(work[key]||''));
 async function send(variant:string){setBusy(true);setError('');setNotice('');try{const d=await api({action:'send',lead_id:id,variant,university_ids:selected});setNotice(`${d.queued} queued · ${d.already_delivered} already accepted / duplicate · ${d.in_progress_or_review} in progress / review. Processing continues on the server.`);const v=await api({action:'view',lead_id:id});setResults(v.results);}catch(e){setError(String(e));}finally{setBusy(false);}}
 function showAlternate(){setAlternateOpen(true);setOpen(true);window.setTimeout(()=>alternateSection.current?.scrollIntoView({block:'nearest',behavior:'smooth'}),100);}
 return <><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={()=>{setAlternateOpen(!!work.follow_up_request);setOpen(true);}}>{work.follow_up_request?'Review failed university':'Universities & results'}</Button><Button size="sm" variant="outline" onClick={showAlternate}>Add alternate details</Button></div>
 <Dialog open={open} onOpenChange={value=>{if(!busy)setOpen(value);}}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
 <DialogTitle>University delivery · {name}</DialogTitle><DialogDescription>Select enabled universities, then choose which contact details to send. Primary details stay unchanged.</DialogDescription>
 {loading ? <p role="status" className="rounded-lg bg-muted p-3 text-sm">Loading university history…</p> : !error && <section aria-label="Where this student was sent" className="space-y-3 rounded-xl border p-4">
 <h3 className="font-semibold">Where this student was sent</h3>
 <p className="text-sm text-muted-foreground">{universitySummary.filter(u=>u.label==='Accepted').length} accepted · {universitySummary.filter(u=>u.label==='Duplicate').length} duplicate · {universitySummary.filter(u=>u.rank===3).length} failed / review · {universitySummary.filter(u=>u.rank===2).length} pending · {universitySummary.filter(u=>u.rank===0).length} not sent</p>
 <div className="space-y-2">{universitySummary.map(u=><div key={u.university_id} className="flex flex-wrap items-start justify-between gap-2 border-b pb-2 last:border-0 last:pb-0"><div className="min-w-0 flex-1"><strong>{u.university}</strong><p className="mt-1 break-words text-sm text-muted-foreground">{u.result?.message || (u.result?'Awaiting university response':'No delivery recorded. Select this university below to send.')}</p>{u.result&&<p className="mt-1 text-xs text-muted-foreground">{u.result.variant==='alternate'?'Alternate contact':'Primary contact'}{u.result.at&&!Number.isNaN(Date.parse(u.result.at))?' · '+new Date(u.result.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST':''}</p>}</div><span className={'rounded-full px-3 py-1 text-sm font-semibold '+u.color}>{u.label}</span></div>)}</div>
 </section>}
 {work.follow_up_request && <section aria-label="Assigned university follow-up" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950"><strong>Corrected or alternate details requested</strong>{followUp.map((target,index)=><div key={target.university_id+index}><strong>{target.university}</strong><p className="text-sm whitespace-pre-wrap">{target.reason||'Review the university response below.'}</p></div>)}<p className="text-sm">Only enabled universities attached to this follow-up are available to your counsellor account.</p></section>}
 <div className="flex flex-wrap gap-2">{unis.map(u=><label key={u.id} className="flex items-center gap-2 rounded-lg border p-3 text-sm"><input type="checkbox" disabled={busy||loading||!!error} checked={selected.includes(u.id)} onChange={e=>setSelected(current=>e.target.checked?[...current,u.id]:current.filter(v=>v!==u.id))}/>{u.name}</label>)}</div>
 {!loading&&!unis.length&&<p className="text-sm">No enabled universities loaded. Ask your admin to configure Pronto universities.</p>}
 <Button disabled={busy||loading||!!error||!selected.length} onClick={()=>void send('primary')}>Send primary details</Button>
 <Button variant="outline" disabled={busy} onClick={showAlternate}>Add alternate details</Button>
 <details ref={alternateSection} open={alternateOpen} onToggle={e=>setAlternateOpen(e.currentTarget.open)} className="rounded-lg border p-3"><summary className="cursor-pointer font-semibold">Alternate student details</summary><p className="my-2 text-sm text-muted-foreground">Use genuine alternate details confirmed by the student. Saving does not send a lead.</p>
 <div className="grid gap-2 sm:grid-cols-3">{(['alternate_name','alternate_email','alternate_mobile'] as const).map(key=><label key={key} className="text-sm">{key.replace('alternate_','Alternate ')}<Input disabled={busy} type={key==='alternate_email'?'email':'text'} value={draft[key]} maxLength={254} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>)}</div>
 <div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!dirty} onClick={async()=>{setBusy(true);setError('');try{await save(id,draft);setNotice('Alternate details saved. Choose Send alternate details when ready.');}catch(e){setError(String(e));}finally{setBusy(false);}}}>Save alternate details</Button><Button disabled={busy||loading||!!error||dirty||!selected.length||!work.alternate_email||!work.alternate_mobile} onClick={()=>void send('alternate')}>Send alternate details</Button></div></details>
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}{notice&&<p role="status" className="text-sm">{notice}</p>}
 <details className="rounded-lg border p-3"><summary className="cursor-pointer font-semibold">Primary and alternate result details ({results.length})</summary><div className="mt-3 space-y-2">{results.map(r=><article key={`${r.university_id}-${r.variant}`} className="rounded-lg border p-3"><div className="flex flex-wrap justify-between gap-2"><strong>{r.university} · {r.variant==='alternate'?'Alternate':'Primary'}</strong><span className={`rounded px-2 py-1 text-sm font-bold ${r.status==='Success'?'bg-green-100 text-green-800':['Fail','failed','DLL_Blocked','Duplicate','Needs_Review','Archive_Error'].includes(r.status)?'bg-red-100 text-red-800':'bg-amber-100 text-amber-900'}`}>{['Fail','failed','DLL_Blocked','Duplicate','Needs_Review','Archive_Error'].includes(r.status)?'Secondary details required':r.badge}</span></div><p className="mt-1 text-sm">{r.message||r.status}</p></article>)}</div></details>
 <p className="text-xs text-muted-foreground">Temporary rate limits wait and resume automatically. A university’s daily quota is shown separately. Successful and duplicate contacts are not sent again.</p>
 </DialogContent></Dialog></>;
}

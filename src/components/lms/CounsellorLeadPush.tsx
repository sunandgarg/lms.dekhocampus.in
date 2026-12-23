import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
type Props={id:string;name:string;work:Record<string,string>;save:(id:string,changes:Record<string,string>)=>Promise<void>};
type Result={university:string;university_id:string;variant:string;status:string;message:string;badge:string};
async function api(body:Record<string,unknown>){const r=await fetch('/api/counsellor-sheet-delivery',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(data.error||'Could not complete request');return data;}
export function CounsellorLeadPush({id,name,work,save}:Props){
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [unis,setUnis]=useState<{id:string;name:string}[]>([]),[selected,setSelected]=useState<string[]>([]),[results,setResults]=useState<Result[]>([]);
 const [draft,setDraft]=useState({alternate_name:work.alternate_name||'',alternate_email:work.alternate_email||'',alternate_mobile:work.alternate_mobile||''});
 useEffect(()=>{setDraft({alternate_name:work.alternate_name||'',alternate_email:work.alternate_email||'',alternate_mobile:work.alternate_mobile||''});},[work.alternate_name,work.alternate_email,work.alternate_mobile]);
 useEffect(()=>{if(!open)return;let active=true;const load=async()=>{try{const d=await api({action:'view',lead_id:id});if(active){setUnis(d.universities);setResults(d.results);setError('');}}catch(e){if(active)setError(String(e));}};void load();const timer=setInterval(load,5000);return()=>{active=false;clearInterval(timer);};},[open,id]);
 const dirty=Object.entries(draft).some(([key,value])=>value!==(work[key]||''));
 async function send(variant:string){setBusy(true);setError('');setNotice('');try{const d=await api({action:'send',lead_id:id,variant,university_ids:selected});setNotice(`${d.queued} queued · ${d.already_delivered} already accepted / duplicate · ${d.in_progress_or_review} in progress / review. Processing continues on the server.`);const v=await api({action:'view',lead_id:id});setResults(v.results);}catch(e){setError(String(e));}finally{setBusy(false);}}
 return <><Button size="sm" variant="outline" onClick={()=>setOpen(true)}>Push to universities</Button>
 <Dialog open={open} onOpenChange={value=>{if(!busy)setOpen(value);}}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
 <DialogTitle>University delivery · {name}</DialogTitle><DialogDescription>Select enabled universities, then choose which contact details to send. Primary details stay unchanged.</DialogDescription>
 <div className="flex flex-wrap gap-2">{unis.map(u=><label key={u.id} className="flex items-center gap-2 rounded-lg border p-3 text-sm"><input type="checkbox" disabled={busy} checked={selected.includes(u.id)} onChange={e=>setSelected(current=>e.target.checked?[...current,u.id]:current.filter(v=>v!==u.id))}/>{u.name}</label>)}</div>
 {!unis.length&&<p className="text-sm">No enabled universities loaded. Ask your admin to configure Pronto universities.</p>}
 <Button disabled={busy||!selected.length} onClick={()=>void send('primary')}>Send primary details</Button>
 <details open={work.follow_up_request ? true : undefined} className="rounded-lg border p-3"><summary className="cursor-pointer font-semibold">Alternate student details</summary><p className="my-2 text-sm text-muted-foreground">Use genuine alternate details confirmed by the student. Saving does not send a lead.</p>
 <div className="grid gap-2 sm:grid-cols-3">{(['alternate_name','alternate_email','alternate_mobile'] as const).map(key=><label key={key} className="text-sm">{key.replace('alternate_','Alternate ')}<Input disabled={busy} type={key==='alternate_email'?'email':'text'} value={draft[key]} maxLength={254} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>)}</div>
 <div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!dirty} onClick={async()=>{setBusy(true);setError('');try{await save(id,draft);setNotice('Alternate details saved. Choose Send alternate details when ready.');}catch(e){setError(String(e));}finally{setBusy(false);}}}>Save alternate details</Button><Button disabled={busy||dirty||!selected.length||!work.alternate_email||!work.alternate_mobile} onClick={()=>void send('alternate')}>Send alternate details</Button></div></details>
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}{notice&&<p role="status" className="text-sm">{notice}</p>}
 <div className="space-y-2">{results.map(r=><article key={`${r.university_id}-${r.variant}`} className="rounded-lg border p-3"><div className="flex flex-wrap justify-between gap-2"><strong>{r.university} · {r.variant==='alternate'?'Alternate':'Primary'}</strong><span className={`rounded px-2 py-1 text-xs font-bold ${r.status==='Success'?'bg-green-100 text-green-800':['Fail','failed','DLL_Blocked'].includes(r.status)?'bg-red-100 text-red-800':'bg-amber-100 text-amber-900'}`}>{r.badge}</span></div><p className="mt-1 text-sm">{r.message||r.status}</p></article>)}</div>
 <p className="text-xs text-muted-foreground">Temporary rate limits wait and resume automatically. A university’s daily quota is shown separately. Successful and duplicate contacts are not sent again.</p>
 </DialogContent></Dialog></>;
}

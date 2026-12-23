import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
const metrics = [
 ['all','Assigned failures','text-blue-700'],['awaiting_details','Need details','text-amber-700'],
 ['details_saved','Details saved','text-violet-700'],['retry_pending','Retry pending','text-blue-700'],
 ['success','Success','text-green-700'],['failed','Failed again','text-red-700'],['duplicate','Duplicate','text-amber-700'],
] as const;
type State=typeof metrics[number][0];
type Person={id:string;name:string;email:string;assigned:number}&Record<Exclude<State,'all'>,number>;
type Row={id:string;lead_id:string;name:string;email:string;mobile:string;counsellor:string;university:string;original_reason:string;state:State;assigned_at:string;followup_status:string;next_follow_up:string;latest_remark:string;alternate_added_by:string;alternate_added_email:string;alternate_added_at:string;alternate_email:string;alternate_mobile:string;retry_at:string;retry_by:string;result:string;reason:string;contact_used:string;alternate_primary:boolean};
type Report={counsellors:Person[];rows:Row[];total:number};
const at=(value:string)=>value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})+' IST':'—';
async function load(params:Record<string,string>,signal:AbortSignal):Promise<Report>{
 const response=await fetch('/api/counsellor-sheet?'+new URLSearchParams({action:'followup_report',...params}),{signal,credentials:'same-origin',cache:'no-store'});
 if(!response.ok)throw new Error('Could not load assigned-failure follow-ups');return response.json();
}
export function CounsellorFollowupOverview({adminId,range,owner,university,valid}:{adminId:string;range:{from:string;to:string};owner:string;university:string;valid:boolean}){
 const [selection,setSelection]=useState<{owner:string;name:string;state:State}|null>(null),[page,setPage]=useState(0);
 const [downloading,setDownloading]=useState(false),[error,setError]=useState('');
 const filters={...range,owner,university};
 const overview=useQuery({queryKey:['counsellor-followups',adminId,filters],queryFn:({signal})=>load(filters,signal),enabled:valid,refetchInterval:60000});
 const details=useQuery({queryKey:['counsellor-followup-details',adminId,filters,selection,page],queryFn:({signal})=>load({...filters,owner:selection!.owner,followup_status:selection!.state,page:String(page)},signal),enabled:valid&&!!selection,refetchInterval:15000});
 async function download(selected=selection){
  setDownloading(true);setError('');
  try{
   const params={...filters,owner:selected?.owner||owner,followup_status:selected?.state||'all',followup:'1'};
   const response=await fetch('/api/reports/counsellor-pushes.csv?'+new URLSearchParams(params),{credentials:'same-origin',cache:'no-store'});
   if(!response.ok)throw new Error('Could not download follow-ups. Please try again.');
   const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');
   link.href=url;link.download=`failed-lead-followups-${range.from}-to-${range.to}-${params.followup_status}.csv`;
   document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){setError(e instanceof Error?e.message:'Download failed');}finally{setDownloading(false);}
 }
 return <section className="space-y-3 border-t pt-5" aria-label="Assigned failure follow-ups">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-lg font-semibold">Assigned failures · follow-up progress</h3><p className="text-sm text-muted-foreground">Who needs alternate details, who saved them, and the latest result after retry.</p></div><div className="flex gap-2"><Button size="sm" variant="ghost" onClick={()=>{void overview.refetch();if(selection)void details.refetch();}}>Refresh follow-ups</Button><Button size="sm" variant="outline" disabled={!valid||downloading||overview.isPending||overview.isError} onClick={()=>void download(null)}>{downloading?'Preparing…':'Download follow-ups CSV'}</Button></div></div>
  <p className="text-xs text-muted-foreground">Uses the dates, counsellor and universities selected above. Dates mean when the failure was assigned for follow-up; progress shows the latest result, including retries after that date. One student assigned for two universities counts twice. Reassignment shows the current counsellor; the actual saver and retry sender remain in the details.</p>
  {error&&<p role="alert" className="text-destructive">{error}</p>}
  {overview.isPending?<p>Loading follow-ups…</p>:overview.isError?<p role="alert">Could not load follow-ups. Use Refresh follow-ups to try again.</p>:!overview.data?.counsellors.length?<p className="rounded-lg bg-muted p-4 text-sm">No failed leads assigned for follow-up in these filters.</p>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b"><th className="p-3 text-left">Counsellor</th>{metrics.map(([key,label])=><th key={key} className="min-w-24 p-3 text-center">{label}</th>)}</tr></thead><tbody>{overview.data.counsellors.map(person=><tr key={person.id} className="border-b last:border-0"><th className="p-3 text-left font-medium">{person.name}<div className="text-xs text-muted-foreground">{person.email}</div></th>{metrics.map(([key,label,tone])=>{const count=Number(key==='all'?person.assigned:person[key]);return <td key={key} className="text-center"><button className={`min-h-11 min-w-12 rounded px-3 text-lg font-semibold underline underline-offset-4 hover:bg-muted ${tone}`} aria-label={`${person.name}, ${label}, ${count}`} onClick={()=>{setPage(0);setSelection({owner:person.id||'unassigned',name:person.name,state:key});setError('');}}>{count.toLocaleString('en-IN')}</button></td>;})}</tr>)}</tbody></table></div>}
  <Dialog open={!!selection} onOpenChange={open=>{if(!open)setSelection(null);}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-4xl"><DialogTitle>{selection?.name} · {metrics.find(m=>m[0]===selection?.state)?.[1]}</DialogTitle><DialogDescription>Failures assigned {range.from} to {range.to} · IST. Saved details and the latest university retry result.</DialogDescription>
   <Button variant="outline" disabled={downloading||details.isPending||details.isError} onClick={()=>void download()}>{downloading?'Preparing…':'Download these follow-ups CSV'}</Button>
   {error&&<p role="alert" className="text-destructive">{error}</p>}
   {details.isPending?<p>Loading leads…</p>:details.isError?<p role="alert">Could not load leads. <Button variant="outline" onClick={()=>void details.refetch()}>Try again</Button></p>:<><p className="text-sm">{details.data?.total||0} university follow-ups</p>{details.data?.rows.map(row=><article key={row.id} className="space-y-3 rounded-xl border p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><Link className="font-semibold text-primary underline" to={`/counsellor-sheets?view=sheet&lead_id=${encodeURIComponent(row.lead_id)}`}>{row.name||'Student'}</Link><p className="text-sm break-all">{row.email} · {row.mobile}</p><p className="text-sm font-semibold">{row.university}</p></div><strong className={metrics.find(m=>m[0]===row.state)?.[2]}>{metrics.find(m=>m[0]===row.state)?.[1]}</strong></div>
    <p className="text-sm"><strong>Original failure:</strong> {row.original_reason||'No reason recorded'}</p>
    <div className="grid gap-3 text-sm sm:grid-cols-2"><div className="rounded-lg bg-muted/40 p-3"><strong>Alternate details</strong><p>{row.alternate_added_by?`Saved by ${row.alternate_added_by}`:'Not added yet'}</p>{row.alternate_added_email&&<p>{row.alternate_added_email}</p>}<p>{at(row.alternate_added_at)}</p><p className="break-all">{row.alternate_email} {row.alternate_mobile}</p></div><div className="rounded-lg bg-muted/40 p-3"><strong>Latest retry · {row.result}</strong><p>{row.reason||'No university response yet'}</p>{row.retry_by&&<p>Sent by {row.retry_by} · {row.contact_used} details</p>}<p>{at(row.retry_at)}</p>{row.alternate_primary&&<strong className="text-green-700">Alternate primary</strong>}</div></div>
    <p className="text-sm">Counsellor status: <strong>{row.followup_status}</strong> · Next follow-up: {row.next_follow_up||'Not set'}</p><p className="text-sm"><strong>Latest remark:</strong> {row.latest_remark||'No remark yet'}</p><p className="text-xs text-muted-foreground">Assigned to {row.counsellor} · {at(row.assigned_at)}</p>
   </article>)}<div className="flex items-center justify-between"><Button variant="outline" disabled={!page} onClick={()=>setPage(page-1)}>Previous</Button><span>Page {page+1}</span><Button variant="outline" disabled={(page+1)*25>=(details.data?.total||0)} onClick={()=>setPage(page+1)}>Next</Button></div></>}
  </DialogContent></Dialog>
 </section>;
}

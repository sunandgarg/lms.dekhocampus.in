import { CounsellorFollowupOverview } from './CounsellorFollowupOverview';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { CounsellorRetryResults } from './CounsellorRetryResults';
import type { PushDelivery } from './counsellor-retry';
import { indiaToday } from './counsellor-dates';
const metrics = [
  ['pushed','Pushed','text-blue-700'],['success','Success','text-green-700'],['failed','Failed / review','text-red-700'],
  ['duplicate','Duplicate','text-amber-700'],['alternate_primary','Alternate primary','text-emerald-700'],
] as const;
type Metric=typeof metrics[number][0];
type Person={id:string;full_name:string;email:string}&Record<Metric,number>;
type Delivery=PushDelivery;
async function get<T>(params:Record<string,string>,signal:AbortSignal):Promise<T>{
 const response=await fetch(`/api/counsellor-sheet?${new URLSearchParams(params)}`,{signal,credentials:'same-origin',cache:'no-store'});
 if(!response.ok)throw new Error('Could not load delivery report');return response.json();
}
export function CounsellorPushOverview({adminId}:{adminId:string}){
 const [retryBusy,setRetryBusy]=useState(false);
 const today=indiaToday();const [range,setRange]=useState({from:today,to:today});const [draft,setDraft]=useState(range);
 const [selected,setSelected]=useState<{person:Person;metric:Metric;university:string}|null>(null);const [page,setPage]=useState(0);
 const [universityIds,setUniversityIds]=useState<string[]>([]);const university=universityIds.join(',');const [universitySearch,setUniversitySearch]=useState('');const [universities,setUniversities]=useState<{id:string;name:string}[]>([]);
 const [owner,setOwner]=useState('all');const [downloading,setDownloading]=useState(false);const [downloadError,setDownloadError]=useState('');
 const valid=!!range.from&&!!range.to&&range.from<=range.to&&range.to<=today;
 const overview=useQuery({queryKey:['counsellor-pushes',adminId,range,university],queryFn:({signal})=>get<{counsellors:Person[];universities:{id:string;name:string}[];by_university:({owner_id:string;university_id:string}&Record<Metric,number>)[]}>({action:'push_overview',...range,university},signal),enabled:valid,refetchInterval:60000});
 useEffect(()=>{if(overview.data)setUniversities(overview.data.universities);},[overview.data]);
 const details=useQuery({queryKey:['counsellor-push-details',adminId,range,university,selected?.university,selected?.person.id,selected?.metric,page],queryFn:({signal})=>get<{rows:Delivery[];total:number}>({action:'push_leads',...range,university:selected!.university,owner:selected!.person.id,metric:selected!.metric,page:String(page)},signal),enabled:!!selected&&valid,refetchInterval:15000});
 async function download(person=owner,metric:Metric='pushed',filter=university,summary=false){
  setDownloading(true);setDownloadError('');
  try {
   const response=await fetch(`/api/reports/counsellor-pushes.csv?${new URLSearchParams({...range,university:filter,owner:person,metric,...(summary?{summary:'1'}:{})})}`,{credentials:'same-origin',cache:'no-store'});
   if(!response.ok)throw new Error('Download failed. Please try again.');
   const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement('a');
   link.href=url;link.download=`counsellor-pushes-${person}-${summary?'comparison':filter?'selected-universities':'all-universities'}-${metric}-${range.from}-to-${range.to}.csv`;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){setDownloadError(error instanceof Error?error.message:'Download failed');}finally{setDownloading(false);}
 }
 function choose(from:string,to:string){setRange({from,to});setDraft({from,to});setPage(0);setSelected(null);}
 const groups=universityIds.length?universities.filter(item=>universityIds.includes(item.id)):[{id:'',name:'All universities'}];
 return <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
  <div><h2 className="text-xl font-semibold">University pushes by counsellor</h2><p className="text-sm text-muted-foreground">Who sent the lead, and what the university returned. Click any count for details.</p></div>
  <div className="flex flex-wrap items-end gap-2">
   {(['Today','Yesterday','Last 7 days'] as const).map(label=>{const offset=label==='Today'?0:label==='Yesterday'?1:6;const from=new Date(Date.parse(today)-offset*86400000).toISOString().slice(0,10);const to=label==='Yesterday'?from:today;return <Button key={label} size="sm" variant={range.from===from&&range.to===to?'default':'outline'} onClick={()=>choose(from,to)}>{label}</Button>;})}
   <label className="text-sm">From<Input aria-label="Push report from" type="date" max={today} value={draft.from} onChange={e=>setDraft({...draft,from:e.target.value})}/></label>
   <label className="text-sm">To<Input aria-label="Push report to" type="date" max={today} min={draft.from} value={draft.to} onChange={e=>setDraft({...draft,to:e.target.value})}/></label>
   <Button variant="outline" disabled={!draft.from||!draft.to||draft.from>draft.to||draft.to>today} onClick={()=>choose(draft.from,draft.to)}>Apply dates</Button>
   <Button variant="ghost" onClick={()=>void overview.refetch()}>Refresh pushes</Button>
  </div>
  <div className="flex flex-wrap items-end gap-3"><details className="relative rounded-md border px-3 py-2"><summary className="cursor-pointer text-sm">Universities · {universityIds.length?universityIds.length+' selected':'All universities'}</summary><div className="absolute left-0 z-20 mt-3 w-80 max-w-[80vw] rounded-lg border bg-background p-3 shadow-lg"><Input aria-label="Find report university" placeholder="Find a university" value={universitySearch} onChange={e=>setUniversitySearch(e.target.value)}/><Button size="sm" variant="ghost" onClick={()=>{setUniversityIds([]);setSelected(null);setPage(0);}}>All universities</Button><div className="max-h-60 overflow-auto">{universities.filter(u=>u.name?.toLowerCase().includes(universitySearch.toLowerCase())).map(item=><label key={item.id} className="flex cursor-pointer gap-2 py-2 text-sm"><input type="checkbox" aria-label={`Compare ${item.name}`} checked={universityIds.includes(item.id)} onChange={e=>{setUniversityIds(ids=>e.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id));setSelected(null);setPage(0);}}/>{item.name}</label>)}</div></div></details><label className="text-sm">Counsellor<select aria-label="Push report counsellor" className="ml-2 h-10 rounded-md border bg-background px-3" value={owner} onChange={e=>setOwner(e.target.value)}><option value="all">All counsellors</option>{overview.data?.counsellors.map(person=><option key={person.id} value={person.id}>{person.full_name||person.email}</option>)}</select></label><Button variant="outline" disabled={!valid||downloading||overview.isPending||overview.isError} onClick={()=>void download()}>{downloading?'Preparing download…':'Download report CSV'}</Button><Button variant="outline" disabled={!valid||downloading||overview.isPending||overview.isError} onClick={()=>void download(owner,'pushed',university,true)}>Download comparison CSV</Button></div>
  {downloadError&&<p role="alert" className="text-sm text-destructive">{downloadError}</p>}
  <p className="text-xs text-muted-foreground">{range.from} to {range.to} · IST · One student sent to two universities counts as two pushes. Repeat transport attempts within a batch count once. Alternate primary is included in Success. Dates use when the push batch started; results show its latest outcome.</p>
  {overview.isPending?<p>Loading push counts…</p>:overview.isError?<p role="alert">Could not load push counts. Use Refresh pushes to try again.</p>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b"><th rowSpan={2} className="p-3 text-left">Counsellor</th>{groups.map(group=><th key={group.id} colSpan={metrics.length} className="border-l bg-muted/40 p-3 text-center">{group.name}</th>)}</tr><tr className="border-b">{groups.flatMap(group=>metrics.map(([key,label])=><th key={group.id+key} className="min-w-24 p-3">{label}</th>))}</tr></thead><tbody>{overview.data?.counsellors.filter(person=>owner==='all'||person.id===owner).map(person=><tr key={person.id} className="border-b last:border-0"><th className="p-3 text-left font-medium">{person.full_name||person.email}<div className="text-xs text-muted-foreground">{person.email}</div></th>{groups.flatMap(group=>{const values=group.id?overview.data.by_university.find(row=>row.owner_id===person.id&&row.university_id===group.id):person;return metrics.map(([key,label,tone])=>{const count=Number(values?.[key]||0);return <td key={group.id+key} className="text-center"><button className={`min-h-11 min-w-12 rounded-lg px-3 text-lg font-semibold hover:bg-muted underline underline-offset-4 ${tone}`} aria-label={`${person.full_name||person.email}, ${group.name}, ${label}, ${count}`} onClick={()=>{setPage(0);setSelected({person,metric:key,university:group.id});}}>{count.toLocaleString('en-IN')}</button></td>;});})}</tr>)}</tbody></table>{!overview.data?.counsellors.length&&<p className="p-4">No counsellors found.</p>}</div>}
  <CounsellorFollowupOverview key={`${range.from}-${range.to}-${owner}-${university}`} adminId={adminId} range={range} owner={owner} university={university} valid={valid} />
  <Dialog open={!!selected} onOpenChange={open=>{if(!open&&!retryBusy)setSelected(null);}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"><DialogTitle>{selected?.person.full_name||selected?.person.email} · {metrics.find(m=>m[0]===selected?.metric)?.[1]}</DialogTitle><DialogDescription>{range.from} to {range.to} · IST. {universities.find(item=>item.id===selected?.university)?.name||'All universities'}. Each row is one university push.</DialogDescription>
   <Button variant="outline" disabled={downloading||details.isPending||details.isError} onClick={()=>selected&&void download(selected.person.id,selected.metric,selected.university)}>{downloading?'Preparing download…':'Download these results CSV'}</Button>
   {downloadError&&<p role="alert" className="text-sm text-destructive">{downloadError}</p>}
   {details.isPending?<p>Loading leads…</p>:details.isError?<p role="alert">Could not load leads. <Button variant="outline" onClick={()=>void details.refetch()}>Try again</Button></p>:<><p>{details.data?.total||0} pushes</p><CounsellorRetryResults key={`${selected?.person.id}-${selected?.metric}-${selected?.university}-${range.from}-${range.to}`} rows={details.data?.rows||[]} counsellor={{id:selected?.person.id||'',name:selected?.person.full_name||selected?.person.email||'',email:selected?.person.email||''}} range={range} allowRetry={selected?.metric==='failed'} onBusyChange={setRetryBusy} onFinished={()=>{void overview.refetch();void details.refetch();}}/><div className="flex items-center justify-between"><Button variant="outline" disabled={retryBusy||!page} onClick={()=>setPage(page-1)}>Previous</Button><span>Page {page+1}</span><Button variant="outline" disabled={retryBusy||(page+1)*25>=(details.data?.total||0)} onClick={()=>setPage(page+1)}>Next</Button></div></>}
  </DialogContent></Dialog>
 </section>;
}

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { indiaToday } from './counsellor-dates';
const metrics = [
  ['pushed','Pushed','text-blue-700'],['success','Success','text-green-700'],['failed','Failed / review','text-red-700'],
  ['duplicate','Duplicate','text-amber-700'],['alternate_primary','Alternate primary','text-emerald-700'],
] as const;
type Metric=typeof metrics[number][0];
type Person={id:string;full_name:string;email:string}&Record<Metric,number>;
type Delivery={id:string;name:string;email:string;mobile:string;university:string;status:string;variant:string;pushed_at:string;reason:string};
async function get<T>(params:Record<string,string>,signal:AbortSignal):Promise<T>{
 const response=await fetch(`/api/counsellor-sheet?${new URLSearchParams(params)}`,{signal,credentials:'same-origin',cache:'no-store'});
 if(!response.ok)throw new Error('Could not load delivery report');return response.json();
}
export function CounsellorPushOverview({adminId}:{adminId:string}){
 const today=indiaToday();const [range,setRange]=useState({from:today,to:today});const [draft,setDraft]=useState(range);
 const [selected,setSelected]=useState<{person:Person;metric:Metric}|null>(null);const [page,setPage]=useState(0);
 const [university,setUniversity]=useState('');const [universities,setUniversities]=useState<{id:string;name:string}[]>([]);
 const [owner,setOwner]=useState('all');const [downloading,setDownloading]=useState(false);const [downloadError,setDownloadError]=useState('');
 const valid=!!range.from&&!!range.to&&range.from<=range.to&&range.to<=today;
 const overview=useQuery({queryKey:['counsellor-pushes',adminId,range,university],queryFn:({signal})=>get<{counsellors:Person[];universities:{id:string;name:string}[]}>({action:'push_overview',...range,university},signal),enabled:valid,refetchInterval:60000});
 useEffect(()=>{if(overview.data)setUniversities(overview.data.universities);},[overview.data]);
 const details=useQuery({queryKey:['counsellor-push-details',adminId,range,university,selected?.person.id,selected?.metric,page],queryFn:({signal})=>get<{rows:Delivery[];total:number}>({action:'push_leads',...range,university,owner:selected!.person.id,metric:selected!.metric,page:String(page)},signal),enabled:!!selected&&valid,refetchInterval:15000});
 async function download(person=owner,metric:Metric='pushed'){
  setDownloading(true);setDownloadError('');
  try {
   const response=await fetch(`/api/reports/counsellor-pushes.csv?${new URLSearchParams({...range,university,owner:person,metric})}`,{credentials:'same-origin',cache:'no-store'});
   if(!response.ok)throw new Error('Download failed. Please try again.');
   const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement('a');
   link.href=url;link.download=`counsellor-pushes-${person}-${university||'all-universities'}-${metric}-${range.from}-to-${range.to}.csv`;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){setDownloadError(error instanceof Error?error.message:'Download failed');}finally{setDownloading(false);}
 }
 function choose(from:string,to:string){setRange({from,to});setDraft({from,to});setPage(0);setSelected(null);}
 return <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
  <div><h2 className="text-xl font-semibold">University pushes by counsellor</h2><p className="text-sm text-muted-foreground">Who sent the lead, and what the university returned. Click any count for details.</p></div>
  <div className="flex flex-wrap items-end gap-2">
   {(['Today','Yesterday','Last 7 days'] as const).map(label=>{const offset=label==='Today'?0:label==='Yesterday'?1:6;const from=new Date(Date.parse(today)-offset*86400000).toISOString().slice(0,10);const to=label==='Yesterday'?from:today;return <Button key={label} size="sm" variant={range.from===from&&range.to===to?'default':'outline'} onClick={()=>choose(from,to)}>{label}</Button>;})}
   <label className="text-sm">From<Input aria-label="Push report from" type="date" max={today} value={draft.from} onChange={e=>setDraft({...draft,from:e.target.value})}/></label>
   <label className="text-sm">To<Input aria-label="Push report to" type="date" max={today} min={draft.from} value={draft.to} onChange={e=>setDraft({...draft,to:e.target.value})}/></label>
   <Button variant="outline" disabled={!draft.from||!draft.to||draft.from>draft.to||draft.to>today} onClick={()=>choose(draft.from,draft.to)}>Apply dates</Button>
   <Button variant="ghost" onClick={()=>void overview.refetch()}>Refresh pushes</Button>
  </div>
  <div className="flex flex-wrap items-end gap-3"><label className="text-sm">University<select aria-label="Push report university" className="ml-2 h-10 rounded-md border bg-background px-3 max-w-72" value={university} onChange={e=>{setUniversity(e.target.value);setSelected(null);setPage(0);}}><option value="">All universities</option>{universities.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label className="text-sm">Counsellor<select aria-label="Push report counsellor" className="ml-2 h-10 rounded-md border bg-background px-3" value={owner} onChange={e=>setOwner(e.target.value)}><option value="all">All counsellors</option>{overview.data?.counsellors.map(person=><option key={person.id} value={person.id}>{person.full_name||person.email}</option>)}</select></label><Button variant="outline" disabled={!valid||downloading||overview.isPending||overview.isError} onClick={()=>void download()}>{downloading?'Preparing download…':'Download report CSV'}</Button></div>
  {downloadError&&<p role="alert" className="text-sm text-destructive">{downloadError}</p>}
  <p className="text-xs text-muted-foreground">{range.from} to {range.to} · IST · One student sent to two universities counts as two pushes. Repeat transport attempts within a batch count once. Alternate primary is included in Success. Dates use when the push batch started; results show its latest outcome.</p>
  {overview.isPending?<p>Loading push counts…</p>:overview.isError?<p role="alert">Could not load push counts. Use Refresh pushes to try again.</p>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b"><th className="p-3 text-left">Counsellor</th>{metrics.map(([key,label])=><th key={key} className="p-3">{label}</th>)}</tr></thead><tbody>{overview.data?.counsellors.filter(person=>owner==='all'||person.id===owner).map(person=><tr key={person.id} className="border-b last:border-0"><th className="p-3 text-left font-medium">{person.full_name||person.email}<div className="text-xs text-muted-foreground">{person.email}</div></th>{metrics.map(([key,label,tone])=><td key={key} className="text-center"><button className={`min-h-11 min-w-12 rounded-lg px-3 text-lg font-semibold hover:bg-muted underline underline-offset-4 ${tone}`} aria-label={`${person.full_name||person.email}, ${label}, ${person[key]}`} onClick={()=>{setPage(0);setSelected({person,metric:key});}}>{Number(person[key]).toLocaleString('en-IN')}</button></td>)}</tr>)}</tbody></table>{!overview.data?.counsellors.length&&<p className="p-4">No counsellors found.</p>}</div>}
  <Dialog open={!!selected} onOpenChange={open=>{if(!open)setSelected(null);}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"><DialogTitle>{selected?.person.full_name||selected?.person.email} · {metrics.find(m=>m[0]===selected?.metric)?.[1]}</DialogTitle><DialogDescription>{range.from} to {range.to} · IST. {universities.find(item=>item.id===university)?.name||'All universities'}. Each row is one university push.</DialogDescription>
   <Button variant="outline" disabled={downloading||details.isPending||details.isError} onClick={()=>selected&&void download(selected.person.id,selected.metric)}>{downloading?'Preparing download…':'Download these results CSV'}</Button>
   {downloadError&&<p role="alert" className="text-sm text-destructive">{downloadError}</p>}
   {details.isPending?<p>Loading leads…</p>:details.isError?<p role="alert">Could not load leads. <Button variant="outline" onClick={()=>void details.refetch()}>Try again</Button></p>:<><p>{details.data?.total||0} pushes</p><ul className="space-y-3">{details.data?.rows.map(row=><li key={row.id} className="rounded-lg border p-3"><div className="flex flex-wrap justify-between gap-2"><strong>{row.name||'Unnamed student'} · {row.university}</strong><span className={row.status==='Success'?'font-semibold text-green-700':row.status==='Duplicate'?'font-semibold text-amber-700':'font-semibold text-red-700'}>{row.status==='Success'&&row.variant==='alternate'?'Alternate primary':row.status}</span></div><p className="break-all text-sm">{row.email} · {row.mobile}</p><p className="text-sm text-muted-foreground">{row.variant==='alternate'?'Alternate contact':'Primary contact'} · {new Date(row.pushed_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</p><p className="mt-1 whitespace-pre-wrap text-sm">{row.reason||'No university message recorded'}</p></li>)}</ul><div className="flex items-center justify-between"><Button variant="outline" disabled={!page} onClick={()=>setPage(page-1)}>Previous</Button><span>Page {page+1}</span><Button variant="outline" disabled={(page+1)*25>=(details.data?.total||0)} onClick={()=>setPage(page+1)}>Next</Button></div></>}
  </DialogContent></Dialog>
 </section>;
}

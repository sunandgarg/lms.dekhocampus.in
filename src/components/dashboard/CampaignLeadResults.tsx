import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { CampaignRow } from './campaign-report-model';

export type ResultStatus = 'success' | 'failed' | 'duplicate';
export type ResultSelection = {campaign: CampaignRow; status: ResultStatus};
const labels = {success:'Accepted',failed:'Failed / review',duplicate:'Duplicate'};
type Row = {student:string;university_id:string;university:string;name:string;email:string;mobile:string;reason:string;responded_at:string};
type Page = {rows:Row[];contacts:number;total:number;next:number|null};
const csv = (v:unknown) => '"' + String(v??'').replace(/^[=+\-@\t\r]/,"'$&").replace(/"/g,'""') + '"';

export function CampaignLeadResults({selection,from,to,onClose}:{selection:ResultSelection;from:string;to:string;onClose:()=>void}) {
  const [page,setPage]=useState<Page|null>(null),[offset,setOffset]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[downloading,setDownloading]=useState(false);
  const [controller]=useState(()=>new AbortController());
  useEffect(()=>()=>controller.abort(),[controller]);
  async function fetchPage(start:number,signal:AbortSignal):Promise<Page> {
    const params=new URLSearchParams({from,to,g:selection.campaign.g,status:selection.status,offset:String(start)});
    const response=await fetch('/api/analytics/campaign-result-leads?'+params,{credentials:'same-origin',signal});
    const body=await response.json();
    if(!response.ok)throw Error(body.error||'Could not load results');
    return body;
  }
  useEffect(()=>{
    const abort=new AbortController();setBusy(true);setError('');
    fetchPage(offset,abort.signal).then(setPage).catch(e=>{if(e.name!=='AbortError')setError(e.message);}).finally(()=>{if(!abort.signal.aborted)setBusy(false);});
    return()=>abort.abort();
  },[offset,selection.campaign.g,selection.status,from,to]);
  async function download(){
    setDownloading(true);setError('');
    try{
      const lines=[['Campaign','From (IST)','To (IST)','Name','Email','Mobile','University','Result','Reason','Response time (UTC)'].map(csv).join(',')];
      let next:number|null=0;
      do {
        const data=await fetchPage(next,controller.signal);
        for(const row of data.rows)lines.push([selection.campaign.name,from,to,row.name,row.email,row.mobile,row.university,labels[selection.status],row.reason,row.responded_at].map(csv).join(','));
        if(data.next!==null&&data.next<=next)throw Error('Results changed. Please refresh and download again.');
        next=data.next;
      }while(next!==null);
      const url=URL.createObjectURL(new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download=`${selection.campaign.name.replace(/[^a-z0-9-]/gi,'_')}-${selection.status}-${from}-to-${to}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Download failed');}
    finally{if(!controller.signal.aborted)setDownloading(false);}
  }
  return <Dialog open onOpenChange={open=>{if(!open)onClose();}}><DialogContent className="w-[95vw] max-w-6xl max-h-[90vh] overflow-y-auto">
    <DialogHeader><DialogTitle>{labels[selection.status]} · {selection.campaign.name.replace(/_/g,' ')}</DialogTitle>
    <DialogDescription>Leads received {from} to {to} (IST). One row per student and university. Earlier acceptance takes priority over later attempts.</DialogDescription></DialogHeader>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">{page? `${page.contacts.toLocaleString()} unique contacts · ${page.total.toLocaleString()} university results`:'Loading results…'}</p>
      <Button variant="outline" disabled={busy||downloading||!page?.total} onClick={download}>{downloading?'Preparing download…':'Download all matching leads'}</Button>
    </div>
    {error&&<p role="alert" className="text-destructive">{error}</p>}
    {busy?<p role="status">Loading…</p>:page&&<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{['Student','Email / mobile','University','Result','Reason'].map(h=><th key={h} className="p-3 text-left border-b">{h}</th>)}</tr></thead><tbody>
      {page.rows.map(r=><tr key={r.student+r.university_id} className="border-b align-top"><td className="p-3">{r.name||'Not recorded'}</td><td className="p-3"><p>{r.email||'—'}</p><p>{r.mobile||'—'}</p></td><td className="p-3">{r.university}</td><td className="p-3">{labels[selection.status]}</td><td className="p-3 min-w-56 max-w-md break-words">{r.reason}</td></tr>)}
      {!page.rows.length&&<tr><td colSpan={5} className="p-6 text-center">No matching results.</td></tr>}
    </tbody></table></div>}
    <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-100))}>Previous</Button><span className="text-sm">Page {Math.floor(offset/100)+1}</span><Button variant="outline" disabled={busy||page?.next==null} onClick={()=>setOffset(page!.next!)}>Next</Button></div>
  </DialogContent></Dialog>;
}

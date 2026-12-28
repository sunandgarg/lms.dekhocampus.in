import { campaignRetryResult, type RetryResult } from './campaign-retry-result';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { CampaignRow } from './campaign-report-model';

export type ResultStatus = 'success' | 'failed' | 'duplicate';
export type ResultSelection = {campaign: CampaignRow; status: ResultStatus};
const labels = {success:'Accepted',failed:'Failed / review',duplicate:'Duplicate'};
type Row = {inbound_id:string;lead_id:string;retryable:boolean;student:string;university_id:string;university:string;name:string;email:string;mobile:string;reason:string;responded_at:string};
type Page = {rows:Row[];contacts:number;total:number;next:number|null};
const csv = (v:unknown) => '"' + String(v??'').replace(/^[=+\-@\t\r]/,"'$&").replace(/"/g,'""') + '"';

export function CampaignLeadResults({selection,from,to,onClose,readOnly=false}:{readOnly?:boolean;selection:ResultSelection;from:string;to:string;onClose:()=>void}) {
  const [page,setPage]=useState<Page|null>(null),[offset,setOffset]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[downloading,setDownloading]=useState(false);
  const [selected,setSelected]=useState<string[]>([]),[retrying,setRetrying]=useState(false),[retryResults,setRetryResults]=useState<Record<string,RetryResult>>({}),[reload,setReload]=useState(0);
  const [counsellors,setCounsellors]=useState<Array<{id:string;email:string;full_name:string|null}>>([]),[assignee,setAssignee]=useState(''),[assigning,setAssigning]=useState(false),[assignmentNotice,setAssignmentNotice]=useState('');
  useEffect(()=>{
    if(readOnly)return;
    const abort=new AbortController();
    fetch('/api/counsellor-sheet?action=users',{credentials:'same-origin',signal:abort.signal})
      .then(async r=>{const b=await r.json();if(!r.ok)throw Error(b.error||'Could not load counsellors');return b;})
      .then(b=>setCounsellors(b.users||[])).catch(e=>{if(e.name!=='AbortError')setError(e.message);});
    return()=>abort.abort();
  },[readOnly]);
  async function assignSelected(){if(readOnly)return;
    const ids=[...new Set((page?.rows||[]).filter(r=>selected.includes(r.lead_id)).map(r=>r.inbound_id).filter(Boolean))];
    if(!ids.length||!assignee||assigning)return;
    setAssigning(true);setError('');setAssignmentNotice('');
    try{
      const response=await fetch('/api/counsellor-sheet',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({lead_ids:ids,assigned_to:assignee})});
      const body=await response.json();if(!response.ok)throw Error(body.error||'Assignment failed');
      setAssignmentNotice(`${body.assigned} leads assigned to ${counsellors.find(c=>c.id===assignee)?.full_name||counsellors.find(c=>c.id===assignee)?.email}. They appear in Counsellor Sheets, newest first.`);
      setSelected([]);
    }catch(e){setError(e instanceof Error?e.message:'Assignment failed');}
    finally{setAssigning(false);}
  }
  const stop=useRef(false),running=useRef(false);
  useEffect(()=>()=>{stop.current=true;},[]);
  const selectable=(page?.rows||[]).filter(r=>r.inbound_id);
  const canRetry=selection.status==='failed';
  const eligible=(page?.rows||[]).filter(r=>r.retryable&&!retryResults[r.lead_id]);
  async function retrySelected(){if(readOnly)return;
    if(running.current)return;
    const ids=eligible.filter(r=>selected.includes(r.lead_id)).map(r=>r.lead_id);
    if(!ids.length)return;
    running.current=true;stop.current=false;setRetrying(true);setError('');
    try{
      for(const id of ids){
        if(stop.current)break;
        setRetryResults(prev=>({...prev,[id]:{label:'Sending…',tone:'running',reason:'Retrying only to the university on this row.'}}));
        try {
          const response=await fetch('/api/functions/retry-leads',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({lead_ids:[id],force:true})});
          const body=await response.json();
          if(!response.ok)throw Error(body.error||'Retry could not be confirmed');
          setRetryResults(prev=>({...prev,[id]:campaignRetryResult(body)}));
        }catch(e){
          setRetryResults(prev=>({...prev,[id]:{label:'Needs review',tone:'review',reason:(e instanceof Error?e.message:'Connection interrupted')+'. Check Lead Push History before sending again.'}}));
          stop.current=true;
          setError('Stopped because a retry could not be confirmed. Check history before retrying.');
        }
        setSelected(prev=>prev.filter(value=>value!==id));
      }
    }finally{running.current=false;setRetrying(false);}
  }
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
  },[offset,selection.campaign.g,selection.status,from,to,reload]);
  async function download(){if(readOnly)return;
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
  return <Dialog open onOpenChange={open=>{if(!open&&!running.current&&!assigning)onClose();}}><DialogContent onEscapeKeyDown={e=>{if(running.current)e.preventDefault();}} onPointerDownOutside={e=>{if(running.current)e.preventDefault();}} className="w-[95vw] max-w-6xl max-h-[90vh] overflow-y-auto">
    <DialogHeader><DialogTitle>{labels[selection.status]} · {selection.campaign.name.replace(/_/g,' ')}</DialogTitle>
    <DialogDescription>Leads received {from} to {to} (IST). One row per student and university. Earlier acceptance takes priority over later attempts.</DialogDescription></DialogHeader>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">{page? `${page.contacts.toLocaleString()} unique contacts · ${page.total.toLocaleString()} university results`:'Loading results…'}</p>
      {!readOnly&&<Button variant="outline" disabled={busy||retrying||assigning||downloading||!page?.total} onClick={download}>{downloading?'Preparing download…':'Download all matching leads'}</Button>}
    </div>
    {!readOnly&&<div className="rounded-lg border p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex gap-2 items-center text-sm"><input type="checkbox" aria-label="Select all leads on this page" disabled={busy||retrying||assigning||!selectable.length} checked={selectable.length>0&&selectable.every(r=>selected.includes(r.lead_id))} onChange={e=>setSelected(e.target.checked?selectable.map(r=>r.lead_id):[])}/>Select this page</label>
        {canRetry&&<Button disabled={busy||retrying||assigning||downloading||!eligible.some(r=>selected.includes(r.lead_id))} onClick={retrySelected}>{retrying?'Retrying…':`Retry selected (${eligible.filter(r=>selected.includes(r.lead_id)).length})`}</Button>}
        <select aria-label="Choose counsellor" className="h-10 max-w-full rounded-md border bg-background px-3 text-sm" value={assignee} disabled={retrying||assigning} onChange={e=>setAssignee(e.target.value)}><option value="">Choose counsellor</option>{counsellors.map(c=><option key={c.id} value={c.id}>{c.full_name||c.email} · {c.email}</option>)}</select>
        <Button variant="outline" disabled={busy||retrying||assigning||!assignee||!selected.length} onClick={assignSelected}>{assigning?'Assigning…':`Assign selected (${new Set((page?.rows||[]).filter(r=>selected.includes(r.lead_id)).map(r=>r.inbound_id)).size})`}</Button>
        {retrying&&<Button variant="outline" onClick={()=>{stop.current=true;setError('Stopping after the current university response.');}}>Stop after current lead</Button>}
        {!retrying&&<Button variant="outline" disabled={busy||assigning||downloading} onClick={()=>{setSelected([]);setRetryResults({});setReload(n=>n+1);}}>Refresh results</Button>}
      </div>
      {assignmentNotice&&<p role="status" className="text-sm text-green-700">{assignmentNotice}</p>}
      {!counsellors.length&&<p className="text-sm text-muted-foreground">Add a counsellor login in CRM → Team to assign leads.</p>}
      {canRetry&&<p className="text-xs text-muted-foreground">Retries go only to the university on each selected row, using its saved mapping. Accepted and duplicate deliveries are skipped. Keep this page open until the selected retries finish.</p>}
      {Object.keys(retryResults).length>0&&<p role="status" className="text-sm"><span className="text-green-700">{Object.values(retryResults).filter(r=>r.tone==='success').length} success</span> · <span className="text-red-700">{Object.values(retryResults).filter(r=>r.tone==='failed').length} failed</span> · <span className="text-amber-700">{Object.values(retryResults).filter(r=>r.tone==='duplicate').length} duplicate</span> · {Object.values(retryResults).filter(r=>r.tone==='review').length} need review · {Object.values(retryResults).filter(r=>r.tone==='skipped').length} skipped</p>}
    </div>}
    {error&&<p role="alert" className="text-destructive">{error}</p>}
    {busy?<p role="status">Loading…</p>:page&&<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{[...(!readOnly?['Select']:[]),'Student','Email / mobile','University','Result','Reason'].map(h=><th key={h} className="p-3 text-left border-b">{h}</th>)}</tr></thead><tbody>
      {page.rows.map(r=>{const result=retryResults[r.lead_id];return <tr key={r.student+r.university_id} className="border-b align-top">
        {!readOnly&&<td className="p-3"><input type="checkbox" aria-label={`Select ${r.name||'student'} for ${r.university}`} disabled={retrying||assigning||!r.inbound_id} checked={selected.includes(r.lead_id)} onChange={e=>setSelected(prev=>e.target.checked?[...prev,r.lead_id]:prev.filter(id=>id!==r.lead_id))}/></td>}
        <td className="p-3">{r.name||'Not recorded'}</td><td className="p-3"><p>{r.email||'—'}</p><p>{r.mobile||'—'}</p></td><td className="p-3">{r.university}</td>
        <td className={`p-3 font-semibold ${result?.tone==='success'?'text-green-700':result?.tone==='failed'?'text-red-700':result?.tone==='duplicate'||result?.tone==='review'?'text-amber-700':''}`}>{result?.label||labels[selection.status]}</td>
        <td className="p-3 min-w-56 max-w-md break-words">{result?.reason||r.reason}{result&&<details className="mt-2 text-xs text-muted-foreground"><summary>Earlier response</summary>{r.reason}</details>}</td>
      </tr>;})}
      {!page.rows.length&&<tr><td colSpan={6} className="p-6 text-center">No matching results.</td></tr>}
    </tbody></table></div>}
    <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={busy||retrying||assigning||offset===0} onClick={()=>{setSelected([]);setOffset(Math.max(0,offset-100));}}>Previous</Button><span className="text-sm">Page {Math.floor(offset/100)+1}</span><Button variant="outline" disabled={busy||retrying||assigning||page?.next==null} onClick={()=>{setSelected([]);setOffset(page!.next!);}}>Next</Button></div>
  </DialogContent></Dialog>;
}

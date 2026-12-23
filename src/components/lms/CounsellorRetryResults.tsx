import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/integrations/api/client';
import { canRetryPush, uniquePushRetries, pushRetryResult, retryReason, retryResultsCsv, canAssignRetry, retryAssignmentIds, type PushDelivery, type PushRetryResult } from './counsellor-retry';

function tone(status: string) {
  return status === 'Success' ? 'text-green-700' : status === 'Duplicate' ? 'text-amber-700' : ['Fail', 'failed', 'DLL_Blocked', 'Needs_Review'].includes(status) ? 'text-red-700' : 'text-muted-foreground';
}
export function CounsellorRetryResults({ rows, allowRetry, counsellor, range, onBusyChange, onFinished }: {
  rows: PushDelivery[]; allowRetry: boolean; counsellor: { id: string; name: string; email: string }; range: { from: string; to: string }; onBusyChange: (busy: boolean) => void; onFinished: () => void;
}) {
  const [chosen, setChosen] = useState<PushDelivery[]>([]);
  const [results, setResults] = useState<PushRetryResult[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [exportError, setExportError] = useState('');
  const [assignSelected, setAssignSelected] = useState<string[]>([]);
  const [assignedIds, setAssignedIds] = useState<string[]>([]);
  const [assignee, setAssignee] = useState('');
  const [users, setUsers] = useState<{id:string;full_name:string;email:string}[]>([]);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState('');
  const [assignNotice, setAssignNotice] = useState('');
  const [usersReload, setUsersReload] = useState(0);
  const hasAssignable = results.some(canAssignRetry);
  useEffect(() => {
    if (!hasAssignable) return;
    const controller = new AbortController();
    fetch('/api/counsellor-sheet?action=users', {credentials:'same-origin',signal:controller.signal}).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not load counsellors');
      setUsers(data.users); setAssignError('');
    }).catch(error => { if (!controller.signal.aborted) setAssignError(error.message); });
    return () => controller.abort();
  }, [hasAssignable, usersReload]);
  async function assignFailures() {
    const ids = retryAssignmentIds(results, assignSelected).filter(id => !assignedIds.includes(id));
    if (!ids.length || !assignee || assigning || running) return;
    setAssigning(true); onBusyChange(true); setAssignError(''); setAssignNotice('');
    let assigned = 0;
    try {
      for (let start = 0; start < ids.length; start += 100) {
        const group = ids.slice(start, start + 100);
        const response = await fetch('/api/counsellor-sheet', {method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'assign_many',lead_ids:group,assigned_to:assignee,request_alternate_details:true,failure_targets:results.filter(result=>assignSelected.includes(result.leadId)&&canAssignRetry(result)&&group.includes(result.row.inbound_id!)).map(result=>({lead_id:result.row.inbound_id,university_id:result.row.university_id,university:result.row.university,reason:result.reason,status:result.status,retry_at:result.requestedAt}))})});
        const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Assignment failed');
        assigned += data.assigned;
        setAssignedIds(current => [...current, ...group]);
      }
      setAssignSelected([]); setAssignNotice(`${assigned} lead${assigned === 1 ? '' : 's'} assigned to ${users.find(user => user.id === assignee)?.full_name || users.find(user => user.id === assignee)?.email || 'the counsellor'} for corrected or alternate details. Existing remarks remain saved.`);
    } catch (error) { setAssignError(`${assigned} assigned. ${error instanceof Error ? error.message : 'Please try again.'}`); }
    finally { setAssigning(false); onBusyChange(false); }
  }
  const stopped = useRef(false);
  const [stopping, setStopping] = useState(false);
  const attempted = new Set(results.map(result => result.leadId));
  const available = rows.filter(row => canRetryPush(row) && !attempted.has(row.id));
  const waitingBatches = results.filter(result => result.status === 'Rate_Limited' && result.batchId).map(result => result.batchId!).join(',');
  useEffect(() => {
    if (!waitingBatches) return;
    let active = true, pending = false;
    const poll = async () => {
      if (pending) return; pending = true;
      try {
        const { data, error: queryError } = await api.from('leads').fresh().select('id,batch_id,status,api_response,created_at').in('batch_id', waitingBatches.split(',')).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1000);
        if (queryError) throw queryError;
        if (active) {
          setPollError('');
          setResults(current => current.map(result => {
            const latest = data?.find(item => item.batch_id === result.batchId);
            return result.status === 'Rate_Limited' && latest ? { ...result, status: latest.status, reason: retryReason(latest.api_response) } : result;
          }));
        }
      } catch { if (active) setPollError('Could not refresh queued results. Retrying automatically; do not resend these leads.'); }
      finally { pending = false; }
    };
    void poll(); const timer = window.setInterval(poll, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [waitingBatches]);
  async function retry() {
    const targets = uniquePushRetries(chosen).filter(row => !attempted.has(row.id));
    if (!targets.length || running || assigning) return;
    setChosen(targets); stopped.current = false; setStopping(false); setRunning(true); onBusyChange(true); setError('');
    try {
      for (const row of targets) {
        if (stopped.current) break;
        const requestedAt = new Date().toISOString();
        // No destination override: the existing delivery ID determines its original university.
        const { data, error: requestError } = await api.functions.invoke('retry-leads', { body: { lead_ids: [row.id], recheck: true } });
        if (requestError) {
          setResults(current => [...current, { leadId: row.id, requestedAt, row, status: 'Needs_Review', reason: 'Could not confirm this retry. Check Lead Push History before sending again.' }]);
          throw requestError;
        }
        setResults(current => [...current, pushRetryResult(row, data?.results || [], requestedAt)]);
        setChosen(current => current.filter(item => item.id !== row.id));
      }
    } catch { setError('Retry stopped because the last response could not be confirmed. Remaining leads were not sent.'); }
    finally { setRunning(false); onBusyChange(false); onFinished(); }
  }
  function downloadResults() {
    setExportError('');
    try {
      const blob = new Blob([retryResultsCsv(results, counsellor, range)], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob); const link = document.createElement('a');
      link.href = url; link.download = `counsellor-retry-results-${counsellor.id}-${range.from}-to-${range.to}.csv`;
      document.body.appendChild(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setExportError('Could not download retry results. Please try again.'); }
  }
  const selected = uniquePushRetries(chosen).filter(row => !attempted.has(row.id));
  return <div className="space-y-3">
    {allowRetry && <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
      <p className="text-sm">Select failed leads to retry to each lead’s original university only. Repeated contacts for the same university are sent once. Daily limits still apply.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={running || assigning || !available.length} onClick={() => setChosen(current => [...current, ...available.filter(row => !current.some(item => item.id === row.id))])}>Select failed on this page</Button>
        <Button variant="ghost" disabled={running || assigning || !chosen.length} onClick={() => setChosen([])}>Clear selection</Button>
        <Button disabled={running || assigning || !selected.length} onClick={() => void retry()}>{running ? 'Retrying…' : `Retry selected (${selected.length})`}</Button>
        {running && <Button variant="outline" disabled={stopping} onClick={() => { stopped.current = true; setStopping(true); }}>{stopping ? 'Stopping after current lead…' : 'Stop remaining'}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{selected.length} selected across pages. Review-required and previously retried records cannot be resent here.</p>
    </div>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {!!results.length && <section aria-label="Retry outcomes" className="space-y-2 rounded-lg border p-3" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Retry results</h3><Button variant="outline" onClick={downloadResults}>Download retry results CSV</Button></div>
      <p className="text-xs text-muted-foreground">Downloads include all retry outcomes in this popup, across pages, with request time in IST. Queued results show their latest known status.</p>
      {exportError && <p role="alert" className="text-sm text-red-700">{exportError}</p>}
      <p className="text-sm"><span className="text-green-700">{results.filter(r => r.status === 'Success').length} success</span> · <span className="text-red-700">{results.filter(r => ['Fail','failed','DLL_Blocked','Needs_Review','Archive_Error'].includes(r.status)).length} failed / review</span> · <span className="text-amber-700">{results.filter(r => r.status === 'Duplicate').length} duplicate</span> · {results.filter(r => r.status === 'Rate_Limited').length} waiting for rate limit · {results.filter(r => r.status === 'Skipped').length} skipped</p>
      {hasAssignable && <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
        <h4 className="font-semibold">Assign failed results for follow-up</h4>
        <p className="text-sm">Choose a counsellor to confirm genuine details or collect alternate contact details. This changes the existing lead’s assignment and keeps all remarks.</p>
        <div className="flex flex-wrap items-center gap-2"><Button variant="outline" disabled={running||assigning} onClick={()=>setAssignSelected(results.filter(result=>canAssignRetry(result)&&!assignedIds.includes(result.row.inbound_id!)).map(result=>result.leadId))}>Select failed results</Button>
        <label className="text-sm">Assign to <select aria-label="Counsellor for failed retry results" className="min-h-10 rounded border bg-background px-2" value={assignee} disabled={running||assigning} onChange={event=>setAssignee(event.target.value)}><option value="">Choose counsellor</option>{users.map(user=><option key={user.id} value={user.id}>{user.full_name||user.email} · {user.email}</option>)}</select></label>
        <Button disabled={running||assigning||!assignee||!retryAssignmentIds(results,assignSelected).some(id=>!assignedIds.includes(id))} onClick={()=>void assignFailures()}>{assigning?'Assigning…':'Assign selected failures'}</Button></div>
        {!users.length && <p className="text-sm">No counsellors loaded. <Button variant="link" onClick={()=>setUsersReload(value=>value+1)}>Reload counsellors</Button></p>}
      </div>}
      {assignError && <p role="alert" className="text-sm text-red-700">{assignError}</p>}
      {assignNotice && <p role="status" className="text-sm text-green-700">{assignNotice}</p>}
      {pollError && <p role="alert" className="text-sm text-red-700">{pollError}</p>}
      <ul className="max-h-64 space-y-2 overflow-y-auto">{results.map(result => <li key={result.leadId} className="rounded border p-2 text-sm"><div className="flex flex-wrap justify-between gap-2"><label className="flex items-center gap-2">{canAssignRetry(result) && <input type="checkbox" aria-label={`Assign ${result.row.name||'student'} after ${result.row.university} failure`} disabled={running||assigning||assignedIds.includes(result.row.inbound_id!)} checked={assignSelected.includes(result.leadId)&&!assignedIds.includes(result.row.inbound_id!)} onChange={event=>setAssignSelected(current=>event.target.checked?[...current,result.leadId]:current.filter(id=>id!==result.leadId))}/>}<strong>{result.row.name || 'Unnamed student'} · {result.row.university}</strong></label><strong className={tone(result.status)}>{result.status === 'Rate_Limited' ? 'Waiting — automatic retry queued' : result.status === 'Needs_Review' ? 'Needs review' : result.status}</strong></div><p className="break-words">{result.reason || 'No university message recorded'}</p>{assignedIds.includes(result.row.inbound_id!) && <p className="font-medium text-green-700">Assigned for alternate details</p>}{['Fail','failed','DLL_Blocked','Needs_Review','Archive_Error'].includes(result.status) && !canAssignRetry(result) && <p className="text-xs text-muted-foreground">No linked All Leads record. Locate the student in All Leads to assign them.</p>}</li>)}</ul>
    </section>}
    <ul className="space-y-3">{rows.map(row => <li key={row.id} className="rounded-lg border p-3"><div className="flex flex-wrap justify-between gap-2"><label className="flex items-center gap-2">{allowRetry && <input type="checkbox" aria-label={`Retry ${row.name || 'student'} to ${row.university}`} disabled={running || assigning || !canRetryPush(row) || attempted.has(row.id)} checked={chosen.some(item => item.id === row.id) && !attempted.has(row.id)} onChange={event => setChosen(current => event.target.checked ? [...current, row] : current.filter(item => item.id !== row.id))}/>}<strong>{row.name || 'Unnamed student'} · {row.university}</strong></label><span className={`font-semibold ${tone(row.status)}`}>{row.status === 'Success' && row.variant === 'alternate' ? 'Alternate primary' : row.status}</span></div><p className="break-all text-sm">{row.email} · {row.mobile}</p><p className="text-sm text-muted-foreground">{row.variant === 'alternate' ? 'Alternate contact' : 'Primary contact'} · {new Date(row.pushed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p><p className="mt-1 whitespace-pre-wrap text-sm">{row.reason || 'No university message recorded'}</p></li>)}</ul>
  </div>;
}

import { ProntoBulkPaste, type BulkStudent } from './ProntoBulkPaste';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { parseProntoTable } from '@/lib/prontoPaste.mjs';
import { prontoStatus, hasProntoRetry } from '@/lib/prontoStatus.mjs';
import { useAuth } from '@/hooks/useAuth';

type University = { id: string; name: string; utm_link: string };
type Outcome = { status: string; message: string; occurred_at?: string | null; origin?: string | null };
type Result = Outcome & { batch_id: string; university_id: string; university: string; latest_result?: Outcome | null };
type Decision = { queued: number; already_delivered: number; in_progress_or_review: number };
type SendResult = { review_required?: boolean; previous_results?: Result[]; lead_id: string; created: boolean; queued: number; already_delivered: number; in_progress_or_review: number; batch_ids: string[]; by_university: Record<string, Decision>; selected_university_ids: string[] };
const waiting = new Set(['processing', 'uploading', 'pending', 'scheduled', 'queued', 'rate_limited']);
const resultColours: Record<string, string> = {
  success: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100',
  duplicate: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100',
  failed: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100',
  review: 'border-orange-300 bg-orange-50 text-orange-900 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-100',
  pending: 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100',
};

function responseTime(value?: string | null) {
  if (!value) return 'Date not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date not recorded' : date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }) + ' IST';
}

async function entry(body: Record<string, unknown>) {
  const response = await fetch('/api/counsellor-entry', { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not complete this step');
  return data;
}

export function CounsellorEntryPanel() {
  const { toast } = useToast();
  const { user } = useAuth();
  const admin = user?.role === 'admin' || user?.role === 'super_admin';
  const [addingLink, setAddingLink] = useState(false);
  const [newLinkName, setNewLinkName] = useState('');
  const [newLinkUrl, setNewLinkUrl] = useState('');
  const [savingLink, setSavingLink] = useState(false);
  const [collegeLinks, setCollegeLinks] = useState<{name: string; url: string}[]>([]);
  const [copiedLink, setCopiedLink] = useState('');
  const [enabledUniversityIds, setEnabledUniversityIds] = useState<string[]>([]);
  const [universities, setUniversities] = useState<University[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState('');
  const [bulkRows,setBulkRows]=useState<BulkStudent[]>([]);
  const [bulkVersion,setBulkVersion]=useState(0);
  const [pasteFeedback, setPasteFeedback] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [tracking, setTracking] = useState({ source: 'Counsellor', medium: 'Counsellor', university_ids: [] as string[] });
  const [savingTracking, setSavingTracking] = useState(false);
  const [campaign, setCampaign] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [pollFinished, setPollFinished] = useState(false);
  const [search, setSearch] = useState('');

  async function loadOptions() {
    setOptionsLoading(true); setOptionsError('');
    try { const data = await entry({ action: 'options' }); setUniversities(data.universities); setCollegeLinks(data.college_links || []); if (data.tracking) { setTracking(data.tracking); setEnabledUniversityIds(data.tracking.university_ids || []); } }
    catch { setOptionsError('Colleges could not load. Try again.'); }
    finally { setOptionsLoading(false); }
  }
  useEffect(() => { void loadOptions(); }, []);
  useEffect(() => {
    if (!sendResult?.batch_ids.length) return;
    let active = true;
    let polls = 0;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const data = await entry({ action: 'results', lead_id: sendResult.lead_id, batch_ids: sendResult.batch_ids });
        if (active) setResults(data.results);
        if (!active) return;
        const rows = data.results as Result[];
        const pending = rows.length < sendResult.batch_ids.length || rows.some((row) => waiting.has(row.status.toLowerCase()));
        if (pending && ++polls < 60) timer = window.setTimeout(poll, 3000);
        else setPollFinished(true);
      } catch {
        if (active && ++polls < 60) timer = window.setTimeout(poll, 3000);
        else if (active) setPollFinished(true);
      }
    };
    void poll();
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [sendResult]);

  const resetCheck = () => { setSendResult(null); setResults([]); setPollFinished(false); };
  async function send() {
    setSending(true); setResults([]); setSendResult(null); setPollFinished(false);
    try {
      const data = await entry({ action: 'send', name, email, mobile, university_ids: selected, campaign, confirm_failed: !!sendResult?.review_required });
      setSendResult({ ...data, selected_university_ids: [...selected] });
      if (!data.queued && !data.review_required) toast({ title: 'No new delivery queued', description: 'These colleges already received this lead or have a delivery in progress.' });
    } catch (error) { toast({ title: 'Could not send lead', description: String(error), variant: 'destructive' }); }
    finally { setSending(false); }
  }
  const canRetryPrevious = hasProntoRetry(sendResult?.previous_results);
  const previousOnly = !!sendResult?.review_required && !canRetryPrevious;
  const shown = universities.filter(item => !admin || enabledUniversityIds.includes(item.id)).filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()));
  const visibleLinks = (collegeLinks.length ? collegeLinks : universities.filter(item => item.utm_link).map(item => ({ name: item.name, url: item.utm_link }))).filter(link => /^https?:\/\//i.test(link.url));
  async function copyCollegeLink(name: string, url: string) {
    try { await navigator.clipboard.writeText(url); setCopiedLink(name); }
    catch { toast({ title: 'Could not copy link', description: 'Select the link text and copy it manually.', variant: 'destructive' }); }
  }
  function nextStudent() {
    setBulkRows([]);setBulkVersion(value=>value+1);resetCheck(); setCopiedLink(''); setPasteFeedback(''); setName(''); setEmail(''); setMobile(''); setCampaign(''); setSelected([]); setSearch('');
  }
  async function refreshResults() {
    if (!sendResult?.batch_ids.length) return;
    setRefreshing(true);
    try { const data = await entry({ action: 'results', lead_id: sendResult.lead_id, batch_ids: sendResult.batch_ids }); setResults(data.results); }
    catch (error) { toast({ title: 'Could not refresh results', description: String(error), variant: 'destructive' }); }
    finally { setRefreshing(false); }
  }
  async function addCollegeLink() {
    setSavingLink(true);
    try { const data = await entry({ action: 'add_link', name: newLinkName, url: newLinkUrl }); setCollegeLinks(data.college_links); setNewLinkName(''); setNewLinkUrl(''); setAddingLink(false); toast({ title: 'College link added' }); }
    catch (error) { toast({ title: 'Could not add link', description: String(error), variant: 'destructive' }); }
    finally { setSavingLink(false); }
  }
  async function saveTracking() {
    setSavingTracking(true);
    try { const data = await entry({ action: 'settings', ...tracking }); setTracking(data.tracking); setEnabledUniversityIds(data.tracking.university_ids || []); setSelected(before => before.filter(id => data.tracking.university_ids.includes(id))); toast({ title: 'Pronto settings saved' }); }
    catch (error) { toast({ title: 'Could not save tracking', description: String(error), variant: 'destructive' }); }
    finally { setSavingTracking(false); }
  }
  return <section className="rounded-xl border bg-card p-4 shadow-sm md:p-6" aria-label="Enter and send a student lead">
    <div className="mb-5"><div className="flex flex-wrap items-center gap-3"><h2 className="text-lg font-semibold">New student enquiry</h2><Button type="button" variant="outline" className="min-h-10 border-red-300 bg-red-50 px-4 font-semibold text-red-600 hover:border-red-400 hover:bg-red-100 hover:text-red-700 dark:border-red-400/60 dark:bg-red-950/20 dark:text-red-300 dark:hover:bg-red-950/40" disabled={sending} onClick={nextStudent}>Reset form</Button></div><p className="mt-2 text-sm text-muted-foreground">Enter student details, select universities, and apply.</p></div>
    {admin && <details className="mb-4 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-semibold">Admin settings</summary><div className="mt-3 flex flex-wrap items-end gap-3">
      <label className="text-sm font-medium">Source<Input className="mt-1" value={tracking.source} maxLength={80} onChange={(e) => setTracking((before) => ({ ...before, source: e.target.value }))} /></label>
      <label className="text-sm font-medium">Medium<Input className="mt-1" value={tracking.medium} maxLength={80} onChange={(e) => setTracking((before) => ({ ...before, medium: e.target.value }))} /></label>
      <Button type="button" variant="outline" disabled={savingTracking} onClick={() => void saveTracking()}>{savingTracking ? 'Saving…' : 'Save defaults'}</Button>
    </div><label className="mt-4 block text-sm font-medium">Campaign / team code for this application<Input className="mt-1 min-h-11" value={campaign} maxLength={100} onChange={e => setCampaign(e.target.value)} disabled={sending} placeholder="Optional" /></label><div className="mt-4"><p className="mb-2 text-sm font-semibold">Universities available to Pronto users</p><div className="grid max-h-64 gap-2 overflow-auto sm:grid-cols-2">{universities.map(item => <label key={item.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={tracking.university_ids.includes(item.id)} onChange={e => setTracking(before => ({ ...before, university_ids: e.target.checked ? [...before.university_ids, item.id] : before.university_ids.filter(id => id !== item.id) }))} />{item.name}</label>)}</div><p className="mt-2 text-xs text-muted-foreground">Only selected universities appear for counsellors. Use Save defaults above to apply.</p></div></details>}
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
      <div className="space-y-4">
        <h3 className="text-sm font-semibold">Student details</h3>
        <label className="block rounded-xl border-2 border-dashed border-primary/30 bg-primary/5 p-4 text-sm font-semibold">Paste from Excel
          <textarea rows={2} className="mt-2 block w-full resize-none rounded-lg border bg-background p-3 font-normal" placeholder="Copy Name, Email and Mobile columns for one or multiple students, then paste here" disabled={sending} value="" onChange={() => {}} onPaste={event => {
            event.preventDefault();
            try {
              const contacts = parseProntoTable(event.clipboardData.getData('text/plain'));
              resetCheck();setBulkVersion(value=>value+1);
              if(contacts.length===1&&!contacts[0].error){setBulkRows([]);setName(contacts[0].name);setEmail(contacts[0].email);setMobile(contacts[0].mobile);setPasteFeedback('Details filled. Review below, select universities and apply.');}
              else{setBulkRows(contacts);setName('');setEmail('');setMobile('');setPasteFeedback(`${contacts.length} rows loaded. Choose universities and review the table below.`);}
            } catch (error) { setPasteFeedback(error instanceof Error ? error.message : 'Could not read the copied row.'); }
          }} />
          <span className="mt-2 block font-normal text-muted-foreground" role="status">{pasteFeedback || 'Paste up to 100 students at once. Name, Email and Mobile columns can be in any order; headers are optional.'}</span>
        </label>
        <div hidden={bulkRows.length>0} className={bulkRows.length?'hidden':'grid gap-3 sm:grid-cols-3'}>
          <label className="text-sm font-medium">Name<Input id="pronto-student-name" className="mt-1 min-h-11" value={name} onChange={(e) => { setName(e.target.value); resetCheck(); }} autoComplete="name" disabled={sending} /></label>
          <label className="text-sm font-medium">Email<Input className="mt-1 min-h-11" type="email" value={email} onChange={(e) => { setEmail(e.target.value); resetCheck(); }} autoComplete="email" disabled={sending} /></label>
          <label className="text-sm font-medium">Mobile<Input className="mt-1 min-h-11" inputMode="tel" value={mobile} onChange={(e) => { setMobile(e.target.value); resetCheck(); }} autoComplete="tel" disabled={sending} /></label>
        </div>
          <h3 className="text-sm font-semibold">Apply for</h3>

          <div><div className="mb-2 flex flex-wrap items-center justify-between gap-2"><span className="text-sm text-muted-foreground">{selected.length} of 10 selected</span>{!!selected.length && <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => { setSelected([]); resetCheck(); }}>Clear selection</Button>}</div>
            <Input aria-label="Search colleges" placeholder="Search colleges" value={search} onChange={(e) => setSearch(e.target.value)} className="mb-2 min-h-11" />
            <div className="max-h-64 overflow-auto rounded-lg border p-2">{optionsLoading ? <p className="p-2 text-sm text-muted-foreground">Loading colleges…</p> : optionsError ? <div className="flex items-center justify-between gap-2 p-2 text-sm"><span>{optionsError}</span><Button type="button" size="sm" variant="outline" onClick={() => void loadOptions()}>Retry</Button></div> : shown.map((item) => <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm hover:bg-muted/50"><input type="checkbox" className="h-4 w-4" checked={selected.includes(item.id)} disabled={sending || (!selected.includes(item.id) && selected.length >= 10)} onChange={(e) => { setSelected((before) => e.target.checked ? [...before, item.id] : before.filter((id) => id !== item.id)); resetCheck(); }} /><span>{item.name}</span></label>)}{!optionsLoading && !optionsError && !shown.length && <p className="p-2 text-sm text-muted-foreground">No matching colleges</p>}</div>
          </div>
          {bulkRows.length>0?<ProntoBulkPaste key={bulkVersion} rows={bulkRows} universities={universities.filter(u=>selected.includes(u.id))} campaign={campaign} onBusy={setSending}/>:<Button type="button" className="min-h-11 w-full sm:w-auto" onClick={() => void send()} disabled={sending || !selected.length || previousOnly}>{sending ? 'Applying…' : previousOnly ? 'Previous results shown below' : sendResult?.review_required ? 'Confirm details and retry eligible universities' : 'Apply'}</Button>}
        {sendResult && <div className="rounded-lg border p-3 text-sm" aria-live="polite"><p className="font-semibold">Results for {sendResult.selected_university_ids.length} colleges</p><p className="mt-1 text-muted-foreground">{sendResult.review_required ? (canRetryPrevious ? 'Check the previous results below. Confirm or correct the student’s genuine details before retrying failed or unattempted universities.' : 'Previous university results found. No new application was sent. Accepted and already-registered applications are not sent again.') : ''}</p><p className="mt-1 text-muted-foreground">{sendResult.queued} queued · {sendResult.already_delivered} accepted or already registered · {sendResult.in_progress_or_review} in progress or review</p>
          <div className="mt-2 space-y-2">{sendResult.selected_university_ids.map((id) => {
            const college = universities.find((item) => item.id === id);
            const decision = sendResult.by_university?.[id];
            const currentResult = results.find((item) => item.university_id === id);
            const previousResult = sendResult.previous_results?.find(item => item.university_id === id);
            // A newly queued delivery must show its pending state, not an old failure as its new result.
            const result = currentResult || (!decision?.queued ? previousResult : undefined);
            const previous = !currentResult && !!result && result.status !== 'Not attempted';
            const applicationLink = college?.utm_link || visibleLinks.find(link => link.name.toLowerCase().trim() === college?.name.toLowerCase().trim())?.url;
            const status = result ? prontoStatus(result.status, previous) : decision?.already_delivered
              ? { label: 'Previously accepted or registered', tone: 'review' }
              : decision?.in_progress_or_review ? { label: 'In progress or review', tone: 'review' } : prontoStatus('pending');
            return <div key={id} className={`rounded-md border p-3 text-base ${resultColours[status.tone]}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 font-semibold">{college?.name || 'University'}</p>
                {['failed', 'duplicate'].includes(status.tone) && <span className="ml-auto text-right font-bold text-red-700 dark:text-red-300">Secondary details required</span>}
                {status.tone === 'success' && <span className="ml-auto text-right font-normal">Primary</span>}
              </div>
              <p className="mt-1 font-bold">{status.label}</p>
              {result?.message && <p className="mt-1 break-words">{result.message}</p>}
              {result && result.status !== 'Not attempted' && <p className="mt-2 text-sm">{previous ? 'Earlier response' : 'New response'} · {result.origin || 'Earlier delivery'} · {responseTime(result.occurred_at)}</p>}
              {result?.latest_result && <p className="mt-2 text-sm">Latest subsequent response: {result.latest_result.status} · {result.latest_result.message} · {responseTime(result.latest_result.occurred_at)}. {result.status.toLowerCase() === 'success' ? 'The earlier accepted result remains Primary.' : 'The earlier registered result is retained.'}</p>}
              {status.tone === 'success' && <div className="mt-2"><p className="font-semibold">{previous ? 'Primary earlier — proceed with the application.' : 'Primary success — go ahead with the application.'}</p>{applicationLink && <a href={applicationLink} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block font-semibold underline underline-offset-2">Open application ↗</a>}</div>}
              {status.tone === 'duplicate' && <p className="mt-2 text-sm">Secondary — already registered. Ask the student to confirm their genuine contact details. This same registered contact will not be sent again.</p>}
              {status.tone === 'failed' && <p className="mt-2 text-sm">Secondary — ask the student for their correct details, check the reason above, then apply again.</p>}
              {['failed', 'duplicate'].includes(status.tone) && <Button type="button" variant="outline" size="sm" className="mt-2 text-base" onClick={() => document.getElementById('pronto-student-name')?.focus()}>Review student details</Button>}
            </div>;
          })}</div>
          {!!sendResult.queued && pollFinished && <Button type="button" variant="outline" size="sm" className="mt-3" disabled={refreshing} onClick={() => void refreshResults()}>{refreshing ? 'Refreshing…' : 'Refresh results'}</Button>}
        </div>}
      </div>
      <aside className="self-start rounded-lg border bg-muted/20 p-3"><div className="flex items-center justify-between gap-2"><h3 className="font-semibold">College links</h3>{admin && <Button type="button" variant="outline" size="sm" aria-label="Add college link" onClick={() => setAddingLink(!addingLink)}>+</Button>}</div>
        {admin && addingLink && <div className="my-3 space-y-3 rounded-lg border bg-background p-3"><label className="block text-sm">College name<Input value={newLinkName} maxLength={150} onChange={e => setNewLinkName(e.target.value)} disabled={savingLink} /></label><label className="block text-sm">Link<Input type="url" placeholder="https://" value={newLinkUrl} maxLength={2048} onChange={e => setNewLinkUrl(e.target.value)} disabled={savingLink} /></label><Button type="button" disabled={savingLink || !newLinkName.trim() || !newLinkUrl.trim()} onClick={() => void addCollegeLink()}>{savingLink ? 'Saving…' : 'Save link'}</Button></div>}<p className="mt-1 text-xs text-muted-foreground">Share a saved university link with the student.</p>
        <div className="mt-3 space-y-3">{visibleLinks.map(link => <div key={link.name} className="flex items-start gap-3 rounded-lg border bg-background p-3">
          <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{link.name}</p><a href={link.url} target="_blank" rel="noopener noreferrer" className="mt-1 block break-all text-xs leading-relaxed text-primary underline underline-offset-2">{link.url}</a></div>
          <Button type="button" variant="outline" size="sm" className="min-h-10 shrink-0" aria-label={`Copy ${link.name} link`} onClick={() => void copyCollegeLink(link.name, link.url)}>{copiedLink === link.name ? 'Copied ✓' : 'Copy'}</Button>
        </div>)}{!visibleLinks.length && <p className="text-sm text-muted-foreground">No college links available.</p>}</div>
      </aside>
    </div>
  </section>;
}

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';

type University = { id: string; name: string; utm_link: string };
type Result = { batch_id: string; university_id: string; university: string; status: string; message: string };
type Decision = { queued: number; already_delivered: number; in_progress_or_review: number };
type SendResult = { lead_id: string; created: boolean; queued: number; already_delivered: number; in_progress_or_review: number; batch_ids: string[]; by_university: Record<string, Decision>; selected_university_ids: string[] };
const waiting = new Set(['processing', 'uploading', 'pending', 'scheduled', 'queued', 'rate_limited']);
function displayStatus(status: string) {
  const key = status.toLowerCase();
  if (key === 'success') return 'Accepted';
  if (key === 'duplicate') return 'Already registered';
  if (key === 'fail' || key === 'failed' || key === 'needs_review') return 'Needs another detail';
  if (waiting.has(key)) return 'Waiting for response';
  return status;
}

async function entry(body: Record<string, unknown>) {
  const response = await fetch('/api/counsellor-entry', { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not complete this step');
  return data;
}

export function CounsellorEntryPanel({ onSaved }: { onSaved: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const admin = user?.role === 'admin' || user?.role === 'super_admin';
  const [universities, setUniversities] = useState<University[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [tracking, setTracking] = useState({ source: 'Counsellor', medium: 'Counsellor' });
  const [savingTracking, setSavingTracking] = useState(false);
  const [campaign, setCampaign] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [lookup, setLookup] = useState<{ found: boolean; status: string; lead_id?: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [pollFinished, setPollFinished] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => { void entry({ action: 'options' }).then((data) => { setUniversities(data.universities); setTracking(data.tracking); })
    .catch((error) => toast({ title: 'Universities unavailable', description: String(error), variant: 'destructive' })); }, [toast]);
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

  const resetCheck = () => { setChecked(false); setLookup(null); setSendResult(null); setResults([]); setPollFinished(false); };
  async function check() {
    setChecked(false); setLookup(null);
    try { const data = await entry({ action: 'lookup', name, email, mobile }); setLookup(data); setChecked(true); }
    catch (error) { toast({ title: 'Check failed', description: String(error), variant: 'destructive' }); }
  }
  async function send() {
    setSending(true); setResults([]); setSendResult(null); setPollFinished(false);
    try {
      const data = await entry({ action: 'send', name, email, mobile, university_ids: selected, campaign });
      setSendResult({ ...data, selected_university_ids: [...selected] }); onSaved();
      if (!data.queued) toast({ title: 'No new delivery queued', description: 'These colleges already received this lead or have a delivery in progress.' });
    } catch (error) { toast({ title: 'Could not send lead', description: String(error), variant: 'destructive' }); }
    finally { setSending(false); }
  }
  const shown = universities.filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()));
  const selectedLinks = universities.filter((item) => selected.includes(item.id) && item.utm_link);
  async function refreshResults() {
    if (!sendResult?.batch_ids.length) return;
    setRefreshing(true);
    try { const data = await entry({ action: 'results', lead_id: sendResult.lead_id, batch_ids: sendResult.batch_ids }); setResults(data.results); }
    catch (error) { toast({ title: 'Could not refresh results', description: String(error), variant: 'destructive' }); }
    finally { setRefreshing(false); }
  }
  async function saveTracking() {
    setSavingTracking(true);
    try { const data = await entry({ action: 'settings', ...tracking }); setTracking(data.tracking); toast({ title: 'Counsellor tracking saved' }); }
    catch (error) { toast({ title: 'Could not save tracking', description: String(error), variant: 'destructive' }); }
    finally { setSavingTracking(false); }
  }
  return <section className="mb-5 rounded-xl border bg-card p-4 shadow-sm" aria-label="Enter and send a student lead">
    <div className="mb-4"><h2 className="text-lg font-semibold">Add a student</h2><p className="text-sm text-muted-foreground">Check the contact, choose colleges, then send. University results appear here.</p></div>
    {admin && <details className="mb-4 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-semibold">Set counsellor tracking defaults</summary><div className="mt-3 flex flex-wrap items-end gap-3">
      <label className="text-sm font-medium">Source<Input className="mt-1" value={tracking.source} maxLength={80} onChange={(e) => setTracking((before) => ({ ...before, source: e.target.value }))} /></label>
      <label className="text-sm font-medium">Medium<Input className="mt-1" value={tracking.medium} maxLength={80} onChange={(e) => setTracking((before) => ({ ...before, medium: e.target.value }))} /></label>
      <Button type="button" variant="outline" disabled={savingTracking} onClick={() => void saveTracking()}>{savingTracking ? 'Saving…' : 'Save defaults'}</Button>
    </div></details>}
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-medium">Name<Input className="mt-1" value={name} onChange={(e) => { setName(e.target.value); resetCheck(); }} autoComplete="name" /></label>
          <label className="text-sm font-medium">Email<Input className="mt-1" type="email" value={email} onChange={(e) => { setEmail(e.target.value); resetCheck(); }} autoComplete="email" /></label>
          <label className="text-sm font-medium">Mobile<Input className="mt-1" inputMode="tel" value={mobile} onChange={(e) => { setMobile(e.target.value); resetCheck(); }} autoComplete="tel" /></label>
        </div>
        <Button type="button" variant="outline" onClick={() => void check()}>Check student</Button>
        {lookup && <p className={`rounded-lg px-3 py-2 text-sm ${lookup.found ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-900'}`} role="status">{lookup.status}</p>}
        {checked && (!lookup?.found || lookup.lead_id) && <>
          <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-lg border bg-muted/20 p-3 text-sm"><span className="text-muted-foreground">Tracking for new leads</span><p className="font-medium">{tracking.source} · {tracking.medium}</p></div>
            <label className="text-sm font-medium">Campaign / team code<Input className="mt-1" value={campaign} maxLength={100} onChange={(e) => setCampaign(e.target.value)} disabled={!!lookup?.found} placeholder="Optional" /></label></div>
          {!!lookup?.found && <p className="text-xs text-muted-foreground">Existing leads keep their original tracking labels.</p>}
          <div><div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Send to colleges</h3><span className="text-sm text-muted-foreground">{selected.length} of 10 selected</span></div>
            <Input aria-label="Search colleges" placeholder="Search colleges" value={search} onChange={(e) => setSearch(e.target.value)} className="mb-2" />
            <div className="max-h-64 overflow-auto rounded-lg border p-2">{shown.map((item) => <label key={item.id} className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-sm hover:bg-muted/50"><input type="checkbox" checked={selected.includes(item.id)} disabled={!selected.includes(item.id) && selected.length >= 10} onChange={(e) => setSelected((before) => e.target.checked ? [...before, item.id] : before.filter((id) => id !== item.id))} /><span>{item.name}</span></label>)}{!shown.length && <p className="p-2 text-sm text-muted-foreground">No matching colleges</p>}</div>
          </div>
          <Button type="button" onClick={() => void send()} disabled={sending || !selected.length}>{sending ? 'Sending…' : `Send to ${selected.length} college${selected.length === 1 ? '' : 's'}`}</Button>
        </>}
        {sendResult && <div className="rounded-lg border p-3 text-sm" aria-live="polite"><p className="font-semibold">Results for {sendResult.selected_university_ids.length} colleges</p><p className="mt-1 text-muted-foreground">{sendResult.queued} queued · {sendResult.already_delivered} already delivered · {sendResult.in_progress_or_review} in progress or review</p>
          <div className="mt-2 space-y-2">{sendResult.selected_university_ids.map((id) => {
            const college = universities.find((item) => item.id === id);
            const decision = sendResult.by_university?.[id];
            const result = results.find((item) => item.university_id === id);
            const status = result ? displayStatus(result.status) : decision?.already_delivered ? 'Already delivered' : decision?.in_progress_or_review ? 'In progress or review' : 'Waiting for response';
            return <div key={id} className="rounded-md bg-muted/40 p-2"><strong>{college?.name || 'University'}: {status}</strong>{result?.message && <p className="mt-1 text-muted-foreground">{result.message}</p>}</div>;
          })}</div>
          {!!sendResult.queued && pollFinished && <Button type="button" variant="outline" size="sm" className="mt-3" disabled={refreshing} onClick={() => void refreshResults()}>{refreshing ? 'Refreshing…' : 'Refresh results'}</Button>}
        </div>}
      </div>
      <aside className="rounded-lg border bg-muted/20 p-3"><h3 className="font-semibold">College links</h3><p className="mt-1 text-xs text-muted-foreground">Saved UTM links for the selected colleges.</p>
        <div className="mt-3 space-y-2">{selectedLinks.map((item) => <a key={item.id} href={item.utm_link} target="_blank" rel="noopener noreferrer" className="block break-words rounded-md border bg-background p-2 text-sm text-primary hover:underline">{item.name} ↗</a>)}{!selectedLinks.length && <p className="text-sm text-muted-foreground">Choose colleges to see available links.</p>}</div>
      </aside>
    </div>
  </section>;
}

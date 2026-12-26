import { CounsellorRouting } from './CounsellorRouting';
import { CounsellorPushOverview } from './CounsellorPushOverview';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PhoneCall, Table2, UserPlus, Users } from 'lucide-react';
import { CounsellorTeamOverview } from './CounsellorTeamOverview';
import { CounsellorLeadPush } from './CounsellorLeadPush';
import { CounsellorWorkload } from './CounsellorWorkload';
import type { Period } from './counsellor-dates';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';

type Row = { received_at: string; id: string; lead: Record<string, string>; work: Record<string, string> };
type User = { id: string; email: string; full_name: string | null };
type Changes = Record<string, string | null> | { contact_logged: true };
const statuses = ['New', 'Contacted', 'Follow up', 'Interested', 'Not interested', 'Enrolled'];
const fieldStyle = 'min-h-10 w-full rounded-lg border bg-background px-2 text-sm';
const remarkKeys = Array.from({ length: 10 }, (_, i) => `remark_${i + 1}`);
function Remark({ value, label, by, at, save }: { value: string; label: string; by?: string; at?: string; save: (text: string) => Promise<void> }) {
  const [draft, setDraft] = useState(value || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setDraft(value || ''); }, [value]);
  return <div className="min-w-52 space-y-1"><textarea aria-label={label} placeholder="What did the student say?" className={`${fieldStyle} min-h-20 p-2`} maxLength={2000} value={draft} disabled={busy} onChange={e => setDraft(e.target.value)} />
    {draft !== (value || '') && <Button size="sm" disabled={busy} onClick={async () => { setBusy(true); setError(''); try { await save(draft); } catch { setError('Not saved. Please try again.'); } finally { setBusy(false); } }}>{busy ? 'Saving…' : 'Save remark'}</Button>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    {by && <p className="text-xs text-muted-foreground break-all">{by}{at && <> · {new Date(at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</>}</p>}
  </div>;
}

export function CounsellorSheetsPage() {
  const { user } = useAuth();
  const admin = user?.role === 'admin' || user?.role === 'super_admin';
  const [params, setParams] = useSearchParams();
  const leadId = params.get('lead_id') || '';
  const linkedOwner = params.get('assigned_to') || '';
  const showTeam = admin && params.get('view') !== 'sheet';
  const [period, setPeriod] = useState<Period>('Today');
  const { toast } = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [bucket, setBucket] = useState('recovery');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [assignee, setAssignee] = useState(linkedOwner);
  const [due, setDue] = useState(false);
  const [columns, setColumns] = useState(2);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const requestId = useRef(0);
  useEffect(() => {
    setAssignee(linkedOwner); setPage(0); setSearch(''); setStatus(''); setDue(false);
  }, [linkedOwner]);
  useEffect(() => {
    setSearch(''); setStatus(''); setDue(false); setPage(0);
    if (leadId) setAssignee('');
  }, [leadId]);
  const invalidateRequest = useCallback(() => { requestId.current++; }, []);
  const load = useCallback(async () => {
    const request = ++requestId.current;
    setLoading(true);
    setRows([]);
    setTotal(0);
    try {
      const query = new URLSearchParams({ page: String(page), size: '25', search, status, assigned_to: assignee, due: due ? 'yes' : '' });
      if (leadId) query.set('lead_id', leadId);
      else query.set('bucket', bucket);
      const response = await fetch(`/api/counsellor-sheet?${query}`, { credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load leads');
      if (request === requestId.current) { setRows(data.rows); setUsers(data.users); setTotal(data.total); }
    } catch (error) { if (request === requestId.current) toast({ title: 'Could not load leads', description: String(error), variant: 'destructive' }); }
    finally { if (request === requestId.current) setLoading(false); }
  }, [page, search, status, assignee, due, toast, leadId, bucket]);
  useEffect(() => {
    if (!user?.id || showTeam) return;
    const timer = window.setTimeout(() => void load(), search ? 300 : 0);
    return () => { window.clearTimeout(timer); invalidateRequest(); };
  }, [load, search, showTeam, user?.id, invalidateRequest]);
  async function save(id: string, changes: Changes) {
    setSaving(current => new Set(current).add(id));
    try {
      const response = await fetch('/api/counsellor-sheet', { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_id: id, changes }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save');
      setRows(current => current.map(row => row.id === id ? { ...row, work: data.work } : row));
      toast(changes.contact_logged === true
        ? { title: 'Contact logged', description: 'Counted once for this student today.' }
        : { title: 'Saved', description: 'The same lead has been updated.' });
    } catch (error) { toast({ title: 'Change not saved', description: String(error), variant: 'destructive' }); throw error; }
    finally { setSaving(current => { const next = new Set(current); next.delete(id); return next; }); }
  }
  function update(id: string, changes: Changes) { void save(id, changes).catch(() => {}); }
  const visibleColumns = Math.max(columns, ...rows.map(row => Math.max(0, ...remarkKeys.map((key, i) => row.work[key] ? i + 1 : 0))));
  function remarks(row: Row) { return remarkKeys.slice(0, visibleColumns).map((key, i) => <div key={key}><label className="mb-1 block text-xs font-semibold">Remark {i + 1}</label><Remark label={`Remark ${i + 1} for ${row.lead.name}`} value={row.work[key]} by={row.work[`${key}_by`]} at={row.work[`${key}_at`]} save={text => save(row.id, { [key]: text })} /></div>); }
  function owner(row: Row) { return admin ? <select aria-label={`Current counsellor for ${row.lead.name}`} className={fieldStyle} value={row.work.assigned_to || ''} disabled={saving.has(row.id)} onChange={e => update(row.id, { assigned_to: e.target.value || null })}><option value="">Unassigned</option>{users.map(u => <option key={u.id} value={u.id}>{u.full_name || u.email}</option>)}</select> : <span>Assigned to you</span>; }
  function workflow(row: Row) {
    return <div className="space-y-2 min-w-40">
      <label className="block text-xs text-muted-foreground">Lead status
        <select aria-label={`Status for ${row.lead.name}`} className={fieldStyle} value={row.work.status || 'New'}
          disabled={saving.has(row.id)} onChange={e => update(row.id, { status: e.target.value })}>
          {statuses.map(s => <option key={s}>{s}</option>)}
        </select>
      </label>
      {!admin && row.work.assigned_to === user?.id && <Button type="button" variant="outline" size="sm" className="w-full"
        aria-label={`Log contact for ${row.lead.name}`} disabled={saving.has(row.id)}
        onClick={() => update(row.id, { contact_logged: true })}><PhoneCall />Log contact</Button>}
      <label className="block text-xs text-muted-foreground">Next follow-up
        <input type="date" aria-label={`Follow-up date for ${row.lead.name}`} className={fieldStyle} value={row.work.next_follow_up || ''}
          disabled={saving.has(row.id)} onChange={e => update(row.id, { next_follow_up: e.target.value || null })} />
      </label>
    </div>;
  }
  function contact(row: Row) { return <div className="min-w-52 space-y-1"><strong className="block text-base">{row.lead.name || 'Unnamed student'}</strong>{row.work.follow_up_request && <p className="rounded border border-amber-200 bg-amber-50 p-2 text-sm font-medium text-amber-900">{row.work.follow_up_request}<span className="mt-1 block text-xs">Requested by {row.work.follow_up_requested_by}{row.work.follow_up_requested_at && <> · {new Date(row.work.follow_up_requested_at).toLocaleString('en-IN', {timeZone:'Asia/Kolkata'})} IST</>}</span></p>}<a className="block text-primary" href={`tel:${row.lead.mobile}`}>{row.lead.mobile || 'No mobile'}</a><span className="block break-all">{row.lead.email || 'No email'}</span><p className="text-sm text-muted-foreground">State: {row.lead.state || '—'} · City: {row.lead.city || '—'}</p><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Lead details</summary><p>{[row.lead.city, row.lead.course].filter(Boolean).join(' · ')}</p><p>{[row.lead.source, row.lead.campaign].filter(Boolean).join(' · ')}</p><p>Received {new Date(row.received_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>{row.work.notes && <p className="mt-2 whitespace-pre-wrap">Earlier notes: {row.work.notes}</p>}</details><CounsellorLeadPush id={row.id} name={row.lead.name} work={row.work} save={save} /></div>; }
  function download() {
    const lines = [['Name', 'Email', 'Mobile', 'State', 'City', 'Current counsellor', 'Status', 'Next follow-up', 'Earlier notes', ...remarkKeys.map((_, i) => `Remark ${i + 1}`)], ...rows.map(r => [r.lead.name, r.lead.email, r.lead.mobile, r.lead.state, r.lead.city, users.find(u => u.id === r.work.assigned_to)?.email || (admin ? 'Unassigned' : user?.email), r.work.status || 'New', r.work.next_follow_up, r.work.notes, ...remarkKeys.map(k => r.work[k])])];
    const csv = lines.map(line => line.map(v => `"${String(v || '').replace(/^[\s]*[=+\-@]/, "'$&").replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = `counsellor-page-${page + 1}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (!user) return null;
  return <section className="mx-auto max-w-[1760px] px-4 py-5 md:px-8 space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">{admin ? 'Counsellor dashboard' : 'Counsellor Sheets'}</h1>
      {showTeam && <Button asChild><Link to="/all-leads"><UserPlus size={16} />Assign new leads</Link></Button>}
      {admin && <nav aria-label="Counsellor views" className="inline-flex rounded-xl border bg-card p-1">
        <Button asChild size="sm" variant={showTeam ? 'secondary' : 'ghost'}>
          <Link to="?view=team" aria-current={showTeam ? 'page' : undefined}><Users size={16} />Team overview</Link>
        </Button>
        <Button asChild size="sm" variant={!showTeam ? 'secondary' : 'ghost'}>
          <Link to="?view=sheet" aria-current={!showTeam ? 'page' : undefined}><Table2 size={16} />Lead sheet</Link>
        </Button>
      </nav>}
    </header>
    {showTeam && <>
      <CounsellorPushOverview adminId={user.id} />
      <CounsellorWorkload adminId={user.id} />
      <CounsellorRouting />
      <div className="border-t pt-5"><CounsellorTeamOverview adminId={user.id} period={period} setPeriod={setPeriod} /></div>
    </>}
    <div hidden={showTeam} className="space-y-4">
    <div role="tablist" aria-label="Counsellor lead lists" className="grid gap-3 sm:grid-cols-2">
      {[{id:'recovery',title:'Ad leads needing resolution',description:'Assigned university failures: call the student, review the reason and resolve their details.'},{id:'bulk',title:'Assigned bulk leads',description:'Data your admin assigns for calling and follow-up.'}].map(tab=><button key={tab.id} role="tab" aria-selected={!leadId && bucket===tab.id} className={`rounded-xl border p-4 text-left ${!leadId && bucket===tab.id?'border-primary bg-primary/5':'bg-card hover:bg-muted/30'}`} onClick={()=>{invalidateRequest();setBucket(tab.id);setPage(0);setSearch('');setStatus('');setDue(false);if(leadId){const next=new URLSearchParams(params);next.delete('lead_id');setParams(next);}}}><strong className="block text-lg">{tab.title}</strong><span className="mt-1 block text-sm text-muted-foreground">{tab.description}</span></button>)}
    </div>
    {leadId && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-accent/40 px-3 py-2 text-sm">
      <p>Selected student · Update their status, follow-up or remarks below.</p>
      <Button variant="ghost" size="sm" onClick={() => { const next = new URLSearchParams(params); next.delete('lead_id'); setParams(next); }}>Show all students</Button>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-muted-foreground">Call the student → update status → save a remark → set the next follow-up.</p><div className="flex gap-2"><Button variant="outline" disabled={loading} onClick={() => void load()}>Refresh</Button><Button variant="outline" disabled={!rows.length} onClick={download}>Download this page</Button></div></div>
    {admin && <p className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">Assign leads from <a className="font-semibold underline" href="/all-leads">All Leads</a>: select students, click <strong>Assign / change counsellor</strong>, and choose a person. Reassignment keeps all remarks on the same lead.</p>}
    <div className="rounded-xl border bg-card p-3 flex flex-wrap gap-3 items-end"><label className="flex-1 min-w-52 text-sm">Find a student<Input placeholder="Name, email or mobile" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label><label className="text-sm">Status<select className={fieldStyle} value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}><option value="">All statuses</option>{statuses.map(s => <option key={s}>{s}</option>)}</select></label>{admin && <label className="text-sm">Current counsellor<select className={fieldStyle} value={assignee} onChange={e => { setAssignee(e.target.value); setPage(0); }}><option value="">Everyone</option><option value="unassigned">Unassigned</option>{users.map(u => <option key={u.id} value={u.id}>{u.full_name || u.email}</option>)}</select></label>}<Button variant={due ? 'default' : 'outline'} onClick={() => { setDue(!due); setPage(0); }}>Due today / overdue</Button>{(search || status || assignee || due) && <Button variant="ghost" onClick={() => { setSearch(''); setStatus(''); setAssignee(''); setDue(false); setPage(0); }}>Clear filters</Button>}</div>
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm" aria-live="polite">{total} leads · Newest first{loading && ' · Loading…'}</p><Button size="sm" variant="outline" disabled={visibleColumns >= 10} onClick={() => setColumns(visibleColumns + 1)}>{visibleColumns >= 10 ? 'All 10 remark columns shown' : '+ Add remark column'}</Button></div>
    <p className="text-xs text-muted-foreground">
      {!admin && <>Spoke to the student? Update their status or use <strong>Log contact</strong> if it stays the same. New leads become Contacted. </>}
      Status and follow-up save immediately. Use “Save remark” after typing. Each remark records who saved it and when.
    </p>
    <div className="hidden lg:block overflow-x-auto rounded-xl border bg-card"><table className="w-full text-sm"><thead className="bg-muted/60"><tr>{['Student', 'Current counsellor', 'Status & follow-up', ...remarkKeys.slice(0, visibleColumns).map((_, i) => `Remark ${i + 1}`)].map(h => <th key={h} className="p-3 text-left whitespace-nowrap">{h}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.id} className="border-t align-top even:bg-muted/20"><td className="p-3">{contact(row)}</td><td className="p-3 min-w-44">{owner(row)}</td><td className="p-3">{workflow(row)}</td>{remarks(row).map((remark, i) => <td key={i} className="p-3">{remark}</td>)}</tr>)}</tbody></table></div>
    <div className="grid gap-3 lg:hidden">{rows.map(row => <article key={row.id} className="rounded-xl border bg-card p-4 space-y-3">{contact(row)}<div><span className="text-xs text-muted-foreground">Current counsellor</span>{owner(row)}</div>{workflow(row)}<details><summary className="cursor-pointer font-semibold">Remarks ({remarkKeys.filter(k => row.work[k]).length}/10)</summary><div className="mt-3 space-y-4">{remarks(row)}</div></details></article>)}</div>
    {!rows.length && <p className="rounded-xl border p-8 text-center">{loading ? 'Loading students…' : admin ? 'No students match these filters.' : 'No assigned students match. Ask your admin to assign leads from All Leads.'}</p>}
    <footer className="flex items-center justify-between gap-2"><Button variant="outline" disabled={!page || loading} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-sm">Page {page + 1} of {Math.max(1, Math.ceil(total / 25))}</span><Button variant="outline" disabled={(page + 1) * 25 >= total || loading} onClick={() => setPage(page + 1)}>Next</Button></footer>
    </div>
  </section>;
}

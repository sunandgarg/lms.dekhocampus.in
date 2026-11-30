import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';

type Row = { id: string; lead: Record<string, string>; work: Record<string, string> };
type User = { id: string; email: string; full_name: string | null };
const statuses = ['New', 'Contacted', 'Follow up', 'Interested', 'Not interested', 'Enrolled'];
const statusTone: Record<string, string> = {
  New: 'bg-primary/10 text-primary', Contacted: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
  'Follow up': 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  Interested: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  'Not interested': 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  Enrolled: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
};

export function CounsellorSheetsPage() {
  const { user } = useAuth();
  const admin = user?.role === 'admin' || user?.role === 'super_admin';
  const { toast } = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    try {
      const response = await fetch(`/api/counsellor-sheet?page=${page}&size=25&search=${encodeURIComponent(search)}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not load sheet');
      const data = await response.json();
      if (currentRequest === requestId.current) { setRows(data.rows); setUsers(data.users); setTotal(data.total); }
    } catch (error) { if (currentRequest === requestId.current) toast({ title: 'Could not load sheet', description: String(error), variant: 'destructive' }); }
    finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [page, search, toast]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), search ? 250 : 0);
    return () => { window.clearTimeout(timer); requestId.current += 1; };
  }, [load, search]);

  async function save(id: string, changes: Record<string, string | null>) {
    setSaving(id);
    try {
      const response = await fetch('/api/counsellor-sheet', { method: 'PATCH', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_id: id, changes }) });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not save');
      setRows((current) => current.map((row) => row.id === id ? { ...row, work: { ...row.work, ...changes } } : row));
    } catch (error) { toast({ title: 'Could not save change', description: String(error), variant: 'destructive' }); void load(); }
    finally { setSaving(null); }
  }

  function download() {
    const columns = ['Name', 'Email', 'Mobile', 'City', 'Course', 'Source', 'Campaign', 'Counsellor', 'Status', 'Next follow-up', 'Notes'];
    const lines = [columns, ...rows.map(({ lead, work }) => [lead.name, lead.email, lead.mobile, lead.city, lead.course, lead.source, lead.campaign,
      users.find((item) => item.id === work.assigned_to)?.full_name || '', work.status || 'New', work.next_follow_up, work.notes])];
    const csv = lines.map((line) => line.map((value) => {
      const text = String(value || '');
      return `"${(/^[\s]*[=+\-@]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
    }).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `counsellor-sheet-page-${page + 1}.csv`; link.click(); URL.revokeObjectURL(url);
  }

  return <section className="mx-auto max-w-[1760px] px-4 py-5 md:px-8 md:py-8">
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div><p className="lms-wordmark mb-1">Your team workspace</p><h1 className="font-display text-3xl font-bold tracking-tight md:text-4xl">Counsellor Sheets<span className="text-primary">.</span></h1><p className="mt-1 text-sm text-muted-foreground">Assign leads, record progress, and plan follow-ups.</p></div>
      <div className="flex w-full gap-2 sm:w-auto"><Button className="flex-1 sm:flex-none" variant="outline" onClick={() => void load()} disabled={loading}>Refresh</Button><Button className="flex-1 sm:flex-none" variant="outline" onClick={download} disabled={!rows.length}>Download page</Button></div>
    </div>
    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><Input aria-label="Search leads" placeholder="Search name, email or mobile" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} className="w-full sm:max-w-md" /><span className="text-sm font-medium text-muted-foreground" aria-live="polite">{total} leads{loading ? ' · Loading…' : ''}</span></div>
    <p className="mb-3 text-xs text-muted-foreground lg:hidden">Changes save automatically when you choose a value or leave a note.</p>
    <div className="grid gap-3 lg:hidden">
      {rows.map(({ id, lead, work }, index) => <article key={id} className="min-w-0 rounded-[1.35rem] border bg-card p-4 shadow-sm">
        <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lead {page * 25 + index + 1}</p><h2 className="mt-1 break-words font-display text-xl font-bold">{lead.name || 'Unnamed lead'}</h2></div><span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${statusTone[work.status || 'New'] || statusTone.New}`}>{work.status || 'New'}</span></div>
        <div className="mt-3 grid gap-x-3 gap-y-2 border-y py-3 text-sm sm:grid-cols-2">
          <div className="min-w-0"><span className="block text-xs text-muted-foreground">Mobile</span><span className="break-all font-medium">{lead.mobile || '—'}</span></div>
          <div className="min-w-0"><span className="block text-xs text-muted-foreground">Email</span><span className="break-all font-medium">{lead.email || '—'}</span></div>
          <div className="min-w-0"><span className="block text-xs text-muted-foreground">City · Course</span><span className="break-words">{[lead.city, lead.course].filter(Boolean).join(' · ') || '—'}</span></div>
          <div className="min-w-0"><span className="block text-xs text-muted-foreground">Source · Campaign</span><span className="break-words">{[lead.source, lead.campaign].filter(Boolean).join(' · ') || '—'}</span></div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {admin && <label className="text-xs font-semibold text-muted-foreground">Counsellor<select aria-label={`Assign ${lead.name}`} className="mt-1.5 min-h-11 w-full rounded-xl border bg-background px-3 text-sm text-foreground" value={work.assigned_to || ''} disabled={saving === id} onChange={(event) => void save(id, { assigned_to: event.target.value || null })}><option value="">Unassigned</option>{users.map((person) => <option key={person.id} value={person.id}>{person.full_name || person.email}</option>)}</select></label>}
          <label className="text-xs font-semibold text-muted-foreground">Status<select aria-label={`Status for ${lead.name}`} className="mt-1.5 min-h-11 w-full rounded-xl border bg-background px-3 text-sm text-foreground" value={work.status || 'New'} disabled={saving === id} onChange={(event) => void save(id, { status: event.target.value })}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
          <label className="text-xs font-semibold text-muted-foreground">Next follow-up<input aria-label={`Follow-up date for ${lead.name}`} type="date" className="mt-1.5 min-h-11 w-full rounded-xl border bg-background px-3 text-sm text-foreground" value={work.next_follow_up || ''} disabled={saving === id} onChange={(event) => void save(id, { next_follow_up: event.target.value || null })} /></label>
          <label className="text-xs font-semibold text-muted-foreground sm:col-span-2">Notes<textarea aria-label={`Notes for ${lead.name}`} className="mt-1.5 min-h-20 w-full resize-y rounded-xl border bg-background p-3 text-sm text-foreground" defaultValue={work.notes || ''} key={`${id}-${work.notes || ''}`} maxLength={2000} disabled={saving === id} placeholder="Add a call note or next step" onBlur={(event) => { if (event.target.value !== (work.notes || '')) void save(id, { notes: event.target.value }); }} /></label>
        </div>
        {saving === id && <p className="mt-2 text-xs font-medium text-primary" role="status">Saving change…</p>}
      </article>)}
    </div>
    <div className="hidden overflow-auto rounded-2xl border border-border/80 bg-card shadow-sm lg:block">
      <table className="min-w-[1500px] w-full border-collapse text-sm">
        <thead className="sticky top-0 bg-muted/80"><tr>{['#', 'Name', 'Email', 'Mobile', 'City', 'Course', 'Source', 'Campaign', 'Counsellor', 'Status', 'Next follow-up', 'Notes'].map((label) => <th key={label} className="border-b border-r px-3 py-3 text-left text-xs font-bold uppercase tracking-wide text-muted-foreground">{label}</th>)}</tr></thead>
        <tbody>{rows.map(({ id, lead, work }, index) => <tr key={id} className="even:bg-muted/30 hover:bg-muted/60">
          <td className="border-b border-r px-3 py-2 text-muted-foreground">{page * 25 + index + 1}</td>
          {[lead.name, lead.email, lead.mobile, lead.city, lead.course, lead.source, lead.campaign].map((value, cell) => <td key={cell} className="max-w-56 truncate border-b border-r px-3 py-2" title={value || ''}>{value || '—'}</td>)}
          <td className="border-b border-r p-1">{admin ? <select aria-label={`Assign ${lead.name}`} className="w-full min-w-36 bg-transparent p-2" value={work.assigned_to || ''} disabled={saving === id} onChange={(event) => void save(id, { assigned_to: event.target.value || null })}><option value="">Unassigned</option>{users.map((person) => <option key={person.id} value={person.id}>{person.full_name || person.email}</option>)}</select> : 'Assigned to me'}</td>
          <td className="border-b border-r p-1"><select aria-label={`Status for ${lead.name}`} className="w-full min-w-28 bg-transparent p-2" value={work.status || 'New'} disabled={saving === id} onChange={(event) => void save(id, { status: event.target.value })}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></td>
          <td className="border-b border-r p-1"><input aria-label={`Follow-up date for ${lead.name}`} type="date" className="bg-transparent p-2" value={work.next_follow_up || ''} disabled={saving === id} onChange={(event) => void save(id, { next_follow_up: event.target.value || null })} /></td>
          <td className="border-b p-1"><input aria-label={`Notes for ${lead.name}`} className="w-full min-w-56 bg-transparent p-2" defaultValue={work.notes || ''} key={`${id}-${work.notes || ''}`} maxLength={2000} disabled={saving === id} onBlur={(event) => { if (event.target.value !== (work.notes || '')) void save(id, { notes: event.target.value }); }} /></td>
        </tr>)}</tbody>
      </table>
    </div>
    {!rows.length && <p className="rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground">{loading ? 'Loading leads…' : admin ? 'No matching leads.' : 'No leads assigned to you yet.'}</p>}
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2"><span className="w-full text-sm text-muted-foreground sm:w-auto">Page {page + 1} of {Math.max(1, Math.ceil(total / 25))}</span><Button className="flex-1 sm:flex-none" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button className="flex-1 sm:flex-none" variant="outline" disabled={(page + 1) * 25 >= total} onClick={() => setPage(page + 1)}>Next</Button></div>
  </section>;
}

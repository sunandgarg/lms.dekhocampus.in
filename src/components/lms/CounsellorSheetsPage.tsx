import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';

type Row = { id: string; lead: Record<string, string>; work: Record<string, string> };
type User = { id: string; email: string; full_name: string | null };
const statuses = ['New', 'Contacted', 'Follow up', 'Interested', 'Not interested', 'Enrolled'];
const GOOGLE_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1i6saj-pxT3F6AR5n8SA2PkVdlJqXpX8ey9YYUI-VkXA/edit?gid=0#gid=0';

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
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/counsellor-sheet?page=${page}&size=25&search=${encodeURIComponent(search)}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not load sheet');
      const data = await response.json();
      setRows(data.rows); setUsers(data.users); setTotal(data.total);
    } catch (error) { toast({ title: 'Could not load sheet', description: String(error), variant: 'destructive' }); }
    finally { setLoading(false); }
  }, [page, search, toast]);
  useEffect(() => { void load(); }, [load]);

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

  return <section className="mx-auto max-w-[1800px] px-4 py-6">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Counsellor Sheets</h1><p className="text-sm text-muted-foreground">Assign incoming leads, update follow-ups, and track work in one grid.</p></div>
      <div className="flex gap-2"><Button asChild><a href={GOOGLE_SHEET_URL} target="_blank" rel="noopener noreferrer">Open Google Sheet ↗</a></Button><Button variant="outline" onClick={() => void load()}>Refresh</Button><Button variant="outline" onClick={download} disabled={!rows.length}>Download visible rows</Button></div>
    </div>
    <div className="mb-3 flex items-center gap-3"><Input aria-label="Search leads" placeholder="Search name, email or mobile" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} className="max-w-sm" /><span className="text-sm text-muted-foreground">{total} leads{loading ? ' · Loading…' : ''}</span></div>
    <div className="overflow-auto rounded-lg border bg-background">
      <table className="min-w-[1500px] w-full border-collapse text-sm">
        <thead className="sticky top-0 bg-muted"><tr>{['#', 'Name', 'Email', 'Mobile', 'City', 'Course', 'Source', 'Campaign', 'Counsellor', 'Status', 'Next follow-up', 'Notes'].map((label) => <th key={label} className="border-b border-r px-3 py-2 text-left font-medium">{label}</th>)}</tr></thead>
        <tbody>{rows.map(({ id, lead, work }, index) => <tr key={id} className="even:bg-muted/30 hover:bg-muted/60">
          <td className="border-b border-r px-3 py-2 text-muted-foreground">{page * 25 + index + 1}</td>
          {[lead.name, lead.email, lead.mobile, lead.city, lead.course, lead.source, lead.campaign].map((value, cell) => <td key={cell} className="max-w-56 truncate border-b border-r px-3 py-2" title={value || ''}>{value || '—'}</td>)}
          <td className="border-b border-r p-1">{admin ? <select aria-label={`Assign ${lead.name}`} className="w-full min-w-36 bg-transparent p-2" value={work.assigned_to || ''} disabled={saving === id} onChange={(event) => void save(id, { assigned_to: event.target.value || null })}><option value="">Unassigned</option>{users.map((person) => <option key={person.id} value={person.id}>{person.full_name || person.email}</option>)}</select> : 'Assigned to me'}</td>
          <td className="border-b border-r p-1"><select aria-label={`Status for ${lead.name}`} className="w-full min-w-28 bg-transparent p-2" value={work.status || 'New'} disabled={saving === id} onChange={(event) => void save(id, { status: event.target.value })}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></td>
          <td className="border-b border-r p-1"><input aria-label={`Follow-up date for ${lead.name}`} type="date" className="bg-transparent p-2" value={work.next_follow_up || ''} disabled={saving === id} onChange={(event) => void save(id, { next_follow_up: event.target.value || null })} /></td>
          <td className="border-b p-1"><input aria-label={`Notes for ${lead.name}`} className="w-full min-w-56 bg-transparent p-2" defaultValue={work.notes || ''} key={`${id}-${work.notes || ''}`} maxLength={2000} disabled={saving === id} onBlur={(event) => { if (event.target.value !== (work.notes || '')) void save(id, { notes: event.target.value }); }} /></td>
        </tr>)}</tbody>
      </table>
      {!rows.length && <p className="p-6 text-center text-muted-foreground">{loading ? 'Loading leads…' : admin ? 'No matching leads.' : 'No leads assigned to you yet.'}</p>}
    </div>
    <div className="mt-4 flex items-center justify-end gap-3"><span className="text-sm text-muted-foreground">Page {page + 1} of {Math.max(1, Math.ceil(total / 25))}</span><Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="outline" disabled={(page + 1) * 25 >= total} onClick={() => setPage(page + 1)}>Next</Button></div>
  </section>;
}

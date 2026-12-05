import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Inbox } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/integrations/api/client';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

interface Enquiry {
  id: string;
  name: string;
  source: string | null;
  campaign: string | null;
  course: string | null;
  city: string | null;
  created_at: string;
  imported: number;
}

const receivedDate = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});

export function CRMIntake() {
  const [draftSearch, setDraftSearch] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const enquiries = useQuery({
    queryKey: ['crm-intake', search, page],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.functions.invoke('crm-intake', { body: { action: 'list', search, page }, signal });
      if (error) throw error;
      return data as { rows: Enquiry[]; hasMore: boolean };
    },
  });
  const available = enquiries.data?.rows.filter((row) => !row.imported) ?? [];
  const allSelected = available.length > 0 && available.every(({ id }) => selected.includes(id));

  async function importEnquiries() {
    setSaving(true);
    try {
      const { data, error } = await api.functions.invoke('crm-intake', { body: { action: 'import', ids: selected } });
      if (error) throw error;
      setSelected([]);
      await enquiries.refetch();
      toast.success(`${data.created} created · ${data.linked} linked`, {
        description: data.alreadyImported || data.unavailable
          ? `${data.alreadyImported} already in CRM · ${data.unavailable} unavailable`
          : undefined,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not add enquiries');
    } finally { setSaving(false); }
  }

  return (
    <section className="mx-auto max-w-6xl space-y-5 px-3 pb-8 sm:px-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><Inbox size={22} aria-hidden="true" /> Enquiry inbox</h1>
          <p className="mt-1 text-sm text-muted-foreground">Bring incoming enquiries into your admissions pipeline. Matching contacts keep their existing details and activity.</p>
        </div>
        <Button asChild variant="outline"><Link to="/crm/lead-management/contacts">Open contacts</Link></Button>
      </header>
      <form className="flex flex-wrap gap-2" onSubmit={(event) => {
        event.preventDefault(); setSearch(draftSearch.trim()); setPage(0); setSelected([]);
      }}>
        <Input className="w-full sm:max-w-sm" aria-label="Search enquiries"
          placeholder="Name, email, mobile, source or course" maxLength={100}
          value={draftSearch} onChange={(event) => setDraftSearch(event.target.value)} />
        <Button type="submit" variant="outline" disabled={saving}>Search</Button>
        <Button type="button" disabled={!selected.length || saving} onClick={importEnquiries}>
          {saving ? 'Adding…' : selected.length ? `Add to CRM (${selected.length})` : 'Add to CRM'}
        </Button>
      </form>
      {enquiries.isPending ? <p role="status">Loading enquiries…</p> :
        enquiries.isError ? <div role="alert" className="flex items-center gap-3 rounded-lg border p-4">
          <span>{enquiries.error.message}</span><Button variant="outline" onClick={() => enquiries.refetch()}>Retry</Button>
        </div> : !enquiries.data?.rows.length ? <p className="rounded-lg border p-4 text-muted-foreground">No enquiries match your search.</p> :
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th scope="col" className="p-3"><Checkbox aria-label="Select enquiries on this page" disabled={saving || !available.length}
                    checked={allSelected ? true : selected.length ? 'indeterminate' : false} onCheckedChange={(checked) => setSelected(checked ? available.map(({ id }) => id) : [])} /></th>
                  <th scope="col" className="p-3 font-medium">Enquiry</th>
                  <th scope="col" className="p-3 font-medium">Source and campaign</th>
                  <th scope="col" className="p-3 font-medium">Received (IST)</th>
                </tr>
              </thead>
              <tbody>
                {enquiries.data.rows.map((row) => <tr key={row.id} className="border-t">
                  <td className="p-3"><Checkbox aria-label={`Select ${row.name || 'enquiry'}`} disabled={saving || Boolean(row.imported)}
                    checked={selected.includes(row.id)} onCheckedChange={(checked) => setSelected((ids) => checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))} /></td>
                  <td className="p-3"><p className="font-medium">{row.name || 'Unnamed enquiry'}</p>
                    <p className="text-muted-foreground">{[row.course, row.city].filter(Boolean).join(' · ') || '—'}</p>
                    {Boolean(row.imported) && <p className="text-xs font-medium text-primary">Added to CRM</p>}</td>
                  <td className="p-3">{row.source || '—'}{row.campaign && <p className="break-words text-muted-foreground">{row.campaign}</p>}</td>
                  <td className="p-3">{receivedDate.format(new Date(row.created_at))}</td>
                </tr>)}
              </tbody>
            </table>
          </div>}
      <nav aria-label="Enquiry pages" className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" disabled={!page || saving} onClick={() => { setPage(page - 1); setSelected([]); }}>
          <ArrowLeft size={16} aria-hidden="true" /> Previous
        </Button>
        <span className="text-sm tabular-nums">Page {page + 1}</span>
        <Button variant="outline" size="sm" disabled={!enquiries.data?.hasMore || saving} onClick={() => { setPage(page + 1); setSelected([]); }}>
          Next <ArrowRight size={16} aria-hidden="true" />
        </Button>
      </nav>
    </section>
  );
}

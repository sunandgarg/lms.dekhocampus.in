import { memo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ClipboardList, Download, Plus } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { crmDate } from './admissions-display';

const STAGES = {
  submitted: 'Submitted', in_review: 'In review', needs_documents: 'Documents pending',
  offered: 'Offer made', enrolled: 'Enrolled', closed: 'Closed',
};
const PAGE_SIZE = 50;
const PRIVATE_FIELD = /password|secret|token|api[_-]?key|authorization/i;
type Stage = keyof typeof STAGES;
type DocumentCheck = { name: string; status: 'missing' | 'received' | 'verified' };
type Review = { status: Stage; note: string; documents: DocumentCheck[]; reviewed_at?: string };
type Attachment = { id: string; name: string; added_at: string };
type FormField = { name: string; label: string; type: string; required?: boolean; options?: string[] };
type CaptureForm = { id: string; name: string; description?: string; is_active: boolean; submissions_count?: number; form_config?: { fields?: FormField[] } };
type Application = {
  id: string; form_id: string; created_at: string; utm_source?: string;
  submission_data?: Record<string, unknown>; admissions_review?: Review; attachments?: Attachment[];
  lead_capture_forms?: { name: string } | null;
};

const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring';
const initialReview: Review = { status: 'submitted', note: '', documents: [] };

function applicantName(application: Application) {
  const data = application.submission_data || {};
  return String(data.full_name || data.name || data.email || 'Applicant');
}

export function ApplicationManagementModule() {
  const [tab, setTab] = useState('applications');
  const [search, setSearch] = useState('');
  const [formFilter, setFormFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(0);
  const [record, setRecord] = useState<CaptureForm | null>(null);
  const [recordId, setRecordId] = useState('');
  const [selected, setSelected] = useState<Application | null>(null);
  const [review, setReview] = useState<Review>(initialReview);
  const [saving, setSaving] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [attachment, setAttachment] = useState<{ file: File; id: string } | null>(null);
  const [message, setMessage] = useState('');
  const [actionError, setActionError] = useState('');

  const forms = useQuery<CaptureForm[]>({
    queryKey: ['lead-capture-forms'],
    queryFn: async () => {
      const { data, error } = await api.from('lead_capture_forms').select('*').order('name').limit(1000);
      if (error) throw error;
      return data || [];
    },
  });

  const applications = useQuery<{ items: Application[]; count: number }>({
    queryKey: ['crm-applications', page, formFilter, statusFilter, search],
    queryFn: async () => {
      const { data, error } = await api.functions.invoke('crm-admissions', {
        body: { action: 'list', page, form_id: formFilter, status: statusFilter, search },
      });
      if (error) throw error;
      return data;
    },
  });

  const activeForms = (forms.data || []).filter((form) => form.is_active);

  function openReview(application: Application) {
    setActionError('');
    setAttachment(null);
    setSelected(application);
    setReview(application.admissions_review || initialReview);
  }

  function openRecord(form: CaptureForm) {
    setActionError('');
    setRecordId(crypto.randomUUID());
    setRecord(form);
  }

  async function submit(event: FormEvent<HTMLFormElement>, operation: 'record' | 'review') {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setActionError('');
    try {
      const fields = new FormData(event.currentTarget);
      const body = operation === 'record'
        ? { action: 'record', id: recordId, form_id: record?.id, values: Object.fromEntries(fields) }
        : { action: 'review', id: selected?.id, previous_reviewed_at: selected?.admissions_review?.reviewed_at, ...review };
      const { error } = await api.functions.invoke('crm-admissions', { body });
      if (error) throw error;
      setMessage(operation === 'record' ? 'Application recorded.' : 'Review saved.');
      setRecord(null);
      setSelected(null);
      await Promise.all([applications.refetch(), forms.refetch()]);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function handleAttachment(attachmentId?: string) {
    if (!selected || fileBusy || (!attachmentId && !attachment)) return;
    setFileBusy(true);
    setActionError('');
    try {
      if (attachmentId) {
        const { data, error } = await api.functions.invoke('crm-admissions', {
          body: { action: 'download', id: selected.id, document_id: attachmentId },
        });
        if (error) throw error;
        const bytes = Uint8Array.from(atob(data.base64), (character) => character.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = data.name;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else if (attachment) {
        const file = attachment.file;
        if (file.size > 1048576) throw new Error('Choose a file up to 1 MB.');
        const bytes = new Uint8Array(await file.arrayBuffer());
        let value = '';
        for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
        const { data, error } = await api.functions.invoke('crm-admissions', {
          body: { action: 'attach', id: selected.id, document_id: attachment.id, name: file.name, base64: btoa(value) },
        });
        if (error) throw error;
        setSelected((current) => current ? { ...current, attachments: data.attachments } : current);
        setAttachment(null);
        await applications.refetch();
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not process the document.');
    } finally {
      setFileBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <Button variant="ghost" size="sm" className="-ml-2" asChild><Link to="/crm"><ArrowLeft className="mr-2 size-4" /> CRM</Link></Button>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><ClipboardList className="size-5 text-primary" /> Application Management</h1>
          <p className="mt-1 text-sm text-muted-foreground">Track applicants, document checks and enrollment decisions.</p>
        </div>
        <Button disabled={activeForms.length === 0} onClick={() => openRecord(activeForms[0])}><Plus className="mr-2 size-4" /> Record application</Button>
      </header>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList><TabsTrigger value="applications">Applications</TabsTrigger><TabsTrigger value="forms">Capture forms</TabsTrigger></TabsList>
        <TabsContent value="applications" className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <Input aria-label="Search applications" maxLength={150} placeholder="Search applicant, email or mobile" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
            <select aria-label="Filter by form" className={selectClass} value={formFilter} onChange={(event) => { setFormFilter(event.target.value); setPage(0); }}>
              <option value="">All forms</option>
              {forms.data?.map((form) => <option key={form.id} value={form.id}>{form.name}</option>)}
            </select>
            <select aria-label="Filter by status" className={selectClass} value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(0); }}>
              <option value="">All statuses</option>
              {Object.entries(STAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {applications.isError ? <p role="alert" className="text-sm text-destructive">Could not load applications. <Button variant="link" onClick={() => applications.refetch()}>Retry</Button></p>
            : applications.isLoading ? <p role="status" className="text-sm text-muted-foreground">Loading applications…</p>
            : !applications.data?.items.length ? <Card className="p-8 text-center text-sm text-muted-foreground">No matching applications. {activeForms.length === 0 && 'Activate a capture form to record an application.'}</Card>
            : <Card>
              <Table>
                <TableHeader><TableRow><TableHead>Applicant</TableHead><TableHead>Form</TableHead><TableHead>Status</TableHead><TableHead>Received</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader>
                <TableBody>{applications.data.items.map((application) => <TableRow key={application.id}>
                  <TableCell><p className="font-medium">{applicantName(application)}</p><p className="text-xs text-muted-foreground">{application.utm_source || 'Direct'}</p></TableCell>
                  <TableCell>{application.lead_capture_forms?.name || forms.data?.find((form) => form.id === application.form_id)?.name || 'Previous form'}</TableCell>
                  <TableCell><Badge variant="outline">{STAGES[application.admissions_review?.status || 'submitted']}</Badge></TableCell>
                  <TableCell className="whitespace-nowrap">{crmDate(application.created_at)}</TableCell>
                  <TableCell className="text-right"><Button variant="outline" size="sm" onClick={() => openReview(application)}>Review</Button></TableCell>
                </TableRow>)}</TableBody>
              </Table>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t p-3 text-sm text-muted-foreground">
                <span>{(page * PAGE_SIZE + 1).toLocaleString()}–{(page * PAGE_SIZE + applications.data.items.length).toLocaleString()} of {applications.data.count.toLocaleString()}</span>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
                  <Button variant="outline" size="sm" disabled={(page + 1) * PAGE_SIZE >= applications.data.count} onClick={() => setPage(page + 1)}>Next</Button>
                </div>
              </div>
            </Card>}
        </TabsContent>
        <TabsContent value="forms" className="space-y-3">
          <Button asChild variant="outline"><Link to="/crm/lead-management/forms">Manage capture forms</Link></Button>
          {forms.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading forms…</p>}
          {forms.isError && <p role="alert" className="text-sm text-destructive">Could not load forms. <Button variant="link" onClick={() => forms.refetch()}>Retry</Button></p>}
          {forms.data?.length === 0 && <Card className="p-6 text-sm text-muted-foreground">No capture forms yet.</Card>}
          {forms.data?.map((form) => <Card key={form.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div><h2 className="font-semibold">{form.name}</h2><p className="text-sm text-muted-foreground">{form.submissions_count || 0} submissions · {form.is_active ? 'Active' : 'Inactive'}</p></div>
            {form.is_active && <Button size="sm" variant="outline" onClick={() => openRecord(form)}>Record application</Button>}
          </Card>)}
        </TabsContent>
      </Tabs>
      <Dialog open={Boolean(record)} onOpenChange={(open) => { if (!open && !saving) setRecord(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>Record an application</DialogTitle><DialogDescription>Enter the applicant’s answers using an active form.</DialogDescription></DialogHeader>
          {record && <form onSubmit={(event) => submit(event, 'record')} className="space-y-4">
            <label className="grid gap-1.5 text-sm font-medium">Application form
              <select className={selectClass} value={record.id} onChange={(event) => setRecord(activeForms.find((form) => form.id === event.target.value) || null)}>
                {activeForms.map((form) => <option value={form.id} key={form.id}>{form.name}</option>)}
              </select>
            </label>
            <div key={record.id} className="grid gap-3">
              {record.form_config?.fields?.filter((field) => !['hidden', 'password'].includes(field.type) && !PRIVATE_FIELD.test(field.name)).map((field, index) => {
                const id = `application-field-${index}`;
                const name = field.name;
                if (field.type === 'checkbox') return <label key={id} className="flex items-center gap-2 text-sm"><input type="checkbox" name={name} value="yes" required={field.required} /> {field.label}</label>;
                return <div className="grid gap-1.5" key={id}>
                  <Label htmlFor={id}>{field.label}{field.required ? ' *' : ''}</Label>
                  {field.type === 'textarea' ? <Textarea id={id} name={name} maxLength={3000} required={field.required} />
                    : field.type === 'select' && field.options?.length ? <select id={id} name={name} required={field.required} className={selectClass}><option value="">Choose one</option>{field.options.map((option) => <option key={option}>{option}</option>)}</select>
                      : <Input id={id} name={name} required={field.required} type={field.type === 'phone' ? 'tel' : ['date', 'email', 'number'].includes(field.type) ? field.type : 'text'} maxLength={500}
                        placeholder={field.type === 'file' ? 'Internal document reference' : undefined} />}
                </div>;
              })}
            </div>
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <Button disabled={saving || !record.form_config?.fields?.length}>{saving ? 'Recording…' : 'Record application'}</Button>
          </form>}
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !saving && !fileBusy) setSelected(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{selected ? applicantName(selected) : 'Application review'}</DialogTitle><DialogDescription>Review application answers and update the admissions status.</DialogDescription></DialogHeader>
          {selected && <form className="space-y-4" onSubmit={(event) => submit(event, 'review')}>
            <dl className="grid gap-3 rounded-md border p-3 text-sm sm:grid-cols-2">
              {Object.entries(selected.submission_data || {}).filter(([name]) => !PRIVATE_FIELD.test(name)).map(([name, value]) => <div className="min-w-0" key={name}><dt className="font-medium">{forms.data?.find((form) => form.id === selected.form_id)?.form_config?.fields?.find((field) => field.name === name)?.label || name.replace(/_/g, ' ')}</dt><dd className="break-words text-muted-foreground">{typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—')}</dd></div>)}
            </dl>
            <label className="grid gap-1.5 text-sm font-medium">Status
              <select className={selectClass} value={review.status} onChange={(event) => setReview({ ...review, status: event.target.value as Stage })}>
                {Object.entries(STAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">Review notes
              <Textarea value={review.note} onChange={(event) => setReview({ ...review, note: event.target.value })} maxLength={3000} />
            </label>
            <div className="space-y-2">
              <p className="text-sm font-medium">Document checklist</p>
              {review.documents.map((document, index) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_8rem_auto]">
                <Input aria-label={`Document ${index + 1} name`} placeholder="e.g. Class 12 marksheet" value={document.name} required maxLength={120}
                  onChange={(event) => setReview({ ...review, documents: review.documents.map((value, i) => i === index ? { ...value, name: event.target.value } : value) })} />
                <select aria-label={`Document ${index + 1} status`} className={selectClass} value={document.status}
                  onChange={(event) => setReview({ ...review, documents: review.documents.map((value, i) => i === index ? { ...value, status: event.target.value as DocumentCheck['status'] } : value) })}>
                  <option value="missing">Missing</option><option value="received">Received</option><option value="verified">Verified</option>
                </select>
                <Button type="button" variant="outline" size="sm" onClick={() => setReview({ ...review, documents: review.documents.filter((_, i) => i !== index) })}>Remove check</Button>
              </div>)}
              <Button type="button" size="sm" variant="outline" disabled={review.documents.length >= 20}
                onClick={() => setReview({ ...review, documents: [...review.documents, { name: '', status: 'missing' }] })}>Add document check</Button>
            </div>
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm font-medium">Applicant documents</p>
              <p className="text-xs text-muted-foreground">Private PDF, PNG or JPEG attachments up to 1 MB each.</p>
              {(selected.attachments || []).map((file) => <div className="flex flex-wrap items-center justify-between gap-2 text-sm" key={file.id}>
                <span className="break-all">{file.name}</span>
                <Button type="button" variant="outline" size="sm" disabled={fileBusy || saving} onClick={() => handleAttachment(file.id)}><Download className="mr-2 size-4" /> Download</Button>
              </div>)}
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-0 flex-1 text-sm">Choose a document
                  <Input key={`${selected.id}-${selected.attachments?.length || 0}`} type="file" accept=".pdf,.png,.jpeg,.jpg" disabled={fileBusy || (selected.attachments?.length || 0) >= 20}
                    onChange={(event) => { const file = event.target.files?.[0]; setAttachment(file ? { file, id: crypto.randomUUID() } : null); }} />
                </label>
                <Button type="button" variant="outline" disabled={!attachment || fileBusy || saving} onClick={() => handleAttachment()}>{fileBusy ? 'Processing…' : 'Attach'}</Button>
              </div>
            </div>
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <div className="flex flex-wrap justify-between gap-2">
              <Button asChild variant="outline"><Link to={`/crm/payment-billing?application=${encodeURIComponent(selected.id)}`}>Create fee invoice</Link></Button>
              <Button disabled={saving || fileBusy}>{saving ? 'Saving…' : 'Save review'}</Button>
            </div>
          </form>}
        </DialogContent>
      </Dialog>
    </main>
  );
}

export default memo(ApplicationManagementModule);

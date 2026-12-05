import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Copy, Plus, Trash2 } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Field { name: string; type: string; label: string; required: boolean; options?: string[] }
interface Form { id?: string; name: string; description: string; university_id: string; is_active: boolean;
  public_enabled: boolean; fields: Field[] }
const defaults: Field[] = [
  { name: 'name', label: 'Full name', type: 'text', required: true },
  { name: 'email', label: 'Email', type: 'email', required: true },
  { name: 'mobile', label: 'Mobile', type: 'phone', required: false },
];
const fieldTypes: Record<string, string> = { text: 'Short text', email: 'Email', phone: 'Phone',
  textarea: 'Long text', select: 'Dropdown', checkbox: 'Checkbox', date: 'Date', number: 'Number' };
const basic = new Set(['name', 'email', 'mobile']);

export function LeadCaptureView({ universities }: { universities: Array<{ id: string; name: string }> }) {
  const [form, setForm] = useState<Form | null>(null);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const query = useQuery({
    queryKey: ['crm-capture-form-list'],
    queryFn: async () => {
      const { data, error } = await api.from('lead_capture_forms').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });
  const mutation = useMutation({
    mutationFn: async (current: Form) => {
      const { error } = await api.functions.invoke('crm-lead-ops', { body: { action: 'save_capture_form', ...current } });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-capture-form-list'] });
      queryClient.invalidateQueries({ queryKey: ['crm-application-forms'] });
      setForm(null);
      toast({ title: 'Capture form saved' });
    },
    onError: error => toast({ title: 'Could not save form', description: error.message, variant: 'destructive' }),
  });
  const open = (current?: any) => setForm({
    id: current?.id, name: current?.name || '', description: current?.description || '',
    university_id: current?.university_id || '', is_active: current?.is_active ?? true,
    public_enabled: current?.form_config?.public_enabled === true,
    fields: current?.form_config?.fields || defaults,
  });
  const update = (change: Partial<Form>) => setForm(current => current && { ...current, ...change });
  const updateField = (index: number, change: Partial<Field>) =>
    setForm(current => current && { ...current, fields: current.fields.map((field, i) => i === index ? { ...field, ...change } : field) });
  const save = (event: FormEvent) => { event.preventDefault(); if (form) mutation.mutate(form); };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap justify-between gap-3">
        <div><h2 className="text-lg font-semibold">Capture forms</h2>
          <p className="text-sm text-muted-foreground">Create enquiry forms and share a public link when ready.</p></div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link to="/crm/application-management">Review submissions</Link></Button>
          <Button onClick={() => open()}><Plus className="mr-2 size-4" /> Create form</Button>
        </div>
      </div>
      {query.isLoading && <p role="status">Loading forms…</p>}
      {query.isError && <p role="alert" className="text-destructive">Could not load forms. <Button variant="outline" onClick={() => query.refetch()}>Try again</Button></p>}
      {query.data?.length === 0 && <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">No forms are configured yet.</p>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {query.data?.map(saved => {
          const published = saved.is_active && saved.form_config?.public_enabled;
          const path = `/form/${saved.id}`;
          return <Card key={saved.id}><CardContent className="space-y-3 p-4">
            <div className="flex items-start justify-between gap-2"><h3 className="break-words font-medium">{saved.name}</h3>
              <Badge variant={published ? 'default' : 'secondary'}>{published ? 'Published' : saved.is_active ? 'Internal' : 'Closed'}</Badge></div>
            <p className="text-sm text-muted-foreground">{saved.submissions_count || 0} submissions</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => open(saved)}>Edit</Button>
              {published && <><Button size="sm" variant="ghost" asChild><a href={path} target="_blank" rel="noreferrer">Open form <ArrowUpRight className="ml-1 size-4" /></a></Button>
                <Button size="sm" variant="ghost" onClick={async () => {
                  try { await navigator.clipboard.writeText(new URL(path, window.location.origin).href); toast({ title: 'Form link copied' }); }
                  catch { toast({ title: 'Could not copy the form link', variant: 'destructive' }); }
                }}><Copy className="mr-1 size-4" /> Copy link</Button></>}
            </div>
          </CardContent></Card>;
        })}
      </div>
      <Dialog open={!!form} onOpenChange={open => { if (!open) setForm(null); }}>
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{form?.id ? 'Edit capture form' : 'Create capture form'}</DialogTitle></DialogHeader>
          {form && <form className="space-y-4" onSubmit={save}>
            <div className="space-y-1"><Label htmlFor="capture-name">Form title</Label>
              <Input id="capture-name" required maxLength={150} value={form.name} onChange={event => update({ name: event.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="capture-description">Description</Label>
              <Textarea id="capture-description" maxLength={1000} value={form.description} onChange={event => update({ description: event.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="capture-university">University</Label>
              <select id="capture-university" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={form.university_id}
                onChange={event => update({ university_id: event.target.value })}><option value="">Any university</option>
                {universities.map(uni => <option key={uni.id} value={uni.id}>{uni.name}</option>)}</select></div>
            <fieldset className="space-y-2"><legend className="font-medium">Fields</legend>
              {form.fields.map((field, index) => {
                const locked = basic.has(field.name);
                return <div key={index} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_1fr_auto_auto]">
                  <Input required value={field.label} aria-label={`Field ${index + 1} label`} maxLength={150}
                    onChange={event => updateField(index, { label: event.target.value })} />
                  <select value={field.type} disabled={locked} aria-label={`Field ${index + 1} type`}
                    className="h-10 rounded-md border bg-background px-2 text-sm" onChange={event => updateField(index, { type: event.target.value })}>
                    {!fieldTypes[field.type] && <option value={field.type}>Unsupported: {field.type}</option>}
                    {Object.entries(fieldTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={field.required}
                    disabled={field.name === 'name'}
                    onChange={event => updateField(index, { required: event.target.checked })} /> Required</label>
                  <Button variant="ghost" size="icon" type="button" disabled={locked} aria-label={`Remove ${field.label}`}
                    onClick={() => update({ fields: form.fields.filter((_, i) => index !== i) })}><Trash2 className="size-4" /></Button>
                  {field.type === 'select' && <Input className="sm:col-span-4" required aria-label="Dropdown options"
                    placeholder="Options separated by commas" value={field.options?.join(',') || ''}
                    onChange={event => updateField(index, { options: event.target.value.split(',') })} />}
                </div>;
              })}
              <Button variant="outline" size="sm" type="button" disabled={form.fields.length >= 20}
                onClick={() => update({ fields: [...form.fields, { name: `field_${crypto.randomUUID().slice(0, 8)}`, type: 'text', label: '', required: false }] })}>Add field</Button>
            </fieldset>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.is_active}
              onChange={event => update({ is_active: event.target.checked })} /> Accept new submissions</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.public_enabled}
              onChange={event => update({ public_enabled: event.target.checked })} /> Publish a link anyone can use to submit an enquiry</label>
            <DialogFooter><Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Saving…' : 'Save form'}</Button></DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>
    </section>
  );
}

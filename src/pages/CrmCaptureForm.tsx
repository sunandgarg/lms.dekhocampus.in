import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

type Field = { name: string; label: string; type: string; required: boolean; options: string[] };
type Definition = { name: string; description: string; fields: Field[] };

export default function CrmCaptureForm() {
  const { id } = useParams();
  const [definition, setDefinition] = useState<Definition | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [sent, setSent] = useState(false);
  const submissionId = useRef(crypto.randomUUID());
  const endpoint = `/api/crm/public-forms/${encodeURIComponent(id || '')}`;

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal, credentials: 'omit' }).then(async response => {
      if (!response.ok) throw new Error('This enquiry form is unavailable.');
      setDefinition(await response.json());
    }).catch(error => { if (error.name !== 'AbortError') setError(error.message); });
    return () => controller.abort();
  }, [endpoint]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !definition) return;
    const fields = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      const response = await fetch(endpoint, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: submissionId.current, website: fields.get('_website'), consent: fields.get('_consent') === 'yes',
          values: Object.fromEntries(definition.fields.map(field => [field.name, fields.get(field.name) || ''])) }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not submit your enquiry. Please try again.');
      setSent(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not submit your enquiry.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="mx-auto min-h-screen max-w-xl px-4 py-8 sm:py-14">
      <Card>
        <CardHeader><CardTitle className="text-2xl">{definition?.name || 'Admissions enquiry'}</CardTitle>
          {definition?.description && <p className="text-sm text-muted-foreground">{definition.description}</p>}</CardHeader>
        <CardContent>
          {error && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}
          {!definition && !error && <p role="status">Loading form…</p>}
          {sent && <p role="status">Thank you. Your enquiry has been received.</p>}
          {definition && !sent && <form className="space-y-4" onSubmit={submit}>
            {definition.fields.map(field => {
              const props = { id: field.name, name: field.name, required: field.required };
              return <div key={field.name} className={field.type === 'checkbox' ? 'flex items-start gap-2' : 'space-y-1'}>
                {field.type !== 'checkbox' && <Label htmlFor={field.name}>{field.label}{field.required ? ' *' : ''}</Label>}
                {field.type === 'textarea' ? <Textarea {...props} maxLength={3000} />
                  : field.type === 'select' ? <select {...props} defaultValue="" className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                      <option value="">Choose an option</option>{field.options.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                  : field.type === 'checkbox' ? <><input {...props} type="checkbox" value="yes" className="mt-0.5" /><Label htmlFor={field.name}>{field.label}</Label></>
                  : <Input {...props} type={field.type === 'phone' ? 'tel' : field.type} maxLength={field.type === 'email' || field.name === 'name' ? 254 : 500}
                      autoComplete={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : field.name === 'name' ? 'name' : undefined} />}
              </div>;
            })}
            <input type="text" name="_website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
            <div className="flex items-start gap-2"><input id="contact-consent" name="_consent" required type="checkbox" value="yes" className="mt-0.5" />
              <Label htmlFor="contact-consent">DekhoCampus may contact me about this admissions enquiry.</Label></div>
            <Button disabled={saving} className="w-full" type="submit">{saving ? 'Submitting…' : 'Submit enquiry'}</Button>
          </form>}
        </CardContent>
      </Card>
    </main>
  );
}

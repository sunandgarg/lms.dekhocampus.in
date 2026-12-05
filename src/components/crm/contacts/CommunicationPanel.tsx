import { useState, type FormEvent } from 'react';
import { ExternalLink, Mail, MessageSquare, Phone } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';

interface Contact { id: string; name: string; email: string | null; mobile: string | null }

export function CommunicationPanel({ contact, onActivityLogged }: { contact: Contact; onActivityLogged: () => void }) {
  const [channel, setChannel] = useState('email');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();
  const digits = (contact.mobile || '').replace(/\D/g, '');
  const international = digits.length === 10 ? '91' + digits : digits;
  const email = contact.email?.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/) ? contact.email : '';
  const body = encodeURIComponent(message);
  const url = channel === 'email' && email ? `mailto:${encodeURIComponent(email).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${body}`
    : channel === 'sms' && international ? `sms:+${international}?body=${body}`
    : channel === 'whatsapp' && international ? `https://wa.me/${international}?text=${body}` : '';
  async function log(event: FormEvent) {
    event.preventDefault();
    if (saving || !message.trim()) return;
    setSaving(true);
    const { error } = await api.functions.invoke('crm-lead-ops', { body: { action: 'log_contact_activity',
      id: contact.id, channel, notes: message, outcome: subject.trim().slice(0, 100) } });
    setSaving(false);
    if (error) toast({ title: 'Could not record contact', description: error.message, variant: 'destructive' });
    else {
      setMessage('');
      setSubject('');
      toast({ title: 'Contact recorded in the timeline' });
      onActivityLogged();
    }
  }
  return (
    <form className="space-y-4 rounded-lg border p-4" onSubmit={log}>
      <div>
        <h3 className="font-semibold">Contact {contact.name}</h3>
        <p className="mt-1 text-sm text-muted-foreground">Open your messaging app, then record the contact here after sending.</p>
      </div>
      <div className="space-y-1"><Label htmlFor="contact-channel">Channel</Label>
        <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" id="contact-channel" value={channel}
          onChange={event => setChannel(event.target.value)}>
          <option value="email">Email</option><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option>
          <option value="note">Internal note</option>
        </select></div>
      {channel === 'email' && <div className="space-y-1"><Label htmlFor="contact-subject">Subject</Label>
        <Input id="contact-subject" maxLength={100} value={subject} onChange={event => setSubject(event.target.value)} /></div>}
      <div className="space-y-1"><Label htmlFor="contact-message">{channel === 'note' ? 'Note' : 'Message'}</Label>
        <Textarea id="contact-message" required maxLength={3000} value={message} onChange={event => setMessage(event.target.value)} /></div>
      <div className="flex flex-wrap gap-2">
        {url && <Button variant="outline" asChild><a href={url} target={channel === 'whatsapp' ? '_blank' : undefined} rel="noreferrer">
          {channel === 'email' ? <Mail className="mr-2 size-4" /> : <MessageSquare className="mr-2 size-4" />}
          Open {channel === 'email' ? 'email' : channel === 'sms' ? 'SMS' : 'WhatsApp'} <ExternalLink className="ml-2 size-3" />
        </a></Button>}
        {international && <Button variant="ghost" asChild><a href={`tel:+${international}`}><Phone className="mr-2 size-4" /> Call</a></Button>}
        <Button type="submit" disabled={saving || !message.trim()}>{saving ? 'Saving…' : channel === 'note' ? 'Save note' : 'Record contact'}</Button>
      </div>
    </form>
  );
}

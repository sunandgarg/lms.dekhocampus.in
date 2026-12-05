import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, ChevronRight, Plus, Send } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { EmailSettings } from '@/components/email/EmailSettings';
import { parseCSV } from '@/utils/csvParser';

export type CampaignKind = 'marketing' | 'omnichannel' | 'funnel';
type Channel = 'email' | 'sms' | 'whatsapp';
type Step = { channel: Channel; subject: string; message: string; template: string; language: string; link: string; delayHours: number; condition: string };
type Recipient = { name: string; email: string; mobile: string; email_opt_in: boolean; sms_opt_in: boolean; whatsapp_opt_in: boolean; university_share_opt_in: boolean };
type Campaign = { id: string; name: string; kind: CampaignKind; status: string; startAt: string | null; steps: Step[]; recipient_count: number; excluded: number; counts: Record<string, number>; events: Record<string, number> };
type Outcome = { id: string; recipient: string; step: number; status: string; error: string; provider_id: string };
type Overview = { campaigns: Campaign[]; providers: Record<Channel | 'email_tracking', boolean>; campaign?: Campaign; recipients?: Recipient[]; outcomes?: Outcome[]; handoff?: { leads: string[]; eligible: number; matched?: number } };
type Draft = { id?: string; name: string; date: string; steps: Step[]; recipients: Recipient[] };
type CampaignInput = Record<string, unknown>;

const names: Record<Channel, string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp' };
const channels = Object.keys(names) as Channel[];
const dateFormatter = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const headings = {
  marketing: ['Marketing Automation', 'Schedule admissions outreach and follow up with eligible prospects.'],
  omnichannel: ['Omnichannel Campaigns', 'Send email, SMS, and approved WhatsApp templates from one place.'],
  funnel: ['Funnel Campaigns', 'Start with an email, track engagement, and schedule an eligible follow-up.'],
};
const defaultStep = (channel: Channel = 'email'): Step => ({ channel, subject: '', message: '', template: '', language: 'en', link: '', delayHours: 24, condition: 'always' });
const newDraft = (): Draft => ({ name: '', date: '', steps: [defaultStep()], recipients: [] });
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Could not complete the request.';
const formatStatus = (status: string) => ({ accepted: 'Provider accepted', awaiting: 'Waiting for first step', processing: 'Sending', review: 'Needs review' })[status] || status.slice(0, 1).toUpperCase() + status.slice(1);
const selectStyle = 'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm';

async function campaignApi(input?: CampaignInput, id?: string): Promise<Overview> {
  const res = await fetch(`/api/crm/campaigns${id ? `?id=${encodeURIComponent(id)}` : ''}`, input ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function formatSchedule(date: string | null) {
  if (!date) return 'Send after launch';
  return `${dateFormatter.format(new Date(date))} IST`;
}

function inputDate(date: string | null) {
  return date ? new Date(+new Date(date) + 330 * 60_000).toISOString().slice(0, 16) : '';
}

function StepEditor({ step, index, initialChannel, update, remove }: { step: Step; index: number; initialChannel: Channel; update: (value: Step) => void; remove?: () => void }) {
  const key = `campaign-step-${index}`;
  return <section className="space-y-3 rounded-lg border p-4" aria-labelledby={`${key}-title`}>
    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold" id={`${key}-title`}>{index ? 'Follow-up' : 'First message'}</h3>{remove && <Button size="sm" type="button" variant="ghost" onClick={remove}>Remove follow-up</Button>}</div>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor={`${key}-channel`}>Channel</Label><select id={`${key}-channel`} className={selectStyle} value={step.channel} onChange={e => update({ ...step, channel: e.target.value as Channel })}>{channels.map(channel => <option key={channel} value={channel}>{names[channel]}</option>)}</select></div>
      {index > 0 && <div className="space-y-1"><Label htmlFor={`${key}-delay`}>Hours after first message</Label><Input required id={`${key}-delay`} type="number" min={1} max={720} value={step.delayHours || ''} onChange={e => update({ ...step, delayHours: Number(e.target.value) })} /></div>}
    </div>
    {index > 0 && initialChannel === 'email' && <div className="space-y-1"><Label htmlFor={`${key}-condition`}>Send follow-up if</Label><select id={`${key}-condition`} className={selectStyle} value={step.condition} onChange={e => update({ ...step, condition: e.target.value })}><option value="always">The first message was accepted</option><option value="open">The recipient opened the email</option><option value="click">The recipient clicked a link</option></select></div>}
    {step.channel === 'whatsapp' ? <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor={`${key}-template`}>Approved WhatsApp template name</Label><Input required id={`${key}-template`} placeholder="admission_follow_up" value={step.template} onChange={e => update({ ...step, template: e.target.value })} /></div>
      <div className="space-y-1"><Label htmlFor={`${key}-language`}>Template language code</Label><Input required id={`${key}-language`} placeholder="en" value={step.language} onChange={e => update({ ...step, language: e.target.value })} /></div>
      <p className="text-sm text-muted-foreground sm:col-span-2">Use a template approved in WhatsApp Manager that requires no variables.</p>
    </div> : <>
      {step.channel === 'email' && <div className="space-y-1"><Label htmlFor={`${key}-subject`}>Email subject</Label><Input required maxLength={200} id={`${key}-subject`} value={step.subject} onChange={e => update({ ...step, subject: e.target.value })} /></div>}
      <div className="space-y-1"><Label htmlFor={`${key}-message`}>Message</Label><Textarea required maxLength={step.channel === 'sms' ? 1200 : 30000} id={`${key}-message`} rows={4} value={step.message} onChange={e => update({ ...step, message: e.target.value })} /><p className="text-xs text-muted-foreground">Use <code>{'{{name}}'}</code> to address each recipient by name.</p></div>
      <div className="space-y-1"><Label htmlFor={`${key}-link`}>HTTPS link (optional)</Label><Input id={`${key}-link`} type="url" maxLength={2048} value={step.link} onChange={e => update({ ...step, link: e.target.value })} /></div>
    </>}
  </section>;
}

function ProviderSetup({ providers }: { providers: Overview['providers'] }) {
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState<Channel>('email');
  const [fields, setFields] = useState<Record<string, string>>({});
  const configFields = channel === 'sms' ? [['accountSid', 'Twilio account SID'], ['authToken', 'Twilio auth token'], ['sender', 'Sender number or Messaging Service SID']] : [['phone_number_id', 'Meta phone number ID'], ['access_token', 'Meta access token']];
  const configure = useMutation({ mutationFn: () => campaignApi({ action: 'configure', channel, ...fields }), onSuccess: () => {
    setFields({});
    queryClient.invalidateQueries({ queryKey: ['crm-campaigns'] });
  } });
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">{channels.map(value => <Button key={value} variant={value === channel ? 'default' : 'outline'} onClick={() => { setChannel(value); setFields({}); configure.reset(); }}>{names[value]} <span className="ml-1">· {providers[value] ? 'Configured' : 'Needs setup'}</span></Button>)}</div>
    {channel === 'email' ? <EmailSettings onBack={() => { setChannel('sms'); queryClient.invalidateQueries({ queryKey: ['crm-campaigns'] }); }} /> : <Card>
      <CardHeader><CardTitle className="text-lg">{names[channel]} delivery setup</CardTitle></CardHeader>
      <CardContent><form className="max-w-xl space-y-4" onSubmit={e => { e.preventDefault(); configure.mutate(); }}>
        {configFields.map(([key, label]) => <div className="space-y-1" key={key}><Label htmlFor={`crm-provider-${key}`}>{label}</Label><Input required id={`crm-provider-${key}`} type={key.toLowerCase().includes('token') ? 'password' : 'text'} autoComplete="off" value={fields[key] || ''} onChange={e => setFields(previous => ({ ...previous, [key]: e.target.value }))} /></div>)}
        {configure.isError && <p role="alert" className="text-sm text-destructive">{errorText(configure.error)}</p>}
        {configure.isSuccess && <p role="status" className="text-sm font-medium text-green-700 dark:text-green-400">Provider verified and saved.</p>}
        <Button disabled={configure.isPending} type="submit">{configure.isPending ? 'Verifying…' : 'Verify and save'}</Button>
      </form></CardContent>
    </Card>}
  </div>;
}

export function CampaignWorkspace({ kind, view = 'campaigns' }: { kind: CampaignKind; view?: 'campaigns' | 'providers' | 'report' | 'sequences' }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState<{ action: string; campaign: Campaign }>();
  const [notice, setNotice] = useState('');
  const [csvError, setCsvError] = useState('');
  const [history, setHistory] = useState(false);
  const [search, setSearch] = useState('');
  const [university, setUniversity] = useState('');
  const [confirmHandoff, setConfirmHandoff] = useState(false);
  const overview = useQuery({ queryKey: ['crm-campaigns', selected || 'list'], queryFn: () => campaignApi(undefined, selected),
    refetchInterval: (query) => query.state.data?.campaigns.some(item => item.status === 'running') ? 7000 : false });
  const mutation = useMutation({ mutationFn: (payload: CampaignInput) => campaignApi(payload),
    onSuccess: (result: unknown, payload) => {
      const response = result as { id: string; scheduled?: boolean };
      setNotice(payload.action === 'save' ? 'Draft saved. Review the audience before launching.' : payload.action === 'launch' ? (response.scheduled ? 'Campaign scheduled.' : 'Campaign queued for delivery.') : 'Campaign updated.');
      if (payload.action === 'save') { setDraft(null); setSelected(response.id); }
      if (payload.action === 'handoff') {
        const counts = result as { queued: number; already_delivered: number; in_progress_or_review: number };
        setNotice(`${counts.queued} leads queued, ${counts.already_delivered} already delivered, ${counts.in_progress_or_review} already in progress or under review.`);
        setConfirmHandoff(false);
      }
      setConfirm(undefined);
      queryClient.invalidateQueries({ queryKey: ['crm-campaigns'] });
    } });
  const previous = useQuery({ queryKey: ['crm-legacy-campaigns', kind], enabled: history,
    queryFn: async () => {
      const table = kind === 'funnel' ? 'funnel_campaigns' : 'marketing_campaigns';
      const { data, error } = await api.from(table).select('*').order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      return data || [];
    } });
  const universities = useQuery({ queryKey: ['crm-campaign-universities'], enabled: !!overview.data?.handoff?.leads.length, queryFn: async () => {
    const { data, error } = await api.from('universities').select('id,name').order('name');
    if (error) throw error;
    return data as { id: string; name: string }[];
  } });
  const providers = overview.data?.providers;
  const campaigns = (overview.data?.campaigns || []).filter(item => item.kind === kind && (view !== 'sequences' || item.steps.length > 1));
  const visible = campaigns.filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase()));
  const detail = overview.data?.campaign;
  const [heading, description] = headings[kind];
  const reviewCount = detail ? (detail.counts.failed || 0) + (detail.counts.review || 0) : 0;

  async function readRecipients(file?: File) {
    setCsvError('');
    if (!file) return;
    try {
      if (file.size > 1_000_000) throw new Error('Choose a CSV smaller than 1 MB.');
      const { headers, data } = parseCSV(await file.text());
      if (!data.length || data.length > 1000) throw new Error('Add between 1 and 1,000 rows per campaign.');
      const optIn = (value?: string) => /^(true|yes|1)$/i.test(value || '');
      if (!headers.some(field => ['email_opt_in', 'sms_opt_in', 'whatsapp_opt_in'].includes(field))) throw new Error('Include a channel opt-in column in the CSV.');
      setDraft(current => current && ({ ...current, recipients: data.map(row => ({ name: row.name || row.full_name || '', email: row.email || '', mobile: row.mobile || row.phone || '',
        email_opt_in: optIn(row.email_opt_in), sms_opt_in: optIn(row.sms_opt_in), whatsapp_opt_in: optIn(row.whatsapp_opt_in), university_share_opt_in: optIn(row.university_share_opt_in) })) }));
    } catch (error) { setCsvError(errorText(error)); }
  }

  function startDraft(value: Draft = newDraft()) {
    mutation.reset();
    setCsvError('');
    setDraft(value);
  }

  function showDetail(id: string) {
    setNotice('');
    mutation.reset();
    setConfirmHandoff(false);
    setUniversity('');
    setSelected(id);
  }

  const providerMissing = detail?.steps.some(step => !providers?.[step.channel] || (step.condition !== 'always' && !providers?.email_tracking));
  return <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><Button asChild variant="ghost" size="sm" className="-ml-2 mb-2"><Link to="/crm"><ArrowLeft className="mr-2 h-4 w-4" /> CRM</Link></Button><h1 className="text-2xl font-semibold tracking-tight">{heading}</h1><p className="mt-1 text-sm text-muted-foreground">{description}</p></div>
      {view !== 'providers' && <Button onClick={() => startDraft({ ...newDraft(), steps: kind === 'funnel' || view === 'sequences' ? [defaultStep(), defaultStep()] : [defaultStep()] })}><Plus className="mr-2 h-4 w-4" /> New campaign</Button>}
    </header>
    {kind === 'marketing' && <nav className="flex flex-wrap gap-2" aria-label="Marketing sections">
      {([['campaigns', 'Campaigns'], ['sequences', 'Sequences'], ['analytics', 'Results'], ['integrations', 'Provider setup']] as const).map(([route, label]) => <Button key={route} asChild size="sm" variant={((view === 'providers' && route === 'integrations') || (view === 'report' && route === 'analytics') || view === route) ? 'secondary' : 'ghost'}><Link to={`/crm/marketing-automation/${route}`}>{label}</Link></Button>)}
    </nav>}
    {notice && <p role="status" className="rounded-md border bg-muted/30 p-3 text-sm">{notice}</p>}
    {overview.isError && <div role="alert" className="flex items-center gap-3 text-sm text-destructive"><AlertCircle className="h-4 w-4" />{errorText(overview.error)} <Button variant="outline" size="sm" onClick={() => overview.refetch()}>Retry</Button></div>}
    {overview.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading campaigns…</p>}
    {view === 'providers' && providers && <ProviderSetup providers={providers} />}
    {view !== 'providers' && providers && <>
      <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">Delivery providers</span>{channels.map(channel => <Badge variant={providers[channel] ? 'secondary' : 'outline'} key={channel}>{names[channel]} · {providers[channel] ? 'Configured' : 'Needs setup'}</Badge>)}
        <Link className="font-medium text-primary underline-offset-4 hover:underline" to="/crm/marketing-automation/integrations">Provider setup</Link></div>
      {view === 'report' && <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([['Provider accepted', 'accepted'], ['Needs review', 'review'], ['Failed', 'failed'], ['Skipped', 'skipped']] as const).map(([label, key]) => <Card key={key}><CardContent className="p-4"><p className="text-sm text-muted-foreground">{label}</p><p className="text-2xl font-semibold">{campaigns.reduce((total, campaign) => total + (campaign.counts[key] || 0), 0).toLocaleString()}</p></CardContent></Card>)}
      </div>}
      <Card><CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between"><CardTitle className="text-lg">{view === 'sequences' ? 'Follow-up sequences' : 'Campaigns'}</CardTitle><Input aria-label="Search campaigns" placeholder="Search campaigns" className="sm:max-w-xs" value={search} onChange={e => setSearch(e.target.value)} /></CardHeader>
        <CardContent>{visible.length ? <ul className="divide-y">{visible.map(campaign => <li key={campaign.id}>
          <button onClick={() => showDetail(campaign.id)} className="flex min-h-16 w-full flex-wrap items-center justify-between gap-2 rounded-md px-2 py-3 text-left hover:bg-muted/50 focus-visible:outline focus-visible:outline-ring">
            <span><span className="block font-medium">{campaign.name}</span><span className="block text-sm text-muted-foreground">{campaign.steps.map(step => names[step.channel]).join(' → ')} · {campaign.recipient_count.toLocaleString()} recipients</span></span>
            <span className="flex items-center gap-2"><Badge variant="outline">{formatStatus(campaign.status)}</Badge><ChevronRight aria-hidden className="h-4 w-4 text-muted-foreground" /></span>
          </button></li>)}</ul> : <p className="py-8 text-center text-sm text-muted-foreground">{search ? 'No campaigns match your search.' : 'Create a campaign to plan your first send.'}</p>}</CardContent>
      </Card>
      <Button variant="ghost" size="sm" onClick={() => setHistory(!history)}>{history ? 'Hide previous campaigns' : 'View previous campaigns'}</Button>
      {history && <Card><CardHeader><CardTitle className="text-lg">Previous campaigns</CardTitle></CardHeader><CardContent className="space-y-2">
        {previous.isLoading && <p className="text-sm">Loading previous campaigns…</p>}{previous.isError && <p role="alert" className="text-sm text-destructive">{errorText(previous.error)}</p>}
        {previous.data?.length === 0 && <p className="text-sm text-muted-foreground">No previous campaigns found.</p>}
        {previous.data?.map((item: { id: string; name: string; status: string; recipient_count?: number; total_contacts?: number; description?: string; email_subject?: string; email_content?: string; channels?: Channel[] }) => <div className="flex flex-wrap items-center justify-between gap-3 border-b py-2" key={item.id}>
          <div><p className="font-medium">{item.name}</p><p className="text-sm text-muted-foreground">Recorded status {formatStatus(item.status || 'draft')} · {(item.recipient_count || item.total_contacts || 0).toLocaleString()} recipients</p></div>
          <Button variant="outline" size="sm" onClick={() => startDraft({ ...newDraft(), name: `${item.name} (copy)`, steps: [{ ...defaultStep(item.channels?.find(channel => channels.includes(channel)) || 'email'), subject: item.email_subject || '', message: item.email_content || item.description || '' }] })}>Copy into a draft</Button>
        </div>)}
      </CardContent></Card>}
    </>}
    <Dialog open={!!draft} onOpenChange={open => { if (!open && !mutation.isPending) setDraft(null); }}>
      {draft && <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{draft.id ? 'Edit campaign draft' : 'New campaign'}</DialogTitle><DialogDescription>Set the message, audience, and send time. A draft can be reviewed before launch.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); mutation.mutate({ action: 'save', id: draft.id, kind, name: draft.name, steps: draft.steps,
          scheduled_at: draft.date ? new Date(`${draft.date}+05:30`).toISOString() : null, recipients: draft.recipients }); }}>
          <div className="space-y-1"><Label htmlFor="crm-campaign-name">Campaign name</Label><Input id="crm-campaign-name" required maxLength={150} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></div>
          {draft.steps.map((step, index) => <StepEditor key={index} step={step} index={index} initialChannel={draft.steps[0].channel} update={value => setDraft({ ...draft,
            steps: draft.steps.map((item, position) => position === index ? value : index === 0 && value.channel !== 'email' ? { ...item, condition: 'always' } : item),
          })} remove={index ? () => setDraft({ ...draft, steps: [draft.steps[0]] }) : undefined} />)}
          {draft.steps.length === 1 && <Button variant="outline" type="button" onClick={() => setDraft({ ...draft, steps: [...draft.steps, defaultStep()] })}>Add follow-up</Button>}
          <div className="space-y-1"><Label htmlFor="crm-campaign-audience">Recipient CSV</Label><Input type="file" accept=".csv,text/csv" id="crm-campaign-audience" onChange={e => void readRecipients(e.target.files?.[0])} aria-describedby="crm-audience-help" />
            <p id="crm-audience-help" className="text-xs text-muted-foreground">Columns: name, email, mobile (include country code), email_opt_in, sms_opt_in, whatsapp_opt_in. Use yes for each channel the person agreed to. Up to 1,000 rows per campaign.{kind === 'funnel' && ' Add university_share_opt_in for leads who agreed to share their contact details with a university.'}</p>
            <a download="crm-campaign-recipients.csv" className="text-sm font-medium text-primary underline" href={'data:text/csv;charset=utf-8,' + encodeURIComponent('name,email,mobile,email_opt_in,sms_opt_in,whatsapp_opt_in,university_share_opt_in\n')}>Download CSV headers</a>
            {draft.recipients.length > 0 && <p className="text-sm">{draft.recipients.length.toLocaleString()} rows loaded. The saved draft shows the eligible count.</p>}
            {csvError && <p className="text-sm text-destructive" role="alert">{csvError}</p>}</div>
          <div className="space-y-1"><Label htmlFor="crm-campaign-date">Scheduled send time (IST, optional)</Label><Input id="crm-campaign-date" type="datetime-local" value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })} /></div>
          {mutation.isError && <p role="alert" className="text-sm text-destructive">{errorText(mutation.error)}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={() => setDraft(null)} disabled={mutation.isPending}>Cancel</Button><Button type="submit" disabled={mutation.isPending || !!csvError || !draft.recipients.length}>{mutation.isPending ? 'Saving…' : 'Save draft'}</Button></DialogFooter>
        </form>
      </DialogContent>}
    </Dialog>
    <Dialog open={!!selected && !draft && !confirm} onOpenChange={open => { if (!open && !draft && !confirm) setSelected(undefined); }}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>{detail?.name || 'Campaign details'}</DialogTitle><DialogDescription>{detail ? `${detail.recipient_count} eligible recipients · ${formatSchedule(detail.startAt)}` : 'Loading campaign details'}</DialogDescription></DialogHeader>
        {overview.isError && <p role="alert" className="text-sm text-destructive">{errorText(overview.error)}</p>}
        {detail && <>
          <div className="flex flex-wrap gap-2"><Badge>{formatStatus(detail.status)}</Badge>{detail.steps.map((step, index) => <Badge key={index} variant="outline">{names[step.channel]}{index ? ` after ${step.delayHours}h` : ''}</Badge>)}{detail.excluded > 0 && <Badge variant="outline">{detail.excluded} rows excluded</Badge>}</div>
          {detail.status === 'draft' && <div className="space-y-2 text-sm">{detail.steps.map((step, index) => <div className="rounded-md border p-3" key={index}><p className="font-medium">{step.subject || step.template || names[step.channel]}</p><p className="whitespace-pre-wrap break-words text-muted-foreground">{step.message || `Template language ${step.language}`}</p>{step.link && <p className="break-all text-muted-foreground">{step.link}</p>}</div>)}{providerMissing && <p className="text-muted-foreground">Complete setup for the selected delivery providers and engagement tracking before launch.</p>}</div>}
          {detail.status !== 'draft' && <>
            <div className="flex flex-wrap gap-2 text-sm">{Object.entries(detail.counts).map(([key, n]) => <Badge key={key} variant="outline">{formatStatus(key)} · {n}</Badge>)}{Object.entries(detail.events).map(([key, n]) => <Badge key={key} variant="secondary">Email {key} · {n}</Badge>)}</div>
            {reviewCount > 0 && <p className="text-sm text-muted-foreground">Check uncertain sends in the provider account before contacting those recipients again.</p>}
            {!!overview.data?.outcomes?.length && <div className="max-h-64 overflow-auto rounded-md border" tabIndex={0} aria-label="Recipient outcomes"><table className="w-full text-left text-sm"><thead className="sticky top-0 bg-muted"><tr><th className="p-2">Recipient</th><th className="p-2">Step</th><th className="p-2">Result</th></tr></thead><tbody>{overview.data.outcomes.map(row => <tr className="border-t" key={row.id}><td className="break-all p-2">{row.recipient}</td><td className="p-2">{row.step}</td><td className="p-2">{formatStatus(row.status)}{row.error && <span className="block text-xs text-muted-foreground">{row.error}</span>}</td></tr>)}</tbody></table></div>}
          </>}
          {overview.data?.handoff && <section className="space-y-2 rounded-md border p-3" aria-label="Share engaged leads with a university">
            <p className="font-medium">University hand-off</p>
            <p className="text-sm text-muted-foreground">{overview.data.handoff.matched || 0} matched All Leads contacts clicked an email link and opted in to share their details.</p>
            {!!overview.data.handoff.leads.length && <>
              <Label htmlFor="crm-funnel-university">Choose a university</Label>
              <select className={selectStyle} id="crm-funnel-university" value={university} onChange={e => { setUniversity(e.target.value); setConfirmHandoff(false); }}><option value="">Select university</option>{universities.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
              {universities.isError && <p role="alert" className="text-sm text-destructive">{errorText(universities.error)}</p>}
              {university && (confirmHandoff ? <div className="space-y-2"><p className="text-sm">Share the contact details of up to {overview.data.handoff.leads.length} eligible leads with {universities.data?.find(item => item.id === university)?.name}?</p><Button disabled={mutation.isPending} onClick={() => mutation.mutate({ action: 'handoff', id: detail.id, lead_ids: overview.data?.handoff?.leads, university_id: university })}>Confirm university push</Button></div> : <Button variant="outline" onClick={() => setConfirmHandoff(true)}>Review university push</Button>)}
            </>}
          </section>}
          {notice && <p className="text-sm" role="status">{notice}</p>}
          {mutation.isError && <p role="alert" className="text-sm text-destructive">{errorText(mutation.error)}</p>}
          <DialogFooter className="gap-2">
            {detail.status === 'draft' && <><Button variant="outline" onClick={() => startDraft({ id: detail.id, name: detail.name, date: inputDate(detail.startAt), steps: detail.steps, recipients: overview.data?.recipients || [] })}>Edit draft</Button><Button disabled={providerMissing} onClick={() => setConfirm({ action: 'launch', campaign: detail })}><Send className="mr-2 h-4 w-4" />Review launch</Button></>}
            {['running', 'paused'].includes(detail.status) && <><Button variant="outline" onClick={() => setConfirm({ action: 'cancel', campaign: detail })}>Cancel campaign</Button><Button disabled={mutation.isPending} onClick={() => mutation.mutate({ action: detail.status === 'paused' ? 'resume' : 'pause', id: detail.id })}>{detail.status === 'paused' ? 'Resume' : 'Pause'}</Button></>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
    <Dialog open={!!confirm} onOpenChange={open => { if (!open && !mutation.isPending) setConfirm(undefined); }}>
      {confirm && <DialogContent><DialogHeader><DialogTitle>{confirm.action === 'launch' ? 'Launch campaign?' : 'Cancel campaign?'}</DialogTitle>
        <DialogDescription>{confirm.action === 'launch' ? `Start ${confirm.campaign.name} for ${confirm.campaign.recipient_count} eligible recipients. ${formatSchedule(confirm.campaign.startAt)}.` : 'Queued messages will stop. A message already being sent may finish.'}</DialogDescription></DialogHeader>
        {mutation.isError && <p role="alert" className="text-sm text-destructive">{errorText(mutation.error)}</p>}
        <DialogFooter><Button variant="outline" disabled={mutation.isPending} onClick={() => setConfirm(undefined)}>Go back</Button><Button disabled={mutation.isPending} variant={confirm.action === 'cancel' ? 'destructive' : 'default'} onClick={() => mutation.mutate({ action: confirm.action, id: confirm.campaign.id })}>{mutation.isPending ? 'Saving…' : confirm.action === 'launch' ? 'Launch' : 'Cancel campaign'}</Button></DialogFooter>
      </DialogContent>}
    </Dialog>
  </div>;
}

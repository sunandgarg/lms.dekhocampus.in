import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';

type Fields = { source: string; medium: string; campaign: string };
type Rule = { id: string; enabled: boolean; match: Fields; set: Fields };
const fields = ['source', 'medium', 'campaign'] as const;
const fieldNames = { source: 'Source', medium: 'Medium', campaign: 'Campaign' };
const blank = (): Fields => ({ source: '', medium: '', campaign: '' });
const newRule = (): Rule => ({ id: crypto.randomUUID(), enabled: true, match: blank(), set: blank() });

export function AttributionRulesSettings() {
  const { toast } = useToast();
  const [settingId, setSettingId] = useState<string | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [seen, setSeen] = useState<Fields[]>([]);
  const [campaigns, setCampaigns] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    api.from('app_settings').select('id,value').eq('key', 'lead_attribution_rules').maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) toast({ title: 'Could not load attribution defaults', description: String(error), variant: 'destructive' });
        if (data) {
          setSettingId(data.id);
          try { setRules(Array.isArray(JSON.parse(data.value)) ? JSON.parse(data.value) : []); }
          catch { setRules([]); }
        }
        setLoading(false);
      });
    api.functions.invoke('source-review', { body: { action: 'list' } }).then(({ data }) => {
      if (!active || !data?.sources) return;
      setSeen(data.sources.map((item: { source: string; medium: string; campaign_names?: string }) => ({
        source: item.source || '', medium: item.medium || '', campaign: item.campaign_names || '',
      })));
      setCampaigns(data.campaigns || []);
    });
    return () => { active = false; };
  }, [toast]);

  const update = (id: string, side: 'match' | 'set', field: keyof Fields, value: string) =>
    setRules((current) => current.map((rule) => rule.id === id ?
      { ...rule, [side]: { ...rule[side], [field]: value } } : rule));

  const seenValues = (field: keyof Fields) => [...new Set((field === 'campaign' ? campaigns : seen.map((item) => item[field]))
    .map((value) => value.trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));

  const save = async () => {
    if (rules.some((rule) => !fields.some((field) => rule.match[field].trim()) ||
      !fields.some((field) => rule.set[field].trim()))) {
      toast({ title: 'Complete each rule', description: 'Enter at least one incoming value and one replacement value.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    const value = JSON.stringify(rules.map((rule) => ({ ...rule,
      match: Object.fromEntries(fields.map((field) => [field, rule.match[field].trim()])),
      set: Object.fromEntries(fields.map((field) => [field, rule.set[field].trim()])),
    })));
    const result = settingId
      ? await api.from('app_settings').update({ value }).eq('id', settingId).select('id').single()
      : await api.from('app_settings').insert({ key: 'lead_attribution_rules', value }).select('id').single();
    setSaving(false);
    if (result.error) toast({ title: 'Could not save defaults', description: String(result.error), variant: 'destructive' });
    else { setSettingId(result.data.id); toast({ title: 'Attribution defaults saved' }); }
  };

  return <Card className="space-y-4 p-4 md:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">Name your incoming leads</h2>
        <p className="text-sm text-muted-foreground">Choose what Meta, Google, or your website sends. Then choose the labels your team should see. Changes apply to new leads and their university delivery.</p>
      </div>
      <Button onClick={save} disabled={loading || saving}>{saving ? 'Saving…' : 'Save defaults'}</Button>
    </div>
    {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : <>
      <div className="grid gap-3 rounded-xl border bg-muted/20 p-3 md:grid-cols-3">
        {fields.map((field) => <div key={field} className="min-w-0">
          <p className="mb-2 text-xs font-semibold">{fieldNames[field]} labels already received</p>
          <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
            {seenValues(field).map((value) => <button key={value} type="button" title={`Make a rule for ${value}`}
              className="max-w-full truncate rounded-full border bg-background px-2 py-1 text-xs hover:border-primary hover:text-primary"
              onClick={() => setRules((current) => [...current, { ...newRule(), match: { ...blank(), [field]: value } }])}>{value}</button>)}
            {!seenValues(field).length && <span className="text-xs text-muted-foreground">No labels received yet</span>}
          </div>
        </div>)}
      </div>
      <p className="text-xs text-muted-foreground">Click a received label to start a rule, or add one below. Leave an incoming box empty to match any value. Leave a new label empty to keep the original.</p>
      {rules.map((rule, index) => <div key={rule.id} className="rounded-lg border p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm font-medium"><Checkbox checked={rule.enabled} onCheckedChange={(checked) => setRules((current) => current.map((item) => item.id === rule.id ? { ...item, enabled: checked === true } : item))} /> Rule {index + 1} enabled</label>
          <Button variant="ghost" size="sm" aria-label={`Remove rule ${index + 1}`} onClick={() => setRules((current) => current.filter((item) => item.id !== rule.id))}><Trash2 className="h-4 w-4" /></Button>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {(['match', 'set'] as const).map((side) => <div key={side}>
            <p className="mb-2 text-sm font-medium">{side === 'match' ? 'If the lead arrives with' : 'Show this in All Leads'}</p>
            <div className="grid gap-2 sm:grid-cols-3">{fields.map((field) => <label key={field} className="text-xs font-medium">{fieldNames[field]}
              <Input className="mt-1" list={side === 'match' ? `seen-${field}` : undefined} value={rule[side][field]} onChange={(event) => update(rule.id, side, field, event.target.value)} placeholder={side === 'match' ? 'Any value' : 'Keep original'} maxLength={200} />
            </label>)}</div>
          </div>)}
        </div>
      </div>)}
      {fields.map((field) => <datalist key={field} id={`seen-${field}`}>{seenValues(field).map((value) => <option key={value} value={value} />)}</datalist>)}
      <Button variant="outline" onClick={() => setRules((current) => [...current, newRule()])}><Plus className="mr-2 h-4 w-4" /> Add rule</Button>
    </>}
  </Card>;
}

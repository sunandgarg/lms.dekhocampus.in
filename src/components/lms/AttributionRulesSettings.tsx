import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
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
  const [combinations, setCombinations] = useState<(Fields & { leads: number })[]>([]);
  const [editing, setEditing] = useState<{ match: Fields; set: Fields } | null>(null);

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
      setCombinations(data.combinations || []);
    });
    return () => { active = false; };
  }, [toast]);

  const update = (id: string, side: 'match' | 'set', field: keyof Fields, value: string) =>
    setRules((current) => current.map((rule) => rule.id === id ?
      { ...rule, [side]: { ...rule[side], [field]: value } } : rule));

  const seenValues = (field: keyof Fields) => [...new Set((field === 'campaign' ? campaigns : seen.map((item) => item[field]))
    .map((value) => value.trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));

  const simpleField = (rule: Rule) => fields.find((field) => (rule.id.startsWith(`${field}-`) || (rule.match[field] && rule.set[field])) &&
    fields.every((other) => other === field || (!rule.match[other] && !rule.set[other])));

  const save = async (nextRules = rules) => {
    if (nextRules.some((rule) => !fields.some((field) => rule.match[field].trim()) ||
      !fields.some((field) => rule.set[field].trim()))) {
      toast({ title: 'Complete each rule', description: 'Enter at least one incoming value and one replacement value.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    const value = JSON.stringify(nextRules.map((rule) => ({ ...rule,
      match: Object.fromEntries(fields.map((field) => [field, rule.match[field].trim()])),
      set: Object.fromEntries(fields.map((field) => [field, rule.set[field].trim()])),
    })));
    const result = settingId
      ? await api.from('app_settings').update({ value }).eq('id', settingId).select('id').single()
      : await api.from('app_settings').insert({ key: 'lead_attribution_rules', value }).select('id').single();
    setSaving(false);
    if (result.error) toast({ title: 'Could not save defaults', description: String(result.error), variant: 'destructive' });
    else { setSettingId(result.data.id); setRules(nextRules); setEditing(null); toast({ title: 'Lead names saved' }); }
  };

  const editCombination = (row: Fields) => {
    const existing = rules.find((rule) => fields.every((field) =>
      (rule.match[field] || '').trim().toLowerCase() === row[field].trim().toLowerCase()));
    setEditing({ match: { source: row.source, medium: row.medium, campaign: row.campaign },
      set: existing ? { ...existing.set } : blank() });
  };

  const saveCombination = () => {
    if (!editing) return;
    if (!fields.some((field) => editing.set[field].trim())) {
      toast({ title: 'Enter at least one new name', variant: 'destructive' });
      return;
    }
    const index = rules.findIndex((rule) => fields.every((field) =>
      (rule.match[field] || '').trim().toLowerCase() === editing.match[field].trim().toLowerCase()));
    const nextRule = { id: index < 0 ? crypto.randomUUID() : rules[index].id,
      enabled: true, match: editing.match, set: editing.set };
    const nextRules = index < 0 ? [nextRule, ...rules] : rules.map((rule, position) => position === index ? nextRule : rule);
    void save(nextRules);
  };

  return <>
    <div className="min-h-0 space-y-5 overflow-y-auto px-5 py-4">
    <p className="text-sm text-muted-foreground">Choose an incoming row to rename its source, medium, or campaign for new leads.</p>
    {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : <>
      <section className="rounded-xl border bg-muted/20 p-3">
        <div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">How leads arrive</h3><span className="text-xs text-muted-foreground">Source · Medium · Campaign</span></div>
        <div className="max-h-52 overflow-auto rounded-lg border bg-background">
          <table className="w-full min-w-[620px] table-fixed text-left text-xs"><thead className="sticky top-0 bg-muted"><tr>
            {['Source', 'Medium', 'Campaign', 'Leads', ''].map((label, index) => <th key={index} className="px-3 py-2 font-semibold">{label}</th>)}
          </tr></thead><tbody>{combinations.map((row, index) => <tr key={`${row.source}:${row.medium}:${row.campaign}:${index}`} className="border-t">
            {fields.map((field) => <td key={field} className="break-words px-3 py-2" title={row[field]}>{row[field] || '—'}</td>)}
            <td className="px-3 py-2 tabular-nums">{row.leads}</td>
            <td className="px-3 py-1 text-right">{fields.some((field) => row[field]) && <Button variant="ghost" size="sm" onClick={() => editCombination(row)} aria-label={`Rename ${row.source || 'blank source'}, ${row.medium || 'blank medium'}, ${row.campaign || 'blank campaign'}`}>Edit</Button>}</td>
          </tr>)}</tbody></table>
          {!combinations.length && <p className="p-3 text-xs text-muted-foreground">No incoming combinations yet.</p>}
        </div>
        {editing && <div className="mt-3 rounded-lg border bg-background p-3">
          <p className="mb-2 text-xs text-muted-foreground">When {fields.map((field) => editing.match[field] || `any ${field}`).join(' · ')} arrives, show:</p>
          <div className="grid gap-2 sm:grid-cols-3">{fields.map((field) => <label key={field} className="text-xs font-medium">{fieldNames[field]}
            <Input className="mt-1" value={editing.set[field]} onChange={(event) => setEditing((current) => current &&
              { ...current, set: { ...current.set, [field]: event.target.value } })} placeholder={`Keep ${field}`} maxLength={200} />
          </label>)}</div>
          <div className="mt-3 flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
            <Button size="sm" disabled={saving} onClick={saveCombination}>{saving ? 'Saving…' : 'Save this naming'}</Button></div>
        </div>}
      </section>
      <div className="grid gap-3 md:grid-cols-3">{fields.map((field) => <section key={field} className="min-w-0 rounded-xl border p-3">
        <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Rename {fieldNames[field]}</h3><Button variant="ghost" size="sm" onClick={() => setRules((current) => [...current, { ...newRule(), id: `${field}-${crypto.randomUUID()}` }])}><Plus className="mr-1 h-3.5 w-3.5" /> Add</Button></div>
        <p className="mb-3 text-xs text-muted-foreground">Incoming {field} → shown as</p>
        {rules.filter((rule) => simpleField(rule) === field).map((rule) => <div key={rule.id} className="mb-2 rounded-lg border bg-muted/20 p-2">
          <div className="flex items-center gap-1"><Input aria-label={`Incoming ${field}`} list={`seen-${field}`} value={rule.match[field]} onChange={(event) => update(rule.id, 'match', field, event.target.value)} maxLength={200} className="min-w-0 bg-background text-xs" />
            <span aria-hidden="true">→</span><Input aria-label={`New ${field}`} value={rule.set[field]} onChange={(event) => update(rule.id, 'set', field, event.target.value)} maxLength={200} className="min-w-0 bg-background text-xs" />
            <Button variant="ghost" size="icon" className="shrink-0" aria-label={`Remove ${field} rename`} onClick={() => setRules((current) => current.filter((item) => item.id !== rule.id))}><Trash2 className="h-3.5 w-3.5" /></Button></div>
          <p className="mt-1 truncate text-[11px] text-muted-foreground" title={rule.match[field]}>{rule.enabled ? 'Default' : 'Paused'}: {rule.match[field]} → {rule.set[field]}</p>
        </div>)}
      </section>)}</div>
      <details className="rounded-xl border p-3"><summary className="cursor-pointer text-sm font-medium">Combination rules and advanced options ({rules.filter((rule) => !simpleField(rule)).length})</summary>
      <p className="my-2 text-xs text-muted-foreground">Use these when a rename depends on more than one incoming label. Earlier rules remain editable here.</p>
      {rules.filter((rule) => !simpleField(rule)).map((rule, index) => <div key={rule.id} className="mt-3 rounded-lg border p-3">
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
      <Button variant="outline" size="sm" className="mt-3" onClick={() => setRules((current) => [...current, newRule()])}><Plus className="mr-2 h-4 w-4" /> Add combination rule</Button>
      </details>
      {fields.map((field) => <datalist key={field} id={`seen-${field}`}>{seenValues(field).map((value) => <option key={value} value={value} />)}</datalist>)}
    </>}
    </div>
    <div className="flex justify-end border-t px-5 py-3"><Button onClick={() => void save()} disabled={loading || saving}>{saving ? 'Saving…' : 'Save defaults'}</Button></div>
  </>;
}

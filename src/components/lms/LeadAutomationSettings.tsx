import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, ChevronUp, Copy, Plus, RotateCcw, Trash2, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { api } from '@/integrations/api/client';
import { columnMappingToPayloadFields } from '@/components/universities/PayloadFieldsEditor';

type Condition = { field: string; operator: string; value: string };
type FieldDefault = { targetField: string; value: string };
type FieldSource = { targetField: string; sourceField: string };
type FieldTransform = { sourceField: string; equals: string; targetField: string; value: string };
type FailureRetry = { responseContains: string; sourceField: 'state' | 'city'; incomingEquals: string;
  targetField: string; value: string };
type DestinationOverrides = { defaults: FieldDefault[]; fixed?: FieldDefault[]; retry?: FieldDefault[];
  sources: FieldSource[]; transforms: FieldTransform[]; failureRetries?: FailureRetry[] };
type Rule = { id: string; name: string; priority: number; status: 'Active' | 'Paused';
  match_mode: 'all' | 'any'; conditions: Condition[]; exclude_conditions?: Condition[]; destination_ids: string[];
  field_overrides?: Record<string, DestinationOverrides>; triggered_count?: number };
type University = { id: string; name: string; column_mapping?: Record<string, string> | string; default_values?: Record<string, string> };
const OPERATORS = [
  ['is', 'is'], ['is_not', 'is not'], ['contains', 'contains'],
  ['not_contains', 'does not contain'], ['starts_with', 'starts with'],
  ['is_empty', 'is empty'], ['is_not_empty', 'is not empty'],
] as const;
const NEEDS_VALUE = new Set(['is', 'is_not', 'contains', 'not_contains', 'starts_with']);
const INCOMING_LEAD_COLUMNS = [
  { label: 'Name', value: 'name' }, { label: 'Email', value: 'email' },
  { label: 'Mobile', value: 'mobile' }, { label: 'City', value: 'city' },
  { label: 'State', value: 'state' }, { label: 'Course / interest', value: 'course' },
  { label: 'Specialization', value: 'specialization' }, { label: 'Address', value: 'address' },
  { label: 'Source', value: 'source' }, { label: 'Medium', value: 'leadMedium' },
  { label: 'Campaign', value: 'campaign' },
  { label: 'UTM source', value: 'utm_source' }, { label: 'UTM medium', value: 'utm_medium' },
  { label: 'UTM campaign', value: 'utm_campaign' }, { label: 'UTM term', value: 'utm_term' },
  { label: 'UTM content', value: 'utm_content' },
  { label: 'Campus', value: 'campus' }, { label: 'Exam', value: 'exam' },
  { label: 'Category', value: 'category' }, { label: 'Mode', value: 'mode' },
  { label: 'Device', value: 'device' }, { label: 'CTA source', value: 'cta_source' },
  { label: 'Landing page', value: 'landing_page' }, { label: 'Page', value: 'page' },
  { label: 'Last query', value: 'last_query' }, { label: 'Consent', value: 'consent' },
  { label: 'OTP verified', value: 'otp_verified' },
  { label: 'First instance date', value: 'first_instance_date' },
  { label: 'Registration date', value: 'date_of_registration' },
];

function locationPartnerField(fields: Array<{ name: string; source: string }>, kind: 'state' | 'city') {
  return fields.find((field) => field.source.toLowerCase() === kind ||
    new RegExp(`(^|[^a-z])${kind}([^a-z]|$)`, 'i').test(field.name))?.name || '';
}

export function LeadAutomationSettings({ incomingExtraFields = [] }: { incomingExtraFields?: string[] }) {
  const { toast } = useToast();
  const [rules, setRules] = useState<Rule[]>([]);
  const [universities, setUniversities] = useState<University[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [copying, setCopying] = useState(false);
  const [name, setName] = useState('');
  const [priority, setPriority] = useState(1);
  const [matchMode, setMatchMode] = useState<'all' | 'any'>('all');
  const [conditions, setConditions] = useState<Condition[]>([]);
  const [excludeConditions, setExcludeConditions] = useState<Condition[]>([]);
  const [destinations, setDestinations] = useState<string[]>([]);
  const [fieldOverrides, setFieldOverrides] = useState<Record<string, DestinationOverrides>>({});
  const [saving, setSaving] = useState(false);
  const [showPartnerFields, setShowPartnerFields] = useState(false);
  const [destinationSearch, setDestinationSearch] = useState('');
  const knownColumns = new Set(INCOMING_LEAD_COLUMNS.map((column) => column.value.toLowerCase()));
  const incomingColumns = [...INCOMING_LEAD_COLUMNS, ...incomingExtraFields
    .filter((field) => /^[\w.-]{1,100}$/.test(field) && !/key|secret|token|password|authorization/i.test(field) && !knownColumns.has(field.toLowerCase()))
    .map((field) => ({ label: field, value: field }))];

  const load = useCallback(async () => {
    setLoading(true);
    const [ruleResult, universityResult] = await Promise.all([
      api.from('inbound_routing_rules').select('*').order('priority', { ascending: true }).limit(100),
      api.from('universities').select('id,name,column_mapping,default_values').order('name').limit(1000),
    ]);
    if (ruleResult.error || universityResult.error) {
      toast({ title: 'Could not load lead automation', description: String(ruleResult.error || universityResult.error),
        variant: 'destructive' });
    } else {
      setRules(ruleResult.data || []);
      setUniversities(universityResult.data || []);
    }
    setLoading(false);
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const show = (rule: Rule | null, duplicate = false) => {
    setEditing(duplicate ? null : rule);
    setCopying(duplicate);
    setName(duplicate ? `${rule?.name || 'Automation'} copy` : rule?.name || '');
    setPriority(rule?.priority || rules.length + 1);
    setMatchMode(rule?.match_mode || 'all');
    setConditions(rule?.conditions?.map((condition) => ({ ...condition })) || []);
    setExcludeConditions(rule?.exclude_conditions?.map((condition) => ({ ...condition })) || []);
    setDestinations([...(rule?.destination_ids || [])]);
    setFieldOverrides(structuredClone(rule?.field_overrides || {}));
    setShowPartnerFields(false);
    setDestinationSearch('');
    setOpen(true);
  };
  const save = async () => {
    if (!name.trim() || destinations.length === 0 ||
        conditions.some((condition) => !/^[\w.-]{1,100}$/.test(condition.field.trim()) ||
          NEEDS_VALUE.has(condition.operator) && !condition.value.trim()) ||
        excludeConditions.some((condition) => !/^[\w.-]{1,100}$/.test(condition.field.trim()) ||
          NEEDS_VALUE.has(condition.operator) && !condition.value.trim()) ||
        destinations.some((id) => (fieldOverrides[id]?.sources || []).some((row) => !/^[\w.-]{1,100}$/.test(row.sourceField.trim()))) ||
        destinations.some((id) => (fieldOverrides[id]?.transforms || []).some((row) =>
          !/^[\w.-]{1,100}$/.test(row.sourceField.trim()) || !row.targetField || !row.value.trim())) ||
        destinations.some((id) => (fieldOverrides[id]?.failureRetries || []).some((row) =>
          !['state', 'city'].includes(row.sourceField) || row.responseContains.trim().length < 4 ||
          !row.targetField || !(row.value.trim() || fieldOverrides[id]?.transforms?.some((item) =>
            item.sourceField === row.sourceField && item.targetField === row.targetField && !item.equals.trim() && item.value.trim()))))) {
      toast({ title: 'Complete the rule', description: 'Add a name, a destination, and valid conditions.',
        variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const values = { name: name.trim(), priority: Math.max(1, priority || 1),
        status: editing?.status || (copying ? 'Paused' : 'Active'), match_mode: matchMode,
        conditions: conditions.map((condition) => ({ ...condition, field: condition.field.trim(), value: condition.value.trim() })),
        exclude_conditions: excludeConditions.map((condition) => ({ ...condition, field: condition.field.trim(), value: condition.value.trim() })),
        destination_ids: destinations,
        field_overrides: Object.fromEntries(destinations.map((id) => [id, fieldOverrides[id] ||
          { defaults: [], fixed: [], retry: [], sources: [], transforms: [], failureRetries: [] }])) };
      const query = editing
        ? api.from('inbound_routing_rules').update(values).eq('id', editing.id)
        : api.from('inbound_routing_rules').insert(values);
      const { error } = await query;
      if (error) throw error;
      setOpen(false);
      await load();
      toast({ title: editing ? 'Automation updated' : copying ? 'Automation copied and paused' : 'Automation created' });
    } catch (error) {
      toast({ title: 'Could not save automation', description: String(error), variant: 'destructive' });
    } finally { setSaving(false); }
  };
  const toggle = async (rule: Rule) => {
    const { error } = await api.from('inbound_routing_rules')
      .update({ status: rule.status === 'Active' ? 'Paused' : 'Active' }).eq('id', rule.id);
    if (error) toast({ title: 'Could not update automation', description: String(error), variant: 'destructive' });
    else await load();
  };
  const remove = async (rule: Rule) => {
    if (!confirm('Delete "' + rule.name + '"? New leads will stop using this rule.')) return;
    const { error } = await api.from('inbound_routing_rules').delete().eq('id', rule.id);
    if (error) toast({ title: 'Could not delete automation', description: String(error), variant: 'destructive' });
    else await load();
  };
  const destinationNames = (ids: string[]) => ids.map((id) =>
    universities.find((university) => university.id === id)?.name || 'Unknown university').join(', ');
  const partnerFields = (university: University) => {
    let mapping: Record<string, string> = {};
    try { mapping = typeof university.column_mapping === 'string' ? JSON.parse(university.column_mapping) : university.column_mapping || {}; }
    catch { mapping = {}; }
    if (!mapping || Array.isArray(mapping)) mapping = {};
    const fields = Object.keys(mapping).some((key) => key.startsWith('__field_'))
      ? columnMappingToPayloadFields(mapping).map((field) => ({ name: field.fieldName,
          label: field.displayName || field.fieldName, source: field.sourceKey || field.sourceType,
          saved: field.staticValue || university.default_values?.[field.sourceKey || ''] || '' }))
      : Object.entries(mapping).filter(([key]) => !key.startsWith('__') || key.startsWith('__static_'))
          .map(([key,value]) => ({ name: key.startsWith('__static_') ? key.slice(9) : value,
            label: key.startsWith('__static_') ? key.slice(9) : value, source: key, saved: key.startsWith('__static_') ? value : university.default_values?.[key] || '' }));
    return fields.filter((field) => field.name && !/key|secret|token|password|authorization/i.test(field.name) && !['college_id','__proto__','prototype','constructor'].includes(field.name.toLowerCase()));
  };
  const updateOverrides = (id: string, update: (value: DestinationOverrides) => DestinationOverrides) =>
    setFieldOverrides((previous) => ({ ...previous, [id]: update(previous[id] ||
      { defaults: [], fixed: [], retry: [], sources: [], transforms: [], failureRetries: [] }) }));

  const correctionCount = (rule: Rule) => Object.values(rule.field_overrides || {}).reduce((total, value) =>
    total + (value.defaults?.length || 0) + (value.fixed?.length || 0) + (value.retry?.length || 0) +
      (value.sources?.length || 0) + (value.transforms?.length || 0) + (value.failureRetries?.length || 0), 0);

  return <>
    <Card className="overflow-hidden border-primary/20 shadow-sm">
      <div className="space-y-3 bg-gradient-to-r from-primary/10 via-background to-emerald-500/5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold flex items-center gap-2"><Zap className="h-4 w-4" /> Lead push on creation</h2>
          <p className="mt-1 text-xs text-muted-foreground">When a lead arrives: match it, choose universities, prepare their fields, then push.</p>
        </div>
        <Button size="sm" onClick={() => show(null)}><Plus className="h-4 w-4 mr-1" /> Create automation</Button>
      </div>
      {loading ? <p className="text-sm text-muted-foreground">Loading rules...</p>
        : rules.length === 0 ? <p className="text-sm text-muted-foreground">No rules yet. New leads are saved here without an automatic push.</p>
        : <div className="grid gap-2 lg:grid-cols-2">{rules.map((rule) => <div key={rule.id} className="rounded-xl border bg-background/90 p-3 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2"><strong className="text-sm">{rule.name}</strong>
              <Badge variant={rule.status === 'Active' ? 'default' : 'secondary'}>{rule.status}</Badge></div>
            <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <span className="rounded bg-muted px-2 py-1">{rule.conditions?.length ? `${rule.conditions.length} condition${rule.conditions.length === 1 ? '' : 's'}` : 'Every lead'}</span>
              {!!rule.exclude_conditions?.length && <span className="rounded bg-amber-50 px-2 py-1 text-amber-800">{rule.exclude_conditions.length} blocked</span>}
              <ArrowRight className="h-3 w-3" />
              <span className="rounded bg-muted px-2 py-1">{destinationNames(rule.destination_ids || [])}</span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{rule.triggered_count || 0} pushes · {correctionCount(rule)} field setting{correctionCount(rule) === 1 ? '' : 's'}</p>
          </div>
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="outline" onClick={() => show(rule)}>Edit</Button>
            <Button size="sm" variant="outline" onClick={() => show(rule, true)}><Copy className="mr-1 h-3.5 w-3.5" /> Duplicate</Button>
            <Button size="sm" variant="outline" onClick={() => toggle(rule)}>{rule.status === 'Active' ? 'Pause' : 'Enable'}</Button>
            <Button size="sm" variant="ghost" aria-label={'Delete ' + rule.name} onClick={() => remove(rule)}><Trash2 className="h-4 w-4" /></Button>
          </div>
          </div>
        </div>)}</div>}
      </div>
    </Card>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{editing ? 'Edit lead automation' : copying ? 'Duplicate lead automation' : 'Create lead automation'}</DialogTitle></DialogHeader>
        {copying && <p className="text-sm text-muted-foreground">Review the copied rule before saving. The copy starts paused; enable it when ready.</p>}
        <div className="space-y-4">
          <section className="rounded-xl border p-4"><div className="mb-3 flex items-center gap-2"><Badge>1</Badge><div><h3 className="text-sm font-semibold">Name this automation</h3><p className="text-xs text-muted-foreground">Use a name your team will recognise.</p></div></div>
            <Input aria-label="Automation name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Example: Facebook leads → LPU" />
          </section>
          <section className="rounded-xl border p-4">
            <div className="mb-3 flex items-center gap-2"><Badge>2</Badge><div><h3 className="text-sm font-semibold">Choose which leads</h3><p className="text-xs text-muted-foreground">No condition means every new API, website, or ad lead.</p></div></div>
            <p className="text-xs text-muted-foreground">{conditions.length ? 'Only leads matching these conditions' : 'Every new lead from API or connected ads'}</p>
            {conditions.length > 1 && <Select value={matchMode} onValueChange={(value) => setMatchMode(value as 'all' | 'any')}>
              <SelectTrigger className="mt-2"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">Match all conditions</SelectItem><SelectItem value="any">Match any condition</SelectItem></SelectContent>
            </Select>}
            <div className="space-y-2 mt-2">{conditions.map((condition, index) => <div key={index} className="grid grid-cols-1 gap-2 rounded-lg bg-muted/30 p-2 sm:grid-cols-[1fr_9rem_1fr_auto] sm:items-center">
              <Select value={condition.field} onValueChange={(value) => setConditions((prev) => prev.map((item, i) => i === index ? { ...item, field: value } : item))}>
                <SelectTrigger aria-label="Lead field"><SelectValue placeholder="Choose lead field" /></SelectTrigger>
                <SelectContent>{incomingColumns.map((column) => <SelectItem key={column.value} value={column.value}>{column.label}</SelectItem>)}</SelectContent>
              </Select>
              <Select value={condition.operator} onValueChange={(value) => setConditions((prev) =>
                prev.map((item, i) => i === index ? { ...item, operator: value } : item))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{OPERATORS.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent>
              </Select>
              <Input value={condition.value} placeholder="Value" disabled={!NEEDS_VALUE.has(condition.operator)}
                onChange={(event) => setConditions((prev) => prev.map((item, i) => i === index ? { ...item, value: event.target.value } : item))} />
              <Button variant="ghost" size="icon" aria-label="Remove condition"
                onClick={() => setConditions((prev) => prev.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" /></Button>
            </div>)}</div>
            <Button size="sm" variant="outline" className="mt-2" onClick={() =>
              setConditions((prev) => [...prev, { field: '', operator: 'is', value: '' }])}>
              <Plus className="h-3 w-3 mr-1" /> Add condition
            </Button>
            <div className="mt-5 border-t pt-4">
              <h4 className="text-sm font-semibold">Do not send if</h4>
              <p className="text-xs text-muted-foreground">If any line matches, this automation skips the lead. The lead stays in All Leads.</p>
              <div className="mt-2 space-y-2">{excludeConditions.map((condition, index) => <div key={index} className="grid grid-cols-1 gap-2 rounded-lg bg-amber-50/50 p-2 sm:grid-cols-[1fr_9rem_1fr_auto] sm:items-center">
                <Select value={condition.field} onValueChange={(value) => setExcludeConditions((prev) => prev.map((item, i) => i === index ? { ...item, field: value } : item))}>
                  <SelectTrigger aria-label="Blocked lead field"><SelectValue placeholder="Choose lead field" /></SelectTrigger>
                  <SelectContent>{incomingColumns.map((column) => <SelectItem key={column.value} value={column.value}>{column.label}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={condition.operator} onValueChange={(value) => setExcludeConditions((prev) => prev.map((item, i) => i === index ? { ...item, operator: value } : item))}>
                  <SelectTrigger aria-label="Blocked lead comparison"><SelectValue /></SelectTrigger>
                  <SelectContent>{OPERATORS.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent>
                </Select>
                <Input aria-label="Blocked lead value" value={condition.value} placeholder="Value" disabled={!NEEDS_VALUE.has(condition.operator)}
                  onChange={(event) => setExcludeConditions((prev) => prev.map((item, i) => i === index ? { ...item, value: event.target.value } : item))} />
                <Button variant="ghost" size="icon" aria-label="Remove blocked condition" onClick={() => setExcludeConditions((prev) => prev.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" /></Button>
              </div>)}</div>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setExcludeConditions((prev) => [...prev, { field: '', operator: 'is', value: '' }])}>
                <Plus className="h-3 w-3 mr-1" /> Add blocked condition
              </Button>
            </div>
          </section>
          <section className="rounded-xl border p-4">
            <div className="mb-3 flex items-center gap-2"><Badge>3</Badge><div><h3 className="text-sm font-semibold">Choose universities</h3><p className="text-xs text-muted-foreground">A matching lead is pushed once to every selected university.</p></div></div>
            <Input className="mt-1" aria-label="Search universities" placeholder="Search universities" value={destinationSearch} onChange={(event) => setDestinationSearch(event.target.value)} />
            <ScrollArea className="h-32 border rounded p-2 mt-1"><div className="space-y-1">{universities.filter((university) =>
              destinations.includes(university.id) || university.name.toLowerCase().includes(destinationSearch.trim().toLowerCase())).map((university) =>
              <label key={university.id} className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={destinations.includes(university.id)} onCheckedChange={(checked) =>
                  setDestinations((prev) => checked ? [...prev, university.id] : prev.filter((id) => id !== university.id))} />
                {university.name}
              </label>)}</div></ScrollArea>
            {!!destinations.length && <p className="mt-1 text-xs text-muted-foreground">Selected: {destinationNames(destinations)}</p>}
          </section>
          <Button type="button" variant="outline" className="h-auto w-full justify-between py-3" onClick={() => setShowPartnerFields((value) => !value)}>
            <span className="text-left"><span className="block font-semibold">4 · University field values and retry fixes</span><span className="block text-xs font-normal text-muted-foreground">Optional: fix mappings, blanks, rejected values, or always-send values.</span></span>
            {showPartnerFields ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
          {showPartnerFields && <div className="space-y-4">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">Rule priority
              <Input className="h-8 w-20" type="number" min="1" value={priority} onChange={(event) => setPriority(Number(event.target.value))} />
            </label>
          {destinations.map((id) => {
            const university = universities.find((item) => item.id === id);
            if (!university) return null;
            const fields = partnerFields(university);
            const override = fieldOverrides[id] || { defaults: [], fixed: [], retry: [], sources: [], transforms: [], failureRetries: [] };
            return <div key={id} className="space-y-3 rounded-lg border p-4">
              <div><h3 className="font-semibold">{university.name} · partner fields</h3>
                <p className="text-xs text-muted-foreground">Blank fallback protects missing data. Retry value replaces a rejected value only when your team retries a failed delivery.</p></div>
              {!!fields.some((field) => field.saved) && <Button type="button" size="sm" variant="outline" onClick={() => updateOverrides(id, (current) => ({ ...current,
                retry: fields.filter((field) => field.saved).map((field) => ({ targetField: field.name, value: field.saved })) }))}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Use saved university defaults on retry
              </Button>}
              {fields.length ? <div className="max-h-64 overflow-auto rounded-md border">
                <table className="w-full min-w-[1050px] text-sm"><thead className="bg-muted/50 text-left text-xs"><tr><th className="p-2">Partner field</th><th className="p-2">Saved mapping / value</th><th className="p-2">Use incoming field</th><th className="p-2">If blank</th><th className="p-2">If retrying failure</th><th className="p-2">Always send</th></tr></thead>
                  <tbody>{fields.map((field) => <tr key={field.name} className="border-t"><td className="p-2 font-medium">{field.label}<span className="block text-xs font-normal text-muted-foreground">{field.name}</span></td>
                    <td className="p-2 text-xs text-muted-foreground">{field.source}{field.saved ? ` · ${field.saved}` : ''}</td>
                    <td className="p-2"><Input list="lead-automation-fields" aria-label={`Incoming field for ${field.name} at ${university.name}`} placeholder={field.source === 'lead_data' || field.source === 'static' || field.source === 'dynamic' ? 'Use saved mapping' : field.source}
                      maxLength={100} value={override.sources?.find((item) => item.targetField === field.name)?.sourceField || ''}
                      onChange={(event) => updateOverrides(id, (current) => ({ ...current,
                        sources: [...(current.sources || []).filter((item) => item.targetField !== field.name),
                          ...(event.target.value ? [{ targetField: field.name, sourceField: event.target.value }] : [])] }))} /></td>
                    <td className="p-2"><Input aria-label={`Fallback ${field.name} for ${university.name}`} placeholder={field.saved || 'Use incoming value'} maxLength={1000}
                      value={override.defaults.find((item) => item.targetField === field.name)?.value || ''}
                      onChange={(event) => updateOverrides(id, (current) => ({ ...current,
                        defaults: [...current.defaults.filter((item) => item.targetField !== field.name),
                          ...(event.target.value ? [{ targetField: field.name, value: event.target.value }] : [])] }))} /></td>
                    <td className="p-2"><Input aria-label={`Retry value ${field.name} for ${university.name}`} placeholder={field.saved || 'Keep original value'} maxLength={1000}
                      value={override.retry?.find((item) => item.targetField === field.name)?.value || ''}
                      onChange={(event) => updateOverrides(id, (current) => ({ ...current,
                        retry: [...(current.retry || []).filter((item) => item.targetField !== field.name),
                          ...(event.target.value ? [{ targetField: field.name, value: event.target.value }] : [])] }))} /></td>
                    <td className="p-2"><Input aria-label={`Always send ${field.name} for ${university.name}`} placeholder="Use lead value" maxLength={1000}
                      value={override.fixed?.find((item) => item.targetField === field.name)?.value || ''}
                      onChange={(event) => updateOverrides(id, (current) => ({ ...current,
                        fixed: [...(current.fixed || []).filter((item) => item.targetField !== field.name),
                          ...(event.target.value ? [{ targetField: field.name, value: event.target.value }] : [])] }))} /></td></tr>)}</tbody>
                </table></div> : <p className="text-xs text-muted-foreground">Add partner payload fields in the university integration before setting field values here.</p>}
              {!!override.retry?.length && <p className="flex items-center gap-1.5 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />{override.retry.length} retry correction{override.retry.length === 1 ? '' : 's'} configured for this university.</p>}
              {!!fields.length && <div className="space-y-2"><div><h4 className="text-sm font-semibold">State, city and other value corrections</h4><p className="text-xs text-muted-foreground">For example, if incoming State is DL, send Delhi to this university. Corrections apply before the first push and when retrying a failed incoming delivery. Leave Equals blank to match an empty or missing value. The first matching row for a partner field wins.</p></div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={!locationPartnerField(fields, 'state') || override.transforms.length >= 50}
                    onClick={() => updateOverrides(id, (current) => ({ ...current, transforms: [...current.transforms,
                      { sourceField: 'state', equals: 'DL', targetField: locationPartnerField(fields, 'state'), value: 'Delhi' }] }))}>
                    <Plus className="mr-1 h-4 w-4" /> Add DL → Delhi
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={!locationPartnerField(fields, 'city') || override.transforms.length >= 50}
                    onClick={() => updateOverrides(id, (current) => ({ ...current, transforms: [...current.transforms,
                      { sourceField: 'city', equals: '', targetField: locationPartnerField(fields, 'city'), value: '' }] }))}>
                    <Plus className="mr-1 h-4 w-4" /> Add city correction
                  </Button>
                </div>
                <div className="hidden sm:grid sm:grid-cols-[1fr_1fr_1fr_1fr_auto] gap-2 px-2 text-xs font-medium text-muted-foreground"><span>All Leads column</span><span>Equals (blank = empty)</span><span>Partner API field</span><span>Send this value</span><span className="w-9" /></div>
                {override.transforms.map((row,index) => <div key={index} className="grid grid-cols-1 gap-2 rounded-md bg-muted/30 p-2 sm:grid-cols-[1fr_1fr_1fr_1fr_auto] sm:items-center">
                  <Select value={row.sourceField} onValueChange={(value) => updateOverrides(id, (current) => ({ ...current, transforms: current.transforms.map((item,i) => i === index ? { ...item, sourceField: value } : item) }))}>
                    <SelectTrigger aria-label="All Leads column"><SelectValue placeholder="Select column" /></SelectTrigger>
                    <SelectContent>
                      {incomingColumns.map((column) => <SelectItem key={column.value} value={column.value}>{column.label}</SelectItem>)}
                      {row.sourceField && !incomingColumns.some((column) => column.value === row.sourceField) &&
                        <SelectItem value={row.sourceField} disabled>{row.sourceField} (existing rule)</SelectItem>}
                    </SelectContent>
                  </Select>
                  <Input aria-label="Equals value; leave empty to match blank" placeholder="Leave blank to match empty" value={row.equals} maxLength={1000}
                    onChange={(event) => updateOverrides(id, (current) => ({ ...current, transforms: current.transforms.map((item,i) => i === index ? { ...item, equals: event.target.value } : item) }))} />
                  <Select value={row.targetField} onValueChange={(value) => updateOverrides(id, (current) => ({ ...current, transforms: current.transforms.map((item,i) => i === index ? { ...item, targetField: value } : item) }))}>
                    <SelectTrigger aria-label="Partner field to set"><SelectValue placeholder="Partner field" /></SelectTrigger><SelectContent>{fields.map((field) => <SelectItem key={field.name} value={field.name}>{field.label}</SelectItem>)}</SelectContent>
                  </Select>
                  <Input aria-label="Send as value" placeholder="Send as, e.g. AAA" value={row.value} maxLength={1000}
                    onChange={(event) => updateOverrides(id, (current) => ({ ...current, transforms: current.transforms.map((item,i) => i === index ? { ...item, value: event.target.value } : item) }))} />
                  <Button variant="ghost" size="icon" aria-label="Remove conditional value" onClick={() => updateOverrides(id, (current) => ({ ...current, transforms: current.transforms.filter((_,i) => i !== index) }))}><Trash2 className="h-4 w-4" /></Button>
                </div>)}
                <Button variant="outline" size="sm" disabled={override.transforms.length >= 50} onClick={() => updateOverrides(id, (current) => ({ ...current, transforms: [...current.transforms, { sourceField: '', equals: '', targetField: '', value: '' }] }))}><Plus className="mr-1 h-4 w-4" /> Add condition</Button>
              </div>}
              {!!fields.length && <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50/50 p-3 dark:bg-amber-950/10">
                <div><h4 className="text-sm font-semibold">Retry after a state or city rejection</h4>
                  <p className="text-xs text-muted-foreground">Match a phrase from the partner response, such as “Invalid state”. Retry uses the blank State or City correction above for this university. Enter a different value below only to override it. Only clear failures are retried once.</p></div>
                <div className="flex flex-wrap gap-2">
                  {(['state', 'city'] as const).map((kind) => <Button key={kind} type="button" variant="outline" size="sm"
                    disabled={!locationPartnerField(fields, kind) || (override.failureRetries?.length || 0) >= 50}
                    onClick={() => updateOverrides(id, (current) => ({ ...current, failureRetries: [...(current.failureRetries || []),
                      { responseContains: `Invalid ${kind}`, sourceField: kind, incomingEquals: '',
                        targetField: locationPartnerField(fields, kind), value: '' }] }))}>
                    <Plus className="mr-1 h-4 w-4" /> Add {kind} failure
                  </Button>)}
                </div>
                {(override.failureRetries || []).map((row, index) => <div key={index} className="grid gap-2 rounded-md border bg-background p-2 sm:grid-cols-[1.25fr_0.8fr_1fr_1fr_1fr_auto] sm:items-end">
                  <label className="text-xs">Response contains
                    <Input className="mt-1" aria-label="Partner error phrase" maxLength={160} value={row.responseContains}
                      onChange={(event) => updateOverrides(id, (current) => ({ ...current, failureRetries: (current.failureRetries || []).map((item, i) => i === index ? { ...item, responseContains: event.target.value } : item) }))} />
                  </label>
                  <label className="text-xs">Incoming field
                    <Select value={row.sourceField} onValueChange={(value: 'state' | 'city') => updateOverrides(id, (current) => ({ ...current, failureRetries: (current.failureRetries || []).map((item, i) => i === index ? { ...item, sourceField: value } : item) }))}>
                      <SelectTrigger className="mt-1" aria-label="Failure incoming field"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="state">State</SelectItem><SelectItem value="city">City</SelectItem></SelectContent>
                    </Select>
                  </label>
                  <label className="text-xs">Incoming equals (optional)
                    <Input className="mt-1" aria-label="Incoming value for failure correction" placeholder="e.g. DL" maxLength={100}
                      value={row.incomingEquals || ''} onChange={(event) => updateOverrides(id, (current) => ({ ...current, failureRetries: (current.failureRetries || []).map((item, i) => i === index ? { ...item, incomingEquals: event.target.value } : item) }))} />
                  </label>
                  <label className="text-xs">Partner field
                    <Select value={row.targetField} onValueChange={(value) => updateOverrides(id, (current) => ({ ...current, failureRetries: (current.failureRetries || []).map((item, i) => i === index ? { ...item, targetField: value } : item) }))}>
                      <SelectTrigger className="mt-1" aria-label="Partner field for failure correction"><SelectValue placeholder="Choose field" /></SelectTrigger>
                      <SelectContent>{fields.map((field) => <SelectItem key={field.name} value={field.name}>{field.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </label>
                  <label className="text-xs">Retry with (optional override)
                    <Input className="mt-1" aria-label="Corrected partner value" placeholder={override.transforms.find((item) => item.sourceField === row.sourceField && item.targetField === row.targetField && !item.equals.trim())?.value || 'Set a value above'} maxLength={1000}
                      value={row.value} onChange={(event) => updateOverrides(id, (current) => ({ ...current, failureRetries: (current.failureRetries || []).map((item, i) => i === index ? { ...item, value: event.target.value } : item) }))} />
                  </label>
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove failure correction" onClick={() => updateOverrides(id, (current) => ({ ...current, failureRetries: (current.failureRetries || []).filter((_, i) => i !== index) }))}><Trash2 className="h-4 w-4" /></Button>
                </div>)}
              </div>}
            </div>;
          })}</div>}
        </div>
        <DialogFooter><Button onClick={save} disabled={saving}>{saving ? 'Saving...' : copying ? 'Save paused copy' : 'Save rule'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

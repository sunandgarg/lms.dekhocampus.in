import { memo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock, GitBranch, Plus } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const initial = {
  id: '', name: '', trigger: 'lead_created', condition_field: '', condition_value: '',
  action: 'follow_up', assignee_id: '', task_title: '', delay_minutes: 0,
};

const triggerLabels: Record<string, string> = { lead_created: 'New CRM lead', stage_changed: 'Pipeline stage change' };
const actionLabels: Record<string, string> = { follow_up: 'Create follow-up task', assign: 'Assign counsellor' };
const filterLabels: Record<string, string> = { '': 'All leads', source: 'Source', course: 'Course', city: 'City', stage_id: 'Pipeline stage' };

export function WorkflowAutomationModule() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [rule, setRule] = useState<typeof initial | null>(null);
  const query = useQuery({
    queryKey: ['crm-workflows'],
    refetchInterval: 30_000,
    queryFn: async () => {
      const [rules, runs, members, stages] = await Promise.all([
        api.from('crm_workflow_rules').select('*').order('created_at', { ascending: false }),
        api.from('crm_workflow_runs').select('*').order('created_at', { ascending: false }).limit(50),
        api.from('team_members').select('id,full_name').eq('is_active', true).order('full_name'),
        api.from('pipeline_stages').select('id,name').order('sort_order'),
      ]);
      const error = [rules, runs, members, stages].find(result => result.error)?.error;
      if (error) throw error;
      return { rules: rules.data || [], runs: runs.data || [], members: members.data || [], stages: stages.data || [] };
    },
  });
  const mutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const { data, error } = await api.functions.invoke('crm-lead-ops', { body });
      if (error) throw error;
      return data;
    },
    onSuccess: (_, input) => {
      queryClient.invalidateQueries({ queryKey: ['crm-workflows'] });
      if (input.action === 'save_workflow') setRule(null);
      toast({ title: input.action === 'save_workflow' ? 'Workflow saved' : input.active ? 'Workflow activated' : 'Workflow paused' });
    },
    onError: (error) => toast({ title: 'Could not update workflow', description: error.message, variant: 'destructive' }),
  });
  const data = query.data;
  const update = (values: Partial<typeof initial>) => setRule(current => current && ({ ...current, ...values }));
  const open = (saved: typeof initial) => setRule({ ...initial, ...saved, assignee_id: saved.assignee_id || '' });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rule) mutation.mutate({ action: 'save_workflow', id: rule.id || undefined, rule });
  };

  return (
    <main className="container mx-auto space-y-6 px-4 py-6">
      <div>
        <Button variant="ghost" size="sm" className="-ml-2 mb-3" onClick={() => navigate('/crm')}>
          <ArrowLeft className="mr-2 size-4" /> CRM
        </Button>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Workflow automation</h1>
            <p className="mt-1 text-sm text-muted-foreground">Assign enquiries and create counsellor follow-ups when leads enter the CRM or change stage.</p>
          </div>
          <Button onClick={() => open(initial)} disabled={!data}><Plus className="mr-2 size-4" /> New workflow</Button>
        </div>
      </div>
      {query.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading workflows…</p>}
      {query.isError && <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
        Could not load workflows. <Button size="sm" variant="outline" onClick={() => query.refetch()}>Try again</Button>
      </div>}
      {data && <div className="grid items-start gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><GitBranch className="size-4" /> Rules</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {!data.rules.length && <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">Create a rule, then activate it to process new CRM events.</p>}
            {data.rules.map(saved => (
              <article key={saved.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div className="min-w-0">
                  <p className="break-words font-medium">{saved.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {triggerLabels[saved.trigger]} → {actionLabels[saved.action]}
                    {saved.delay_minutes > 0 && ` · wait ${saved.delay_minutes} min`}
                  </p>
                  <Badge className="mt-2" variant={saved.is_active ? 'default' : 'secondary'}>{saved.is_active ? 'Active' : 'Paused'}</Badge>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => open(saved)}>Edit</Button>
                  <Button size="sm" variant={saved.is_active ? 'ghost' : 'secondary'} disabled={mutation.isPending}
                    onClick={() => mutation.mutate({ action: 'toggle_workflow', id: saved.id, active: !saved.is_active })}>
                    {saved.is_active ? 'Pause' : 'Activate'}
                  </Button>
                </div>
              </article>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Clock className="size-4" /> Recent runs</CardTitle></CardHeader>
          <CardContent className="divide-y">
            {!data.runs.length && <p className="text-sm text-muted-foreground">Run results will appear here once an active rule matches a lead.</p>}
            {data.runs.map(run => <div key={run.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
              <div><p>{data.rules.find(saved => saved.id === run.rule_id)?.name || 'Workflow'} · {run.contact_name || 'Lead'}</p>
                <p className="text-xs text-muted-foreground">{new Date(run.created_at).toLocaleString()}{run.error_message && ` · ${run.error_message}`}</p></div>
              <Badge variant={run.status === 'failed' ? 'destructive' : 'secondary'}>{run.status}</Badge>
            </div>)}
          </CardContent>
        </Card>
      </div>}
      <Dialog open={!!rule} onOpenChange={open => { if (!open) setRule(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>{rule?.id ? 'Edit workflow' : 'New workflow'}</DialogTitle></DialogHeader>
          {rule && <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-1"><Label htmlFor="workflow-name">Name</Label>
              <Input id="workflow-name" required maxLength={100} value={rule.name} onChange={event => update({ name: event.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="workflow-trigger">Trigger</Label>
              <Select value={rule.trigger} onValueChange={trigger => update({ trigger })}>
                <SelectTrigger id="workflow-trigger"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(triggerLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="space-y-1"><Label htmlFor="workflow-filter">Match leads by</Label>
              <Select value={rule.condition_field || 'any'} onValueChange={field => update({ condition_field: field === 'any' ? '' : field, condition_value: '' })}>
                <SelectTrigger id="workflow-filter"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(filterLabels).map(([value, label]) => <SelectItem key={value} value={value || 'any'}>{label}</SelectItem>)}</SelectContent>
              </Select></div>
            {rule.condition_field === 'stage_id' ? <div className="space-y-1">
              <Label htmlFor="workflow-stage">Stage</Label><Select value={rule.condition_value} onValueChange={condition_value => update({ condition_value })}>
                <SelectTrigger id="workflow-stage"><SelectValue placeholder="Choose a stage" /></SelectTrigger>
                <SelectContent>{data?.stages.map(stage => <SelectItem key={stage.id} value={stage.id}>{stage.name}</SelectItem>)}</SelectContent>
              </Select></div>
              : rule.condition_field && <div className="space-y-1"><Label htmlFor="workflow-value">Exact value</Label>
                <Input id="workflow-value" required maxLength={200} value={rule.condition_value} onChange={event => update({ condition_value: event.target.value })} /></div>}
            <div className="space-y-1"><Label htmlFor="workflow-action">Action</Label>
              <Select value={rule.action} onValueChange={action => update({ action })}>
                <SelectTrigger id="workflow-action"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(actionLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
              </Select></div>
            {rule.action === 'follow_up' && <div className="space-y-1"><Label htmlFor="workflow-task">Task title</Label>
              <Input id="workflow-task" required maxLength={200} value={rule.task_title} onChange={event => update({ task_title: event.target.value })} /></div>}
            <div className="space-y-1"><Label htmlFor="workflow-assignee">Counsellor</Label>
              <Select value={rule.assignee_id || 'current'} onValueChange={value => update({ assignee_id: value === 'current' ? '' : value })}>
                <SelectTrigger id="workflow-assignee"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="current" disabled={rule.action === 'assign'}>{rule.action === 'assign' ? 'Choose a counsellor' : 'Current lead owner'}</SelectItem>
                  {data?.members.map(member => <SelectItem key={member.id} value={member.id}>{member.full_name}</SelectItem>)}
                </SelectContent>
              </Select>{!data?.members.length && <p className="text-xs text-muted-foreground">Add an active counsellor in Lead Management → Team.</p>}</div>
            <div className="space-y-1"><Label htmlFor="workflow-delay">Delay in minutes</Label>
              <Input id="workflow-delay" type="number" min={0} max={43200} value={rule.delay_minutes} onChange={event => update({ delay_minutes: Number(event.target.value) })} /></div>
            <DialogFooter><Button type="submit" disabled={mutation.isPending || rule.action === 'assign' && !rule.assignee_id}>
              {mutation.isPending ? 'Saving…' : 'Save workflow'}
            </Button></DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>
    </main>
  );
}
export default memo(WorkflowAutomationModule);

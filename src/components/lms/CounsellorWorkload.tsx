import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight, CalendarCheck2, CalendarClock, CalendarDays, ChevronDown, ChevronLeft,
  ChevronRight, Clock3, MessageSquareText, RefreshCw, Search, UserPlus, Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

const metrics = {
  assigned: { label: 'Current assigned', short: 'Assigned', description: 'All leads currently assigned to approved counsellors.', icon: Users, tone: 'bg-slate-50 text-slate-800 dark:bg-slate-900 dark:text-slate-200' },
  overdue: { label: 'Overdue', short: 'Overdue', description: 'Open leads with a follow-up date before today.', icon: Clock3, tone: 'bg-rose-50 text-rose-900 dark:bg-rose-950/50 dark:text-rose-200' },
  today: { label: 'Due today', short: 'Today', description: 'Open leads with a follow-up due today in Indian time.', icon: CalendarCheck2, tone: 'bg-amber-50 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200' },
  new: { label: 'New leads', short: 'New', description: 'Assigned leads whose current status is New.', icon: UserPlus, tone: 'bg-blue-50 text-blue-900 dark:bg-blue-950/50 dark:text-blue-200' },
  upcoming: { label: 'Next 7 days', short: 'Next 7 days', description: 'Open follow-ups due in the next 7 days, after today.', icon: CalendarDays, tone: 'bg-violet-50 text-violet-900 dark:bg-violet-950/50 dark:text-violet-200' },
  undated: { label: 'Follow-up date needed', short: 'No date', description: 'Leads marked Follow up without a follow-up date.', icon: CalendarClock, tone: 'bg-violet-50 text-violet-900 dark:bg-violet-950/50 dark:text-violet-200' },
} as const;
type Metric = keyof typeof metrics;
type Counsellor = Record<Metric, number> & { id: string; full_name: string | null; email: string };
type Workload = { as_of: string; today: string; counsellors: Counsellor[] };
type Selection = { owner: string; name: string; metric: Metric };
type Lead = {
  id: string;
  counsellor_id: string;
  received_at: string;
  lead: { name: string; mobile: string; email: string; city: string; course: string };
  work: { status: string; next_follow_up: string | null };
  latest_remark: { text: string; number: number | null; by: string | null; at: string | null } | null;
};
type Results = { as_of: string; today: string; total: number; rows: Lead[] };
const attentionMetrics: Metric[] = ['overdue', 'today', 'new', 'undated'];
const teamMetrics: Metric[] = ['assigned', 'new', 'overdue', 'today', 'upcoming', 'undated'];
const pageSize = 25;
const count = (value: number) => Number(value).toLocaleString('en-IN');
const displayName = (person: Counsellor) => person.full_name?.trim() || person.email;
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const queryOptions = {
  staleTime: 0, gcTime: 0, retry: 1, refetchOnMount: true, refetchOnWindowFocus: true, refetchInterval: 60_000,
};

function timestamp(value: string | number | null | undefined) {
  if (value === undefined || value === null || value === '') return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${day.format(date)}, ${time.format(date)} IST` : '';
}

async function load<T>(params: Record<string, string>, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/counsellor-sheet?${new URLSearchParams(params)}`, {
    signal, credentials: 'same-origin', cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not load current workload. Please try again.');
  return data;
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
    <p>{message}</p><Button type="button" variant="outline" size="sm" onClick={retry}>Try again</Button>
  </div>;
}

function LeadRow({ row, today, owner, checked, disabled, onCheckedChange }: {
  row: Lead; today: string; owner: string; checked: boolean; disabled: boolean; onCheckedChange: (checked: boolean) => void;
}) {
  const { lead, work, latest_remark: remark } = row;
  const due = work.next_follow_up;
  const open = !['Enrolled', 'Not interested'].includes(work.status);
  const validDue = due && Number.isFinite(Date.parse(due));
  const followUp = !open ? '' : validDue
    ? due === today ? 'Due today' : `${due < today ? 'Overdue' : 'Follow up'} · ${day.format(new Date(due))}`
    : work.status === 'Follow up' ? 'Follow-up date needed' : '';
  return <li className="space-y-3 px-4 py-5 [overflow-wrap:anywhere] sm:px-6">
    <div className="flex items-start gap-3">
      <label className="-ml-2 -mt-1 flex cursor-pointer items-center justify-center p-2">
        <Checkbox checked={checked} disabled={disabled} onCheckedChange={value => onCheckedChange(value === true)}
          aria-label={`Select ${lead.name || 'unnamed lead'}${lead.mobile ? `, ${lead.mobile}` : ''}`} />
      </label>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="font-semibold">{lead.name || 'Unnamed lead'}</h3>
          <span className="rounded-md bg-muted px-2 py-1 text-xs font-semibold">{work.status || 'New'}</span>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">Current owner · {owner}</p>
      </div>
    </div>
    <div className="space-y-1 text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-primary">
        {lead.mobile && <a className="hover:underline" href={`tel:${lead.mobile}`}>{lead.mobile}</a>}
        {lead.email && <a className="hover:underline" href={`mailto:${lead.email}`}>{lead.email}</a>}
        {!lead.mobile && !lead.email && <span className="text-muted-foreground">No contact details</span>}
      </div>
      {(lead.course || lead.city) && <p className="text-muted-foreground">{[lead.course, lead.city].filter(Boolean).join(' · ')}</p>}
    </div>
    {followUp && <p className={cn('flex items-center gap-1.5 text-sm font-medium',
      !validDue || due <= today ? 'text-amber-800 dark:text-amber-300' : 'text-muted-foreground')}>
      <CalendarClock size={15} aria-hidden />{followUp}
    </p>}
    {remark ? <div className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <MessageSquareText size={14} aria-hidden />Latest remark
      </div>
      <p className="whitespace-pre-wrap">{remark.text}</p>
      {(remark.by || timestamp(remark.at)) && <p className="text-xs text-muted-foreground">
        {[remark.by, timestamp(remark.at)].filter(Boolean).join(' · ')}
      </p>}
    </div> : <p className="text-sm italic text-muted-foreground">No remark yet</p>}
    <Button asChild variant="link" size="sm" className="h-auto px-0">
      <Link to={`/counsellor-sheets?view=sheet&lead_id=${encodeURIComponent(row.id)}`}>Open lead sheet<ArrowUpRight aria-hidden /></Link>
    </Button>
  </li>;
}

function LeadPanel({ adminId, selected, team, teamReady }: {
  adminId: string; selected: Selection; team: Counsellor[]; teamReady: boolean;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [assignee, setAssignee] = useState('');
  const submitting = useRef(false);
  const metric = metrics[selected.metric];
  useEffect(() => {
    if (search === input.trim()) return;
    const timer = window.setTimeout(() => { setSearch(input.trim()); setPage(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [input, search]);
  const results = useQuery({
    ...queryOptions,
    queryKey: ['counsellor-workload-leads', adminId, selected.owner, selected.metric, search, page],
    queryFn: async ({ signal }) => {
      const data = await load<Results>({ action: 'workload_leads', assigned_to: selected.owner, metric: selected.metric,
        search, page: String(page), size: String(pageSize) }, signal);
      if (!Array.isArray(data.rows)) throw new Error('Could not load this lead list. Please try again.');
      return data;
    },
  });
  const data = results.data;
  const loading = input.trim() !== search || results.isPending || results.isFetching;
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  useEffect(() => {
    if (!data || results.isFetching || results.isError) return;
    if (page >= pages) { setSelectedIds([]); setPage(pages - 1); }
    else setSelectedIds(current => current.filter(id => data.rows.some(row => row.id === id)));
  }, [data, page, pages, results.isFetching, results.isError]);
  const assignment = useMutation({
    mutationFn: async ({ ids, to }: { ids: string[]; to: string }) => {
      const response = await fetch('/api/counsellor-sheet', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign_many', lead_ids: ids, assigned_to: to }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Assignment was not saved. Please try again.');
      return result as { assigned: number };
    },
    onSuccess: async (_, variables) => {
      setSelectedIds([]);
      setAssignee('');
      const owner = team.find(person => person.id === variables.to);
      toast({ title: `${count(variables.ids.length)} ${variables.ids.length === 1 ? 'lead assigned' : 'leads assigned'}`,
        description: `Assigned to ${owner ? displayName(owner) : 'the selected counsellor'}. All earlier remarks are kept.` });
      await Promise.all(['counsellor-workload', 'counsellor-workload-leads', 'counsellor-overview', 'counsellor-overview-leads']
        .map(key => queryClient.invalidateQueries({ queryKey: [key] })));
    },
    onError: error => toast({ title: 'Assignment not saved', description: error.message, variant: 'destructive' }),
    onSettled: () => { submitting.current = false; },
  });
  const ready = !loading && !results.isError && !!data;
  const visibleSelected = ready ? data.rows.filter(row => selectedIds.includes(row.id)).map(row => row.id) : [];
  const disabled = !ready || !teamReady || assignment.isPending;
  const owners = new Map(team.map(person => [person.id, displayName(person)]));
  const selectedAll = ready && data.rows.length > 0 && visibleSelected.length === data.rows.length;
  function changePage(next: number) {
    setSelectedIds([]);
    assignment.reset();
    setPage(next);
  }
  function assign() {
    if (disabled || submitting.current || !visibleSelected.length || !team.some(person => person.id === assignee)) return;
    submitting.current = true;
    assignment.mutate({ ids: visibleSelected, to: assignee });
  }
  return <>
    <div className="space-y-3 border-b p-4 sm:p-6">
      <div className="pr-8 [overflow-wrap:anywhere]">
        <SheetTitle className="text-xl">{metric.label}</SheetTitle>
        <SheetDescription className="mt-1">{selected.name} · Current assignments</SheetDescription>
        <p className="mt-2 text-sm text-muted-foreground">{metric.description}</p>
      </div>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search workload leads" placeholder="Name, email or mobile" className="pl-9"
            maxLength={100} value={input} disabled={assignment.isPending} onChange={event => {
              setInput(event.target.value); setSelectedIds([]); assignment.reset();
            }} />
        </div>
        <Button type="button" variant="outline" size="icon" aria-label="Refresh current lead list" disabled={loading || assignment.isPending}
          onClick={() => results.refetch()}><RefreshCw aria-hidden className={loading ? 'animate-spin' : ''} /></Button>
      </div>
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {loading ? 'Refreshing current leads…' : ready ? `${count(data.total)} ${data.total === 1 ? 'lead' : 'leads'} · Updated ${timestamp(results.dataUpdatedAt)}` : 'Lead list unavailable'}
      </p>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2 sm:px-6">
      <label className="-ml-2 flex cursor-pointer items-center gap-2 p-2 text-sm">
        <Checkbox disabled={disabled || !data?.rows.length} checked={selectedAll ? true : visibleSelected.length ? 'indeterminate' : false}
          onCheckedChange={value => setSelectedIds(value === true && ready ? data.rows.map(row => row.id) : [])} />
        Select this page only
      </label>
      <span aria-live="polite" className="text-xs text-muted-foreground">{count(visibleSelected.length)} selected</span>
    </div>
    <div key={`${page}-${search}`} className="min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-busy={loading}>
      {loading ? <p role="status" className="p-8 text-center text-sm text-muted-foreground">Loading current leads…</p>
        : results.isError ? <div className="p-4"><LoadError message={results.error.message} retry={() => results.refetch()} /></div>
          : data?.rows.length ? <ul className="divide-y">{data.rows.map(row => <LeadRow key={row.id} row={row} today={data.today}
            owner={owners.get(row.counsellor_id) || 'Counsellor unavailable'} disabled={disabled} checked={selectedIds.includes(row.id)}
            onCheckedChange={checked => setSelectedIds(current => checked ? [...new Set([...current, row.id])] : current.filter(id => id !== row.id))} />)}</ul>
            : <p className="p-8 text-center text-sm text-muted-foreground">{search ? 'No leads match this search.' : 'No leads in this group right now.'}</p>}
    </div>
    {ready && pages > 1 && <div className="flex items-center justify-between gap-2 border-t px-4 py-3 sm:px-6">
      <Button type="button" variant="outline" size="sm" disabled={page === 0 || assignment.isPending} onClick={() => changePage(page - 1)}><ChevronLeft aria-hidden />Previous</Button>
      <span className="text-sm">{page + 1} of {count(pages)}</span>
      <Button type="button" variant="outline" size="sm" disabled={page + 1 >= pages || assignment.isPending} onClick={() => changePage(page + 1)}>Next<ChevronRight aria-hidden /></Button>
    </div>}
    {selectedIds.length > 0 && <div className="space-y-2 border-t bg-muted/30 p-4 sm:px-6">
      <p className="text-sm font-semibold">Reassign {count(selectedIds.length)} selected {selectedIds.length === 1 ? 'lead' : 'leads'}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Select value={team.some(person => person.id === assignee) ? assignee : ''} onValueChange={value => { setAssignee(value); assignment.reset(); }} disabled={disabled}>
          <SelectTrigger aria-label="Choose counsellor for selected leads" className="min-w-0 flex-1"><SelectValue placeholder="Choose a counsellor" /></SelectTrigger>
          <SelectContent>{team.map(person => <SelectItem key={person.id} value={person.id}>{displayName(person)}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="button" disabled={disabled || !team.some(person => person.id === assignee) || !visibleSelected.length} onClick={assign}>
          {assignment.isPending ? 'Saving…' : 'Save assignment'}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Only selected leads on this page will move. All earlier remarks stay with the lead.</p>
      {!teamReady && <p role="status" className="text-xs text-muted-foreground">Waiting for the current counsellor list. Assignment is temporarily disabled.</p>}
      {assignment.isError && <p role="alert" className="text-sm text-destructive">{assignment.error.message} Your selection is kept.</p>}
    </div>}
  </>;
}

export function CounsellorWorkload({ adminId }: { adminId: string }) {
  const [selected, setSelected] = useState<Selection | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const workload = useQuery({
    ...queryOptions,
    queryKey: ['counsellor-workload', adminId],
    queryFn: async ({ signal }) => {
      const data = await load<Workload>({ action: 'workload' }, signal);
      if (!Array.isArray(data.counsellors)) throw new Error('Could not load current workload. Please try again.');
      return data;
    },
  });
  const team = workload.data?.counsellors ?? [];
  const ready = !!workload.data && !workload.isError && !workload.isFetching;
  const totals = teamMetrics.reduce((sum, metric) => ({ ...sum, [metric]: team.reduce((total, person) => total + Number(person[metric] || 0), 0) }), {} as Record<Metric, number>);
  const attention = totals.overdue > 0 ? `${count(totals.overdue)} follow-ups are overdue. Open the list and redistribute work if needed.`
    : totals.today > 0 ? `${count(totals.today)} follow-ups are due today. Open the list to review the next steps.`
      : totals.new > 0 ? `${count(totals.new)} assigned leads have New status. Open the list to review them.`
        : totals.undated > 0 ? `${count(totals.undated)} follow-ups need a date. Open the list to plan the next steps.`
          : 'No overdue follow-ups, follow-ups due today, New leads or missing follow-up dates.';
  const visible = team.filter(person => `${displayName(person)} ${person.email}`.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || Number(b.new) - Number(a.new) || displayName(a).localeCompare(displayName(b)));
  function show(element: HTMLButtonElement, metric: Metric, person?: Counsellor) {
    trigger.current = element;
    setSelected({ metric, owner: person?.id ?? 'all', name: person ? displayName(person) : 'All counsellors' });
  }
  function countButton(person: Counsellor, key: Metric) {
    return <button type="button" aria-haspopup="dialog" disabled={!ready}
      aria-label={`${displayName(person)}, ${metrics[key].label}, ${count(person[key])} leads`}
      onClick={event => show(event.currentTarget, key, person)}
      className="flex w-full items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait md:justify-center md:bg-transparent">
      <span className="text-xs text-muted-foreground md:hidden">{metrics[key].short}</span>
      <span className={cn('font-semibold tabular-nums underline decoration-dotted underline-offset-4', key === 'overdue' && person[key] > 0 && 'text-rose-700 dark:text-rose-300')}>
        {ready ? count(person[key]) : '—'}
      </span>
    </button>;
  }
  return <section aria-label="Current counsellor workload" className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold focus:outline-none">Needs attention now</h2>
        <p className="text-sm text-muted-foreground">Current assignments · Independent of report dates</p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={workload.isFetching} onClick={() => workload.refetch()}>
        <RefreshCw aria-hidden className={workload.isFetching ? 'animate-spin' : ''} />Refresh
      </Button>
    </div>
    {workload.isPending ? <p role="status" className="rounded-xl border p-8 text-center text-sm text-muted-foreground">Loading current workload…</p>
      : workload.isError ? <LoadError message={workload.error.message} retry={() => workload.refetch()} />
        : !team.length ? <div className="rounded-xl border bg-card p-6">
          <h3 className="font-semibold">No active counsellors yet</h3>
          <p className="mt-1 text-sm text-muted-foreground">Approve a team member and give them counsellor access to start assigning leads.</p>
        </div> : <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {attentionMetrics.map(key => {
              const metric = metrics[key];
              return <button key={key} type="button" aria-haspopup="dialog" disabled={!ready}
                aria-label={`All counsellors, ${metric.label}, ${count(totals[key])} leads`}
                onClick={event => show(event.currentTarget, key)}
                className={cn('group flex min-w-0 flex-col items-start gap-4 rounded-xl border border-transparent p-4 text-left transition-colors hover:border-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-wait sm:p-5', metric.tone)}>
                <span className="flex w-full items-start justify-between gap-2 text-sm font-medium">
                  <span>{metric.label}</span><ArrowUpRight aria-hidden size={16} className="shrink-0 opacity-60" />
                </span>
                <span className="flex items-center gap-3"><metric.icon aria-hidden size={20} className="opacity-70" />
                  <span className="text-3xl font-semibold tabular-nums">{ready ? count(totals[key]) : '—'}</span>
                </span>
              </button>;
            })}
          </div>
          <div aria-live="polite" className="space-y-1">
            <p className="text-sm">{ready ? attention : 'Refreshing current workload…'}</p>
            <p className="text-xs text-muted-foreground">{ready && <>Updated {timestamp(workload.dataUpdatedAt)} · </>}Counts can overlap. Follow-up counts exclude Enrolled and Not interested leads.</p>
          </div>
          <Collapsible open={expanded} onOpenChange={setExpanded} className="rounded-xl border bg-card">
            <CollapsibleTrigger asChild>
              <button type="button" className="flex w-full items-center justify-between gap-3 rounded-xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-5">
                <span><span className="block font-semibold">Workload by counsellor</span><span className="mt-0.5 block text-sm text-muted-foreground">{count(team.length)} counsellors · Select any count to see leads</span></span>
                <ChevronDown aria-hidden size={18} className={cn('shrink-0 transition-transform', expanded && 'rotate-180')} />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              {(team.length > 5 || filter) && <div className="border-t px-4 py-3 sm:px-5">
                <Input type="search" aria-label="Find a counsellor by name or email" placeholder="Find a counsellor" className="sm:max-w-72"
                  maxLength={100} value={filter} onChange={event => setFilter(event.target.value)} />
              </div>}
              <table className="block w-full text-sm md:table md:table-fixed">
                <thead className="hidden border-y bg-muted/50 text-muted-foreground md:table-header-group">
                  <tr><th scope="col" className="w-[28%] px-5 py-3 text-left font-medium">Counsellor</th>
                    {teamMetrics.map(key => <th scope="col" key={key} className="px-1 py-3 text-center text-xs font-medium">{key === 'assigned' ? 'Current assigned' : metrics[key].short}</th>)}
                  </tr>
                </thead>
                <tbody className="block divide-y md:table-row-group">
                  {visible.map(person => <tr key={person.id} className="grid grid-cols-2 gap-2 p-4 first:border-t md:table-row">
                    <th scope="row" className="col-span-2 pb-1 text-left font-medium md:px-5 md:py-4">
                      <div className="min-w-0 [overflow-wrap:anywhere]"><p className="font-semibold">{displayName(person)}</p>
                        {person.full_name && <p className="mt-0.5 text-xs font-normal text-muted-foreground">{person.email}</p>}
                        <Link className="mt-1 inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary hover:underline"
                          aria-label={`Open sheet for ${displayName(person)}`} to={`/counsellor-sheets?view=sheet&assigned_to=${encodeURIComponent(person.id)}`}>
                          Open sheet<ArrowUpRight size={13} aria-hidden />
                        </Link>
                      </div>
                    </th>
                    {teamMetrics.map(key => <td key={key} className="text-center md:px-1">{countButton(person, key)}</td>)}
                  </tr>)}
                </tbody>
              </table>
              {!visible.length && <p className="border-t p-6 text-center text-sm text-muted-foreground">No matching counsellor.</p>}
              <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-5">Sorted by overdue follow-ups, then New leads. “No date” means Follow up status without a date. Next 7 days starts tomorrow. Current assigned includes every status.</p>
            </CollapsibleContent>
          </Collapsible>
        </>}
    <Sheet open={!!selected} onOpenChange={open => { if (!open) setSelected(null); }}>
      <SheetContent ref={panel} tabIndex={-1} className="flex h-dvh w-full flex-col gap-0 p-0 sm:max-w-xl [&>button]:right-3 [&>button]:top-3 [&>button]:p-2"
        onOpenAutoFocus={event => { event.preventDefault(); panel.current?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={event => { event.preventDefault(); (trigger.current?.isConnected && !trigger.current.disabled ? trigger.current : heading.current)?.focus({ preventScroll: true }); }}>
        {selected && <LeadPanel key={`${selected.owner}-${selected.metric}`} adminId={adminId} selected={selected} team={team} teamReady={ready} />}
      </SheetContent>
    </Sheet>
  </section>;
}

import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight, CalendarClock, CalendarDays, ChevronLeft, ChevronRight, MessageSquareText,
  PhoneCall, RefreshCw, Search, Star, UserPlus, Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { dateError, indiaToday, reportRange, type Period, type ReportRange } from './counsellor-dates';

const metrics = [
  { key: 'assigned', label: 'Assigned', icon: Users, tone: 'bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200' },
  { key: 'contacted', label: 'Contacted', icon: PhoneCall, tone: 'bg-violet-50 text-violet-800 dark:bg-violet-950 dark:text-violet-200' },
  { key: 'interested', label: 'Interested', icon: Star, tone: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' },
  { key: 'pending', label: 'Pending follow-ups', icon: CalendarClock, tone: 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200' },
] as const;
type Metric = (typeof metrics)[number];
type Counsellor = Record<Metric['key'], number> & { id: string; full_name: string | null; email: string };
type Overview = { as_of: string; counsellors: Counsellor[] };
type Selection = { owner: string; name: string; metric: Metric };
type Student = {
  id: string;
  counsellor_id: string;
  activity_at?: string | null;
  lead: { name: string; mobile: string; email: string; city: string; course: string };
  work: { status: string; next_follow_up: string | null };
  latest_remark: { text: string; number: number | null; by: string | null; at: string | null } | null;
};
type Results = { total: number; rows: Student[]; as_of: string };

const size = 25;
const count = (n: number) => n.toLocaleString('en-IN');
const displayName = (person: Counsellor) => person.full_name?.trim() || person.email;
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const queryOptions = {
  staleTime: 0, gcTime: 0, retry: 1, refetchOnMount: true, refetchOnWindowFocus: true, refetchInterval: 60_000,
};

function dateLabel(range: ReportRange | null) {
  if (!range) return 'Current totals';
  const from = day.format(new Date(range.from));
  return range.from === range.to ? from : `${from} – ${day.format(new Date(range.to))}`;
}

function useIndiaToday() {
  const [today, setToday] = useState(() => indiaToday());
  useEffect(() => {
    const update = () => setToday(indiaToday());
    const nextMidnight = Date.parse(`${today}T00:00:00+05:30`) + 86_400_000;
    const timer = window.setTimeout(update, Math.max(1, nextMidnight - Date.now() + 50));
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [today]);
  return today;
}

function PeriodPicker({ period, today, onChange }: {
  period: Period; today: string; onChange: (next: Period) => void;
}) {
  const [draft, setDraft] = useState<ReportRange | null>(null);
  const range = reportRange(period, today);
  const error = draft ? dateError(draft, today) : '';
  function apply(value: Period) {
    onChange(value);
    setDraft(null);
  }
  return <div className="rounded-xl border bg-card px-3 py-2.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="group" aria-label="Report dates" className="flex flex-wrap gap-1">
        {(['Today', 'Yesterday', 'Last 7 days', 'Custom dates', 'Current totals'] as const).map(option => {
          const custom = option === 'Custom dates';
          const active = custom ? typeof period !== 'string' : option === period;
          return <Button key={option} type="button" size="sm" variant={active ? 'default' : 'ghost'}
            aria-pressed={active} aria-expanded={custom ? !!draft : undefined}
            onClick={() => custom ? setDraft(draft ? null : range ?? { from: today, to: today }) : apply(option)}>
            {custom && <CalendarDays aria-hidden />}{option}
          </Button>;
        })}
      </div>
      <span className="px-2 text-sm font-medium text-muted-foreground" aria-live="polite">
        {range ? `${dateLabel(range)} IST` : 'All current assignments'}
      </span>
    </div>
    {draft && <form className="mt-2 flex flex-wrap items-end gap-3 border-t px-1 py-3"
      onSubmit={event => { event.preventDefault(); if (!error) apply(draft); }}>
      <label className="grid min-w-0 flex-1 gap-1 text-sm sm:flex-none">From
        <Input type="date" required max={today} value={draft.from} className="min-w-0 sm:w-44"
          onChange={event => setDraft({ ...draft, from: event.target.value })} />
      </label>
      <label className="grid min-w-0 flex-1 gap-1 text-sm sm:flex-none">To
        <Input type="date" required min={draft.from || undefined} max={today} value={draft.to} className="min-w-0 sm:w-44"
          onChange={event => setDraft({ ...draft, to: event.target.value })} />
      </label>
      <div className="flex w-full gap-1 sm:w-auto">
        <Button type="submit" disabled={!!error}>Apply dates</Button>
        <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
      </div>
      {error && <p role="alert" className="w-full text-sm text-destructive">{error}</p>}
    </form>}
  </div>;
}

async function load<T>(params: Record<string, string>, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/counsellor-sheet?${new URLSearchParams(params)}`, {
    signal, credentials: 'same-origin', cache: 'no-store',
  });
  if (!response.ok) throw new Error('Could not load counsellor data');
  return response.json();
}

function LoadError({ retry }: { retry: () => void }) {
  return <div role="alert" className="flex items-center gap-3 rounded-xl border p-4 text-sm">
    Couldn’t load this view. <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
  </div>;
}

function StudentRow({ row, today, owner, metric, historicalPending }: {
  row: Student; today: string; owner?: string; metric: Metric; historicalPending: boolean;
}) {
  const { lead, work, latest_remark: remark } = row;
  const eventLabel = metric.key === 'interested' ? 'Marked interested' : metric.label;
  const due = work.next_follow_up;
  const open = !['Enrolled', 'Not interested'].includes(work.status);
  const followUp = !open ? null : !due || !Number.isFinite(Date.parse(due)) ? (work.status === 'Follow up' ? 'Follow-up date needed' : null)
    : historicalPending ? `Due ${day.format(new Date(due))}`
      : due === today ? 'Due today' : `${due < today ? 'Overdue' : 'Follow up'} · ${day.format(new Date(due))}`;
  return <li className="space-y-2.5 px-4 py-5 [overflow-wrap:anywhere] sm:px-6">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-semibold">{lead.name || 'Unnamed student'}</h3>
        {owner && <p className="text-sm text-muted-foreground">Counsellor · {owner}</p>}
      </div>
      <span className="rounded-md bg-muted px-2 py-1 text-xs font-semibold">
        {row.activity_at && 'Now · '}{work.status}
      </span>
    </div>
    {row.activity_at && <p className="text-sm font-medium">
      {eventLabel} · {day.format(new Date(row.activity_at))}, {time.format(new Date(row.activity_at))} IST
    </p>}
    <div className="text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-primary">
        {lead.mobile && <a className="hover:underline" href={`tel:${lead.mobile}`}>{lead.mobile}</a>}
        {lead.email && <a className="hover:underline" href={`mailto:${lead.email}`}>{lead.email}</a>}
      </div>
      <p className="text-muted-foreground">{[lead.course, lead.city].filter(Boolean).join(' · ')}</p>
    </div>
    {followUp && <p className={cn('flex items-center gap-1.5 text-sm font-medium',
      !due || due <= today ? 'text-amber-800 dark:text-amber-300' : 'text-muted-foreground')}>
      <CalendarClock size={15} aria-hidden />{followUp}
    </p>}
    {remark ? <div className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <MessageSquareText size={14} aria-hidden />{remark.number ? 'Latest remark' : 'Earlier note'}
      </div>
      <p className="whitespace-pre-wrap">{remark.text}</p>
      {(remark.by || remark.at) && <p className="text-xs text-muted-foreground">
        {[remark.by, remark.at && `${day.format(new Date(remark.at))}, ${time.format(new Date(remark.at))} IST`].filter(Boolean).join(' · ')}
      </p>}
    </div> : <p className="text-sm italic text-muted-foreground">No remark yet</p>}
  </li>;
}

function LeadPanel({ adminId, selected, team, range, today }: {
  adminId: string; selected: Selection; team: Counsellor[]; range: ReportRange | null; today: string;
}) {
  const { owner, name, metric } = selected;
  const historicalPending = metric.key === 'pending' && !!range && range.to < today;
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => {
    if (search === input.trim()) return;
    const timer = window.setTimeout(() => { setSearch(input.trim()); setPage(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [input, search]);
  const results = useQuery({
    ...queryOptions,
    queryKey: ['counsellor-overview-leads', adminId, range, owner, metric.key, search, page],
    queryFn: ({ signal }) => load<Results>({
      action: 'overview_leads', ...range, assigned_to: owner, metric: metric.key, search, page: String(page), size: String(size),
    }, signal),
  });
  const data = results.data;
  const loading = search !== input.trim() || results.isPending;
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / size));
  useEffect(() => {
    if (data && page >= pages) setPage(pages - 1);
  }, [data, page, pages]);
  const owners = new Map(team.map(person => [person.id, displayName(person)]));
  return <>
    <div className="space-y-3 border-b p-4 sm:p-6">
      <div className="pr-8 [overflow-wrap:anywhere]">
        <SheetTitle className="text-xl">{metric.label}</SheetTitle>
        <SheetDescription>{name} · {metric.key === 'pending' && range
          ? `As of ${day.format(new Date(range.to))} IST` : dateLabel(range)}</SheetDescription>
      </div>
      <div className="relative">
        <Search aria-hidden size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label="Search matching leads" placeholder="Name, email or mobile"
          className="pl-9" maxLength={100} value={input} onChange={event => setInput(event.target.value)} />
      </div>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {loading ? 'Finding leads…' : !results.isError && data &&
          `${count(data.total)} ${data.total === 1 ? 'lead' : 'leads'} · ${metric.key === 'pending' ? 'Oldest due date first' : range ? 'Latest activity first' : 'Newest first'}`}
      </p>
    </div>
    <div key={JSON.stringify([page, search])} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {!loading && (results.isError ? <LoadError retry={() => results.refetch()} /> : data && (
        data.rows.length ? <ul className="divide-y">{data.rows.map(row =>
          <StudentRow key={`${row.counsellor_id}-${row.id}`} row={row} today={today} metric={metric}
            historicalPending={historicalPending} owner={owner === 'all' ? owners.get(row.counsellor_id) : undefined} />
        )}</ul> : <p className="px-4 py-12 text-center text-sm text-muted-foreground">
          {search ? 'No students match this search.' : range ? 'No matching leads for these dates.' : 'No leads in this group right now.'}
        </p>
      ))}
    </div>
    {!loading && !results.isError && pages > 1 && <footer className="flex items-center justify-between border-t p-4">
      <Button variant="outline" size="sm" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft />Previous</Button>
      <span className="text-sm">{page + 1} of {pages}</span>
      <Button variant="outline" size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next<ChevronRight /></Button>
    </footer>}
  </>;
}

export function CounsellorTeamOverview({ adminId, period, setPeriod }: {
  adminId: string; period: Period; setPeriod: (next: Period) => void;
}) {
  const today = useIndiaToday();
  const range = reportRange(period, today);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [filter, setFilter] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const overview = useQuery({
    ...queryOptions,
    queryKey: ['counsellor-overview', adminId, range],
    queryFn: async ({ signal }) => {
      const data = await load<Overview>({ action: 'overview', ...range }, signal);
      if (!Array.isArray(data.counsellors)) throw new Error('Overview unavailable');
      return data;
    },
  });
  const team = overview.data?.counsellors ?? [];
  const visible = team.filter(person =>
    `${displayName(person)} ${person.email}`.toLowerCase().includes(filter.toLowerCase().trim())
  ).sort((a, b) => b.pending - a.pending || displayName(a).localeCompare(displayName(b)));
  function show(element: HTMLButtonElement, metric: Metric, person?: Counsellor) {
    trigger.current = element;
    setSelected({ metric, owner: person?.id ?? 'all', name: person ? displayName(person) : 'All counsellors' });
  }

  return <section aria-label="Team overview" className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="font-semibold text-lg">Team overview</h2>
        <p className="text-sm text-muted-foreground">{range ? 'Counsellor activity' : 'Current assignments from All Leads'}{overview.data && !overview.isError &&
          <> · Updated {time.format(overview.dataUpdatedAt)} IST</>}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={overview.isFetching} onClick={() => overview.refetch()}>
          <RefreshCw className={overview.isFetching ? 'animate-spin' : ''} />Refresh
        </Button>
        <Button asChild><Link to="/all-leads"><UserPlus />Assign leads</Link></Button>
      </div>
    </div>
    <PeriodPicker period={period} today={today} onChange={setPeriod} />
    {overview.isPending ? <p role="status" className="py-8 text-center text-muted-foreground">Loading counsellors…</p>
      : overview.isError ? <LoadError retry={() => overview.refetch()} />
      : !team.length ? <div className="rounded-xl border bg-card p-8 text-center">
        <h3 className="font-semibold">No counsellors yet</h3>
        <p className="mt-1 text-sm text-muted-foreground">Give a team member counsellor access to start assigning leads.</p>
      </div> : <>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {metrics.map(metric => {
            const amount = team.reduce((sum, person) => sum + Number(person[metric.key]), 0);
            return <button key={metric.key} type="button" aria-haspopup="dialog"
              aria-label={`All counsellors, ${metric.label}, ${count(amount)}`}
              onClick={event => show(event.currentTarget, metric)}
              className="group flex flex-col justify-between gap-3 rounded-xl border bg-card p-3 text-left transition-colors hover:border-primary/50 sm:p-4">
              <span className="flex w-full items-center justify-between gap-1 text-sm font-medium">
                {metric.label}<ArrowUpRight size={16} aria-hidden className="shrink-0 text-muted-foreground group-hover:text-primary" />
              </span>
              <span className="flex items-center gap-2.5 text-2xl font-semibold tabular-nums sm:text-3xl">
                <span className={cn('rounded-lg p-2', metric.tone)}><metric.icon aria-hidden size={18} /></span>
                {count(amount)}
              </span>
            </button>;
          })}
        </div>
        <div className="rounded-xl border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5">
            <div>
              <h3 className="font-semibold">By counsellor</h3>
              <p className="text-sm text-muted-foreground">
                {range || team.some(person => Number(person.assigned) > 0)
                  ? 'Select a count to see the leads and their latest remarks.'
                  : 'No leads assigned yet. Choose Assign leads, select students, then choose Assign / change counsellor.'}
              </p>
              {range && <p className="text-sm text-muted-foreground">
                Pending includes overdue follow-ups still open {range.to === today ? 'today' : `on ${day.format(new Date(range.to))}`}.
              </p>}
            </div>
            {(team.length > 5 || filter) && <Input type="search" aria-label="Find a counsellor" placeholder="Find a counsellor"
              className="sm:max-w-60" value={filter} onChange={event => setFilter(event.target.value)} />}
          </div>
          <table className="block w-full text-sm md:table md:table-fixed">
            <thead className="hidden border-y bg-muted/60 text-muted-foreground md:table-header-group">
              <tr>
                <th scope="col" className="w-[32%] px-5 py-3 text-left font-medium">Counsellor</th>
                {metrics.map(metric => <th scope="col" key={metric.key} className="px-1 py-3 font-medium">{metric.label}</th>)}
              </tr>
            </thead>
            <tbody className="block divide-y md:table-row-group">
              {visible.map(person => (
                <tr key={person.id} className="grid grid-cols-2 gap-2 p-4 first:border-t md:table-row">
                  <th scope="row" className="col-span-2 text-left font-medium md:px-5 md:py-4">
                    <div className="flex items-center gap-3">
                      <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent font-semibold text-primary">
                        {displayName(person).split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase()}
                      </span>
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <div className="font-semibold">{displayName(person)}</div>
                        {person.full_name && <div className="text-xs font-normal text-muted-foreground">{person.email}</div>}
                      </div>
                    </div>
                  </th>
                  {metrics.map(metric => {
                    const value = person[metric.key];
                    return <td key={metric.key} className="text-center md:px-2">
                      <button type="button" aria-haspopup="dialog" aria-label={`${displayName(person)}, ${metric.label}, ${count(value)}`}
                        onClick={event => show(event.currentTarget, metric, person)}
                        className={cn('min-h-11 w-full min-w-16 rounded-lg p-2 text-base font-semibold tabular-nums hover:underline underline-offset-4 md:w-auto',
                          value ? metric.tone : 'bg-muted/40 text-muted-foreground hover:bg-muted')}>
                        <span className="block text-xs font-medium md:hidden">{metric.label}</span>
                        {count(value)}
                      </button>
                    </td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && <p className="p-6 text-center text-sm text-muted-foreground">No matching counsellor.</p>}
          <details className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">
            <summary className="cursor-pointer font-medium">How are leads counted?</summary>
            <div className="mt-3 space-y-1.5">
              {range ? <>
                <p><strong>Assigned</strong> counts leads assigned to the counsellor during these dates, including reassignments.</p>
                <p><strong>Contacted</strong> counts leads where the counsellor logged a contact or changed the status to anything except New. Editing a remark or date alone does not count.</p>
                <p><strong>Interested</strong> counts leads the counsellor marked Interested during these dates.</p>
                <p>Each lead counts once per counsellor in each column. When two counsellors work on the same lead, each gets credit. Dates use Indian time.</p>
              </> : <>
                <p><strong>Assigned</strong> includes all leads currently with that counsellor. Reassigning a lead moves it and keeps its remarks.</p>
                <p><strong>Contacted</strong> counts leads that have moved past New. <strong>Interested</strong> counts leads currently marked Interested.</p>
              </>}
              <p><strong>Pending follow-ups</strong> are open at the end of the selected period, due by then or marked Follow up without a date. Enrolled and Not interested leads are excluded.</p>
              <p>One lead can appear in several columns. Team totals include all counsellors, even when you search by name.</p>
            </div>
          </details>
        </div>
      </>}
    <Sheet open={!!selected} onOpenChange={open => { if (!open) setSelected(null); }}>
      <SheetContent ref={panel} className="flex h-dvh w-full flex-col gap-0 p-0 sm:max-w-xl [&>button]:right-3 [&>button]:top-3 [&>button]:p-2"
        onOpenAutoFocus={event => { event.preventDefault(); panel.current?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
        {selected && <LeadPanel key={range?.to} adminId={adminId} selected={selected} team={team} range={range} today={today} />}
      </SheetContent>
    </Sheet>
  </section>;
}

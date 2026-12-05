import { memo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, BarChart3, Download } from 'lucide-react';
import { AreaChart, Area, CartesianGrid, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { api } from '@/integrations/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { crmDate, exportCrmCsv } from './admissions-display';

const GROUPS = { source: 'Source', course: 'Course', stage: 'Pipeline stage', city: 'City', state: 'State' };
const APPLICATION_STAGES: Record<string, string> = {
  submitted: 'Submitted', in_review: 'In review', needs_documents: 'Documents pending',
  offered: 'Offer made', enrolled: 'Enrolled', closed: 'Closed',
};
type Report = {
  leads: number; enrolled: number; hot: number; activities: number;
  groups: { label: string; leads: number; enrolled: number }[];
  trend: { date: string; leads: number }[];
  applications: { status: string; total: number }[];
};

export function AnalyticsReportingModule() {
  const [days, setDays] = useState(30);
  const [dimension, setDimension] = useState<keyof typeof GROUPS>('source');
  const [page, setPage] = useState(0);
  const report = useQuery<Report>({
    queryKey: ['crm-report', days, dimension],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.functions.invoke('crm-analytics', { body: { days, dimension }, signal });
      if (error) throw error;
      return data;
    },
  });
  const data = report.data;
  const percentage = (n: number, total: number) => total ? `${(n / total * 100).toFixed(1)}%` : '—';

  function download() {
    if (!data) return;
    exportCrmCsv(`crm-${dimension}-${days}d.csv`, [
      [GROUPS[dimension], 'New leads', 'Currently enrolled', 'Enrollment rate'],
      ...data.groups.map((row) => [row.label, row.leads, row.enrolled, percentage(row.enrolled, row.leads)]),
      ['Total', data.leads, data.enrolled, percentage(data.enrolled, data.leads)],
    ]);
  }

  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <Button variant="ghost" size="sm" className="-ml-2" asChild><Link to="/crm"><ArrowLeft className="mr-2 size-4" /> CRM</Link></Button>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><BarChart3 className="size-5 text-primary" /> Analytics & Reporting</h1>
          <p className="mt-1 text-sm text-muted-foreground">New CRM leads and their current enrollment stages. Dates use IST.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Report period" className="h-10 rounded-md border bg-background px-3 text-sm" value={days} onChange={(event) => { setDays(Number(event.target.value)); setPage(0); }}>
            {[7, 30, 90].map((value) => <option key={value} value={value}>Last {value} days</option>)}
          </select>
          <Button variant="outline" onClick={download} disabled={!data?.groups.length}><Download className="mr-2 size-4" /> Export CSV</Button>
        </div>
      </header>
      {report.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading report…</p>}
      {report.isError && <p role="alert" className="text-sm text-destructive">Could not load the CRM report. <Button variant="link" onClick={() => report.refetch()}>Retry</Button></p>}
      {data && <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ['New leads', data.leads.toLocaleString()], ['Currently enrolled', data.enrolled.toLocaleString()],
            ['Enrollment rate', percentage(data.enrolled, data.leads)], ['Activities logged', data.activities.toLocaleString()],
          ].map(([label, value]) => <Card key={label} className="p-4"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{value}</p></Card>)}
        </div>
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <Card>
            <CardHeader><CardTitle className="text-base">Lead trend</CardTitle></CardHeader>
            <CardContent>
              {data.leads === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No CRM leads received in this period.</p> :
                <div aria-label="Daily counts of new CRM leads">
                  <ResponsiveContainer width="100%" height={215}>
                    <AreaChart data={data.trend}><CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border" /><XAxis dataKey="date" tickFormatter={(date) => crmDate(date).split(' ').slice(0, 2).join(' ')} tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} width={35} tick={{ fontSize: 11 }} /><Tooltip labelFormatter={crmDate} /><Area type="monotone" name="New leads" dataKey="leads" stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.16} /></AreaChart>
                  </ResponsiveContainer>
                </div>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="text-base">Application stages</CardTitle></CardHeader>
            <CardContent>
              {data.applications.length ? <dl className="space-y-2 text-sm">
                {data.applications.map(({ status, total }) => <div key={status} className="flex justify-between gap-2 border-b pb-2 last:border-0"><dt>{APPLICATION_STAGES[status] || status}</dt><dd className="font-medium tabular-nums">{total.toLocaleString()}</dd></div>)}
              </dl> : <p className="py-8 text-center text-sm text-muted-foreground">No applications received in this period.</p>}
            </CardContent>
          </Card>
        </div>
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <h2 className="font-semibold">Lead breakdown</h2>
            <select aria-label="Group leads by" className="h-10 rounded-md border bg-background px-3 text-sm" value={dimension} onChange={(event) => { setDimension(event.target.value as keyof typeof GROUPS); setPage(0); }}>
              {Object.entries(GROUPS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {data.groups.length ? <>
            <Table>
              <TableHeader><TableRow><TableHead>{GROUPS[dimension]}</TableHead><TableHead className="text-right">Leads</TableHead><TableHead className="text-right">Enrolled</TableHead><TableHead className="text-right">Enrollment rate</TableHead></TableRow></TableHeader>
              <TableBody>{data.groups.slice(page * 20, page * 20 + 20).map((row, index) => <TableRow key={`${row.label}-${index}`}><TableCell className="break-words font-medium">{row.label}</TableCell><TableCell className="text-right tabular-nums">{row.leads.toLocaleString()}</TableCell><TableCell className="text-right tabular-nums">{row.enrolled.toLocaleString()}</TableCell><TableCell className="text-right tabular-nums">{percentage(row.enrolled, row.leads)}</TableCell></TableRow>)}</TableBody>
            </Table>
            {data.groups.length > 20 && <div className="flex items-center justify-between gap-2 border-t p-3 text-sm text-muted-foreground">
              <span>{page * 20 + 1}–{Math.min(page * 20 + 20, data.groups.length)} of {data.groups.length}</span>
              <div className="flex gap-2"><Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button size="sm" variant="outline" disabled={page * 20 + 20 >= data.groups.length} onClick={() => setPage(page + 1)}>Next</Button></div>
            </div>}
          </> : <p className="p-4 text-sm text-muted-foreground">No groups to report for this period.</p>}
        </Card>
      </>}
    </main>
  );
}

export default memo(AnalyticsReportingModule);

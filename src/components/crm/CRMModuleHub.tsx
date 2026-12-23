import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight, BarChart3, Bot, ClipboardList, CreditCard, Inbox, Megaphone,
  MessageSquare, Settings2, Target, Users, Workflow,
} from 'lucide-react';
import { api } from '@/integrations/api/client';
import { Button } from '@/components/ui/button';

const sections = [
  { name: 'Admissions', modules: [
    ['Enquiry inbox', 'Bring enquiries into the admissions pipeline.', '/crm/inbox', Inbox],
    ['Lead management', 'Manage contacts, ownership, stages and follow-ups.', '/crm/lead-management', Users],
    ['Applications', 'Review submissions, check documents and track decisions.', '/crm/application-management', ClipboardList],
    ['Fees and billing', 'Create invoices and record payments received.', '/crm/payment-billing', CreditCard],
  ] },
  { name: 'Engagement', modules: [
    ['Marketing automation', 'Plan outreach and manage campaigns.', '/crm/marketing-automation', Megaphone],
    ['Omnichannel campaigns', 'Manage email, SMS and WhatsApp outreach.', '/crm/omnichannel', MessageSquare],
    ['Funnel campaigns', 'Track campaign engagement and follow-up.', '/crm/funnel-campaigns', Target],
    ['Workflow automation', 'Set rules for assignments and follow-up tasks.', '/crm/workflow-automation', Workflow],
  ] },
  { name: 'Operations', modules: [
    ['Counsellor overview', 'See assigned leads, pending follow-ups and the latest remarks.', '/counsellor-sheets?view=team', Users],
    ['Analytics and reporting', 'Review enquiry sources, stages and outcomes.', '/crm/analytics-reporting', BarChart3],
    ['CRM assistant', 'Review lead scores, call notes and follow-up drafts.', '/crm/ai-features', Bot],
    ['CRM settings', 'Configure your admissions pipeline and CRM fields.', '/crm/crm-settings', Settings2],
  ] },
] as const;

export function CRMModuleHub({ mobile = false }: { mobile?: boolean }) {
  const metrics = useQuery({
    queryKey: ['crm-overview-counts'],
    queryFn: async () => {
      const [contacts, unassigned, tasks] = await Promise.all([
        api.from('crm_contacts').select('id', { count: 'exact', head: true }),
        api.from('crm_contacts').select('id', { count: 'exact', head: true }).is('assigned_to', null),
        api.from('crm_tasks').select('id', { count: 'exact', head: true }).neq('status', 'completed'),
      ]);
      const error = contacts.error || unassigned.error || tasks.error;
      if (error) throw error;
      return [contacts.count, unassigned.count, tasks.count];
    },
  });

  const summary = [
    ['Contacts', '/crm/lead-management/contacts'],
    ['Unassigned contacts', null],
    ['Open tasks', '/crm/lead-management/tasks'],
  ];

  return (
    <section className="mx-auto max-w-6xl space-y-7 px-3 py-4 sm:px-6 sm:py-7">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{mobile ? 'Mobile CRM' : 'Admissions CRM'}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Manage enquiries, counselling and applications.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link to="/crm/lead-management/tasks">Follow-ups</Link></Button>
          <Button asChild><Link to="/crm/inbox">Enquiry inbox</Link></Button>
        </div>
      </header>

      <div className="grid grid-cols-3 divide-x rounded-lg border">
        {summary.map(([label, route], index) => {
          const contents = <>
            <p className="text-xs text-muted-foreground sm:text-sm">{label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">
              {metrics.isPending ? '…' : metrics.data?.[index]?.toLocaleString('en-IN') ?? '—'}
            </p>
          </>;
          return route
            ? <Link key={label} to={route} className="p-3 hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 sm:p-4">{contents}</Link>
            : <div key={label} className="p-3 sm:p-4">{contents}</div>;
        })}
      </div>
      {metrics.isError && <p className="text-sm text-destructive" role="alert">
        Could not load CRM counts. <button className="underline" onClick={() => metrics.refetch()}>Retry</button>
      </p>}

      {sections.map(({ name, modules }) => (
        <section key={name} className="space-y-2">
          <h2 className="text-sm font-semibold">{name}</h2>
          <div className={mobile ? 'grid gap-2 sm:grid-cols-2' : 'grid gap-2 sm:grid-cols-2 lg:grid-cols-4'}>
            {modules.map(([title, description, route, Icon]) => (
              <Link key={route} to={route} className="flex min-h-20 items-start gap-3 rounded-lg border bg-card p-3 transition-colors hover:border-primary/50 hover:bg-muted/20 focus-visible:outline focus-visible:outline-2">
                <Icon aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-primary" />
                <span className="flex-1">
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
                </span>
                <ArrowUpRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      ))}
    </section>
  );
}

import { memo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CreditCard, Download, Plus } from 'lucide-react';
import { api } from '@/integrations/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { crmDate, exportCrmCsv, formatFee, todayInIndia } from './admissions-display';

type Receipt = { id: string; amount: number; method: string; reference: string; date: string };
type Invoice = {
  id: string; student: string; purpose: string; application_id: string | null;
  amount: number; due_date: string; payments: Receipt[];
};
const METHODS = ['UPI', 'Bank transfer', 'Cash', 'Card', 'Cheque', 'Other'];
const STATUSES = { paid: 'Paid', overdue: 'Overdue', partial: 'Part paid', open: 'Open' };
const invoiceNumber = (id: string) => `INV-${id.slice(0, 8).toUpperCase()}`;
const paidAmount = (invoice: Invoice) => invoice.payments.reduce((total, receipt) => total + receipt.amount, 0);
const balance = (invoice: Invoice) => invoice.amount - paidAmount(invoice);
const statusOf = (invoice: Invoice) => balance(invoice) === 0 ? 'paid'
  : invoice.due_date < todayInIndia() ? 'overdue' : paidAmount(invoice) > 0 ? 'partial' : 'open';

export function PaymentBillingModule() {
  const [query] = useSearchParams();
  const applicationId = query.get('application') || '';
  const [tab, setTab] = useState('invoices');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [draft, setDraft] = useState(() => applicationId ? crypto.randomUUID() : '');
  const [paymentDraft, setPaymentDraft] = useState<{ id: string; invoice: Invoice } | null>(null);
  const [method, setMethod] = useState('UPI');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');

  const billing = useQuery<Invoice[]>({
    queryKey: ['crm-fee-invoices'],
    queryFn: async ({ signal }) => {
      const invoices: Invoice[] = [];
      for (let offset = 0; ; offset += 200) {
        const { data, error } = await api.functions.invoke('crm-fees', { body: { action: 'list', offset }, signal });
        if (error) throw error;
        invoices.push(...data.invoices);
        if (!data.has_more) return invoices;
      }
    },
  });

  const linkedApplication = useQuery({
    enabled: Boolean(applicationId),
    queryKey: ['crm-fee-application', applicationId],
    queryFn: async () => {
      const { data, error } = await api.from('form_submissions').select('submission_data').eq('id', applicationId).single();
      if (error) throw error;
      return data?.submission_data;
    },
  });

  const invoices = billing.data || [];
  const payments = invoices.flatMap((invoice) => invoice.payments.map((receipt) => ({ ...receipt, invoice })))
    .sort((a, b) => b.date.localeCompare(a.date));
  const term = search.trim().toLowerCase();
  const visibleInvoices = invoices.filter((invoice) => (!status || statusOf(invoice) === status) &&
    [invoiceNumber(invoice.id), invoice.student, invoice.purpose].some((value) => value.toLowerCase().includes(term)));
  const visiblePayments = payments.filter(({ invoice, reference, method: paymentMethod }) =>
    [invoiceNumber(invoice.id), invoice.student, reference, paymentMethod].some((value) => value.toLowerCase().includes(term)));

  async function submit(event: FormEvent<HTMLFormElement>, action: 'create' | 'record-payment') {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setActionError('');
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const body = action === 'create'
      ? { ...fields, action, id: draft, application_id: applicationId || null }
      : { ...fields, action, id: paymentDraft?.invoice.id, payment_id: paymentDraft?.id };
    try {
      const { error } = await api.functions.invoke('crm-fees', { body });
      if (error) throw error;
      setMessage(action === 'create' ? 'Invoice created.' : 'Payment recorded.');
      setDraft('');
      setPaymentDraft(null);
      await billing.refetch();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to save the fee record.');
    } finally {
      setSaving(false);
    }
  }

  function download() {
    if (tab === 'payments') {
      exportCrmCsv('crm-fee-receipts.csv', [['Receipt', 'Invoice', 'Student', 'Amount (INR)', 'Method', 'Reference', 'Received'],
        ...visiblePayments.map((payment) => [payment.id, invoiceNumber(payment.invoice.id), payment.invoice.student,
          (payment.amount / 100).toFixed(2), payment.method, payment.reference, payment.date])]);
    } else {
      exportCrmCsv('crm-fee-invoices.csv', [['Invoice', 'Student', 'Fee', 'Amount (INR)', 'Paid (INR)', 'Outstanding (INR)', 'Due', 'Status'],
        ...visibleInvoices.map((invoice) => [invoiceNumber(invoice.id), invoice.student, invoice.purpose, (invoice.amount / 100).toFixed(2),
          (paidAmount(invoice) / 100).toFixed(2), (balance(invoice) / 100).toFixed(2), invoice.due_date, STATUSES[statusOf(invoice)]])]);
    }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to="/crm"><ArrowLeft className="mr-2 size-4" /> CRM</Link></Button>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><CreditCard className="size-5 text-primary" /> Payment & Billing</h1>
          <p className="mt-1 text-sm text-muted-foreground">Create fee invoices and record payments confirmed by your team.</p>
        </div>
        <Button onClick={() => { setActionError(''); setDraft(crypto.randomUUID()); }}><Plus className="mr-2 size-4" /> Create invoice</Button>
      </header>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      {billing.isError ? <p role="alert" className="text-sm text-destructive">Could not load the fee ledger. <Button variant="link" onClick={() => billing.refetch()}>Retry</Button></p>
        : billing.isLoading ? <p role="status" className="text-sm text-muted-foreground">Loading fee ledger…</p>
        : <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ['Invoiced', invoices.reduce((sum, invoice) => sum + invoice.amount, 0)],
              ['Collected', payments.reduce((sum, payment) => sum + payment.amount, 0)],
              ['Outstanding', invoices.reduce((sum, invoice) => sum + balance(invoice), 0)],
              ['Overdue', invoices.filter((invoice) => statusOf(invoice) === 'overdue').reduce((sum, invoice) => sum + balance(invoice), 0)],
            ].map(([label, value]) => <Card key={label} className="p-4">
              <p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 break-words text-xl font-semibold tabular-nums">{formatFee(Number(value))}</p>
            </Card>)}
          </div>
          <Tabs value={tab} onValueChange={(next) => { setTab(next); setSearch(''); }} className="space-y-3">
            <TabsList className="h-auto flex-wrap justify-start"><TabsTrigger value="invoices">Invoices</TabsTrigger><TabsTrigger value="payments">Payments</TabsTrigger><TabsTrigger value="gateway">Online collection</TabsTrigger></TabsList>
            {tab !== 'gateway' && <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Search fee records" className="w-full sm:max-w-xs" placeholder={tab === 'payments' ? 'Search student, receipt reference or invoice' : 'Search invoice, student or fee'} value={search} onChange={(event) => setSearch(event.target.value)} />
              {tab === 'invoices' && <select aria-label="Invoice status" className="h-10 rounded-md border bg-background px-3 text-sm" value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="">All statuses</option>{Object.entries(STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>}
              <Button variant="outline" disabled={tab === 'payments' ? visiblePayments.length === 0 : visibleInvoices.length === 0} onClick={download}><Download className="mr-2 size-4" /> Export CSV</Button>
            </div>}
            <TabsContent value="invoices">
              {!visibleInvoices.length ? <Card className="p-8 text-center text-sm text-muted-foreground">{invoices.length ? 'No matching invoices.' : 'Create an invoice to track a student’s fees.'}</Card> : <Card>
                <Table><TableHeader><TableRow><TableHead>Invoice</TableHead><TableHead>Student</TableHead><TableHead>Due</TableHead><TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Balance</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader>
                  <TableBody>{visibleInvoices.map((invoice) => <TableRow key={invoice.id}>
                    <TableCell className="whitespace-nowrap font-medium">{invoiceNumber(invoice.id)}</TableCell><TableCell><div>{invoice.student}</div><div className="text-xs text-muted-foreground">{invoice.purpose}</div></TableCell>
                    <TableCell className="whitespace-nowrap">{crmDate(invoice.due_date)}</TableCell><TableCell className="text-right tabular-nums">{formatFee(invoice.amount)}</TableCell><TableCell className="text-right tabular-nums">{formatFee(balance(invoice))}</TableCell>
                    <TableCell><Badge variant={statusOf(invoice) === 'overdue' ? 'destructive' : 'outline'}>{STATUSES[statusOf(invoice)]}</Badge></TableCell>
                    <TableCell className="text-right">{balance(invoice) > 0 && <Button size="sm" variant="outline" onClick={() => { setActionError(''); setMethod('UPI'); setPaymentDraft({ id: crypto.randomUUID(), invoice }); }}>Record payment</Button>}</TableCell>
                  </TableRow>)}</TableBody>
                </Table>
              </Card>}
            </TabsContent>
            <TabsContent value="payments">
              {!visiblePayments.length ? <Card className="p-8 text-center text-sm text-muted-foreground">{payments.length ? 'No matching payments.' : 'Recorded payments will appear here.'}</Card> : <Card>
                <Table><TableHeader><TableRow><TableHead>Invoice</TableHead><TableHead>Student</TableHead><TableHead>Received</TableHead><TableHead>Method</TableHead><TableHead>Reference</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
                  <TableBody>{visiblePayments.map((payment) => <TableRow key={payment.id}><TableCell>{invoiceNumber(payment.invoice.id)}</TableCell><TableCell>{payment.invoice.student}</TableCell><TableCell>{crmDate(payment.date)}</TableCell><TableCell>{payment.method}</TableCell><TableCell className="break-all">{payment.reference || '—'}</TableCell><TableCell className="text-right tabular-nums">{formatFee(payment.amount)}</TableCell></TableRow>)}</TableBody>
                </Table>
              </Card>}
            </TabsContent>
            <TabsContent value="gateway"><Card className="space-y-1 p-5"><h2 className="font-semibold">Online payments require a gateway</h2><p className="text-sm text-muted-foreground">No payment gateway is connected to this CRM. Use the fee ledger to record payments received through your existing collection process.</p></Card></TabsContent>
          </Tabs>
        </>}
      <Dialog open={Boolean(draft)} onOpenChange={(open) => { if (!open && !saving) setDraft(''); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create fee invoice</DialogTitle><DialogDescription>{applicationId ? 'This invoice will be linked to the selected application.' : 'Set the student, fee amount and due date.'}</DialogDescription></DialogHeader>
          <form className="space-y-3" onSubmit={(event) => submit(event, 'create')}>
            <label className="grid gap-1.5 text-sm font-medium">Student name
              <Input key={linkedApplication.data ? 'linked' : 'manual'} name="student" maxLength={255} required defaultValue={linkedApplication.data?.name || linkedApplication.data?.full_name || ''} />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">Fee description<Input name="purpose" required maxLength={255} placeholder="e.g. Application fee" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1.5 text-sm font-medium">Amount (₹)<Input name="amount" inputMode="decimal" placeholder="0.00" required pattern="[0-9]{1,8}(\.[0-9]{1,2})?" /></label>
              <label className="grid gap-1.5 text-sm font-medium">Due date<Input name="due_date" type="date" required defaultValue={todayInIndia()} /></label>
            </div>
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <Button disabled={saving}>{saving ? 'Saving…' : 'Create invoice'}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(paymentDraft)} onOpenChange={(open) => { if (!open && !saving) setPaymentDraft(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record received payment</DialogTitle><DialogDescription>{paymentDraft && `${invoiceNumber(paymentDraft.invoice.id)} · ${formatFee(balance(paymentDraft.invoice))} outstanding`}</DialogDescription></DialogHeader>
          <form className="space-y-3" onSubmit={(event) => submit(event, 'record-payment')}>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1.5 text-sm font-medium">Amount (₹)<Input name="amount" inputMode="decimal" required pattern="[0-9]{1,8}(\.[0-9]{1,2})?" defaultValue={paymentDraft ? (balance(paymentDraft.invoice) / 100).toFixed(2) : ''} /></label>
              <label className="grid gap-1.5 text-sm font-medium">Received date<Input name="date" type="date" required defaultValue={todayInIndia()} max={todayInIndia()} /></label>
            </div>
            <label className="grid gap-1.5 text-sm font-medium">Method<select name="method" className="h-10 rounded-md border bg-background px-3 text-sm" value={method} onChange={(event) => setMethod(event.target.value)}>{METHODS.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label className="grid gap-1.5 text-sm font-medium">Receipt reference<Input name="reference" required={method !== 'Cash'} maxLength={160} /></label>
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <Button disabled={saving}>{saving ? 'Recording…' : 'Record payment'}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}

export default memo(PaymentBillingModule);

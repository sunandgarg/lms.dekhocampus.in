import { useEffect, useState } from 'react';
import { api } from '@/integrations/api/client';
import { partnerResponseView } from '@/lib/partnerResponseView.mjs';

export function PartnerResponse({ status, response }: { status?: string; response?: unknown }) {
  const result = partnerResponseView(status, response);
  const colour = result.status === 'Success' ? 'text-emerald-700 bg-emerald-50' : result.status === 'Duplicate' ? 'text-amber-800 bg-amber-50' : result.status === 'Failed' ? 'text-red-700 bg-red-50' : 'text-slate-700 bg-slate-100';
  return <div className="min-w-0 space-y-2 text-sm">
    <span className={`inline-block rounded px-2 py-1 text-xs font-semibold ${colour}`}>{result.status}</span>
    <p className="break-words whitespace-pre-wrap">{result.message}</p>
    <details className="rounded border bg-background px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium text-primary">View response JSON</summary>
      <p className="mt-2 text-xs text-muted-foreground">Response summary: status and message only.</p>
      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3 text-xs">{JSON.stringify(result, null, 2)}</pre>
    </details>
  </div>;
}

export function BatchPartnerResponses({ batchId }: { batchId: string }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<any[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true); setError(''); setRows([]);
    void (async () => {
      try {
        const result = await api.from('leads').fresh().select('id,status,api_response,created_at')
          .eq('batch_id', batchId).order('created_at', { ascending: false }).order('id', { ascending: false }).range(page * 20, page * 20 + 20);
        if (result.error) throw result.error;
        if (current) { setRows((result.data || []).slice(0, 20)); setMore((result.data || []).length > 20); }
      } catch { if (current) setError('Could not load responses. Please refresh and try again.'); }
      finally { if (current) setLoading(false); }
    })();
    return () => { current = false; };
  }, [batchId, open, page, refresh]);
  return <div className="mt-3 min-w-0">
    <button type="button" className="text-sm font-semibold text-primary hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide university responses' : 'View university responses'}</button>
    {open && <section className="mt-3 space-y-3 rounded-lg border bg-background p-3" aria-label="University responses">
      <div className="flex items-center justify-between gap-2"><h4 className="font-semibold">University responses</h4><button type="button" className="text-xs text-primary hover:underline disabled:opacity-50" disabled={loading} onClick={() => { setPage(0); setRefresh(x => x + 1); }}>Refresh</button></div>
      {loading && <p role="status" className="text-sm text-muted-foreground">Loading responses…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!loading && !error && !rows.length && <p className="text-sm text-muted-foreground">No university response yet. Refresh after the leads are processed.</p>}
      <div className="max-h-96 space-y-3 overflow-y-auto">{rows.map((row, index) => <div key={row.id} className="rounded border p-3">
        <p className="mb-2 text-xs text-muted-foreground">Result {page * 20 + index + 1}{row.created_at && !Number.isNaN(Date.parse(row.created_at)) ? ` · ${new Date(row.created_at).toLocaleString('en-IN')}` : ''}</p>
        <PartnerResponse status={row.status} response={row.api_response} />
      </div>)}</div>
      {(page > 0 || more) && <div className="flex justify-between gap-3 text-sm"><button type="button" disabled={loading || page === 0} className="text-primary disabled:opacity-40" onClick={() => setPage(p => p - 1)}>Previous</button><span>Page {page + 1}</span><button type="button" disabled={loading || !more} className="text-primary disabled:opacity-40" onClick={() => setPage(p => p + 1)}>Next</button></div>}
    </section>}
  </div>;
}

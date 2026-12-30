import { BatchPartnerResponses } from '@/components/leadpush/PartnerResponse';
import { Calendar as MiniCalendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react";
import { Search, Calendar, FileText, CheckCircle2, XCircle, Clock, RefreshCw, Filter, Building2, ChevronDown, ChevronUp, BarChart3, Download } from "lucide-react";
import { api } from "@/integrations/api/client";
import { format, subDays } from "date-fns";
import { DataRetentionNotice } from "@/components/ui/DataRetentionNotice";
import { useAdminAuth } from "@/hooks/useAdminAuth";
import { fetchBatchPages, matchesHistoryWindow, pendingOnHistoryDay } from "@/lib/batchPages.mjs";
import { useAuth } from "@/hooks/useAuth";

interface UploadBatch {
  id: string;
  user_id: string;
  university_id: string;
  file_name: string;
  total_leads: number;
  success_count: number;
  fail_count: number;
  duplicate_count: number;
  status: string;
  created_at: string;
  completed_at: string | null;
  error_message?: string;
  cancelled_at?: string;
  cancelled_by_email?: string;
  cancellation_reason?: string;
  safety_pause_reason?: string;
  discussion_with?: string;
  historical_import_without_source?: boolean;
  execution_mode?: string;
  scheduled_at?: string | null;
}

interface University {
  id: string;
  name: string;
}

interface UploadHistoryTabProps {
  universities: University[];
}

interface BatchLeadSummary {
  total: number;
  success: number;
  fail: number;
  duplicate: number;
  pending: number;
}

interface HistoryEntry {
  id: string;
  created_at: string;
  status: string;
  http_status?: number;
  mapped_data?: unknown;
  sent_payload?: unknown;
  response?: unknown;
  error?: string;
}



function historySections(batches: UploadBatch[]) {
  const sections = new Map<string, { title: string; batches: UploadBatch[] }>();
  for (const batch of batches) {
    const single = Number(batch.total_leads) === 1;
    const key = single ? `single:${batch.file_name || 'Untitled'}` : 'bulk';
    if (!sections.has(key)) sections.set(key, { title: single ? `${batch.file_name || 'Untitled'} · Single-lead pushes` : 'File uploads & multi-lead batches', batches: [] });
    sections.get(key)!.batches.push(batch);
  }
  return [...sections.entries()];
}

export function UploadHistoryTab({ universities }: UploadHistoryTabProps) {
  const { isAdmin } = useAdminAuth();
  const { user } = useAuth();
  const [userEmails, setUserEmails] = useState<Record<string, string>>({});
  const [batches, setBatches] = useState<UploadBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedUniversity, setSelectedUniversity] = useState("");
  const [openCalendar, setOpenCalendar] = useState<string | null>(null);
  const [dateBasis, setDateBasis] = useState("activity");
  const [dateFrom, setDateFrom] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [dateTo, setDateTo] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [expandedUniversity, setExpandedUniversity] = useState<string | null>(null);
  const [expandedBatch, setExpandedBatch] = useState<string | null>(null);
  const [batchReport, setBatchReport] = useState<BatchLeadSummary | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const batchRequest = useRef(0);
  const [discussionByBatch, setDiscussionByBatch] = useState<Record<string, string>>({});
  const [controlError, setControlError] = useState('');
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [intakeKeyNote, setIntakeKeyNote] = useState<string | null>(null);
  const historyRequest = useRef(0);

  const fetchHistoryEntries = async (batchId: string, page = 0) => {
    const request = ++historyRequest.current;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const response = await fetch(`/api/batches/${batchId}/history?page=${page}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not load sent data');
      if (request !== historyRequest.current) return;
      setHistoryEntries((current) => page ? [...current, ...body.entries] : body.entries);
      setHistoryHasMore(body.has_more);
      setHistoryPage(page);
      setIntakeKeyNote(body.intake_key);
    } catch (error) {
      if (request === historyRequest.current) setHistoryError(error instanceof Error ? error.message : 'Could not load sent data');
    } finally {
      if (request === historyRequest.current) setHistoryLoading(false);
    }
  };

  const continueBatch = async (batchId: string, continuePastLimit = false) => {
    const response = await fetch(`/api/batches/${batchId}/control`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'continue', discussionWith: discussionByBatch[batchId] || '', continuePastLimit }) });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      setControlError(body.error || 'Could not continue the batch');
      return;
    }
    setControlError('');
    fetchBatches();
  };

  const fetchBatches = useCallback(
    async (_offset = 0) => {
      const request = ++batchRequest.current;
      setLoading(true);
      setLoadError("");
      try {
        const data = await fetchBatchPages(() => {
          let query = api
            .from("upload_batches")
            .select("id, user_id, university_id, file_name, total_leads, success_count, fail_count, duplicate_count, status, created_at, completed_at, error_message, safety_pause_reason, discussion_with, cancelled_at, cancelled_by_email, cancellation_reason, historical_import_without_source, execution_mode, scheduled_at")
            .order("created_at", { ascending: false }).order("id", { ascending: false });

          const sqlDate = (day: string, end: boolean) => new Date(`${day}T${end ? '23:59:59.999' : '00:00:00.000'}`).toISOString().replace('T', ' ').replace('Z', '');
          if (dateBasis === 'upload') {
            if (dateFrom) query = query.gte('created_at', sqlDate(dateFrom, false));
            if (dateTo) query = query.lte('created_at', sqlDate(dateTo, true));
          } else if (dateFrom || dateTo) {
            query = query.in('history_window', [dateFrom ? sqlDate(dateFrom, false) : null, dateTo ? sqlDate(dateTo, true) : null]);
          }

          return query;
        });
        if (request !== batchRequest.current) return;
        setBatches(data);
        const ids = [...new Set<string>(data.map(batch => batch.user_id).filter(Boolean))];
        const emails: Record<string, string> = {};
        for (let start = 0; start < ids.length; start += 500) {
          const { data: profiles, error } = await api.from('profiles').select('id,email').in('id', ids.slice(start, start + 500));
          if (error) throw error;
          for (const profile of profiles || []) if (profile.email) emails[profile.id] = profile.email;
        }
        if (request === batchRequest.current) setUserEmails(emails);
      } catch (error) {
        if (request === batchRequest.current) setLoadError(error instanceof Error ? error.message : "Could not load history. Please refresh.");
      } finally {
        if (request === batchRequest.current) setLoading(false);
      }
    },
    [isAdmin, user?.id, dateBasis, dateFrom, dateTo],
  );

  useEffect(() => {
    void fetchBatches();
    const refresh = () => { if (document.visibilityState === 'visible') void fetchBatches(); };
    window.addEventListener('focus', refresh);
    return () => { window.removeEventListener('focus', refresh); batchRequest.current += 1; };
  }, [fetchBatches]);

  // Build report directly from batch-level aggregate counts (no leads table query needed)
  const fetchBatchReport = useCallback(async (batchId: string) => {
    if (expandedBatch === batchId) {
      historyRequest.current += 1;
      setExpandedBatch(null);
      setBatchReport(null);
      setHistoryEntries([]);
      return;
    }
    setExpandedBatch(batchId);
    setHistoryEntries([]);
    if (isAdmin) void fetchHistoryEntries(batchId);

    const batch = batches.find(b => b.id === batchId);
    if (!batch) {
      setBatchReport(null);
      return;
    }

    const success = batch.success_count || 0;
    const fail = batch.fail_count || 0;
    const duplicate = batch.duplicate_count || 0;
    const total = batch.total_leads || 0;
    const pending = Math.max(total - success - fail - duplicate, 0);

    setBatchReport({ total, success, fail, duplicate, pending });
  }, [expandedBatch, batches, isAdmin]);

  // O(1) lookup map
  const uniNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of universities) map.set(u.id, u.name);
    return map;
  }, [universities]);

  const getUniversityName = (id: string) => uniNameMap.get(id) || "Unknown";

  const activeUniversities = useMemo(() => [...new Set(batches.map((batch) => batch.university_id))]
    .map((id) => ({ id, name: uniNameMap.get(id) || "Unknown" }))
    .sort((a, b) => a.name.localeCompare(b.name)), [batches, uniNameMap]);

  const isScheduledPending = (batch: UploadBatch) => pendingOnHistoryDay(batch, dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : Infinity);
  const getStatusBadge = (batch: UploadBatch) => {
    if (isScheduledPending(batch)) return <span className="badge-warning">Scheduled · Pending on this day</span>;
    if (batch.scheduled_at && batch.status === 'completed') return <span className="badge-success">Scheduled · Done</span>;
    if (batch.status === "failed") {
      return <span className="badge-destructive flex items-center gap-1"><XCircle className="h-3 w-3" /> Failed</span>;
    }
    if (batch.status === "cancelled") {
      return <span className="badge-destructive flex items-center gap-1"><XCircle className="h-3 w-3" /> Cancelled</span>;
    }
    if (batch.status === "completed") {
      if (batch.fail_count === 0 && (batch.duplicate_count || 0) === 0) {
        return <span className="badge-success flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> Completed</span>;
      }
      return <span className="badge-warning flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> Partial</span>;
    }
    if (batch.status === "processing") {
      return <span className="badge-info flex items-center gap-1"><Clock className="h-3 w-3" /> Processing</span>;
    }
    if (batch.status === "scheduled") {
      return <span className="badge-warning flex items-center gap-1"><Calendar className="h-3 w-3" /> Scheduled</span>;
    }
    if (batch.status === "paused") {
      return <span className="badge-info flex items-center gap-1"><Clock className="h-3 w-3" /> Paused</span>;
    }
    return <span className="badge-info flex items-center gap-1"><Clock className="h-3 w-3" /> Pending</span>;
  };

  const filteredBatches = useMemo(() => {
    const term = searchTerm.toLowerCase();
    const from = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : -Infinity;
    const to = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : Infinity;
    return batches.filter((batch) => {
      if (!matchesHistoryWindow(batch, dateBasis, from, to)) return false;
      const pending = pendingOnHistoryDay(batch, to);
      if (statusFilter && (pending ? !['scheduled', 'pending'].includes(statusFilter) : batch.status !== statusFilter)) return false;
      if (selectedUniversity && batch.university_id !== selectedUniversity) return false;
      if (!term) return true;
      const uniName = getUniversityName(batch.university_id).toLowerCase();
      const fileName = batch.file_name?.toLowerCase() || "";
      return uniName.includes(term) || fileName.includes(term);
    });
  }, [batches, selectedUniversity, searchTerm, uniNameMap, dateBasis, dateFrom, dateTo, statusFilter]);

  const groupedBatches = useMemo(() => {
    const groups = new Map<string, UploadBatch[]>();
    for (const batch of filteredBatches) {
      if (!groups.has(batch.university_id)) groups.set(batch.university_id, []);
      groups.get(batch.university_id)!.push(batch);
    }
    return [...groups].sort(([a], [b]) => (uniNameMap.get(a) || "Unknown").localeCompare(uniNameMap.get(b) || "Unknown"));
  }, [filteredBatches, uniNameMap]);

  const clearFilters = () => {
    setSelectedUniversity("");
    setDateFrom(format(new Date(), "yyyy-MM-dd"));
    setDateTo(format(new Date(), "yyyy-MM-dd"));
    setSearchTerm("");
    setStatusFilter("");
  };

  const totalUploads = filteredBatches.length;
  const totalLeads = filteredBatches.reduce((sum, b) => sum + Number(b.total_leads || 0), 0);
  const totalSuccess = filteredBatches.reduce((sum, b) => sum + Number(b.success_count || 0), 0);
  const totalDuplicate = filteredBatches.reduce((sum, b) => sum + Number(b.duplicate_count || 0), 0);
  const totalFailed = filteredBatches.reduce((sum, b) => sum + Number(b.fail_count || 0), 0);

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between mb-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-foreground">Upload History</h2>
          <p className="text-muted-foreground">Scheduled batches appear on both the upload day and scheduled day. Result counts show the latest outcome.</p>
        </div>
        <button onClick={() => fetchBatches(0)} className="flex items-center gap-2 text-primary hover:underline">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <DataRetentionNotice variant="banner" className="mb-6" />

      {/* Filters */}
      <div className="card-elevated p-4 mb-6">
        <div className="flex items-center gap-2 mb-4">
          <Filter className="h-4 w-4 text-muted-foreground" />
          <span className="font-medium text-foreground">Filters</span>
          {(selectedUniversity || dateFrom || dateTo || searchTerm || statusFilter) && (
            <button onClick={clearFilters} className="text-sm text-destructive hover:underline ml-auto">Clear All</button>
          )}
        </div>
        <div className="mb-4 flex gap-2 overflow-x-auto pb-1" aria-label="Quick date ranges">
          {[['Today', 0, 0], ['Yesterday', 1, 1], ['Day before yesterday', 2, 2], ['Last 7 days', 6, 0], ['Last 28 days', 27, 0]].map(([label, start, end]) => {
            const from = format(subDays(new Date(), Number(start)), 'yyyy-MM-dd');
            const to = format(subDays(new Date(), Number(end)), 'yyyy-MM-dd');
            const selected = dateFrom === from && dateTo === to;
            return <button key={label} type="button" aria-pressed={selected} className={`shrink-0 rounded-lg border px-3 py-2 text-sm ${selected ? 'border-primary bg-primary/10 text-primary' : 'border-border hover:bg-muted'}`}
              onClick={() => { setDateFrom(from); setDateTo(to); }}>{label}</button>;
          })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <label className="block text-sm text-muted-foreground mb-1">University</label>
            <select value={selectedUniversity} onChange={(e) => setSelectedUniversity(e.target.value)} className="input-field">
              <option value="">All universities with history</option>
              {activeUniversities.map((uni) => <option key={uni.id} value={uni.id}>{uni.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm text-muted-foreground mb-1">Date to filter</label>
            <select value={dateBasis} onChange={e => setDateBasis(e.target.value)} className="input-field">
              <option value="activity">Uploaded or scheduled day</option>
              <option value="upload">Upload date</option>
            </select>
          </div>
          <div>
            <label className="block text-sm text-muted-foreground mb-1">From Date</label>
            <Popover open={openCalendar === 'From'} onOpenChange={open => setOpenCalendar(open ? 'From' : null)}>
              <PopoverTrigger asChild><button type="button" aria-label="From date calendar" className="input-field flex w-full items-center justify-between text-left">
                {dateFrom ? format(new Date(`${dateFrom}T00:00:00`), 'dd MMM yyyy') : 'Choose date'}<Calendar className="h-4 w-4" />
              </button></PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <MiniCalendar mode="single" selected={dateFrom ? new Date(`${dateFrom}T00:00:00`) : undefined} defaultMonth={dateFrom ? new Date(`${dateFrom}T00:00:00`) : undefined}
                  onSelect={day => { setDateFrom(day ? format(day, 'yyyy-MM-dd') : ''); setOpenCalendar(null); }} initialFocus />
              </PopoverContent>
            </Popover>
          </div>
          <div>
            <label className="block text-sm text-muted-foreground mb-1">To Date</label>
            <Popover open={openCalendar === 'To'} onOpenChange={open => setOpenCalendar(open ? 'To' : null)}>
              <PopoverTrigger asChild><button type="button" aria-label="To date calendar" className="input-field flex w-full items-center justify-between text-left">
                {dateTo ? format(new Date(`${dateTo}T00:00:00`), 'dd MMM yyyy') : 'Choose date'}<Calendar className="h-4 w-4" />
              </button></PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <MiniCalendar mode="single" selected={dateTo ? new Date(`${dateTo}T00:00:00`) : undefined} defaultMonth={dateTo ? new Date(`${dateTo}T00:00:00`) : undefined}
                  onSelect={day => { setDateTo(day ? format(day, 'yyyy-MM-dd') : ''); setOpenCalendar(null); }} initialFocus />
              </PopoverContent>
            </Popover>
          </div>
          <div>
            <label className="block text-sm text-muted-foreground mb-1">Status</label>
            <select value={statusFilter} onChange={(e) => { setSelectedUniversity(""); setStatusFilter(e.target.value); }} className="input-field">
              <option value="">All Status</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
              <option value="processing">Processing</option>
              <option value="paused">Paused</option>
              <option value="pending">Pending</option>
              <option value="scheduled">Scheduled</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <div>
            <label className="block text-sm text-muted-foreground mb-1">Search</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input type="text" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="input-field pl-10" placeholder="File or university..." />
            </div>
          </div>
        </div>
      </div>

      {loadError && <p role="alert" className="mb-4 text-sm text-destructive">History could not refresh: {loadError}</p>}

      {/* Stats */}
      <div className="grid gap-4 sm:grid-cols-5 mb-6">
        <div className="card-elevated p-4">
          <p className="text-sm text-muted-foreground">Uploads shown</p>
          <p className="font-display text-2xl font-bold text-primary">{totalUploads}</p>
        </div>
        <div className="card-elevated p-4">
          <p className="text-sm text-muted-foreground">Leads shown</p>
          <p className="font-display text-2xl font-bold text-foreground">{totalLeads.toLocaleString()}</p>
        </div>
        <div className="card-elevated p-4">
          <p className="text-sm text-muted-foreground">Successful</p>
          <p className="font-display text-2xl font-bold text-success">{totalSuccess.toLocaleString()}</p>
        </div>
        <div className="card-elevated p-4">
          <p className="text-sm text-muted-foreground">Duplicate</p>
          <p className="font-display text-2xl font-bold text-amber-500">{totalDuplicate.toLocaleString()}</p>
        </div>
        <div className="card-elevated p-4">
          <p className="text-sm text-muted-foreground">Failed</p>
          <p className="font-display text-2xl font-bold text-destructive">{totalFailed.toLocaleString()}</p>
        </div>
      </div>

      {/* History grouped by universities with matching batches */}
      {loading ? (
        <div className="card-elevated p-12 text-center">
          <div className="animate-pulse text-primary">Loading history...</div>
        </div>
      ) : filteredBatches.length === 0 ? (
        <div className="card-elevated p-12 text-center">
          <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <p className="text-muted-foreground">No upload history found</p>
          {(selectedUniversity || dateFrom || dateTo) && (
            <button onClick={clearFilters} className="mt-4 text-sm text-primary hover:underline">Clear filters</button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {groupedBatches.map(([universityId, universityBatches]) => (
            <div key={universityId} className="card-elevated overflow-hidden">
              <button type="button" aria-expanded={expandedUniversity === universityId}
                onClick={() => setExpandedUniversity((current) => current === universityId ? null : universityId)}
                className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted/30">
                <Building2 className="h-5 w-5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{getUniversityName(universityId)}</span>
                <span className="shrink-0 text-xs text-muted-foreground sm:text-sm">
                  {universityBatches.length} {universityBatches.length === 1 ? 'batch' : 'batches'} · {universityBatches.reduce((sum, batch) => sum + Number(batch.total_leads || 0), 0).toLocaleString()} leads
                </span>
                {expandedUniversity === universityId ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
              </button>
              {expandedUniversity === universityId && <div className="space-y-2 border-t border-border p-3">
                {historySections(universityBatches).map(([sectionId, section]) => <details key={sectionId} className="rounded-lg border border-border">
                  <summary className="cursor-pointer rounded-lg p-4 hover:bg-muted/30">
                    <span className="font-medium">{section.title}</span>
                    <span className="ml-3 text-xs text-muted-foreground">{section.batches.length} batches · {section.batches.reduce((sum, batch) => sum + Number(batch.total_leads || 0), 0).toLocaleString()} leads</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{section.batches.reduce((sum, batch) => sum + Number(batch.success_count || 0), 0)} accepted · {section.batches.reduce((sum, batch) => sum + Number(batch.duplicate_count || 0), 0)} duplicate · {section.batches.reduce((sum, batch) => sum + Number(batch.fail_count || 0), 0)} failed · {section.batches.filter(batch => batch.status === 'paused').length} paused batches</span>
                  </summary>
                  <div className="max-h-[65vh] overflow-auto border-t border-border">
                <table className="w-full text-sm">
              <thead className="bg-muted/50 border-b border-border">
                <tr>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">File Name</th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">Date</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Total</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Success</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Duplicate</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Failed</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Push type</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Status</th>
                  <th className="px-4 py-3 text-center font-medium text-muted-foreground">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {section.batches.map((batch) => (
                  <Fragment key={batch.id}>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-3">
                        <div className="min-w-56 max-w-sm space-y-2">
                          <div className="flex items-start gap-2"><FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="break-words text-foreground">{batch.file_name || "Untitled"}</span></div>
                          {(batch.error_message || batch.safety_pause_reason || batch.discussion_with || batch.cancellation_reason) && <details className="rounded border border-amber-200 p-2">
                          <summary className="cursor-pointer text-xs font-semibold text-amber-800">{batch.safety_pause_reason ? 'Pause reason & continue options' : 'View details'}</summary>
                          {batch.error_message && ['failed', 'paused'].includes(batch.status) && <p className="mt-1 text-xs text-destructive">{batch.error_message}</p>}
                          {batch.safety_pause_reason && <div className="mt-2 space-y-2 rounded-md border border-amber-400 bg-amber-50 p-2 text-xs text-amber-950">
                            <strong>{batch.safety_pause_reason}</strong>
                            {(isAdmin || batch.user_id === user?.id) && <>
                            <input aria-label={`Discussed with whom for ${batch.file_name}`} className="block w-full rounded border bg-white px-2 py-1 text-sm" placeholder="Discussed with whom?" maxLength={120}
                              value={discussionByBatch[batch.id] || ''} onChange={(event) => setDiscussionByBatch((old) => ({ ...old, [batch.id]: event.target.value }))} />
                            {/limit|quota|cap/i.test(batch.safety_pause_reason)
                              ? <button type="button" className="rounded border border-amber-900 px-3 py-1 font-semibold disabled:opacity-40" disabled={!discussionByBatch[batch.id]?.trim()} onClick={() => continueBatch(batch.id, true)}>Continue despite daily limit</button>
                              : <button type="button" className="rounded bg-amber-900 px-3 py-1 font-semibold text-white disabled:opacity-40" disabled={!discussionByBatch[batch.id]?.trim()} onClick={() => continueBatch(batch.id)}>Continue processing</button>}
                            {controlError && <p className="text-destructive">{controlError}</p>}
                            </>}
                          </div>}
                          {batch.cancellation_reason && <p className="mt-2 text-xs">Cancelled by {batch.cancelled_by_email || 'Admin'}{batch.cancelled_at && <> · {format(new Date(batch.cancelled_at), 'dd MMM yyyy, HH:mm')}</>}<br />Reason: {batch.cancellation_reason}</p>}
                          {batch.discussion_with && <p className="mt-1 text-xs text-muted-foreground">Discussed with: {batch.discussion_with}</p>}
                          </details>}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="space-y-1 min-w-48">
                          <Calendar className="h-4 w-4 text-muted-foreground" />
                          <span className="block text-xs text-muted-foreground">Uploaded on {format(new Date(batch.created_at), "dd MMM yyyy, HH:mm")}</span>
                          <span className={`block text-xs ${batch.scheduled_at ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
                            Scheduled for: {batch.scheduled_at && Number.isFinite(new Date(batch.scheduled_at).getTime())
                              ? format(new Date(batch.scheduled_at), "dd MMM yyyy, HH:mm")
                              : batch.scheduled_at || batch.status === 'scheduled' ? 'Date not recorded' : 'Not scheduled'}
                          </span>
                          <span className="block text-xs text-muted-foreground">{batch.scheduled_at ? 'Scheduled by' : 'Uploaded by'}: {userEmails[batch.user_id] || (batch.user_id === user?.id ? user?.email : null) || 'User email unavailable'}</span>
                          {batch.completed_at && <span className="block text-xs text-muted-foreground">Finished {format(new Date(batch.completed_at), "dd MMM yyyy, HH:mm")}</span>}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center font-mono text-foreground">{batch.total_leads}</td>
                      <td className="px-4 py-3 text-center font-mono text-success">{batch.success_count}</td>
                      <td className="px-4 py-3 text-center font-mono text-destructive">{batch.duplicate_count || 0}</td>
                      <td className="px-4 py-3 text-center font-mono text-amber-600">{batch.fail_count}</td>
                      <td className="px-4 py-3"><div className="flex flex-wrap justify-center gap-1">
                        {batch.scheduled_at && <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900" title={`Scheduled for ${batch.scheduled_at}`}>{batch.execution_mode === 'server' ? 'Server scheduled' : 'Scheduled'}</span>}
                        {batch.execution_mode === 'browser' && <span className="rounded-full border border-blue-300 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-900">Manual · browser</span>}
                        {batch.execution_mode === 'server' && !batch.scheduled_at && <span className="rounded-full border border-violet-300 bg-violet-50 px-2 py-1 text-xs font-semibold text-violet-900">Server</span>}
                        {!batch.execution_mode && !batch.scheduled_at && <span className="text-xs text-muted-foreground">Not recorded</span>}
                      </div></td>
                      <td className="px-4 py-3 text-center">{getStatusBadge(batch)}</td>
                      <td className="px-4 py-3 text-center">
                        <div className="inline-flex items-center gap-3">
                          <button onClick={() => fetchBatchReport(batch.id)} title="View summary" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                            <BarChart3 className="h-3.5 w-3.5" />
                            {expandedBatch === batch.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                          </button>
                          {isAdmin && <a href={`/api/batches/${batch.id}/archive.zip`} title={batch.historical_import_without_source ? "Historical summary only; original CSV and lead files were absent from the backup" : "Download source and transaction ZIP"} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                            <Download className="h-3.5 w-3.5" /> {batch.historical_import_without_source ? 'ZIP (summary only)' : 'ZIP'}
                          </a>}
                          {isAdmin && <a href={`/api/batches/${batch.id}/response.csv`} title="Download response CSV" className="inline-flex items-center gap-1 text-xs text-primary hover:underline"><Download className="h-3.5 w-3.5" /> Response CSV</a>}
                        </div>
                      </td>
                    </tr>
                    {expandedBatch === batch.id && (
                      <tr>
                        <td colSpan={9} className="px-4 py-3 bg-muted/20">
                          {reportLoading ? (
                            <p className="text-sm text-muted-foreground animate-pulse">Loading report...</p>
                          ) : batchReport ? (
                            <div className="grid grid-cols-5 gap-4">
                              <div className="text-center p-2 rounded bg-background border">
                                <p className="text-xs text-muted-foreground">Total</p>
                                <p className="font-bold text-foreground">{batchReport.total}</p>
                              </div>
                              <div className="text-center p-2 rounded bg-background border">
                                <p className="text-xs text-muted-foreground">Success</p>
                                <p className="font-bold text-success">{batchReport.success}</p>
                              </div>
                              <div className="text-center p-2 rounded bg-background border">
                                <p className="text-xs text-muted-foreground">Failed</p>
                                <p className="font-bold text-destructive">{batchReport.fail}</p>
                              </div>
                              <div className="text-center p-2 rounded bg-background border">
                                <p className="text-xs text-muted-foreground">Duplicate</p>
                                <p className="font-bold text-amber-500">{batchReport.duplicate}</p>
                              </div>
                              <div className="text-center p-2 rounded bg-background border">
                                <p className="text-xs text-muted-foreground">Pending</p>
                                <p className="font-bold text-muted-foreground">{batchReport.pending}</p>
                              </div>
                            </div>
                          ) : (
                            <p className="text-sm text-muted-foreground">No data available</p>
                          )}
                          {!isAdmin && <BatchPartnerResponses key={batch.id} batchId={batch.id} />}
                          {isAdmin && <>
                          {intakeKeyNote && <p className="mt-4 text-xs text-muted-foreground">LMS intake API key: {intakeKeyNote}</p>}
                          <div className="mt-4 space-y-2">
                            <h4 className="font-semibold">Mapped leads and partner results</h4>
                            {historyLoading && <p className="text-sm text-muted-foreground">Loading saved requests…</p>}
                            {historyError && <p className="text-sm text-destructive">{historyError}</p>}
                            {!historyLoading && !historyError && historyEntries.length === 0 && <p className="text-sm text-muted-foreground">No saved transactions for this batch.</p>}
                            {historyEntries.map((entry, index) => <details key={entry.id} className="rounded border bg-background p-3">
                              <summary className="cursor-pointer font-medium">Result {index + 1} · {entry.status} · {format(new Date(entry.created_at), 'dd MMM yyyy, HH:mm:ss')}</summary>
                              {entry.error ? <p className="mt-2 text-sm text-muted-foreground">{entry.error}</p> : <div className="mt-3 grid gap-3 lg:grid-cols-3">
                                <div><h5 className="mb-1 text-xs font-semibold">After CSV mapping</h5><pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(entry.mapped_data, null, 2) || 'Unavailable'}</pre></div>
                                <div><h5 className="mb-1 text-xs font-semibold">Sent to university</h5><pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(entry.sent_payload, null, 2) || 'Not sent'}</pre></div>
                                <div><h5 className="mb-1 text-xs font-semibold">Partner response</h5><pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{typeof entry.response === 'string' ? entry.response : JSON.stringify(entry.response, null, 2) || 'Unavailable'}</pre></div>
                              </div>}
                            </details>)}
                            {historyHasMore && <button type="button" className="text-sm text-primary hover:underline disabled:opacity-50" disabled={historyLoading} onClick={() => void fetchHistoryEntries(batch.id, historyPage + 1)}>Load more results</button>}
                          </div>
                          </>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
                  </div>
                </details>)}
              </div>}
            </div>
          ))}
        </div>
      )}

    </div>
  );
}

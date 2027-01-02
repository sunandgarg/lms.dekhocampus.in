import { PartnerResponse, BatchPartnerResponses } from '@/components/leadpush/PartnerResponse';
import { retryReason } from './counsellor-retry';
import { universitySendInterval } from '../../../backend/university-rate.mjs';
import { roundRobinAssignments } from './round-robin.mjs';
import { matchingSelection, selectMatching, togglePageSelection } from './lead-selection.mjs';
import { useState, useMemo, useCallback, useDeferredValue, useEffect, useRef } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { AlertTriangle, BarChart3, Download, Search, Eye, RefreshCw, ChevronDown, ChevronUp, Filter, Loader2, Zap, Inbox, X, Trash2, CheckCircle2, XCircle, Clock3, TrendingUp, Pause, Play, Square } from "lucide-react";
import { api } from "@/integrations/api/client";
import { DataRetentionNotice } from "@/components/ui/DataRetentionNotice";
import { LeadAutomationSettings } from './LeadAutomationSettings';
import { AttributionRulesSettings } from './AttributionRulesSettings';
import { SourceReviewSettings } from './SourceReviewSettings';
import { acceptedDestinations, deliveryResult, destinationResult, pushResultHistories, summarizeDeliveries, type LeadDelivery } from './delivery-summary';
import { retryHistoryForSelection, retrySources, retryCandidatesForUniversities, retryResultRows, waitForRetry, runRetryPair } from './retry-sources';
import { LeadFilterChoice, MISSING_VALUE } from './LeadFilterChoice';
import { matchesChoice, matchesStatus } from './lead-filter-match.mjs';
import { maskContactText, maskEmail, maskMobile } from '@/utils/contactMask';
import { cleanLeadName } from '../../../backend/lead-name.mjs';

export interface LmsLead {
  id: string;
  name: string;
  originalName: string;
  email: string;
  mobile: string;
  originalMobile: string;
  city: string;
  course: string;
  specialization: string;
  source: string;
  medium: string;
  campaign: string;
  university: string;
  universityId: string;
  status: string;
  failReason: string;
  receivedAt: string;
  apiResponse: string;
  retryCount: number;
  batchId: string;
  triggerSource: string;
  isInbound?: boolean;
  identityKey?: string;
  destinationCount?: number;
  batchIds?: string[];
  extraData?: Record<string, string | boolean>;
  matchedRules?: string[];
  skippedDestinations?: number;
  deliveries: LeadDelivery[];
}

interface RetryCandidate {
  id: string;
  universityId: string;
  universityName: string;
  inboundId?: string;
  name?: string;
  email?: string;
  mobile?: string;
}

type PushCounts = { queued: number; already_delivered: number; in_progress_or_review: number };
type PushSummary = PushCounts & { by_university: Record<string, PushCounts>; no_matching_rules?: number };

function addPushSummary(total: PushSummary, data: Partial<PushSummary>) {
  for (const field of ['queued', 'already_delivered', 'in_progress_or_review'] as const) {
    total[field] += Number(data[field] || 0);
  }
  total.no_matching_rules = (total.no_matching_rules || 0) + Number(data.no_matching_rules || 0);
  for (const [id, counts] of Object.entries(data.by_university || {})) {
    const row = total.by_university[id] ||= { queued: 0, already_delivered: 0, in_progress_or_review: 0 };
    for (const field of ['queued', 'already_delivered', 'in_progress_or_review'] as const) {
      row[field] += Number(counts[field] || 0);
    }
  }
}

function tenDigitMobile(value: string) {
  if (value.includes('*')) return value;
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

function fuzzyMatch(query: string, values: string[]) {
  const text = values.join(' ').toLowerCase();
  const words = text.match(/[a-z0-9]+/g) || [];
  return query.toLowerCase().trim().split(/\s+/).every((term) => {
    if (text.includes(term)) return true;
    const allowed = term.length >= 8 ? 2 : term.length >= 4 ? 1 : 0;
    if (!allowed) return false;
    return words.some((word) => {
      if (Math.abs(word.length - term.length) > allowed) return false;
      let previous = Array.from({ length: word.length + 1 }, (_, index) => index);
      for (let i = 1; i <= term.length; i++) {
        const current = [i];
        for (let j = 1; j <= word.length; j++) current[j] = Math.min(
          current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (term[i - 1] === word[j - 1] ? 0 : 1));
        previous = current;
      }
      return previous[word.length] <= allowed;
    });
  });
}

function formatDate(iso: string) {
  if (!iso || Number.isNaN(new Date(iso).getTime())) return '-';
  return new Date(iso).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function attributionSource(lead: LmsLead) {
  return lead.source || lead.extraData?.utm_source || lead.extraData?.utmSource || '-';
}

function leadIdentity(lead: LmsLead) {
  if (lead.identityKey) return lead.identityKey;
  const email = lead.email.trim().toLowerCase();
  const mobile = lead.mobile.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  return email && mobile.length === 10 ? `${email}|${mobile}` : lead.id;
}

function isTestingLead(lead: LmsLead) { return lead.extraData?.is_test_lead === true; }

function leadChannel(lead: LmsLead) {
  const source = `${attributionSource(lead)} ${lead.source} ${lead.triggerSource} ${lead.medium}`.toLowerCase();
  if (source.includes('facebook') || source.includes('meta')) return 'facebook';
  if (source.includes('google')) return 'google';
  return 'other';
}

function leadState(lead: LmsLead) { return lead.extraData?.state || lead.extraData?.State || ''; }
function leadCourse(lead: LmsLead) { return lead.course || lead.extraData?.course_interest || lead.extraData?.interest || ''; }
function leadSpecialization(lead: LmsLead) { return lead.specialization || lead.extraData?.specialization || lead.extraData?.specialisation || ''; }
function leadDay(lead: LmsLead) {
  const date = new Date(lead.receivedAt);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}
function daysBefore(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
}

function downloadCSV(data: LmsLead[], filename: string, masked = false, histories: LmsLead[][] = []) {
  const historyByContact = new Map(histories.map((items) => [leadIdentity(items[0]), items]));
  const deliveryMaps = data.map((lead) => new Map(summarizeDeliveries(historyByContact.get(leadIdentity(lead)) || [lead])
    .deliveries.map((batch) => [batch.universities?.name || 'Unknown university', batch])));
  const universities = [...new Set(deliveryMaps.flatMap((items) => [...items.keys()]))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const headers = masked ? ["Name", "Email (masked)", "Mobile (masked)"] : [
    "Lead ID",
    "Name",
    "Original Name",
    "Email",
    "Mobile",
    "Original Mobile",
    "City",
    "State",
    "Original State",
    "Course",
    "Specialization",
    "Source",
    "Medium",
    "Campaign",
    "University",
    "Status",
    "Fail Reason",
    "Received At",
  ];
  headers.push(...universities.map((name) => `${name} status`));
  const rows = data.map((l, index) => [...(masked ? [l.name,
    l.email.includes('*') ? l.email : maskEmail(l.email),
    l.mobile.includes('*') ? l.mobile : maskMobile(l.mobile),
  ] : [
    l.id.slice(0, 8),
    l.name,
    l.originalName,
    masked ? (l.email.includes('*') ? l.email : maskEmail(l.email)) : l.email,
    masked ? (l.mobile.includes('*') ? l.mobile : maskMobile(l.mobile)) : l.mobile,
    masked ? (l.originalMobile.includes('*') ? l.originalMobile : maskMobile(l.originalMobile)) : l.originalMobile,
    l.city,
    leadState(l),
    l.extraData?.original_state || l.extraData?.State || leadState(l),
    l.course,
    leadSpecialization(l),
    attributionSource(l),
    l.medium,
    l.campaign,
    l.university,
    l.status,
    masked ? maskContactText(l.failReason) : l.failReason,
    l.receivedAt,
  ]), ...universities.map((name) => {
    const batch = deliveryMaps[index].get(name);
    return batch ? deliveryResult(batch) : '';
  })]);
  const csv = [headers, ...rows].map((r) => r.map((c) => {
    const text = String(c || '');
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  }).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function mapStatus(s: string | null): string {
  if (!s) return "Pending";
  if (s === "Success") return "Pushed";
  if (s === "Fail" || s === "failed") return "Failed";
  if (s === "Duplicate" || s === "duplicate") return "Duplicate";
  if (s === "Needs_Review") return "Needs review";
  if (s === "Received") return "Received";
  if (s === "pending") return "Pending";
  return s;
}

export function AllLeadsPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';
  const [downloadHistory, setDownloadHistory] = useState<{ summary: Array<{ email: string; downloads: number; leads: number }>; recent: Array<{ email: string; scope: string; lead_count: number; created_at: string }> } | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  async function loadDownloadHistory() {
    try {
      const response = await fetch('/api/lead-downloads', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not load download history');
      setDownloadHistory(await response.json());
    } catch (error) { toast({ title: 'Download history unavailable', description: String(error), variant: 'destructive' }); }
  }
  async function downloadLeads(rows: LmsLead[], scope: 'filtered' | 'selected') {
    const downloadable = rows.filter((lead) => !isTestingLead(lead));
    if (!downloadable.length || downloadBusy) {
      if (rows.length && !downloadBusy) toast({ title: 'No downloadable leads', description: 'Testing leads are excluded from downloads.' });
      return;
    }
    setDownloadBusy(true);
    try {
      const byContact = new Map<string, LmsLead>();
      for (const lead of downloadable) {
        const key = leadIdentity(lead);
        const current = byContact.get(key);
        if (!current || lead.receivedAt > current.receivedAt) byContact.set(key, lead);
      }
      const uniqueRows = [...byContact.values()];
      const response = await fetch('/api/lead-downloads', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, lead_ids: uniqueRows.map((lead) => lead.id) }) });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not record this download');
      downloadCSV(uniqueRows, `${scope === 'selected' ? 'selected' : 'all'}-leads.csv`, !isAdmin, histories);
      if (isAdmin && downloadHistory) void loadDownloadHistory();
    } catch (error) { toast({ title: 'Download unavailable', description: String(error), variant: 'destructive' }); }
    finally { setDownloadBusy(false); }
  }
  const [leads, setLeads] = useState<LmsLead[]>([]);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [rowsPerPageMode, setRowsPerPageMode] = useState('25');
  const [customRows, setCustomRows] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalSubmissions, setTotalSubmissions] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const loadingInbox = useRef(0);
  const [inboxError, setInboxError] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [mediumFilter, setMediumFilter] = useState('all');
  const [campaignFilter, setCampaignFilter] = useState("");
  const [courseFilter, setCourseFilter] = useState('all');
  const [specializationFilter, setSpecializationFilter] = useState('all');
  const [connectionFilter, setConnectionFilter] = useState('all');
  const [universityFilter, setUniversityFilter] = useState("all");
  const [cityFilter, setCityFilter] = useState("all");
  const [testFilter, setTestFilter] = useState('genuine');
  const [stateFilter, setStateFilter] = useState('all');
  const [contactFilter, setContactFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState(() => leadDay({ receivedAt: new Date().toISOString() } as LmsLead));
  const [dateTo, setDateTo] = useState(() => leadDay({ receivedAt: new Date().toISOString() } as LmsLead));
  const [reportFrom, setReportFrom] = useState(() => leadDay({ receivedAt: new Date().toISOString() } as LmsLead));
  const [reportTo, setReportTo] = useState(() => leadDay({ receivedAt: new Date().toISOString() } as LmsLead));
  const [reportCampaign, setReportCampaign] = useState('');
  const [reportRows, setReportRows] = useState<Array<{ university: string; total: number; success: number; failed: number; duplicate: number; pending: number }>>([]);
  const [reportLoading, setReportLoading] = useState(false);
  const [segment, setSegment] = useState('all');
  const [selectionIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [assignmentIds, setAssignmentIds] = useState<string[]>([]);
  const [assignmentUsers, setAssignmentUsers] = useState<Array<{ id: string; email: string; full_name: string | null }>>([]);
  const [assignee, setAssignee] = useState('');
  const [assignmentBucket, setAssignmentBucket] = useState('');
  const [assignmentMode, setAssignmentMode] = useState('single');
  const [assignmentResult, setAssignmentResult] = useState<Array<{name:string;count:number}>>([]);
  const equalRecipients = ['pooja','mishika','neelam'].map(name => assignmentUsers.find(person => person.email.toLowerCase() === `${name}@dekhocampus.com`)).filter(Boolean);
  const assignmentPlan = assignmentMode === 'equal'
    ? (equalRecipients.length === 3 ? roundRobinAssignments(assignmentIds, equalRecipients.map(person => person!.id)) : [])
    : (assignee ? [{id:assignee,leadIds:assignmentIds}] : []);
  const [assignmentBusy, setAssignmentBusy] = useState(false);
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [deleteIds, setDeleteIds] = useState<string[]>([]);
  const [deleteStage, setDeleteStage] = useState<'question' | 'impact' | 'reason' | 'confirm' | null>(null);
  const [deleteText, setDeleteText] = useState('');
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteToken, setDeleteToken] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [automationMode, setAutomationMode] = useState(false);
  const [pushProgress, setPushProgress] = useState(0);
  const [pushUniversities, setPushUniversities] = useState<Array<{ id: string; name: string }>>([]);
  const [pushUniversityIds, setPushUniversityIds] = useState<string[]>([]);
  const [pushResultLeadIds, setPushResultLeadIds] = useState<string[]>([]);
  const [pushResult, setPushResult] = useState<PushSummary | null>(null);
  const [failureReportOpen, setFailureReportOpen] = useState(false);
  const [retryCandidates, setRetryCandidates] = useState<RetryCandidate[]>([]);
  const [retryUniversityIds, setRetryUniversityIds] = useState<string[]>([]);
  const [retryOpen, setRetryOpen] = useState(false);
  const [forceRetry, setForceRetry] = useState(false);
  const [retryDiscovering, setRetryDiscovering] = useState(false);
  const [retryRunning, setRetryRunning] = useState(false);
  const [retryPhase, setRetryPhase] = useState<'idle' | 'running' | 'pausing' | 'paused' | 'stopping'>('idle');
  const retryControlRef = useRef<'running' | 'paused' | 'stopped'>('running');
  const retryResumeRef = useRef<(() => void) | null>(null);
  const [retryProgress, setRetryProgress] = useState(0);
  const [retryResults, setRetryResults] = useState<ReturnType<typeof retryResultRows>>([]);
  const [retryError, setRetryError] = useState('');
  const waitingRetryBatches = retryResults.filter(row => row.status === 'Rate_Limited' && row.batchId)
    .map(row => row.batchId!).join(',');
  useEffect(() => {
    if (!waitingRetryBatches) return;
    let active = true, pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const { data, error } = await api.from('leads').fresh()
          .select('id,batch_id,status,api_response,created_at')
          .in('batch_id', waitingRetryBatches.split(','))
          .order('created_at', { ascending: false }).limit(1000);
        if (!error && active) setRetryResults(current => current.map(row => {
          const latest = data?.find(item => item.batch_id === row.batchId);
          return row.status === 'Rate_Limited' && latest
            ? { ...row, status: latest.status, reason: retryReason(latest.api_response) } : row;
        }));
      } catch { /* Keep the queued result; the next poll will refresh it. */ }
      finally { pending = false; }
    };
    void poll();
    const timer = window.setInterval(poll, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [waitingRetryBatches]);

  const [detailLead, setDetailLead] = useState<LmsLead | null>(null);
  const [deliveryJson, setDeliveryJson] = useState<{ request: unknown; response: unknown } | null>(null);
  const [deliveryJsonLoading, setDeliveryJsonLoading] = useState(false);
  async function openAssignment(ids: string[]) {
    const eligible = leads.filter((lead) => ids.includes(lead.id) && lead.isInbound).map((lead) => lead.id);
    if (!eligible.length) { toast({ title: 'Select incoming leads', description: 'Only leads received in All Leads can be assigned.' }); return; }
    setAssignmentIds(eligible);
    setAssignee('');
    setAssignmentMode('single');
    setAssignmentBucket('');
    setAssignmentResult([]);
    setAssignmentUsers([]);
    setAssignmentOpen(true);
    try {
      const response = await fetch('/api/counsellor-sheet?action=users', { credentials: 'same-origin' });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not load counsellors');
      setAssignmentUsers((await response.json()).users);
    } catch (error) { toast({ title: 'Counsellors unavailable', description: String(error), variant: 'destructive' }); }
  }
  async function assignLeads() {
    if (!assignmentBucket || !assignmentPlan.length || !assignmentIds.length || assignmentBusy) return;
    setAssignmentBusy(true);
    const completed = new Set<string>();
    const counts = new Map<string,number>();
    try {
      for (const group of assignmentPlan) {
        for (let offset = 0; offset < group.leadIds.length; offset += 100) {
          const chunk = group.leadIds.slice(offset, offset + 100);
          const response = await fetch('/api/counsellor-sheet', { method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_ids: chunk, assigned_to: group.id, assignment_bucket: assignmentBucket }) });
          if (!response.ok) throw new Error((await response.json()).error || 'Could not assign leads');
          chunk.forEach(id => completed.add(id));
          counts.set(group.id,(counts.get(group.id)||0)+chunk.length);
        }
      }
      toast({ title: `${completed.size} leads assigned`, description: `Saved in ${assignmentBucket === 'recovery' ? 'Ad leads needing resolution' : 'Assigned bulk leads'}. Open Counsellor overview to track follow-ups.` });
    } catch (error) { toast({ title: `Assignment stopped · ${completed.size} confirmed`, description: String(error), variant: 'destructive' }); }
    finally {
      setAssignmentResult([...counts].map(([id,count])=>({name:assignmentUsers.find(person=>person.id===id)?.full_name || assignmentUsers.find(person=>person.id===id)?.email || 'Counsellor',count})));
      setAssignmentIds(current=>current.filter(id=>!completed.has(id)));
      setSelectedIds(current=>new Set([...current].filter(id=>!completed.has(id))));
      setAssignmentBusy(false);
    }
  }
  const loadDeliveryReport = useCallback(async () => {
    if (!reportFrom || !reportTo || reportFrom > reportTo) return;
    setReportLoading(true);
    try {
      const { data, error } = await api.functions.invoke('university-delivery-report', { body: { from: reportFrom, to: reportTo } });
      if (error) throw error;
      setReportRows(data?.rows || []);
    } catch (error) { toast({ title: 'Could not load delivery report', description: String(error), variant: 'destructive' }); }
    finally { setReportLoading(false); }
  }, [reportFrom, reportTo, toast]);
  useEffect(() => { if (user?.id) void loadDeliveryReport(); }, [user?.id, loadDeliveryReport]);
  const openDeliveryJson = async (batchId: string) => {
    setDeliveryJsonLoading(true);
    try {
      const { data, error } = await api.functions.invoke('university-delivery-json', { body: { batch_id: batchId } });
      if (error) throw error;
      setDeliveryJson(data);
    } catch (error) {
      toast({ title: 'Could not load saved transaction', description: String(error), variant: 'destructive' });
    } finally { setDeliveryJsonLoading(false); }
  };
  const [showFilters, setShowFilters] = useState(false);
  const [sortCol, setSortCol] = useState<string>("receivedAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showAutomation, setShowAutomation] = useState(false);
  const [showAttribution, setShowAttribution] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [showInsights, setShowInsights] = useState(false);
  const [showReportDetails, setShowReportDetails] = useState(false);
  const [showUniversityBreakdown, setShowUniversityBreakdown] = useState(false);
  const [failureReasons, setFailureReasons] = useState<Record<string, string>>({});
  const [attributionVersion, setAttributionVersion] = useState(0);
  const fetchLeads = useCallback(
    async (_forceRefresh = false) => {
      const requestId = ++loadingInbox.current;
      setLeads([]); setSelectedIds(new Set());
      setLoading(true);
      setInboxError(false);
      try {
        const inboundData: any[] = [];
        let afterId: string | undefined;
        while (true) {
          let query = api.from('inbound_leads').select('*').is('deleted_at', null);
          if (_forceRefresh) query = query.fresh();
          if (dateFrom) query = query.gte('created_at',new Date(dateFrom+'T00:00:00+05:30').toISOString().slice(0,19).replace('T',' '));
          if (dateTo) query = query.lt('created_at',new Date(Date.parse(dateTo+'T00:00:00+05:30')+86400000).toISOString().slice(0,19).replace('T',' '));
          if (afterId) query = query.gt('id', afterId);
          const { data, error } = await query.order('id', { ascending: true }).limit(500);
          if (requestId !== loadingInbox.current) return;
          if (error) throw error;
          inboundData.push(...(data || []));
          if (!data || data.length < 500) break;
          afterId = data[data.length - 1].id;
        }
        const deliveries: Record<string, LeadDelivery[]> = {};
        for (let offset = 0; offset < inboundData.length; offset += 500) {
          const { data, error } = await api.functions.invoke('all-leads-deliveries', {
            body: { lead_ids: inboundData.slice(offset, offset + 500).map((lead) => lead.id) },
          });
          if (error) throw error;
          if (requestId !== loadingInbox.current) return;
          Object.assign(deliveries, data?.deliveries || {});
        }

        const incoming: LmsLead[] = [...new Map(inboundData.map((lead) => [lead.id, lead])).values()].map((lead: any) => ({
          id: lead.id, name: isAdmin ? cleanLeadName(lead.name).name : lead.name || '',
          originalName: lead.extra_data?.original_name ?? lead.name ?? '', email: lead.email || '',
          mobile: tenDigitMobile(lead.mobile || ''), originalMobile: lead.mobile || '',
          city: lead.city || '', course: lead.course || '', specialization: lead.extra_data?.specialization || lead.extra_data?.specialisation || '',
          source: lead.source || lead.connection_name || 'Generic API', campaign: lead.campaign || '',
          medium: lead.extra_data?.attribution_medium || lead.extra_data?.utm_medium || lead.extra_data?.lead_medium || lead.extra_data?.medium || '',
          university: lead.batch_ids?.length ? `${lead.batch_ids.length} destinations` : 'Inbox only',
          universityId: '', status: 'Received', failReason: '', receivedAt: lead.created_at,
          apiResponse: '', retryCount: 0, batchId: '', triggerSource: lead.connection_name || 'Generic API',
          isInbound: true, destinationCount: lead.batch_ids?.length || 0,
          identityKey: lead.contact_identity || '',
          batchIds: lead.batch_ids || [],
          extraData: lead.extra_data || {},
          matchedRules: lead.matched_rules || [],
          skippedDestinations: lead.skipped_destinations || 0,
          deliveries: (deliveries[lead.id] || []).map((batch) => ({ ...batch, isInbound: true })),
        }));
        if (requestId !== loadingInbox.current) return;
        setLeads(incoming.sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || '')));
        setTotalSubmissions(incoming.length);
      } catch (err: any) {
        if (requestId !== loadingInbox.current) return;
        setInboxError(true);
        console.error("Error fetching leads:", err);
        toast({ title: "Error", description: "Failed to load leads", variant: "destructive" });
      } finally {
        if (requestId === loadingInbox.current) setLoading(false);
      }
    },
    [toast, isAdmin, dateFrom, dateTo],
  );

  useEffect(() => {
    const timer=window.setTimeout(()=>void fetchLeads(),150);
    return()=>{window.clearTimeout(timer);loadingInbox.current++;};
  }, [fetchLeads]);

  const warmedInbox = useRef(false);
  useEffect(()=>{
    if(loading||warmedInbox.current)return;
    warmedInbox.current=true;
    let cancelled=false;
    const timer=window.setTimeout(async()=>{
      const today=leadDay({receivedAt:new Date().toISOString()} as LmsLead);
      for(const [from,to] of [[daysBefore(today,1),daysBefore(today,1)],[daysBefore(today,29),today],['','']]){
        if(cancelled)return;
        let query=api.from('inbound_leads').select('*').is('deleted_at',null);
        if(from)query=query.gte('created_at',new Date(from+'T00:00:00+05:30').toISOString().slice(0,19).replace('T',' '));
        if(to)query=query.lt('created_at',new Date(Date.parse(to+'T00:00:00+05:30')+86400000).toISOString().slice(0,19).replace('T',' '));
        await query.order('id',{ascending:true}).limit(500);
      }
    },1500);
    return()=>{cancelled=true;window.clearTimeout(timer);};
  },[loading,leads.length]);

  const repeatKeys = useMemo(() => {
    const counts = new Map<string, number>();
    for (const lead of leads.filter((item) => item.isInbound)) {
      const key = leadIdentity(lead);
      if (key !== lead.id) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key));
  }, [leads]);

  const filtered = useMemo(() => {
    const result = leads.filter((l) => {
      if (testFilter === 'test' ? !isTestingLead(l) : isTestingLead(l)) return false;
      if (deferredSearch.trim() && !fuzzyMatch(deferredSearch, [l.name, l.email, l.mobile, l.originalMobile, l.campaign,
        attributionSource(l), l.medium, leadCourse(l), leadSpecialization(l), l.city, leadState(l), l.university, l.status,
        l.triggerSource, ...Object.entries(l.extraData || {}).flat(),
        ...l.deliveries.flatMap((batch) => [batch.universities?.name || '', deliveryResult(batch)])]))
        return false;
      if (segment === 'repeat' ? !repeatKeys.has(leadIdentity(l)) : segment !== 'all' && leadChannel(l) !== segment) return false;
      const universityDeliveries = universityFilter === 'all' ? l.deliveries :
        universityFilter === MISSING_VALUE ? [] : l.deliveries.filter((batch) => batch.universities?.name === universityFilter);
      if (universityFilter === MISSING_VALUE ? l.deliveries.length > 0 : universityFilter !== 'all' && !universityDeliveries.length) return false;
      if (!matchesStatus(l.status, universityDeliveries.map(deliveryResult), statusFilter)) return false;
      if (!matchesChoice(attributionSource(l), sourceFilter)) return false;
      if (!matchesChoice(l.medium, mediumFilter)) return false;
      if (!matchesChoice(l.campaign, campaignFilter, '')) return false;
      if (!matchesChoice(l.triggerSource, connectionFilter)) return false;
      if (!matchesChoice(leadCourse(l), courseFilter)) return false;
      if (!matchesChoice(leadSpecialization(l), specializationFilter)) return false;
      if (!matchesChoice(l.city, cityFilter)) return false;
      if (!matchesChoice(leadState(l), stateFilter)) return false;
      if (contactFilter === 'both' && (!l.email || !l.mobile)) return false;
      if (contactFilter === 'email' && !l.email) return false;
      if (contactFilter === 'mobile' && !l.mobile) return false;
      const day = leadDay(l);
      if ((dateFrom && day < dateFrom) || (dateTo && day > dateTo)) return false;
      return true;
    });
    result.sort((a, b) => {
      const av = sortCol === 'source' ? attributionSource(a) : String(a[sortCol as keyof LmsLead] ?? '');
      const bv = sortCol === 'source' ? attributionSource(b) : String(b[sortCol as keyof LmsLead] ?? '');
      const comparison = av.localeCompare(bv, undefined, { sensitivity: 'base', numeric: true });
      return sortDir === 'asc' ? comparison : -comparison;
    });
    return result;
  }, [leads, repeatKeys, deferredSearch, segment, statusFilter, sourceFilter, mediumFilter, campaignFilter,
    courseFilter, specializationFilter, connectionFilter, universityFilter, cityFilter, stateFilter, contactFilter, dateFrom, dateTo, sortCol, sortDir, testFilter]);

  // All action handlers use the filtered intersection, even before effects run.
  const selectedIds = useMemo<Set<string>>(() => matchingSelection(selectionIds, filtered), [selectionIds, filtered]);
  useEffect(() => {
    setSelectedIds(current => {
      const next = matchingSelection(current, filtered);
      return next.size === current.size ? current : next;
    });
  }, [filtered]);

  // A person is grouped only when both contact identifiers agree. Every submission remains available below the row.
  const grouped = useMemo(() => {
    const groups = new Map<string, LmsLead[]>();
    for (const lead of filtered) {
      const key = leadIdentity(lead);
      const items = groups.get(key);
      if (items) items.push(lead);
      else groups.set(key, [lead]);
    }
    return [...groups.entries()].map(([key, items]) => {
      const history = [...items].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
      return { key, items: history, latest: history[0], firstAt: history[history.length - 1].receivedAt };
    });
  }, [filtered]);

  const histories = useMemo(() => {
    const byContact = new Map<string, LmsLead[]>();
    for (const lead of leads) {
      const key = leadIdentity(lead);
      const items = byContact.get(key) || [];
      items.push(lead);
      byContact.set(key, items);
    }
    return [...byContact.values()];
  }, [leads]);
  const resolvedDestinations = useMemo(() => {
    const byContact = new Map<string, Set<string>>();
    for (const items of histories) {
      byContact.set(leadIdentity(items[0]), acceptedDestinations(items));
    }
    return byContact;
  }, [histories]);
  const unresolvedFailures = useMemo(() => histories.flatMap((items) =>
    summarizeDeliveries(items).deliveries.filter((batch) => deliveryResult(batch) === 'Failed' &&
      !resolvedDestinations.get(leadIdentity(items[0]))?.has(batch.university_id || batch.universities?.name || ''))
      .map((batch) => ({ lead: items[0], batch }))), [histories, resolvedDestinations]);

  const totalPages = Math.max(1, Math.ceil(grouped.length / rowsPerPage));
  const safePage = Math.min(currentPage, totalPages);
  const pageGroups = grouped.slice((safePage - 1) * rowsPerPage, safePage * rowsPerPage);
  const visibleRows = pageGroups.flatMap(({ key, items, latest }) => expanded.has(key) ? items : [latest]);
  const selectedMatchingCount = filtered.filter((lead) => selectedIds.has(lead.id)).length;

  useEffect(() => { setCurrentPage(1); }, [search, segment, statusFilter, sourceFilter, mediumFilter,
    campaignFilter, courseFilter, specializationFilter, connectionFilter, universityFilter, cityFilter, stateFilter, contactFilter, dateFrom, dateTo,
    sortCol, sortDir, rowsPerPage, testFilter]);

  const field = (lead: LmsLead, ...names: string[]) => {
    const values = lead.extraData || {};
    const found = Object.entries(values).find(([key]) => names.some((name) =>
      key.toLowerCase().replace(/[^a-z0-9]/g, '') === name.toLowerCase().replace(/[^a-z0-9]/g, '')));
    return found?.[1] || '-';
  };

  const segmentCounts = useMemo(() => {
    const count = (items: LmsLead[]) => new Set(items.map(leadIdentity)).size;
    return { all: count(leads), facebook: count(leads.filter((lead) => leadChannel(lead) === 'facebook')),
      google: count(leads.filter((lead) => leadChannel(lead) === 'google')),
      other: count(leads.filter((lead) => leadChannel(lead) === 'other')), repeat: repeatKeys.size };
  }, [leads, repeatKeys]);
  const viewSummary = useMemo(() => grouped.reduce((counts, group) => {
    const { deliveries, pushed, notPushed } = summarizeDeliveries(group.items);
    if (!deliveries.length) counts.inboxOnly++;
    if (pushed) counts.sent++;
    if (notPushed) counts.needsAttention++;
    return counts;
  }, { inboxOnly: 0, sent: 0, needsAttention: 0 }), [grouped]);
  const todayIndia = leadDay({ receivedAt: new Date().toISOString() } as LmsLead);
  const showingToday = dateFrom === todayIndia && dateTo === todayIndia;
  const insights = useMemo(() => {
    const delivery = { sent: 0, failed: 0, duplicate: 0, pending: 0 };
    const sourceCounts = new Map<string, number>();
    const campaignCounts = new Map<string, number>();
    let todayCount = 0;
    for (const group of grouped) {
      const lead = group.latest;
      if (leadDay(lead) === todayIndia) todayCount++;
      const source = attributionSource(lead);
      sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
      if (lead.campaign) campaignCounts.set(lead.campaign, (campaignCounts.get(lead.campaign) || 0) + 1);
      for (const item of summarizeDeliveries(group.items).deliveries) {
        const result = deliveryResult(item);
        if (result === 'Pushed') delivery.sent++;
        else if (result === 'Duplicate') delivery.duplicate++;
        else if (result === 'Pending') delivery.pending++;
        else delivery.failed++;
      }
    }
    const completed = delivery.sent + delivery.failed + delivery.duplicate;
    const highest = (values: Map<string, number>) => [...values].sort((a, b) => b[1] - a[1])[0] || ['', 0];
    return { todayCount, delivery, successRate: completed ? Math.round(delivery.sent / completed * 100) : 0,
      topSource: highest(sourceCounts), topCampaign: highest(campaignCounts),
      sources: [...sourceCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) };
  }, [grouped, todayIndia]);
  const universityBreakdown = useMemo(() => {
    const values = new Map<string, { university: string; sent: number; failed: number; duplicate: number; pending: number; total: number }>();
    for (const group of grouped) for (const item of summarizeDeliveries(group.items).deliveries) {
      const university = item.universities?.name || 'Unknown university';
      const row = values.get(university) || { university, sent: 0, failed: 0, duplicate: 0, pending: 0, total: 0 };
      const result = deliveryResult(item);
      row.total++;
      if (result === 'Pushed') row.sent++;
      else if (result === 'Duplicate') row.duplicate++;
      else if (result === 'Pending') row.pending++;
      else row.failed++;
      values.set(university, row);
    }
    return [...values.values()].sort((a, b) => b.failed - a.failed || b.sent - a.sent || a.university.localeCompare(b.university));
  }, [grouped]);

  const sources = useMemo(() => [...new Set(leads.map(attributionSource).filter((value) => value !== '-'))].sort(), [leads]);
  const media = useMemo(() => [...new Set(leads.map((lead) => lead.medium).filter(Boolean))].sort(), [leads]);
  const campaigns = useMemo(() => [...new Set(leads.map((lead) => lead.campaign).filter(Boolean))].sort(), [leads]);
  const attributionPairs = useMemo(() => {
    const fields = [
      { label: 'Source', original: 'incoming_source', current: (lead: LmsLead) => attributionSource(lead) },
      { label: 'Medium', original: 'incoming_medium', current: (lead: LmsLead) => lead.medium },
      { label: 'Campaign', original: 'incoming_campaign', current: (lead: LmsLead) => lead.campaign },
    ];
    return fields.map(({ label, original, current }) => {
      const counts = new Map<string, { incoming: string; shown: string; count: number }>();
      for (const lead of leads) {
        const shown = current(lead) || '—';
        const incoming = lead.extraData && Object.hasOwn(lead.extraData, original)
          ? lead.extraData[original] || '—' : shown;
        const key = JSON.stringify([incoming, shown]);
        const pair = counts.get(key);
        if (pair) pair.count++;
        else counts.set(key, { incoming, shown, count: 1 });
      }
      return { label, pairs: [...counts.values()].sort((a, b) =>
        (label === 'Source' ? 0 : Number(b.shown === 'DJE100') - Number(a.shown === 'DJE100')) ||
        b.count - a.count || a.incoming.localeCompare(b.incoming)) };
    });
  }, [leads]);
  const courses = useMemo(() => [...new Set(leads.map(leadCourse).filter(Boolean))].sort(), [leads]);
  const specializations = useMemo(() => [...new Set(leads.map(leadSpecialization).filter(Boolean))].sort(), [leads]);
  const connections = useMemo(() => [...new Set(leads.map((lead) => lead.triggerSource).filter(Boolean))].sort(), [leads]);
  const universities = useMemo(() => [...new Set(leads.flatMap((lead) =>
    lead.deliveries.map((batch) => batch.universities?.name || '').filter(Boolean)))], [leads]);
  const cities = useMemo(() => [...new Set(leads.map((l) => l.city).filter(Boolean))].sort(), [leads]);
  const states = useMemo(() => [...new Set(leads.map(leadState).filter(Boolean))].sort(), [leads]);

  const toggleSort = (col: string) => {
    if (sortCol === col) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortCol(col);
      setSortDir("asc");
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const toggleAll = () => {
    setSelectedIds(current => togglePageSelection(current, filtered, visibleRows));
  };

  const prepareRetry = useCallback(async (selected: LmsLead[], onlyBatchId?: string, force = false) => {
    if (retryDiscovering || retryRunning) return;
    setRetryDiscovering(true);
    try {
      const history = onlyBatchId ? selected : retryHistoryForSelection(selected, leads, leadIdentity);
      const { directIds, batchIds } = retrySources(history, onlyBatchId, true);
      const { data: universityRows } = await api.from('universities').select('id,name').range(0, 999);
      const universityNames = new Map((universityRows || []).map((row: any) => [row.id, row.name]));
      const discover = async (forced: boolean) => {
      const candidates = new Map<string, RetryCandidate>();
      for (const [field, ids] of [['id', directIds], ['batch_id', batchIds]] as const) {
        for (let start = 0; start < ids.length; start += 250) {
          for (let offset = 0; ; offset += 1000) {
            const { data, error } = await api.from('leads')
              .select('id,name,email,mobile,university_id,retry_count,extra_data,universities(name)')
              .in(field, ids.slice(start, start + 250)).in('status', forced ? ['Fail', 'failed', 'DLL_Blocked', 'Needs_Review', 'Archive_Error', 'Retried', 'Success', 'Duplicate'] : ['Fail', 'failed', 'DLL_Blocked', 'Retried', 'Success', 'Duplicate'])
              .is('deleted_at', null).range(offset, offset + 999);
            if (error) throw error;
            for (const row of data || []) {
              candidates.set(row.id, { id: row.id, name: row.name, email: row.email, mobile: row.mobile,
                universityId: row.university_id, inboundId: row.extra_data?.inbound_lead_id,
                universityName: universityNames.get(row.university_id) || row.universities?.name || 'Unknown destination' });
            }
            if ((data || []).length < 1000) break;
          }
        }
      }
      return [...candidates.values()];
      };
      let found = await discover(force);
      if (!found.length) {
        if (isAdmin && !force) {
          found = await discover(true);
          force = found.length > 0;
        }
      }
      if (!found.length) {
        toast({ title: 'No retryable delivery found', description: 'The selected delivery has no unresolved lead record. An in-progress delivery must finish before it can be retried.' });
        return;
      }
      const universities = new Set(found.map((candidate) => candidate.universityId));
      setRetryCandidates(retryCandidatesForUniversities(found, [...universities]));
      setForceRetry(force);
      setRetryUniversityIds([...universities]);
      setRetryProgress(0);
      setRetryResults([]);
      setRetryError('');
      setRetryPhase('idle');
      setRetryOpen(true);
    } catch (error: any) {
      toast({ title: 'Could not check failed leads', description: error.message, variant: 'destructive' });
    } finally {
      setRetryDiscovering(false);
    }
  }, [retryDiscovering, retryRunning, toast, isAdmin, leads]);

  const handleRetryLead = useCallback((lead: LmsLead) => prepareRetry([lead]), [prepareRetry]);
  const handleRetryDelivery = useCallback((batch: LeadDelivery) => prepareRetry([], batch.id), [prepareRetry]);
  const handleBulkRetry = useCallback(() => prepareRetry(leads.filter((lead) => selectedIds.has(lead.id))),
    [prepareRetry, leads, selectedIds]);
  const handleForceRetry = () => prepareRetry(leads.filter((lead) => selectedIds.has(lead.id)), undefined, true);

  const pushSelectedToUniversities = async (leadIds: string[], useAutomations = false) => {
    const eligibleIds = leadIds.filter((id) => !leads.some((lead) => lead.id === id && isTestingLead(lead)));
    if (!eligibleIds.length) {
      toast({ title: 'Testing lead', description: 'Testing leads cannot be pushed to universities.' });
      return false;
    }
    if (eligibleIds.length < leadIds.length) toast({ title: 'Testing leads excluded', description: 'Only regular leads will be pushed.' });
    const { data, error } = await api.from('universities').select('id,name').order('name', { ascending: true }).range(0, 999);
    if (error) { toast({ title: 'Could not load universities', description: error.message, variant: 'destructive' }); return false; }
    setSelectedIds(new Set(eligibleIds));
    setPushResultLeadIds(eligibleIds);
    setPushUniversities(data || []);
    setPushUniversityIds([]);
    setPushProgress(0);
    setPushResult(null);
    setAutomationMode(useAutomations);
    setPushOpen(true);
    return true;
  };

  const runSelectedAutomations = async (leadIds: string[]) => {
    if (pushBusy || !await pushSelectedToUniversities(leadIds, true)) return;
    leadIds = leadIds.filter((id) => !leads.some((lead) => lead.id === id && isTestingLead(lead)));
    setPushBusy(true);
    const total: PushSummary = { queued: 0, already_delivered: 0, in_progress_or_review: 0,
      no_matching_rules: 0, by_university: {} };
    let checked = 0;
    try {
      for (let start = 0; start < leadIds.length; start += 10) {
        const { data, error } = await api.functions.invoke('run-selected-automations', {
          body: { lead_ids: leadIds.slice(start, start + 10) },
        });
        if (error) throw error;
        addPushSummary(total, data);
        checked = Math.min(start + 10, leadIds.length);
        setPushProgress(checked);
      }
      setPushUniversityIds(Object.keys(total.by_university));
      setPushResult(total);
      await fetchLeads(true);
    } catch (error) {
      setPushUniversityIds(Object.keys(total.by_university));
      setPushResult(total);
      toast({ title: 'Automation check stopped', description: `${checked} leads checked. ${String(error)} Refresh results before retrying.`, variant: 'destructive' });
      await fetchLeads(true);
    } finally { setPushBusy(false); }
  };

  const runSelectedPush = async () => {
    if (!pushUniversityIds.length || pushBusy) return;
    setPushBusy(true);
    const ids = [...selectedIds];
    setPushResultLeadIds(ids);
    const total: PushSummary = { queued: 0, already_delivered: 0, in_progress_or_review: 0, by_university: {} };
    let checked = 0;
    try {
      for (let start = 0; start < ids.length; start += 100) {
        const { data, error } = await api.functions.invoke('push-selected-leads', {
          body: { lead_ids: ids.slice(start, start + 100), university_ids: pushUniversityIds },
        });
        if (error) throw error;
        addPushSummary(total, data);
        checked = Math.min(start + 100, ids.length);
        setPushProgress(checked);
      }
      setPushResult(total);
      await fetchLeads(true);
    } catch (error) {
      setPushResult(total);
      toast({ title: 'Push stopped', description: `${checked} leads checked. ${String(error)} Refresh results before trying again.`, variant: 'destructive' });
      await fetchLeads(true);
    } finally { setPushBusy(false); }
  };

  const pushOutcomes = useMemo(() => {
    const selectedHistories = pushResultHistories(leads, pushResultLeadIds, leadIdentity);
    return pushUniversities.filter((university) => pushUniversityIds.includes(university.id)).map((university) => {
      const counts = { Pushed: 0, Duplicate: 0, Failed: 0, Pending: 0, 'Not sent': 0 };
      for (const items of selectedHistories) counts[destinationResult(items, university.id)]++;
      const reasons = [...new Set(selectedHistories.filter(items => destinationResult(items, university.id) === 'Failed').flatMap(items => items.flatMap(lead => lead.deliveries)).filter(batch => batch.university_id === university.id && deliveryResult(batch) === 'Failed').map(batch => batch.error_message).filter(Boolean))];
      return { ...university, counts, reasons };
    });
  }, [leads, histories, pushResultLeadIds, pushUniversities, pushUniversityIds]);

  const retryUniversities = [...new Map(retryCandidates.map((candidate) =>
    [candidate.universityId, candidate.universityName] as const)).entries()]
    .sort((left, right) => left[1].localeCompare(right[1], undefined, { sensitivity: 'base' }));
  const chosenRetryCandidates = retryCandidatesForUniversities(retryCandidates, retryUniversityIds);
  const retryInboundIds = [...new Set(retryCandidates.map((candidate) => candidate.inboundId)
    .filter((id): id is string => !!id))];
  const retryBreakdown = retryUniversities.filter(([id]) => retryUniversityIds.includes(id))
    .map(([id, name]) => {
      const total = chosenRetryCandidates.filter((candidate) => candidate.universityId === id).length;
      const results = retryResults.filter((result) => result.universityId === id);
      return { id, name, total, accepted: results.filter((result) => result.status === 'Success').length,
        duplicate: results.filter((result) => result.status === 'Duplicate').length,
        failed: results.filter((result) => !['Success', 'Duplicate', 'Skipped', 'Rate_Limited'].includes(result.status)).length,
        skipped: results.filter((result) => result.status === 'Skipped').length,
        queued: results.filter((result) => result.status === 'Rate_Limited').length,
        remaining: Math.max(0, total - results.length) };
    });
  const retryGroups = useMemo(() => {
    const groups = new Map<string, { university: string; status: string; reason: string; rows: typeof retryResults }>();
    for (const result of retryResults) {
      const reason = result.reason || (result.status === 'Fail' ? 'No partner reason recorded.' : '');
      const key = JSON.stringify([result.universityId, result.status, reason]);
      if (!groups.has(key)) groups.set(key, { university: result.universityName, status: result.status, reason, rows: [] });
      groups.get(key)!.rows.push(result);
    }
    return [...groups.values()];
  }, [retryResults]);

  const runRetry = async () => {
    if (!retryUniversityIds.length || !chosenRetryCandidates.length || retryRunning) return;
    retryControlRef.current = 'running';
    setRetryRunning(true);
    setRetryPhase('running');
    setRetryError('');
    let attempted = 0;
    let processed = 0;
    const outcomes: ReturnType<typeof retryResultRows> = [];
    try {
      const { data: rateRows, error: rateError } = await api.from('universities')
        .select('id,leads_per_minute,leads_per_5_seconds').in('id', retryUniversityIds);
      if (rateError) throw rateError;
      const rates = new Map((rateRows || []).map((row: any) => [row.id, universitySendInterval(row)]));
      const nextSend = new Map<string, number>();
      // Small requests keep partner timeouts below the proxy deadline.
      for (let start = 0; start < chosenRetryCandidates.length; start += 2) {
        if (retryControlRef.current === 'paused') {
          setRetryPhase('paused');
        }
        if (!await waitForRetry(retryControlRef, retryResumeRef)) break;
        // Independent single-lead requests update the popup as each result arrives.
        // Keep at most two in flight; server-side university rate limits still apply.
        await runRetryPair(chosenRetryCandidates.slice(start, start + 2), async (candidate) => {
          const due = Math.max(Date.now(), nextSend.get(candidate.universityId) || 0);
          nextSend.set(candidate.universityId, due + Number(rates.get(candidate.universityId) || 1000));
          while (Date.now() < due || retryControlRef.current === 'paused') {
            if (retryControlRef.current === 'stopped') return null;
            await new Promise(resolve => setTimeout(resolve, 200));
          }
          if (retryControlRef.current === 'stopped') return null;
          const { data, error } = await api.functions.invoke('retry-leads', { body: { lead_ids: [candidate.id], force: forceRetry, recheck: true } });
          if (error) throw error;
          return data;
        }, (data) => {
          if (!data) return;
          attempted += Number(data?.retried || 0);
          outcomes.push(...retryResultRows(chosenRetryCandidates, data?.results || []));
          setRetryResults(current => outcomes.map(row => {
            const resolved = current.find(old => old.leadId === row.leadId && old.batchId === row.batchId);
            return row.status === 'Rate_Limited' && resolved && resolved.status !== 'Rate_Limited' ? resolved : row;
          }));
          processed += 1;
          setRetryProgress(processed);
        });
      }
      if (retryControlRef.current === 'stopped') setRetryError(`Stopped after ${processed} leads. The remaining leads were not sent.`);
      else if (!outcomes.length) setRetryError('No failed delivery was eligible to retry. Refresh the lead list to see the latest result.');
      await fetchLeads(true);
    } catch (error: any) {
      setRetryError(`${attempted} retried before the error. ${error.message} Refresh the lead list before retrying again.`);
      await fetchLeads(true);
    } finally {
      setRetryRunning(false);
      setRetryPhase('idle');
    }
  };

  const requestDelete = (ids: string[]) => {
    if (!isAdmin || !ids.length) return;
    if (ids.length > 100) {
      toast({ title: 'Select up to 100 leads to delete at once', variant: 'destructive' });
      return;
    }
    setDetailLead(null);
    setDeleteIds(ids);
    setDeleteText('');
    setDeleteReason('');
    setDeleteToken('');
    setDeleteStage('question');
  };

  const prepareDeleteConfirmation = async () => {
    if (deleteReason.trim().length < 10 || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const { data, error } = await api.functions.invoke('delete-leads/prepare', { body: { lead_ids: deleteIds } });
      if (error) throw error;
      setDeleteToken(data.token);
      setDeleteStage('confirm');
    } catch (error) {
      toast({ title: 'Could not prepare deletion', description: String(error), variant: 'destructive' });
    } finally { setDeleteBusy(false); }
  };

  const confirmDelete = async () => {
    if (!isAdmin || deleteStage !== 'confirm' || deleteText !== `DELETE ${deleteIds.length}` ||
        deleteReason.trim().length < 10 || !deleteToken || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const { data, error } = await api.functions.invoke('delete-leads', { body: {
        lead_ids: deleteIds, token: deleteToken, reason: deleteReason.trim(), confirmation: deleteText,
      } });
      if (error) throw error;
      toast({ title: `${data.deleted} lead${data.deleted === 1 ? '' : 's'} removed from All Leads` });
      setSelectedIds(new Set());
      setDeleteStage(null);
      setDeleteIds([]);
      await fetchLeads(true);
    } catch (error: any) {
      toast({ title: 'Could not delete leads', description: error.message, variant: 'destructive' });
    } finally {
      setDeleteBusy(false);
    }
  };

  const statusBadge = (s: string) => {
    const map: Record<string, string> = {
      Pushed: "badge-success",
      Failed: "badge-error",
      Pending: "badge-warning",
      New: "badge-info",
      Duplicate: "badge-warning",
      Received: "badge-info",
    };
    return <span className={map[s] || "badge-info"}>{s}</span>;
  };

  const loadFailureReason = async (batchId: string) => {
    setFailureReasons((current) => ({ ...current, [batchId]: 'Loading reason…' }));
    const { data, error } = await api.from('leads').select('api_response,status')
      .eq('batch_id', batchId).in('status', ['Fail', 'failed']).order('processed_at', { ascending: false }).limit(1);
    if (error) { setFailureReasons((current) => ({ ...current, [batchId]: 'Could not load the partner response.' })); return; }
    let reason = String(data?.[0]?.api_response || 'No partner response was recorded.');
    try { const parsed = JSON.parse(reason); reason = String(parsed.message || parsed.error || reason); }
    catch { /* The partner returned plain text. */ }
    setFailureReasons((current) => ({ ...current, [batchId]: reason.slice(0, 300) }));
  };

  const deliveryList = (deliveries: LeadDelivery[], lead?: LmsLead) => deliveries.length ? (
    <div className="max-h-80 divide-y overflow-y-auto">
      {deliveries.map((batch) => {
        const result = deliveryResult(batch);
        const resolved = result === 'Failed' && !!lead && resolvedDestinations.get(leadIdentity(lead))?.has(batch.university_id || batch.universities?.name || '');
        const Icon = result === 'Pushed' ? CheckCircle2 : result === 'Pending' ? Clock3 : XCircle;
        const color = result === 'Pushed' ? 'text-emerald-700' : result === 'Pending' ? 'text-amber-700' : 'text-red-700';
        return <div key={batch.id} className="flex gap-3 px-4 py-3">
          <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2 text-sm">
              <strong className="break-words text-foreground">{batch.universities?.name || 'University'}</strong>
              <span className={`shrink-0 font-semibold ${color}`}>{result}</span>
            </div>
            {batch.error_message && <p className="mt-1 break-words text-xs text-muted-foreground">{isAdmin ? batch.error_message : maskContactText(batch.error_message)}</p>}
            {resolved && <p className="mt-1 text-xs text-emerald-700">This earlier failure was resolved by another accepted or duplicate submission to the same university.</p>}
            {!batch.error_message && result === 'Failed' && <div className="mt-1 text-xs">
              {failureReasons[batch.id]
                ? <p className="break-words text-muted-foreground">{isAdmin ? failureReasons[batch.id] : maskContactText(failureReasons[batch.id])}</p>
                : <Button type="button" size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => void loadFailureReason(batch.id)}>Why failed?</Button>}
            </div>}
            {!isAdmin && <BatchPartnerResponses key={batch.id} batchId={batch.id} />}
            {isAdmin && <Button type="button" variant="link" size="sm" className="mt-1 h-auto p-0 text-xs"
              disabled={deliveryJsonLoading} onClick={() => void openDeliveryJson(batch.id)}>Request &amp; response JSON</Button>}
            {!resolved && batch.isInbound && Number(batch.fail_count || 0) > 0 && <Button type="button" variant="outline" size="sm"
              className="mt-2 h-8 border-red-200 text-red-700 hover:bg-red-50" disabled={retryDiscovering || retryRunning}
              onClick={() => handleRetryDelivery(batch)}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${retryDiscovering ? 'animate-spin' : ''}`} />
              Retry this university
            </Button>}
          </div>
        </div>;
      })}
    </div>
  ) : <p className="px-4 py-4 text-sm text-muted-foreground">No university push was configured for this lead.</p>;

  const deliveryBattery = (history: LmsLead[]) => {
    const { deliveries, pushed, notPushed, pending } = summarizeDeliveries(history);
    const total = deliveries.length;
    return <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`View university deliveries: ${pushed} sent, ${notPushed} need attention, ${pending} pending`}
          className="group w-[196px] rounded-lg border bg-background px-3 py-2 text-left transition-colors hover:border-primary/50 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
            <span>{total ? `${pushed} of ${total} sent` : 'Inbox only'}</span>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
          </span>
          <span className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-slate-200" aria-hidden="true">
            {pushed > 0 && <span className="bg-emerald-500" style={{ flex: pushed }} />}
            {notPushed > 0 && <span className="bg-red-500" style={{ flex: notPushed }} />}
            {pending > 0 && <span className="bg-amber-400" style={{ flex: pending }} />}
          </span>
          <span className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] font-medium tabular-nums">
            {pushed > 0 && <span className="text-emerald-700">{pushed} sent</span>}
            {notPushed > 0 && <span className="text-red-700">{notPushed} failed/duplicate</span>}
            {pending > 0 && <span className="text-amber-700">{pending} pending</span>}
            {!total && <span className="text-muted-foreground">Not sent to a university</span>}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="left" align="start" className="w-80 overflow-hidden p-0 shadow-xl">
        <div className="border-b px-4 py-3">
          <p className="font-semibold">University deliveries</p>
          <p className="text-xs text-muted-foreground">{total ? `${total} universit${total === 1 ? 'y' : 'ies'} · latest result for each` : 'No destinations selected'}</p>
        </div>
        {deliveryList(deliveries)}
      </PopoverContent>
    </Popover>;
  };

  const SortIcon = ({ col }: { col: string }) =>
    sortCol === col ? (
      sortDir === "asc" ? (
        <ChevronUp className="h-3 w-3 inline ml-1" />
      ) : (
        <ChevronDown className="h-3 w-3 inline ml-1" />
      )
    ) : null;

  const clearFilters = () => {
    setSearch(''); setSegment('all'); setStatusFilter('all'); setSourceFilter('all'); setMediumFilter('all');
    setCampaignFilter(''); setCourseFilter('all'); setSpecializationFilter('all'); setConnectionFilter('all'); setUniversityFilter('all'); setCityFilter('all');
    setStateFilter('all'); setContactFilter('all'); setDateFrom(''); setDateTo('');
  };
  const activeFilterCount = [statusFilter !== 'all', sourceFilter !== 'all', mediumFilter !== 'all',
    !!campaignFilter, courseFilter !== 'all', specializationFilter !== 'all', connectionFilter !== 'all', universityFilter !== 'all', cityFilter !== 'all',
    stateFilter !== 'all', contactFilter !== 'all', !!dateFrom, !!dateTo, segment !== 'all'].filter(Boolean).length;
  const activeFilters = [
    segment !== 'all' && { label: 'Source group', value: segment === 'facebook' ? 'Meta / Facebook' : segment === 'google' ? 'Google' : segment === 'repeat' ? 'Repeat enquiries' : 'Other sources', clear: () => setSegment('all') },
    statusFilter !== 'all' && { label: 'Status', value: statusFilter, clear: () => setStatusFilter('all') },
    sourceFilter !== 'all' && { label: 'Source', value: sourceFilter, clear: () => setSourceFilter('all') },
    mediumFilter !== 'all' && { label: 'Medium', value: mediumFilter, clear: () => setMediumFilter('all') },
    campaignFilter && { label: 'Campaign', value: campaignFilter, clear: () => setCampaignFilter('') },
    connectionFilter !== 'all' && { label: 'Connection', value: connectionFilter, clear: () => setConnectionFilter('all') },
    courseFilter !== 'all' && { label: 'Course', value: courseFilter, clear: () => setCourseFilter('all') },
    specializationFilter !== 'all' && { label: 'Specialization', value: specializationFilter, clear: () => setSpecializationFilter('all') },
    universityFilter !== 'all' && { label: 'University', value: universityFilter, clear: () => setUniversityFilter('all') },
    stateFilter !== 'all' && { label: 'State', value: stateFilter, clear: () => setStateFilter('all') },
    cityFilter !== 'all' && { label: 'City', value: cityFilter, clear: () => setCityFilter('all') },
    contactFilter !== 'all' && { label: 'Contact', value: contactFilter === 'both' ? 'Email and mobile' : contactFilter === 'email' ? 'Has email' : 'Has mobile', clear: () => setContactFilter('all') },
    dateFrom && { label: 'From', value: dateFrom, clear: () => setDateFrom('') },
    dateTo && { label: 'To', value: dateTo, clear: () => setDateTo('') },
  ].filter(Boolean) as { label: string; value: string; clear: () => void }[];
  const detailField = (_lead: LmsLead, label: string, value: unknown) => (
    <div className="min-w-0" key={label}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium">{value == null || value === '' || value === '-' ? 'Not provided' : String(value)}</dd>
    </div>
  );
  const sortHeader = (label: string, col: string) => (
    <TableHead aria-sort={sortCol === col ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="inline-flex items-center gap-1 rounded py-2 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => toggleSort(col)}>{label}<SortIcon col={col} /></button>
    </TableHead>
  );

  return (
    <div className="mx-auto w-full max-w-[1760px] space-y-4 px-4 py-5 md:px-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">All Leads</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowSources(true)} aria-haspopup="dialog">
            Sources & notes
          </Button>
          {isAdmin && <Button variant="outline" size="sm" onClick={() => setShowAttribution(true)} aria-haspopup="dialog">
            Set source, medium & campaign
          </Button>}
          {isAdmin && <Button variant="outline" size="sm" onClick={() => setShowAutomation(!showAutomation)} aria-expanded={showAutomation}>
            <Zap className="mr-2 h-4 w-4" /> Lead push automation {showAutomation ? <ChevronUp className="ml-2 h-4 w-4" /> : <ChevronDown className="ml-2 h-4 w-4" />}
          </Button>}
          {isAdmin && <Button variant="outline" size="sm" onClick={() => setFailureReportOpen(true)}>
            <AlertTriangle className="mr-2 h-4 w-4" /> Failed deliveries ({unresolvedFailures.length})
          </Button>}
          <Button variant="outline" size="sm" onClick={() => fetchLeads(true)} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
        </div>
      </div>

      <Card className="p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-lg font-semibold">University delivery report</h2>
            <p className="text-sm text-muted-foreground">University pushes from {reportFrom} to {reportTo}. Open for dates and downloads.</p></div>
          <div className="flex flex-wrap gap-2">
            {isAdmin && <Button asChild size="sm"><a href={`/api/reports/university-deliveries.csv?${new URLSearchParams({ from: reportFrom, to: reportTo, action: '1', ...(reportCampaign ? { campaign: reportCampaign } : {}) })}`}><Download className="mr-1.5 h-4 w-4" /> Download failed leads</a></Button>}
            {isAdmin && <Button asChild size="sm" variant="outline"><a href={`/api/reports/university-deliveries.csv?${new URLSearchParams({ from: reportFrom, to: reportTo, review: '1', ...(reportCampaign ? { campaign: reportCampaign } : {}) })}`}><Download className="mr-1.5 h-4 w-4" /> Failed + duplicates</a></Button>}
            <Button variant="outline" size="sm" onClick={() => setShowReportDetails((open) => !open)} aria-expanded={showReportDetails}>
              {showReportDetails ? 'Hide report' : 'View report'} {showReportDetails ? <ChevronUp className="ml-1 h-4 w-4" /> : <ChevronDown className="ml-1 h-4 w-4" />}
            </Button>
          </div>
        </div>
        {isAdmin && <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="min-w-48 max-w-xs flex-1"><label className="mb-1 block text-xs font-medium">Campaign to download</label><LeadFilterChoice label="Campaign" value={reportCampaign} allValue="" options={campaigns} onChange={setReportCampaign} /></div>
          <label className="text-xs font-medium">From <Input type="date" className="mt-1 w-40" value={reportFrom} max={reportTo} onChange={(event) => setReportFrom(event.target.value)} /></label>
          <label className="text-xs font-medium">Through <Input type="date" className="mt-1 w-40" value={reportTo} min={reportFrom} onChange={(event) => setReportTo(event.target.value)} /></label>
        </div>}
        <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
          {([['Attempted', 'total'], ['Accepted', 'success'], ['Failed / review', 'failed'], ['Duplicate', 'duplicate'], ['Pending', 'pending']] as const).map(([label, key]) =>
            <span key={key} className="rounded-lg border bg-muted/30 px-3 py-2">{label}: {reportRows.reduce((sum, row) => sum + row[key], 0)}</span>)}
        </div>
        {showReportDetails && <div className="mt-4 border-t pt-4">
          <div className="flex flex-wrap gap-2">
            {([['Today', 0], ['Yesterday', 1], ['Last 7 days', 6], ['Last 30 days', 29]] as const).map(([label, days]) =>
              <Button key={label} type="button" size="sm" variant="outline" onClick={() => {
                const today = leadDay({ receivedAt: new Date().toISOString() } as LmsLead);
                setReportFrom(daysBefore(today, days)); setReportTo(days === 1 ? daysBefore(today, 1) : today);
              }}>{label}</Button>)}
          </div>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {!isAdmin && <label className="text-xs font-medium">From <Input type="date" className="mt-1 w-40" value={reportFrom} max={reportTo} onChange={(event) => setReportFrom(event.target.value)} /></label>}
          {!isAdmin && <label className="text-xs font-medium">Through <Input type="date" className="mt-1 w-40" value={reportTo} min={reportFrom} onChange={(event) => setReportTo(event.target.value)} /></label>}
          <Button size="sm" variant="outline" disabled={reportLoading || !reportFrom || !reportTo || reportFrom > reportTo} onClick={() => void loadDeliveryReport()}>
            {reportLoading ? 'Loading…' : 'Refresh report'}</Button>
          {isAdmin && <Button asChild size="sm" variant="outline"><a href={`/api/reports/university-deliveries.csv?${new URLSearchParams({ from: reportFrom, to: reportTo, ...(reportCampaign ? { campaign: reportCampaign } : {}) })}`}><Download className="mr-1.5 h-4 w-4" /> Download all attempts</a></Button>}
        </div>
        {!!reportRows.length && <div className="mt-3 max-h-56 overflow-auto rounded-lg border text-xs">
          <table className="w-full text-left"><thead className="sticky top-0 bg-muted"><tr>{['University', 'Attempted', 'Accepted', 'Failed / review', 'Duplicate', 'Pending'].map((label) =>
            <th key={label} className="px-3 py-2 font-semibold">{label}</th>)}</tr></thead>
            <tbody>{reportRows.map((row) => <tr key={row.university} className="border-t"><td className="px-3 py-2 font-medium">{row.university}</td>
              {[row.total, row.success, row.failed, row.duplicate, row.pending].map((value, index) => <td key={index} className="px-3 py-2 tabular-nums">{value}</td>)}</tr>)}</tbody></table>
        </div>}
        </div>}
      </Card>

      <Dialog open={showSources} onOpenChange={setShowSources}>
        <DialogContent className="flex max-h-[90vh] w-[min(94vw,820px)] max-w-none flex-col gap-3 overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-4">
            <DialogTitle>Sources & notes</DialogTitle>
          </DialogHeader>
          {showSources && <SourceReviewSettings onPublished={() => setAttributionVersion((value) => value + 1)} />}
        </DialogContent>
      </Dialog>
      {isAdmin && showAutomation && <LeadAutomationSettings incomingExtraFields={[...new Set(leads
        .filter((lead) => lead.isInbound)
        .flatMap((lead) => Object.keys(lead.extraData || {})))].sort()} />}
      <Dialog open={showAttribution} onOpenChange={setShowAttribution}>
        <DialogContent className="flex max-h-[90vh] w-[min(96vw,940px)] max-w-none flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-4"><DialogTitle>Name your incoming leads</DialogTitle></DialogHeader>
          {isAdmin && showAttribution && <AttributionRulesSettings key={attributionVersion} />}
        </DialogContent>
      </Dialog>

      <Card className="overflow-hidden border-primary/20 shadow-md" aria-label="Lead performance overview">
        <button type="button" className="flex w-full items-center justify-between gap-4 bg-gradient-to-r from-primary/10 via-background to-emerald-500/10 px-4 py-3 text-left md:px-5"
          onClick={() => setShowInsights((value) => !value)} aria-expanded={showInsights}>
          <span className="flex min-w-0 items-center gap-3"><span className="rounded-xl bg-primary/10 p-2 text-primary"><BarChart3 className="h-5 w-5" /></span>
            <span><span className="block font-semibold">Lead performance</span><span className="block text-xs text-muted-foreground">Counts across the full inbox</span></span></span>
          <span className="flex items-center gap-2"><Badge variant="secondary">{loading ? 'Loading…' : totalSubmissions === null ? '—' : `${histories.length.toLocaleString()} leads`}</Badge>{showInsights ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</span>
        </button>
        {showInsights && <div className="space-y-4 p-4 md:p-5">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
            <button type="button" onClick={clearFilters} className="rounded-xl border bg-background p-3 text-left transition hover:border-primary/50 hover:shadow-sm">
              <p className="text-xs font-medium text-muted-foreground">Unique leads</p><p className="mt-1 text-2xl font-bold tabular-nums">{totalSubmissions === null ? '—' : histories.length.toLocaleString()}</p>
              <p className="mt-1 text-xs text-muted-foreground">Same email + mobile counted once · click to clear filters</p>
            </button>
            <button type="button" onClick={() => { setStatusFilter('Pushed'); setShowUniversityBreakdown(true); }} className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-left transition hover:shadow-sm dark:bg-emerald-950/20">
              <p className="text-xs font-medium text-emerald-700">Sent to university</p><p className="mt-1 text-2xl font-bold tabular-nums text-emerald-700">{viewSummary.sent}</p>
              <p className="mt-1 text-xs text-emerald-700/80">{insights.successRate}% accepted · click for universities</p>
            </button>
            <button type="button" onClick={() => { setStatusFilter('Failed'); setShowUniversityBreakdown(true); }} className="rounded-xl border border-red-200 bg-red-50/60 p-3 text-left transition hover:shadow-sm dark:bg-red-950/20">
              <p className="flex items-center gap-1 text-xs font-medium text-red-700"><AlertTriangle className="h-3.5 w-3.5" /> Needs attention</p><p className="mt-1 text-2xl font-bold tabular-nums text-red-700">{viewSummary.needsAttention}</p>
              <p className="mt-1 text-xs text-red-700/80">{insights.delivery.failed} failed · {insights.delivery.duplicate} duplicate · click for universities</p>
            </button>
            <div className="rounded-xl border bg-muted/25 p-3"><p className="text-xs font-medium text-muted-foreground">Inbox only</p><p className="mt-1 text-2xl font-bold tabular-nums">{viewSummary.inboxOnly}</p><p className="mt-1 text-xs text-muted-foreground">No university selected</p></div>
            <button type="button" onClick={() => { setDateFrom(todayIndia); setDateTo(todayIndia); }} className={`rounded-xl border p-3 text-left transition hover:border-primary/50 hover:shadow-sm ${showingToday ? 'border-primary bg-primary/5' : 'bg-muted/25'}`}>
              <p className="text-xs font-medium text-muted-foreground">Received today</p><p className="mt-1 text-2xl font-bold tabular-nums">{insights.todayCount}</p><p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><TrendingUp className="h-3.5 w-3.5" /> Click for source totals · India time</p>
            </button>
          </div>
          {showingToday && <div className="overflow-hidden rounded-xl border border-primary/20 bg-primary/[0.02]">
            <div className="flex items-center justify-between gap-3 border-b px-4 py-3"><div><p className="text-sm font-semibold">Today’s leads by source</p><p className="text-xs text-muted-foreground">Unique leads received today in India time.</p></div><Badge variant="secondary">{grouped.length} total</Badge></div>
            {insights.sources.length ? <div className="grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">{insights.sources.map(([source, count]) => <button type="button" key={source}
              onClick={() => setSourceFilter(source)} className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2.5 text-left transition hover:border-primary/50 hover:shadow-sm">
              <span className="min-w-0 truncate text-sm font-medium" title={source}>{source}</span><Badge>{count}</Badge>
            </button>)}</div> : <p className="px-4 py-5 text-sm text-muted-foreground">No leads were received today.</p>}
          </div>}
          <div className="grid gap-3 lg:grid-cols-[1.2fr_1fr]">
            <div className="rounded-xl border p-3"><div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold">University delivery</p><p className="text-xs text-muted-foreground">{insights.delivery.pending} pending</p></div>
              <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-muted" aria-label={`${insights.delivery.sent} sent, ${insights.delivery.failed} failed, ${insights.delivery.duplicate} duplicate, ${insights.delivery.pending} pending`}>
                {!!insights.delivery.sent && <span className="bg-emerald-500" style={{ flex: insights.delivery.sent }} />}
                {!!insights.delivery.failed && <span className="bg-red-500" style={{ flex: insights.delivery.failed }} />}
                {!!insights.delivery.duplicate && <span className="bg-amber-400" style={{ flex: insights.delivery.duplicate }} />}
                {!!insights.delivery.pending && <span className="bg-sky-400" style={{ flex: insights.delivery.pending }} />}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs"><span className="text-emerald-700">● {insights.delivery.sent} sent</span><span className="text-red-700">● {insights.delivery.failed} failed</span><span className="text-amber-700">● {insights.delivery.duplicate} duplicate</span><span className="text-sky-700">● {insights.delivery.pending} pending</span></div>
            </div>
            <div className="grid grid-cols-2 gap-2 rounded-xl border p-3"><div><p className="text-xs text-muted-foreground">Top source</p><p className="mt-1 truncate text-sm font-semibold" title={String(insights.topSource[0])}>{insights.topSource[0] || 'No source yet'}</p><p className="text-xs text-muted-foreground">{insights.topSource[1]} leads</p></div><div><p className="text-xs text-muted-foreground">Top campaign</p><p className="mt-1 truncate text-sm font-semibold" title={String(insights.topCampaign[0])}>{insights.topCampaign[0] || 'No campaign yet'}</p><p className="text-xs text-muted-foreground">{insights.topCampaign[1]} leads</p></div></div>
          </div>
          <div className="flex justify-end"><Button type="button" size="sm" variant="outline" onClick={() => setShowUniversityBreakdown((value) => !value)}>
            {showUniversityBreakdown ? 'Hide university results' : 'View results by university'}
            {showUniversityBreakdown ? <ChevronUp className="ml-2 h-4 w-4" /> : <ChevronDown className="ml-2 h-4 w-4" />}
          </Button></div>
          {showUniversityBreakdown && <div className="overflow-hidden rounded-xl border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-3"><div><p className="text-sm font-semibold">University results</p><p className="text-xs text-muted-foreground">Counts use the same filters as the lead list. One lead can pass at one university and fail at another.</p></div><Badge variant="secondary">{universityBreakdown.length} universities</Badge></div>
            {universityBreakdown.length ? <div className="divide-y overflow-x-auto">{universityBreakdown.map((row) => <button type="button" key={row.university}
              onClick={() => { setUniversityFilter(row.university); setShowFilters(true); }} className="grid w-full grid-cols-[minmax(140px,1fr)_repeat(4,minmax(58px,auto))] items-center gap-2 px-4 py-3 text-left text-xs transition hover:bg-muted/30">
              <span className="min-w-0"><strong className="block truncate text-sm text-foreground" title={row.university}>{row.university}</strong><span className="text-muted-foreground">{row.total} attempts · click to filter</span></span>
              <span className="rounded-lg bg-emerald-50 px-2 py-1.5 text-center font-semibold text-emerald-700 dark:bg-emerald-950/30">{row.sent}<span className="block text-[10px] font-normal">Sent</span></span>
              <span className="rounded-lg bg-red-50 px-2 py-1.5 text-center font-semibold text-red-700 dark:bg-red-950/30">{row.failed}<span className="block text-[10px] font-normal">Failed</span></span>
              <span className="rounded-lg bg-amber-50 px-2 py-1.5 text-center font-semibold text-amber-700 dark:bg-amber-950/30">{row.duplicate}<span className="block text-[10px] font-normal">Duplicate</span></span>
              <span className="rounded-lg bg-sky-50 px-2 py-1.5 text-center font-semibold text-sky-700 dark:bg-sky-950/30">{row.pending}<span className="block text-[10px] font-normal">Pending</span></span>
            </button>)}</div> : <p className="px-4 py-5 text-sm text-muted-foreground">No university delivery attempts match the current filters.</p>}
          </div>}
          <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground"><strong className="text-foreground">Source</strong> is where the lead came from · <strong className="text-foreground">Medium</strong> is the traffic type, such as paid · <strong className="text-foreground">Campaign</strong> is the ad or tracking name.</p>
        </div>}
      </Card>

      <Card className="overflow-hidden shadow-sm">
        <div className="space-y-3 border-b p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div><h2 className="text-lg font-semibold">Lead list</h2><p className="text-sm text-muted-foreground" role="status">{loading ? 'Loading all submissions…' : inboxError ? 'Could not refresh the full inbox. Click Refresh to try again.' : `${grouped.length.toLocaleString()} unique leads · ${filtered.length.toLocaleString()} matching submissions of ${totalSubmissions?.toLocaleString() ?? '0'} total`}</p></div>
            <div className="flex flex-wrap gap-2">
              <label className="flex items-center gap-2 text-sm font-medium">Lead type<select aria-label="Lead type" className="h-9 rounded-lg border bg-background px-2" value={testFilter} onChange={event=>{setTestFilter(event.target.value);setSelectedIds(new Set());if(event.target.value === "test"){setDateFrom("");setDateTo("");}}}><option value="genuine">Student leads</option><option value="test">Test leads</option></select></label>
              <Button variant="outline" size="sm" onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters}>
                <Filter className="mr-2 h-4 w-4" /> Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void downloadLeads(filtered, 'filtered')} disabled={!filtered.some((lead) => !isTestingLead(lead)) || downloadBusy}>
                <Download className="mr-2 h-4 w-4" /> Download unique leads
              </Button>
              {isAdmin && <Popover onOpenChange={(open) => { if (open) void loadDownloadHistory(); }}><PopoverTrigger asChild>
                <Button variant="outline" size="sm" aria-label="Show lead download history"><ChevronDown className="h-4 w-4" /></Button>
              </PopoverTrigger><PopoverContent align="end" className="w-[min(90vw,420px)] space-y-3">
                <div className="font-semibold">Lead download history</div>
                {!downloadHistory ? <p className="text-sm text-muted-foreground">Loading history…</p> : <>
                  <div className="max-h-36 space-y-1 overflow-y-auto text-sm">{downloadHistory.summary.length ? downloadHistory.summary.map((row) =>
                    <div key={row.email} className="flex justify-between gap-2"><span className="truncate" title={row.email}>{row.email}</span><strong className="shrink-0">{row.downloads} times · {row.leads} leads</strong></div>) : <p>No downloads recorded yet.</p>}</div>
                  <div className="border-t pt-2 text-xs text-muted-foreground">Recent downloads</div>
                  <div className="max-h-52 space-y-2 overflow-y-auto text-xs">{downloadHistory.recent.map((row, index) =>
                    <div key={`${row.created_at}-${index}`} className="flex justify-between gap-2"><span className="truncate" title={row.email}>{row.email} · {row.scope} · {row.lead_count} leads</span><time className="shrink-0">{new Date(row.created_at).toLocaleString()}</time></div>)}</div>
                </>}
              </PopoverContent></Popover>}
            </div>
          </div>
          <div className="space-y-2" aria-label="Incoming and displayed lead labels">
            {([
              { label: 'Source', selected: sourceFilter === 'all' ? '' : sourceFilter, choose: setSourceFilter, all: 'all', options: sources },
              { label: 'Medium', selected: mediumFilter === 'all' ? '' : mediumFilter, choose: setMediumFilter, all: 'all', options: media },
              { label: 'Campaign', selected: campaignFilter, choose: setCampaignFilter, all: '', options: campaigns },
            ] as const).map(({ label, selected, choose, all, options }) => {
              const pairs = attributionPairs.find((item) => item.label === label)?.pairs || [];
              const visible = pairs.find((pair) => selected && pair.shown === selected) || (!selected ? pairs[0] : undefined);
              return <div key={label} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm sm:flex-nowrap">
              <span className="w-20 shrink-0 font-semibold">{label}</span>
              <div className="min-w-0 flex-1 sm:max-w-xs"><LeadFilterChoice label={label} value={selected || all} allValue={all} options={options} onChange={choose} /></div>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={visible?.incoming || ''}>Received: {visible?.incoming || '—'}</span>
              <Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={`View all ${label.toLowerCase()} values`}><Eye className="h-4 w-4" /></Button></PopoverTrigger>
                <PopoverContent align="end" className="w-[min(90vw,500px)] p-2"><p className="px-2 py-1 text-sm font-semibold">{label}: shown ← received</p>
                  <div className="max-h-72 overflow-y-auto"><button type="button" className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => choose(all)}>Show all {label.toLowerCase()}s</button>
                    {pairs.map((pair) => <button key={`${pair.incoming}:${pair.shown}`} type="button" className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => choose(pair.shown)}><span className="min-w-0 flex-1 break-words"><strong>{pair.shown}</strong> ← {pair.incoming}</span><span className="shrink-0 text-xs text-muted-foreground">{pair.count}</span></button>)}</div>
                </PopoverContent></Popover>
            </div>; })}
          </div>
          <div className="flex flex-col gap-2 md:flex-row"><div className="relative flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search anything in leads" placeholder="Search name, email, mobile, campaign or city" value={search} onChange={(e) => setSearch(e.target.value)} className="h-10 bg-background pl-10" />
          </div></div>
          {(search.trim() || activeFilters.length > 0) && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/35 px-3 py-2" aria-label="Applied filters">
            <span className="text-xs font-semibold text-muted-foreground">Showing:</span>
            {search.trim() && <Badge variant="secondary" className="gap-1.5">Search: {search.trim()}<button type="button" aria-label="Clear search" onClick={() => setSearch('')}><X className="h-3 w-3" /></button></Badge>}
            {activeFilters.map((filter) => <Badge key={`${filter.label}-${filter.value}`} variant="secondary" className="gap-1.5">
              {filter.label}: {filter.value === MISSING_VALUE ? 'Not provided' : filter.value}<button type="button" aria-label={`Clear ${filter.label} filter`} onClick={filter.clear}><X className="h-3 w-3" /></button>
            </Badge>)}
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={clearFilters}>Clear all</Button>
          </div>}
          {showFilters && <div className="rounded-xl border bg-muted/25 p-3 md:p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold">Refine your lead list</p>
              <Button variant="ghost" size="sm" onClick={clearFilters}><X className="mr-2 h-4 w-4" /> Clear all</Button></div>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <section className="space-y-2 rounded-lg border bg-background p-3"><h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Acquisition</h3>
                <Select value={segment} onValueChange={setSegment}><SelectTrigger aria-label="Lead source group"><SelectValue /></SelectTrigger><SelectContent>
                  <SelectItem value="all">All source groups ({segmentCounts.all})</SelectItem>
                  <SelectItem value="facebook">Meta / Facebook ({segmentCounts.facebook})</SelectItem>
                  <SelectItem value="google">Google ({segmentCounts.google})</SelectItem>
                  <SelectItem value="other">Other sources ({segmentCounts.other})</SelectItem>
                  {isAdmin && <SelectItem value="repeat">Repeat enquiries ({segmentCounts.repeat})</SelectItem>}
                </SelectContent></Select>
                <LeadFilterChoice label="Source" value={sourceFilter} options={sources} onChange={setSourceFilter} />
                <LeadFilterChoice label="Medium" value={mediumFilter} options={media} onChange={setMediumFilter} />
                <LeadFilterChoice label="Campaign" value={campaignFilter} allValue="" options={campaigns} onChange={setCampaignFilter} />
                <LeadFilterChoice label="Intake connection" value={connectionFilter} options={connections} onChange={setConnectionFilter} />
              </section>
              <section className="space-y-2 rounded-lg border bg-background p-3"><h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Student</h3>
                <LeadFilterChoice label="Course / interest" value={courseFilter} options={courses} onChange={setCourseFilter} />
                <LeadFilterChoice label="Specialization" value={specializationFilter} options={specializations} onChange={setSpecializationFilter} />
                <div className="grid grid-cols-2 gap-2"><LeadFilterChoice label="State" value={stateFilter} options={states} onChange={(value) => { setStateFilter(value); setCityFilter('all'); }} />
                  <LeadFilterChoice label="City" value={cityFilter} options={stateFilter === 'all' ? cities : [...new Set(leads.filter((lead) => matchesChoice(leadState(lead), stateFilter)).map((lead) => lead.city).filter(Boolean))].sort()} onChange={setCityFilter} /></div>
                <Select value={contactFilter} onValueChange={setContactFilter}><SelectTrigger aria-label="Contact details filter"><SelectValue placeholder="Contact details" /></SelectTrigger><SelectContent><SelectItem value="all">Any contact details</SelectItem><SelectItem value="both">Email and mobile</SelectItem><SelectItem value="email">Has email</SelectItem><SelectItem value="mobile">Has mobile</SelectItem></SelectContent></Select>
              </section>
              <section className="space-y-2 rounded-lg border bg-background p-3"><h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Delivery and date</h3>
                <div className="grid grid-cols-2 gap-2"><Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger aria-label="Status filter"><SelectValue placeholder="Status" /></SelectTrigger><SelectContent>
                  {['all','Inbox only','Any delivery','Pending','Pushed','Duplicate','Failed'].map((value) => <SelectItem key={value} value={value}>{value === 'all' ? 'All statuses' : value}</SelectItem>)}
                </SelectContent></Select>
                  <LeadFilterChoice label="University" value={universityFilter} options={universities} onChange={setUniversityFilter} /></div>
                <div className="flex flex-wrap gap-1.5" aria-label="Quick date filters">{[
                  { label: 'Today', days: 0 }, { label: 'Yesterday', days: 1 }, { label: 'Last 7 days', days: 7 }, { label: 'Last 30 days', days: 30 },
                ].map(({ label, days }) => <Button key={label} type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => {
                  const today = leadDay({ receivedAt: new Date().toISOString() } as LmsLead);
                  setDateFrom(days === 1 ? daysBefore(today, 1) : days ? daysBefore(today, days - 1) : today);
                  setDateTo(days === 1 ? daysBefore(today, 1) : today);
                }}>{label}</Button>)}<Button type="button" variant="outline" size="sm" onClick={()=>{setDateFrom('');setDateTo('');}}>All time</Button></div>
                <div className="grid grid-cols-2 gap-2"><Input type="date" aria-label="Received from date" value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(e.target.value)} /><Input type="date" aria-label="Received through date" value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(e.target.value)} /></div>
                <p className="text-xs text-muted-foreground">Dates use India time. Filters can be combined.</p>
              </section>
            </div>
          </div>}
        </div>

        <Dialog open={pushOpen} onOpenChange={(open) => { if (!pushBusy) setPushOpen(open); }}>
          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
            <DialogHeader><DialogTitle>{automationMode ? 'Run matching automations' : 'Push selected leads'}</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">{automationMode
              ? `Checking ${selectedIds.size} selected submission${selectedIds.size === 1 ? '' : 's'} against active rules. Paused rules and rules that do not match are skipped.`
              : `${selectedIds.size} selected submission${selectedIds.size === 1 ? '' : 's'} · choose up to 10 universities. Successful and duplicate deliveries are skipped automatically.`}</p>
            {!automationMode && <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border p-2">
              {pushUniversities.map((university) => <label key={university.id} className="flex cursor-pointer items-center gap-3 rounded px-2 py-2 text-sm hover:bg-muted/50">
                <Checkbox checked={pushUniversityIds.includes(university.id)} disabled={pushBusy}
                  onCheckedChange={(checked) => setPushUniversityIds((current) => checked
                    ? current.length < 10 ? [...current, university.id] : current : current.filter((id) => id !== university.id))} />
                {university.name}
              </label>)}
            </div>}
            {!automationMode && <p className="text-xs text-muted-foreground">Up to 10 universities. You can close this page after queuing finishes.</p>}
            {pushBusy && <p className="text-sm">Checking {pushProgress} of {selectedIds.size} submissions…</p>}
            {pushResult && <div role="status" className="rounded-lg border bg-muted/30 p-3 text-sm">
              <strong>{pushResult.queued} queued in this request</strong> · {pushResult.already_delivered} already accepted or duplicate · {pushResult.in_progress_or_review} pending review
              {!!pushResult.no_matching_rules && <p>{pushResult.no_matching_rules} submission{pushResult.no_matching_rules === 1 ? '' : 's'} matched no active automation.</p>}
              <Button className="mt-2" size="sm" variant="outline" disabled={loading} onClick={() => fetchLeads(true)}>
                <RefreshCw className={`mr-1 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh partner results
              </Button>
            </div>}
            {!!pushOutcomes.length && <div className="space-y-2 rounded-lg border p-3 text-sm" aria-label="Results by university">
              <strong>Current delivery results by university</strong>
              {pushOutcomes.map(({ id, name, counts, reasons }) => {
                const queued = pushResult?.by_university[id];
                return <div key={id} className="border-t pt-2">
                  <p className="font-medium">{name}</p>
                  {queued && <p className="text-xs text-muted-foreground">This push: {queued.queued} queued · {queued.already_delivered} already accepted or duplicate · {queued.in_progress_or_review} in progress or needs review</p>}
                  <p className="text-xs"><span className="text-emerald-700">{counts.Pushed} sent</span> · <span className="text-amber-700">{counts.Duplicate} duplicate</span> · <span className="text-red-700">{counts.Failed} failed</span> · {counts.Pending} pending · {counts['Not sent']} no recorded delivery</p>
                  {reasons.map(reason => <p key={reason} className="mt-1 text-xs text-red-700">{isAdmin ? reason : maskContactText(reason)}</p>)}
                </div>;
              })}
            </div>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={pushBusy} onClick={() => setPushOpen(false)}>Close</Button>
              {automationMode && !pushBusy && <Button variant="outline" onClick={() => { setAutomationMode(false); setPushUniversityIds([]); setPushResult(null); }}>Choose universities manually</Button>}
              {!automationMode && <Button disabled={!pushUniversityIds.length || pushBusy || !!pushResult} onClick={runSelectedPush}>
                {pushBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Push {selectedIds.size} leads
              </Button>}
            </div>
          </DialogContent>
        </Dialog>

        {isAdmin && <Dialog open={failureReportOpen} onOpenChange={setFailureReportOpen}>
          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader><DialogTitle>Failed university deliveries</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">Failures in the loaded All Leads list. The partner’s response is shown when recorded.</p>
            <div className="max-h-[60vh] divide-y overflow-y-auto rounded-lg border">
              {unresolvedFailures.slice(0, 100).map(({ lead, batch }) => <div key={`${lead.id}-${batch.id}`} className="p-3 text-sm">
                <div className="flex justify-between gap-2"><strong>{lead.name || 'Unnamed lead'}</strong><span>{batch.universities?.name || 'University'}</span></div>
                <p className="mt-1 break-words text-xs text-destructive">{failureReasons[batch.id] || batch.error_message || 'Partner reason not loaded yet.'}</p>
                {!failureReasons[batch.id] && <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void loadFailureReason(batch.id)}>Load partner response</Button>}
              </div>)}
              {!unresolvedFailures.length && <p className="p-4 text-sm text-muted-foreground">No unresolved failed deliveries in the loaded leads.</p>}
            </div>
          </DialogContent>
        </Dialog>}

        <Dialog open={retryOpen} onOpenChange={(open) => { if (!retryRunning) setRetryOpen(open); }}>
          <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] min-w-0 max-w-3xl overflow-y-auto">
            <DialogHeader><DialogTitle>{forceRetry ? 'Force retry unresolved university leads' : 'Retry university leads'}</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">Retry finds deliveries across all submissions for each selected student. You can explicitly retry completed deliveries again, including accepted or duplicate results. Manual retry asks the university again even if a previous attempt was accepted or duplicate. Daily quotas still apply; temporary rate limits wait and resume. Use multi-push below to send to other universities.</p>
            {forceRetry && <p className="rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">Force retry can resend uncertain deliveries. Check the university first to avoid creating a duplicate.</p>}
            <div className="min-w-0 space-y-2">
              <span className="text-sm font-medium">Universities to retry</span>
              <Popover>
                <PopoverTrigger asChild><Button type="button" variant="outline" disabled={retryRunning || !!retryResults.length}
                  aria-label="Choose universities to retry" className="w-full justify-between font-normal">
                  <span className="truncate">{!retryUniversityIds.length ? 'Choose universities' :
                    retryUniversityIds.length === retryUniversities.length ? `All universities with deliveries (${retryCandidates.length})` :
                    retryUniversityIds.length === 1 ? `${retryUniversities.find(([id]) => id === retryUniversityIds[0])?.[1]} (${chosenRetryCandidates.length})` :
                    `${retryUniversityIds.length} universities selected (${chosenRetryCandidates.length} leads)`}</span>
                  <ChevronDown className="ml-2 h-4 w-4 shrink-0" />
                </Button></PopoverTrigger>
                <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-1">
                  <div className="max-h-64 overflow-y-auto">
                    <label className="flex cursor-pointer items-center gap-3 rounded px-3 py-2 text-sm hover:bg-muted">
                      <Checkbox checked={retryUniversityIds.length === retryUniversities.length} onCheckedChange={(checked) =>
                        setRetryUniversityIds(checked ? retryUniversities.map(([id]) => id) : [])} />
                      <span>All universities with deliveries ({retryCandidates.length})</span>
                    </label>
                    <div className="my-1 border-t" />
                    {retryUniversities.map(([id, name]) => <label key={id} className="flex cursor-pointer items-center gap-3 rounded px-3 py-2 text-sm hover:bg-muted">
                      <Checkbox checked={retryUniversityIds.includes(id)} onCheckedChange={(checked) => setRetryUniversityIds((current) =>
                        checked ? [...current, id] : current.filter((selected) => selected !== id))} />
                      <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
                      <span className="text-muted-foreground">{retryCandidates.filter((candidate) => candidate.universityId === id).length}</span>
                    </label>)}
                  </div>
                </PopoverContent>
              </Popover>
            </div>
            <p className="text-sm">{retryResults.length ? `${retryResults.length} retry outcome${retryResults.length === 1 ? '' : 's'} received · ${retryResults.filter((result) => result.status === 'Success').length} accepted · ${retryResults.filter((result) => result.status === 'Duplicate').length} duplicate · ${retryResults.filter((result) => !['Success', 'Duplicate', 'Skipped', 'Rate_Limited'].includes(result.status)).length} failed or need review` : retryUniversityIds.length ? `${chosenRetryCandidates.length} leads lead${chosenRetryCandidates.length === 1 ? '' : 's'} selected for retry` : 'Choose where to retry the failed leads.'}</p>
            <div className="max-h-44 min-w-0 space-y-1 overflow-y-auto rounded-lg border p-2 text-xs" aria-label="Retry results by university">
              {retryBreakdown.map((row) => <div key={row.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 border-b py-1 last:border-0">
                <strong>{row.name} · {row.total} selected</strong>
                <span className="min-w-0 break-words"><span className="text-emerald-700">{row.accepted} sent</span> · <span className="text-amber-700">{row.duplicate} duplicate</span> · <span className="text-red-700">{row.failed} failed</span> · {row.queued} waiting for rate limit · {row.skipped} skipped · {row.remaining} not attempted</span>
              </div>)}
            </div>
            {retryRunning && <p role="status" className="text-sm text-muted-foreground">
              {retryPhase === 'paused' ? 'Paused' : retryPhase === 'pausing' ? 'Pausing after the current request' : retryPhase === 'stopping' ? 'Stopping after the current request' : 'Processed'} {retryProgress} of {chosenRetryCandidates.length}. Switching LMS sections is safe; keep this browser page open.
            </p>}
            {!!retryResults.length && <div role="status" className="max-h-64 min-w-0 space-y-2 overflow-y-auto text-sm" aria-label="Grouped retry results">
              {retryGroups.map((group, index) => <details key={index} className="min-w-0 rounded-lg border bg-muted/20">
                <summary className="cursor-pointer list-none p-3 [&::-webkit-details-marker]:hidden">
                  <span className="flex flex-wrap items-center justify-between gap-2 font-medium">
                    <span>{group.university} · {group.rows.length} {group.status.toLowerCase()}</span>
                    <ChevronDown className="h-4 w-4 shrink-0" />
                  </span>
                  {group.reason && <span className="mt-1 block break-words text-xs text-muted-foreground">{isAdmin ? group.reason : maskContactText(group.reason)}</span>}
                </summary>
                <div className="max-h-48 divide-y overflow-y-auto border-t">
                  {group.rows.map((result, rowIndex) => <div key={`${result.leadId}-${rowIndex}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span className="min-w-0 break-words"><strong>{result.name || `Lead ${rowIndex + 1}`}</strong> · {result.email || 'No email'}{result.mobile ? ` · ${isAdmin ? result.mobile : maskMobile(result.mobile)}` : ''} · {result.status}</span>
                    {!isAdmin && <div className="w-full"><PartnerResponse status={result.status} response={result.reason} /></div>}
                    {isAdmin && result.batchId && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" disabled={deliveryJsonLoading} onClick={() => void openDeliveryJson(result.batchId!)}>Request &amp; response JSON</Button>}
                  </div>)}
                </div>
              </details>)}
            </div>}
            {retryError && <p role="alert" className="text-sm text-red-700">{retryError}</p>}
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
              {retryRunning && retryPhase === 'running' && <Button variant="outline" onClick={() => { retryControlRef.current = 'paused'; setRetryPhase('pausing'); }}><Pause className="mr-2 h-4 w-4" />Pause</Button>}
              {retryRunning && retryPhase === 'paused' && <Button variant="outline" onClick={() => { retryControlRef.current = 'running'; setRetryPhase('running'); retryResumeRef.current?.(); }}><Play className="mr-2 h-4 w-4" />Continue</Button>}
              {retryRunning && retryPhase !== 'stopping' && <Button variant="outline" onClick={() => { retryControlRef.current = 'stopped'; setRetryPhase('stopping'); retryResumeRef.current?.(); }}><Square className="mr-2 h-4 w-4" />Stop</Button>}
              <Button variant="outline" disabled={retryRunning} onClick={() => setRetryOpen(false)}>{retryResults.length || retryError ? 'Close' : 'Cancel'}</Button>
              {!!retryInboundIds.length && <Button variant="outline" disabled={retryRunning} onClick={async () => {
                if (await pushSelectedToUniversities(retryInboundIds)) setRetryOpen(false);
              }}>Multi-push to other universities</Button>}
              {!!retryInboundIds.length && <Button variant="outline" disabled={retryRunning} onClick={() => {
                setRetryOpen(false);
                void runSelectedAutomations(retryInboundIds);
              }}>Run matching automations</Button>}
              {!retryResults.length && !retryError && <Button disabled={!retryUniversityIds.length || !chosenRetryCandidates.length || retryRunning} onClick={runRetry}>
                {retryRunning && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {forceRetry ? 'Force retry' : 'Retry'} {chosenRetryCandidates.length || ''} to {retryUniversityIds.length === 1 ? retryUniversities.find(([id]) => id === retryUniversityIds[0])?.[1] : 'selected universities'}
              </Button>}
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={deleteStage !== null} onOpenChange={(open) => {
          if (!open && !deleteBusy) { setDeleteStage(null); setDeleteIds([]); setDeleteText(''); setDeleteReason(''); setDeleteToken(''); }
        }}>
          <DialogContent className="sm:max-w-lg">
            {deleteStage === 'question' ? <>
              <DialogHeader><DialogTitle className="flex items-center gap-2"><Trash2 className="h-5 w-5 text-destructive" />Delete {deleteIds.length} lead{deleteIds.length === 1 ? '' : 's'}?</DialogTitle></DialogHeader>
              <p className="text-sm text-muted-foreground">Do you really want to remove {deleteIds.length === 1 ? 'this submission' : 'these submissions'} from All Leads? Related delivery history and private S3 archives will remain.</p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setDeleteStage(null)}>Cancel</Button>
                <Button variant="destructive" onClick={() => setDeleteStage('impact')}>Yes, continue</Button>
              </div>
            </> : deleteStage === 'impact' ? <>
              <DialogHeader><DialogTitle>Review what will change</DialogTitle></DialogHeader>
              <p className="text-sm text-muted-foreground">{deleteIds.length} submission{deleteIds.length === 1 ? '' : 's'} will be hidden from All Leads. Existing university deliveries and S3 archives stay in the audit trail. This action cannot be undone from this page.</p>
              <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setDeleteStage(null)}>Cancel</Button>
                <Button variant="destructive" onClick={() => setDeleteStage('reason')}>I understand</Button></div>
            </> : deleteStage === 'reason' ? <>
              <DialogHeader><DialogTitle>Record why</DialogTitle></DialogHeader>
              <p className="text-sm text-muted-foreground">Your name, time, request IP, reason, and a private snapshot of every affected lead will be saved.</p>
              <label className="text-sm font-medium" htmlFor="delete-leads-reason">Reason for deletion</label>
              <Input id="delete-leads-reason" value={deleteReason} maxLength={500} autoComplete="off"
                onChange={(event) => setDeleteReason(event.target.value)} placeholder="At least 10 characters" />
              <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setDeleteStage(null)}>Cancel</Button>
                <Button variant="destructive" disabled={deleteReason.trim().length < 10 || deleteBusy} onClick={prepareDeleteConfirmation}>Continue to final check</Button></div>
            </> : <>
              <DialogHeader><DialogTitle className="flex items-center gap-2"><Trash2 className="h-5 w-5 text-destructive" />Confirm deletion</DialogTitle></DialogHeader>
              <p className="text-sm text-muted-foreground">{deleteIds.length} lead submission{deleteIds.length === 1 ? '' : 's'} will be removed from All Leads. Delivery history and private S3 archives will remain. This cannot be undone from this screen.</p>
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
                <label htmlFor="confirm-delete-leads" className="mb-2 block text-sm font-medium">Type <strong className="text-destructive">DELETE {deleteIds.length}</strong> to confirm:</label>
                <Input id="confirm-delete-leads" autoFocus autoComplete="off" value={deleteText} onChange={(event) => setDeleteText(event.target.value)} disabled={deleteBusy} />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={deleteBusy} onClick={() => setDeleteStage(null)}>Cancel</Button>
                <Button variant="destructive" disabled={deleteText !== `DELETE ${deleteIds.length}` || deleteBusy} onClick={confirmDelete}>
                  {deleteBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Delete from All Leads
                </Button>
              </div>
            </>}
          </DialogContent>
        </Dialog>

        {isAdmin && <Dialog open={assignmentOpen} onOpenChange={(open) => { if (!assignmentBusy) setAssignmentOpen(open); }}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Assign / change counsellor</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">{assignmentIds.length} selected leads remaining. Existing assignments will change; remarks, alternate details and delivery history stay with the lead.</p>
            {assignmentIds.length > 0 && <>
            <label className="block space-y-2 text-sm font-medium">Send to counsellor tab
              <select disabled={assignmentBusy} className="w-full rounded-md border bg-background px-3 py-2" value={assignmentBucket} onChange={event=>setAssignmentBucket(event.target.value)}>
                <option value="">Choose destination tab</option>
                <option value="recovery">Ad leads needing resolution</option>
                <option value="bulk">Assigned bulk leads</option>
              </select>
            </label>
            <label className="block space-y-2 text-sm font-medium">Assignment method
              <select disabled={assignmentBusy} className="w-full rounded-md border bg-background px-3 py-2" value={assignmentMode} onChange={event=>setAssignmentMode(event.target.value)}>
                <option value="equal">Assign equally · Pooja, Mishika & Neelam</option>
                <option value="single">Choose one counsellor</option>
              </select>
            </label>
            {assignmentMode === 'single' ? <label className="block space-y-2 text-sm font-medium">Counsellor
              <select disabled={assignmentBusy} className="w-full rounded-md border bg-background px-3 py-2" value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                <option value="">Choose a counsellor</option>
                {assignmentUsers.map((person) => <option key={person.id} value={person.id}>{person.full_name || person.email} · {person.email}</option>)}
              </select>
            </label> : <p className="text-sm text-muted-foreground">Round robin: one lead to each person in turn. Counts differ by at most one for this selection.</p>}
            {assignmentMode === 'equal' && equalRecipients.length !== 3 && <p role="status" className="text-sm text-amber-800">All three approved counsellor accounts must be available before assigning equally.</p>}
            <div className="space-y-2 rounded-lg border p-3">{assignmentPlan.map(group=><div key={group.id} className="flex justify-between text-sm"><span>{assignmentUsers.find(person=>person.id===group.id)?.full_name || 'Counsellor'}</span><strong>{group.leadIds.length} leads</strong></div>)}</div>
            </>}
            {assignmentResult.length > 0 && <div role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-900"><strong>Confirmed assignments</strong>{assignmentResult.map(row=><p key={row.name}>{row.name}: {row.count} leads</p>)}</div>}
            <a href="/counsellor-sheets?view=team" className="text-sm font-semibold text-primary underline">Counsellor overview · assigned counts & follow-up status</a>
            <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setAssignmentOpen(false)} disabled={assignmentBusy}>{assignmentIds.length ? 'Cancel' : 'Done'}</Button>{assignmentIds.length > 0 && <Button onClick={() => void assignLeads()} disabled={!assignmentBucket || !assignmentPlan.length || assignmentBusy}>{assignmentBusy ? 'Assigning…' : assignmentMode==='equal' ? 'Assign equally' : 'Assign leads'}</Button>}</div>
          </DialogContent>
        </Dialog>}

        {selectedIds.size > 0 && <div className="flex flex-wrap items-center gap-2 border-b bg-primary/5 px-4 py-2 text-sm">
          <strong>{selectedIds.size} selected within current filters</strong>
          {visibleRows.length > 0 && visibleRows.every((lead) => selectedIds.has(lead.id)) && selectedMatchingCount < filtered.length &&
            <Button size="sm" variant="secondary" onClick={() => setSelectedIds(selectMatching(filtered))}>
              Select all {filtered.length} matching leads
            </Button>}
          {selectedMatchingCount === filtered.length && filtered.length > visibleRows.length && <span className="text-xs text-muted-foreground">All matching leads selected.</span>}
          <Button size="sm" variant="outline" disabled={retryDiscovering || retryRunning} onClick={handleBulkRetry}>
            <RefreshCw className={`mr-1 h-3.5 w-3.5 ${retryDiscovering ? 'animate-spin' : ''}`} /> {retryDiscovering ? 'Finding deliveries…' : 'Retry leads'}
          </Button>
          {isAdmin && <Button size="sm" variant="outline" disabled={retryDiscovering || retryRunning} onClick={handleForceRetry}>Force retry unresolved</Button>}
          <Button size="sm" variant="outline" onClick={() => void pushSelectedToUniversities([...selectedIds])}><Zap className="mr-1 h-3.5 w-3.5" /> Push to universities</Button>
          <Button size="sm" variant="outline" disabled={pushBusy} onClick={() => void runSelectedAutomations([...selectedIds])}><Zap className="mr-1 h-3.5 w-3.5" /> Run active automations</Button>
          {isAdmin && <Button size="sm" onClick={() => void openAssignment([...selectedIds])}>Assign / change counsellor</Button>}
          <Button size="sm" variant="outline" disabled={downloadBusy} onClick={() => void downloadLeads(leads.filter((lead) => selectedIds.has(lead.id)), 'selected')}><Download className="mr-1 h-3.5 w-3.5" /> Download selected</Button>
          {isAdmin && <Button size="sm" variant="destructive" disabled={selectedIds.size > 100} onClick={() => requestDelete([...selectedIds])}><Trash2 className="mr-1 h-3.5 w-3.5" /> Delete selected{selectedIds.size > 100 ? ' (max 100)' : ''}</Button>}
          <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>Clear selection</Button>
        </div>}

        <div className="overflow-x-auto">
          {loading ? <div className="flex items-center justify-center py-16 text-sm text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading leads...</div> :
          <Table className="min-w-[1600px] text-base">
            <TableHeader><TableRow className="table-header">
              <TableHead className="w-10"><Checkbox aria-label="Select all leads shown on this page" checked={visibleRows.length > 0 && visibleRows.every((lead) => selectedIds.has(lead.id))} onCheckedChange={toggleAll} /></TableHead>
              {sortHeader('Name','name')}
              <TableHead>Original name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Mobile</TableHead>
              <TableHead>State</TableHead>
              <TableHead>City</TableHead>
              {sortHeader('Source','source')}
              <TableHead>Medium</TableHead>
              <TableHead>Campaign</TableHead>
              {sortHeader('Received','receivedAt')}
              <TableHead>Delivery</TableHead>
              <TableHead className="w-24">History</TableHead>
              <TableHead className="w-28 text-right">Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {grouped.length === 0 ? <TableRow><TableCell colSpan={14} className="py-16 text-center text-muted-foreground">
                <Inbox className="mx-auto mb-3 h-8 w-8 opacity-40" /><p className="font-medium text-foreground">No matching leads</p><p className="mt-1 text-sm">Try another filter or refresh to check new enquiries.</p>
              </TableCell></TableRow> : pageGroups.flatMap(({ key, items, latest, firstAt }) =>
                (expanded.has(key) ? items : [latest]).map((lead, index) => <TableRow key={lead.id} className={index > 0 ? 'bg-muted/20' : 'hover:bg-muted/30'}>
                  <TableCell><Checkbox aria-label={`Select ${lead.name || lead.email || 'lead'}`} checked={selectedIds.has(lead.id)} onCheckedChange={() => toggleSelect(lead.id)} /></TableCell>
                  <TableCell className="align-top"><button type="button" onClick={() => setDetailLead(lead)} className="text-left font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{lead.name || 'Unnamed lead'}</button>{isTestingLead(lead) && <><Badge variant="outline" className="ml-2 border-amber-400 bg-amber-50 text-amber-900">Testing · excluded from push and downloads</Badge><p className="mt-1 max-w-sm text-xs text-amber-800">Reason: {String(lead.extraData?.test_lead_reason || 'Marked as a test lead')}</p></>}</TableCell>
                  <TableCell className="max-w-[180px] truncate align-top text-sm text-muted-foreground" title={lead.originalName}>{lead.originalName || 'Not provided'}</TableCell>
                  <TableCell className="max-w-[220px] truncate align-top text-base" title={lead.email}>{lead.email || '-'}</TableCell>
                  <TableCell className="whitespace-nowrap align-top text-base tabular-nums">{lead.mobile || '-'}</TableCell>
                  <TableCell className="max-w-[150px] truncate align-top text-base" title={leadState(lead)}>{leadState(lead) || '-'}</TableCell>
                  <TableCell className="max-w-[150px] truncate align-top text-base" title={lead.city}>{lead.city || '-'}</TableCell>
                  <TableCell className="align-top"><Badge variant="outline" className="max-w-[150px] truncate">{attributionSource(lead)}</Badge></TableCell>
                  <TableCell className="align-top text-base">{lead.medium || field(lead,'utm_medium','utmMedium')}</TableCell>
                  <TableCell className="max-w-[200px] truncate align-top text-base" title={lead.campaign}>{lead.campaign || field(lead,'utm_campaign','utmCampaign')}</TableCell>
                  <TableCell className="whitespace-nowrap align-top"><div className="text-base font-medium tabular-nums">{formatDate(lead.receivedAt)}</div><div className="mt-1 text-xs text-muted-foreground">{index > 0 ? 'Earlier submission' : 'Most recent'}</div></TableCell>
                  <TableCell className="align-top">{deliveryBattery(index === 0 ? items : [lead])}
                    {lead.failReason && <p className="mt-1 max-w-[240px] truncate text-xs text-destructive" title={lead.failReason}>{lead.failReason}</p>}</TableCell>
                  <TableCell className="align-top">{index === 0 && items.length > 1 ? <button type="button" aria-expanded={expanded.has(key)} aria-label={`${expanded.has(key) ? 'Collapse' : 'Expand'} ${items.length} submissions for ${lead.name || 'this contact'}`}
                    className="inline-flex min-h-9 items-center gap-1 rounded-md border px-2 text-xs font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; })}>
                    {expanded.has(key) ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{items.length} entries</button> : index === 0 ? <span className="text-xs text-muted-foreground">First seen {formatDate(firstAt)}</span> : <span className="text-xs text-muted-foreground">History</span>}</TableCell>
                  <TableCell className="align-top"><div className="flex justify-end gap-1"><Button variant="ghost" size="icon" className="h-9 w-9" aria-label={`View details for ${lead.name || 'lead'}`} onClick={() => setDetailLead(lead)}><Eye className="h-4 w-4" /></Button>
                    {lead.status === 'Failed' && <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={`Retry ${lead.name || 'lead'}`} onClick={() => handleRetryLead(lead)}><RefreshCw className="h-4 w-4" /></Button>}
                    {isAdmin && <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive" aria-label={`Delete submission for ${lead.name || 'lead'}`} onClick={() => requestDelete([lead.id])}><Trash2 className="h-4 w-4" /></Button>}</div></TableCell>
                </TableRow>))}
            </TableBody>
          </Table>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm text-muted-foreground">
          <span>Showing {grouped.length ? (safePage - 1) * rowsPerPage + 1 : 0}–{Math.min(safePage * rowsPerPage, grouped.length)} of {grouped.length} matching leads. Selection applies to this page.</span>
          <div className="flex flex-wrap items-center gap-2">
            <span>Rows per page</span>
            <Select value={rowsPerPageMode} onValueChange={(value) => {
              setRowsPerPageMode(value);
              if (value !== 'custom') setRowsPerPage(Number(value));
            }}><SelectTrigger className="h-9 w-24" aria-label="Rows per page"><SelectValue /></SelectTrigger><SelectContent>
              {['10', '25', '50', '100'].map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
              <SelectItem value="custom">Custom</SelectItem>
            </SelectContent></Select>
            {rowsPerPageMode === 'custom' && <Input type="number" min={1} max={1000} aria-label="Custom rows per page" placeholder="1–1000" className="h-9 w-24" value={customRows}
              onChange={(event) => {
                setCustomRows(event.target.value);
                const value = Number(event.target.value);
                if (Number.isInteger(value) && value >= 1 && value <= 1000) setRowsPerPage(value);
              }} />}
            <Button variant="outline" size="sm" disabled={safePage <= 1} onClick={() => setCurrentPage(safePage - 1)}>Previous</Button>
            <span className="min-w-16 text-center">{safePage} / {totalPages}</span>
            <Button variant="outline" size="sm" disabled={safePage >= totalPages} onClick={() => setCurrentPage(safePage + 1)}>Next</Button>
          </div>
        </div>
      </Card>
      <DataRetentionNotice variant="inline" />

      {/* Lead Detail Drawer */}
      {isAdmin && <Dialog open={!!deliveryJson} onOpenChange={(open) => { if (!open) setDeliveryJson(null); }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Saved university transaction</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Latest attempt for this university delivery. Partner credentials are redacted in the archive.</p>
          <h3 className="text-sm font-semibold">Request JSON</h3>
          <pre className="max-h-64 overflow-auto rounded bg-muted p-3 text-xs">{JSON.stringify(deliveryJson?.request, null, 2)}</pre>
          <h3 className="text-sm font-semibold">Response JSON</h3>
          <pre className="max-h-64 overflow-auto rounded bg-muted p-3 text-xs">{JSON.stringify(deliveryJson?.response, null, 2)}</pre>
        </DialogContent>
      </Dialog>}
      <Sheet open={!!detailLead} onOpenChange={() => setDetailLead(null)}>
        <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
          {detailLead && (
            <>
              <SheetHeader>
                <SheetTitle className="font-display text-xl">{detailLead.name || 'Unnamed lead'}</SheetTitle>
              </SheetHeader>
              <div className="mt-5 space-y-6 pb-6">
                <div className="flex flex-wrap items-center gap-2">{statusBadge(detailLead.status)}<span className="text-xs text-muted-foreground">Received {formatDate(detailLead.receivedAt)}</span></div>
                <section className="space-y-3"><h3 className="border-b pb-2 text-sm font-semibold">Student and contact</h3>
                  <dl className="grid grid-cols-2 gap-3">{[
                    ['Name', detailLead.name], ['Original name', detailLead.originalName],
                    ['Email', detailLead.email], ['Mobile (10 digits)', detailLead.mobile], ['Original mobile', detailLead.originalMobile], ['City', detailLead.city], ['State', field(detailLead,'state')],
                    ['Course / interest', detailLead.course || field(detailLead,'interest','program')], ['Specialization', detailLead.specialization],
                    ['Campus', field(detailLead,'campus')], ['Exam', field(detailLead,'exam')], ['Mode', field(detailLead,'mode')], ['Category', field(detailLead,'category')],
                  ].map(([label,value]) => detailField(detailLead,label,value))}</dl>
                </section>
                <section className="space-y-3"><h3 className="border-b pb-2 text-sm font-semibold">Source and campaign</h3>
                  <dl className="grid grid-cols-2 gap-3">{[
                    ['Source',detailLead.source],['Medium',detailLead.medium],['Connection',detailLead.triggerSource],['Campaign',detailLead.campaign],
                    ['UTM source',field(detailLead,'utm_source','utmSource')],['UTM medium',field(detailLead,'utm_medium','utmMedium')],
                    ['UTM campaign',field(detailLead,'utm_campaign','utmCampaign')],['CTA source',field(detailLead,'cta_source','ctaSource')],
                    ['Landing page',field(detailLead,'landing_page','landingPage')],['Page',field(detailLead,'page','page_url','pageUrl')],
                    ['Last query',field(detailLead,'last_query','lastQuery')],['Device',field(detailLead,'device')],
                  ].map(([label,value]) => detailField(detailLead,label,value))}</dl>
                </section>
                <section className="space-y-3"><h3 className="border-b pb-2 text-sm font-semibold">Verification and consent</h3>
                  <p className="text-xs text-muted-foreground">These values are reported by the source. “Not provided” means no evidence was included with this submission.</p>
                  <dl className="grid grid-cols-2 gap-3">{[
                    ['Consent',field(detailLead,'consent')],['OTP verified',field(detailLead,'otp_verified','otpVerified')],
                    ['Registration date',formatDate(field(detailLead,'date_of_registration','registration_date'))],
                    ['First instance date',formatDate(field(detailLead,'first_instance_date','firstInstanceDate'))],
                  ].map(([label,value]) => detailField(detailLead,label,value === '-' ? '' : value))}</dl>
                </section>
                <section className="space-y-3"><h3 className="border-b pb-2 text-sm font-semibold">Delivery</h3>
                  <div className="overflow-hidden rounded-xl border">{deliveryList(detailLead.deliveries, detailLead)}</div>
                  <dl className="grid grid-cols-2 gap-3">{[
                    ['Destination',detailLead.university],['Status',detailLead.status],['Retry count',detailLead.retryCount],
                  ].map(([label,value]) => detailField(detailLead,String(label),value))}</dl>
                {detailLead.failReason && (
                  <div className="p-3 bg-destructive/10 rounded-lg text-sm text-destructive">
                    <strong>API Response:</strong>
                    <pre className="mt-1 text-xs overflow-x-auto whitespace-pre-wrap">{detailLead.apiResponse}</pre>
                  </div>
                )}
                </section>

                {detailLead.isInbound && <div className="space-y-2 border-t pt-4">
                  {isAdmin && <Button asChild variant="outline" size="sm"><a href={`/api/inbound/generic-leads/${detailLead.id}/archive.zip`}>
                    <Download className="h-4 w-4 mr-2" /> Download incoming payload ZIP
                  </a></Button>}
                  <p className="text-sm font-medium">Auto-push routing</p>
                  {!!detailLead.matchedRules?.length && <p className="text-xs text-muted-foreground">Matched rules: {detailLead.matchedRules.join(', ')}</p>}
                  {!!detailLead.skippedDestinations && <p className="text-xs text-destructive">{detailLead.skippedDestinations} destination was removed before this lead arrived. Update the automation rule.</p>}
                </div>}

                {detailLead.extraData && Object.keys(detailLead.extraData).length > 0 && <section className="space-y-3 border-t pt-4">
                  <h3 className="text-sm font-semibold">All incoming fields</h3>
                  <dl className="grid grid-cols-2 gap-3">{Object.entries(detailLead.extraData).map(([label,value]) => detailField(detailLead,label,value))}</dl>
                </section>}

                {detailLead.status === "Failed" && (
                  <Button
                    className="w-full"
                    onClick={() => {
                      handleRetryLead(detailLead);
                      setDetailLead(null);
                    }}
                  >
                    <RefreshCw className="h-4 w-4 mr-2" /> Retry This Lead
                  </Button>
                )}
                {isAdmin && <Button variant="destructive" className="w-full" onClick={() => requestDelete([detailLead.id])}>
                  <Trash2 className="h-4 w-4 mr-2" /> Delete this submission
                </Button>}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

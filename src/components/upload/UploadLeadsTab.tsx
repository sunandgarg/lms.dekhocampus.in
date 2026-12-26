import { confirmBatchCancellation } from '@/lib/confirmBatchCancellation';
import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  Upload,
  Download,
  Rocket,
  FileText,
  CheckCircle2,
  Pause,
  Play,
  Clock,
  Plus,
  AlertTriangle,
  Search,
  FileDown,
  CalendarClock,
  RotateCcw,
} from "lucide-react";
import { parseCSV, generateSampleCSV } from "@/utils/csvParser";
import { downloadCsv } from '@/utils/downloadCsv';
import {
  validateLeads,
  checkDatabaseDuplicates,
  generateLeadsCSV,
  buildValidationConfigFromUniversity,
  type Lead,
} from "@/utils/leadValidation";
import { LeadPreviewTable } from "./LeadPreviewTable";
import { batchPreviewRanges } from "@/lib/batchPreviewRanges";
import { UniversityInfoPanel } from "./UniversityInfoPanel";
import { SingleLeadForm } from "./SingleLeadForm";
import { Alert } from "../Alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/integrations/api/client";
import { useUploadStatePersistence } from "@/hooks/useUploadStatePersistence";
import { useAdminAuth } from "@/hooks/useAdminAuth";
import { maskContactText } from "@/utils/contactMask";
import { isMappedCanonicalDuplicate } from "@/lib/lead/canonicalPayload";
import { normalizeAmityExternalPartnerPayload } from "@/lib/lead/amityExternalPartner";

interface CustomColumn {
  columnKey: string;
  columnName: string;
  isRequired: boolean;
  values: { value: string; parentValue?: string }[];
  apiFieldName?: string;
}

interface PayloadFieldDefinition {
  fieldName?: string;
  displayName?: string;
  sourceType?: "lead_data" | "static" | "dynamic";
  sourceKey?: string;
  dynamicType?: "source" | "medium" | "campaign" | "college_id" | "secret_key";
  staticValue?: string;
  isRequired?: boolean;
  sortOrder?: number;
}

function stringifyUiValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value == null) return "";
  if (Array.isArray(value)) {
    return value.map(stringifyUiValue).filter(Boolean).join(", ");
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const preferredKey = ["name", "contact_name", "value", "label", "displayName", "fieldName"].find(
      (key) => key in record,
    );
    if (preferredKey) return stringifyUiValue(record[preferredKey]);
    return Object.values(record).map(stringifyUiValue).filter(Boolean).join(", ");
  }
  return String(value).trim();
}

function normalizePartnerResponse(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "No response";
  try {
    return JSON.stringify(value);
  } catch {
    const flattened = stringifyUiValue(value);
    return flattened || "No response";
  }
}

async function postQueuedUpload(url: string, options: RequestInit): Promise<Response> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const response = await fetch(url, options);
      if (![429, 502, 503, 504].includes(response.status) || attempt === 9) return response;
    } catch (error) {
      if (attempt === 9) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(2000 * 2 ** attempt, 8000)));
  }
  throw new Error('Upload retry limit reached');
}

// This is the final UI boundary for asynchronous partner results. Do not rely
// on TypeScript here: Edge Function JSON is untrusted at runtime and a partner
// may return an object (CTPL has returned contact_name objects). React must
// never receive those objects through live result state.
function normalizeResponseMap(values: Map<number, unknown>): Map<number, string> {
  return new Map(
    Array.from(values.entries()).map(([index, value]) => [index, normalizePartnerResponse(value)] as const),
  );
}

// CSV rows and old university mappings are user-controlled data. Keep the
// boundary between them and React/API state strict: neither the preview nor a
// partner request may ever receive an object value (for example
// `{ contact_name: "..." }`).
function normalizeLeadRow(value: Record<string, unknown>): Lead {
  return Object.fromEntries(
    Object.entries(value).map(([key, fieldValue]) => [key, stringifyUiValue(fieldValue)]),
  ) as Lead;
}

// Saved CSV mappings predate the current data normalizers. A damaged browser
// cache can therefore contain a value such as `{ contact_name: "name" }`.
// Mapping values are used by the select modal and must always be primitive
// strings; repair them at the storage boundary, not only after CSV parsing.
function normalizeCsvMapping(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, fieldValue]) => [stringifyUiValue(key), stringifyUiValue(fieldValue)] as const)
      .filter(([key]) => Boolean(key)),
  );
}

function clampUniversityNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(parsed)));
}

interface University {
  id: string;
  detailsLoaded?: boolean;
  name: string;
  api_url: string;
  college_id: string;
  secret_key: string;
  source: string;
  medium: string;
  campaign: string;
  leads_per_minute: number;
  leads_per_5_seconds?: number;
  pause_on_consecutive_errors?: boolean;
  api_timeout_seconds?: number;
  default_push_concurrency?: number;
  api_type: string;
  column_mapping: Record<string, string>;
  sample_csv_content?: string;
  courseSpecializations?: { course: string; specialization: string }[];
  stateCities?: { state: string; city: string }[];
  customColumns?: CustomColumn[];
  payload_wrapper?: string;
  auth_type?: string;
  auth_header_key?: string;
  auth_header_value?: string;
  custom_headers?: Record<string, string>;
  default_values?: Record<string, string>;
  field_options?: Record<string, string[]>;
}

function parseJsonLike<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }

  return (value as T) ?? fallback;
}

function normalizeKeyValueRecord(value: unknown): Record<string, string> {
  const parsed = parseJsonLike<Record<string, unknown>>(value, {});
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  return Object.fromEntries(
    Object.entries(parsed)
      .filter(([key]) => Boolean(key))
      .map(([key, entryValue]) => [key, typeof entryValue === "string" ? entryValue : JSON.stringify(entryValue ?? "")]),
  );
}

function sanitizePayloadFieldConfigValue(rawValue: string): string {
  try {
    const parsed = JSON.parse(rawValue) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawValue;

    return JSON.stringify({
      ...parsed,
      fieldName: stringifyUiValue(parsed.fieldName),
      displayName: stringifyUiValue(parsed.displayName) || stringifyUiValue(parsed.fieldName),
      sourceKey: stringifyUiValue(parsed.sourceKey) || undefined,
      staticValue: stringifyUiValue(parsed.staticValue) || undefined,
    });
  } catch {
    return rawValue;
  }
}

function normalizeColumnMappingRecord(value: unknown): Record<string, string> {
  const record = normalizeKeyValueRecord(value);
  return Object.fromEntries(
    Object.entries(record).map(([key, entryValue]) => [
      key,
      key.startsWith("__field_") ? sanitizePayloadFieldConfigValue(entryValue) : entryValue,
    ]),
  );
}

function normalizeOptionValues(value: unknown): Array<{ value: string; parentValue?: string }> {
  const parsed = parseJsonLike<unknown[]>(value, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .map((entry) => {
      if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
        const normalized = String(entry).trim();
        return normalized ? { value: normalized } : null;
      }

      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;

      const valueCandidate = "value" in entry ? String((entry as Record<string, unknown>).value ?? "").trim() : "";
      if (!valueCandidate) return null;

      const parentCandidate =
        "parentValue" in entry ? String((entry as Record<string, unknown>).parentValue ?? "").trim() : "";

      return parentCandidate ? { value: valueCandidate, parentValue: parentCandidate } : { value: valueCandidate };
    })
    .filter(Boolean) as Array<{ value: string; parentValue?: string }>;
}

function normalizeCustomColumns(value: unknown): CustomColumn[] {
  const parsed = parseJsonLike<unknown[]>(value, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .map((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
      const record = entry as Record<string, unknown>;
      const columnKey = String(record.columnKey ?? record.column_key ?? "").trim();
      const rawColumnName = record.columnName ?? record.column_name ?? columnKey ?? `column_${index + 1}`;
      const columnName = String(rawColumnName).trim();

      return {
        columnKey: columnKey || `column_${index + 1}`,
        columnName: columnName || columnKey || `Column ${index + 1}`,
        isRequired: Boolean(record.isRequired ?? record.is_required),
        values: normalizeOptionValues(record.values),
        apiFieldName: String(record.apiFieldName ?? record.api_field_name ?? "").trim() || undefined,
      } satisfies CustomColumn;
    })
    .filter(Boolean) as CustomColumn[];
}

function normalizeStateCities(value: unknown): Array<{ state: string; city: string }> {
  const parsed = parseJsonLike<unknown[]>(value, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
      const record = entry as Record<string, unknown>;
      const state = String(record.state ?? "").trim();
      const city = String(record.city ?? "").trim();
      if (!state && !city) return null;
      return { state, city };
    })
    .filter((entry): entry is { state: string; city: string } => Boolean(entry));
}

function normalizeCourseSpecializations(value: unknown): Array<{ course: string; specialization: string }> {
  const parsed = parseJsonLike<unknown[]>(value, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
      const record = entry as Record<string, unknown>;
      const course = String(record.course ?? "").trim();
      const specialization = String(record.specialization ?? "").trim();
      if (!course && !specialization) return null;
      return { course, specialization };
    })
    .filter((entry): entry is { course: string; specialization: string } => Boolean(entry));
}

// University rows are user-editable JSON and a few older records contain
// `customColumns`/`column_mapping` as strings or null. Normalize them before
// rendering so one malformed university cannot crash the entire Lead Push
// component and invoke the recovery boundary.
function normalizeUniversityRecord(raw: any): University {
  const columnMapping = normalizeColumnMappingRecord(raw?.column_mapping);
  const customColumns = normalizeCustomColumns(raw?.customColumns ?? raw?.custom_columns);
  const stateCities = normalizeStateCities(raw?.stateCities ?? raw?.state_cities);
  const courseSpecializations = normalizeCourseSpecializations(
    raw?.courseSpecializations ?? raw?.course_specializations,
  );

  return {
    ...raw,
    detailsLoaded: raw != null && ["column_mapping", "secret_key", "auth_type", "custom_headers", "default_values", "sample_csv_content"]
      .every((field) => field in raw),
    name: String(raw?.name ?? "Unnamed University"),
    api_url: String(raw?.api_url ?? ""),
    college_id: String(raw?.college_id ?? ""),
    secret_key: String(raw?.secret_key ?? ""),
    source: String(raw?.source ?? ""),
    medium: String(raw?.medium ?? ""),
    campaign: String(raw?.campaign ?? ""),
    api_type: String(raw?.api_type ?? "nopaperforms"),
    leads_per_minute: Number(raw?.leads_per_minute) || 60,
    // Accept both database (snake_case) and edit-form (camelCase) records.
    // The value stored for this university is authoritative; there is no
    // hidden CTPL/default override in the upload runner.
    api_timeout_seconds: clampUniversityNumber(
      raw?.api_timeout_seconds ?? raw?.apiTimeoutSeconds,
      30,
      5,
      300,
    ),
    default_push_concurrency: clampUniversityNumber(
      raw?.default_push_concurrency ?? raw?.defaultPushConcurrency,
      2,
      1,
      5,
    ),
    column_mapping: columnMapping,
    customColumns,
    stateCities,
    courseSpecializations,
    payload_wrapper: String(raw?.payload_wrapper ?? "object"),
    auth_type: String(raw?.auth_type ?? "secret_key"),
    auth_header_key: String(raw?.auth_header_key ?? ""),
    auth_header_value: String(raw?.auth_header_value ?? ""),
    custom_headers: normalizeKeyValueRecord(raw?.custom_headers),
    default_values: normalizeKeyValueRecord(raw?.default_values),
    field_options: parseJsonLike(raw?.field_options, {}),
  } as University;
}

type ProcessingSlugState = "processing" | "paused" | "complete" | "idle";

type LeadProcessingStatus = "pending" | "success" | "failed" | "duplicate";

const normalizeDbLeadStatus = (status: string | null | undefined): LeadProcessingStatus => {
  const value = (status || "").toLowerCase();
  if (value === "success") return "success";
  if (value === "duplicate") return "duplicate";
  if (value === "fail" || value === "failed" || value === "cancelled") return "failed";
  return "pending";
};

const normalizeIdentityPart = (value: string | null | undefined) => (value || "").trim().toLowerCase();

const buildLeadIdentityKey = (lead: { name?: string | null; email?: string | null; mobile?: string | null }) =>
  `${normalizeIdentityPart(lead.name)}|${normalizeIdentityPart(lead.email)}|${normalizeIdentityPart(lead.mobile)}`;

const UPGRAD_EXACT_SAMPLE_CSV = [
  "firstname,lastname,email,phone.number,phone.code,course,sendWelcomeMail,city,state,country,isDetectLocation,affiliateSource,leadSource.platform,leadSource.platformSection,extraFields.chatLink,emailTemplateSuffix",
  "FirstName,LastName,user@upgrad.com,9999999999,+91,entrepreneurship,false,Mumbai,Maharashtra,India,false,aff_id=1&sub_aff_id=12,,,haptik.com/1234567,in",
  "Rahul,Sharma,rahul.sharma@example.com,9876543210,+91,entrepreneurship,false,Mumbai,Maharashtra,India,false,aff_id=1&sub_aff_id=12,,,haptik.com/1234567,in",
  "Priya,Patel,priya.patel@example.com,9876501234,+91,entrepreneurship,false,Mumbai,Maharashtra,India,false,aff_id=1&sub_aff_id=12,,,haptik.com/1234567,in",
].join("\n");

const UPGRAD_EXACT_FIELDS = [
  "firstname",
  "lastname",
  "email",
  "phone.number",
  "phone.code",
  "course",
  "sendWelcomeMail",
  "city",
  "state",
  "country",
  "isDetectLocation",
  "affiliateSource",
  "leadSource.platform",
  "leadSource.platformSection",
  "extraFields.chatLink",
  "emailTemplateSuffix",
];

const CSV_HEADER_ALIASES: Record<string, string> = {
  // This typo existed in the CTPL Invertis sample. Keep accepting old files so
  // users do not have to manually repair already-downloaded CSVs.
  campaign_nanme: "campaign_name",
  campaign_namne: "campaign_name",
};

const normalizeMappingToken = (value: string | null | undefined) =>
  (value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");

function getPayloadFieldDefinitions(columnMapping: Record<string, string> = {}): PayloadFieldDefinition[] {
  return Object.entries(columnMapping).flatMap(([key, value]) => {
    if (!key.startsWith("__field_") || !value) return [];
    try {
      const rawField = JSON.parse(value) as PayloadFieldDefinition;
      const fieldName = stringifyUiValue(rawField?.fieldName);
      if (!fieldName) return [];
      return [{
        ...rawField,
        fieldName,
        displayName: stringifyUiValue(rawField?.displayName) || fieldName,
        sourceKey: stringifyUiValue(rawField?.sourceKey) || undefined,
        staticValue: stringifyUiValue(rawField?.staticValue) || undefined,
        sortOrder: Number.isFinite(Number(rawField?.sortOrder)) ? Number(rawField?.sortOrder) : 0,
      }];
    } catch {
      return [];
    }
  }).sort((left, right) => (left.sortOrder || 0) - (right.sortOrder || 0));
}

function getPreviewAliases(field: string): string[] {
  const normalized = String(field || "").trim().toLowerCase();
  if (["specialisation", "specialization"].includes(normalized)) {
    return ["specialization", "Specialization", "Specialisation", "specialisation", "specializationName", "specialization_name"];
  }
  if (["program", "field_program", "programname", "program_name"].includes(normalized)) {
    return ["program", "Program", "field_program", "programName", "program_name"];
  }
  if (normalized === "course") return ["course", "Course"];
  if (normalized === "campus") return ["campus", "Campus"];
  return [field].filter(Boolean);
}

function readPreviewLeadValue(lead: Lead, ...candidates: Array<string | undefined>): string {
  const seen = new Set<string>();
  const expanded = candidates
    .filter(Boolean)
    .flatMap((candidate) => getPreviewAliases(candidate as string))
    .filter((candidate) => {
      if (seen.has(candidate)) return false;
      seen.add(candidate);
      return true;
    });

  for (const candidate of expanded) {
    const value = lead[candidate];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

function getPayloadTargetForHeader(header: string, columnMapping: Record<string, string> = {}): string {
  const aliasedHeader = CSV_HEADER_ALIASES[header.trim().toLowerCase()] || header;
  const normalizedHeader = normalizeMappingToken(aliasedHeader);
  const field = getPayloadFieldDefinitions(columnMapping).find((candidate) => {
    if (candidate.sourceType && candidate.sourceType !== "lead_data") return false;
    return [candidate.sourceKey, candidate.fieldName, candidate.displayName]
      .filter(Boolean)
      .some((value) => normalizeMappingToken(value) === normalizedHeader);
  });
  if (!field) return "";
  if (normalizeMappingToken(field.sourceKey) === normalizedHeader) return field.sourceKey?.trim() || "";
  return field.fieldName?.trim() || field.sourceKey?.trim() || "";
}

interface UploadLeadsTabProps {
  universities: University[];
  selectedUniversity?: University | null;
  onSelectUniversity?: (uni: University) => Promise<University | void> | void;
  onFileUpload?: (filename: string) => void;
  onClearFile?: () => void;
  onProcessingStateChange?: (state: ProcessingSlugState) => void;
  currentFileName?: string | null;
  currentProcessingState?: ProcessingSlugState;
}

export function UploadLeadsTab({
  universities,
  selectedUniversity: initialSelectedUniversity,
  onSelectUniversity,
  onFileUpload,
  onClearFile,
  onProcessingStateChange,
  currentFileName,
  currentProcessingState: _currentProcessingState = "idle",
}: UploadLeadsTabProps) {
  const safeUniversities = useMemo(() => universities.map(normalizeUniversityRecord), [universities]);
  const persistence = useUploadStatePersistence();
  const { isAdmin } = useAdminAuth();
  const { state: persistedState, processing: persistedProcessing } = persistence;

  const [selectedUniversity, setSelectedUniversityState] = useState<University | null>(() => {
    if (initialSelectedUniversity && (!persistedState.selectedUniversityId || initialSelectedUniversity.id === persistedState.selectedUniversityId)) {
      return normalizeUniversityRecord(initialSelectedUniversity);
    }
    if (persistedState.selectedUniversityId) {
      const found = safeUniversities.find((u) => u.id === persistedState.selectedUniversityId);
      if (found) return found;
    }
    return initialSelectedUniversity ? normalizeUniversityRecord(initialSelectedUniversity) : null;
  });
  const requestedDetailsRef = useRef<string | null>(null);

  const leads = persistedState.leads;
  const fileName = persistedState.fileName;
  const csvData = persistedState.csvData;
  const processedCount = persistedState.processedCount;
  const leadStatuses = persistence.leadStatusesMap;
  const leadResponses = persistence.leadResponsesMap;
  const leadPayloads = persistence.leadPayloadsMap;
  const leadDbIds = persistence.leadDbIdsMap;
  const validationErrors = persistence.validationErrorsMap;
  const dbDuplicates = persistence.dbDuplicatesSet;
  const hasValidationErrors = persistedState.hasValidationErrors;
  const duplicateAction = persistedState.duplicateAction;
  const csvHeaders = persistedState.csvHeaders;
  const tempColumnMapping = persistedState.tempColumnMapping;
  const pageSize = persistedState.pageSize;
  const batchId = persistedState.batchId;

  useEffect(() => {
    // A copied URL can contain the source tab's CSV name, but never its file.
    if (currentFileName && !fileName) onClearFile?.();
  }, [currentFileName, fileName, onClearFile]);

  const [isProcessing, setIsProcessing] = useState(Boolean(persistedProcessing.isProcessing && persistedState.batchId));
  const [isPaused, setIsPaused] = useState(Boolean(persistedProcessing.isPaused));
  const [batchStatus, setBatchStatus] = useState('');
  const [batchScheduledAt, setBatchScheduledAt] = useState<string | null>(null);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [retriedFailed, setRetriedFailed] = useState(0);
  const [batchCounts, setBatchCounts] = useState({ success: 0, failed: 0, duplicates: 0, processed: 0, total: 0 });
  const [limitHitIndex, setLimitHitIndex] = useState<number | null>(null);
  const [batchExecutionMode, setBatchExecutionMode] = useState('');
  const [partnerMessage, setPartnerMessage] = useState('');
  const [batchRate, setBatchRate] = useState(() => clampUniversityNumber(selectedUniversity?.leads_per_minute, 60, 1, 100));
  const [batchConcurrency, setBatchConcurrency] = useState(() => clampUniversityNumber(selectedUniversity?.default_push_concurrency, 2, 1, 5));
  const [hasBatchSnapshot, setHasBatchSnapshot] = useState(false);
  const [showLeadPreview, setShowLeadPreview] = useState(true);
  const [safetyPauseReason, setSafetyPauseReason] = useState("");
  const [warningPopupReason, setWarningPopupReason] = useState("");
  const [discussionWith, setDiscussionWith] = useState("");
  const [isBackgroundPolling, setIsBackgroundPolling] = useState(Boolean(persistedProcessing.isProcessing && persistedState.batchId));
  const [showColumnMapping, setShowColumnMapping] = useState(false);
  const [startLeadNumber, setStartLeadNumber] = useState('1');
  const [startRowError, setStartRowError] = useState('');
  const [pauseSettingSaving, setPauseSettingSaving] = useState(false);
  // ✅ FIX 1: Local state for the mapping dialog - edits are instant, no persistence lag
  const [localColumnMapping, setLocalColumnMapping] = useState<Record<string, string>>({});
  const [addedApiFields, setAddedApiFields] = useState<string[]>([]);
  const [batchFieldValues, setBatchFieldValues] = useState<Record<string, string>>({});
  useEffect(() => { setBatchFieldValues({}); }, [selectedUniversity?.id]);
  const [alert, setAlert] = useState<{ type: "success" | "error" | "info" | "warning"; message: string } | null>(null);
  const [startTime, setStartTime] = useState<number | null>(persistedProcessing.startTime);
  const [showSingleLeadForm, setShowSingleLeadForm] = useState(persistedState.showSingleLeadForm);
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);
  const [universityLoadError, setUniversityLoadError] = useState(false);
  const [customPageSize, setCustomPageSize] = useState<string>("");
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [showOnlyInvalid, setShowOnlyInvalid] = useState(false);
  const [scheduleDate, setScheduleDate] = useState<string>("");
  const [scheduleTime, setScheduleTime] = useState<string>("");
  const [isScheduling, setIsScheduling] = useState(false);
  const [sourceLabel, setSourceLabel] = useState<string>(() => {
    try {
      return localStorage.getItem("upload:lastSourceLabel") || "";
    } catch {
      return "";
    }
  });
  // Post-mapping "Data Source" entry dialog
  const [showSourceEntry, setShowSourceEntry] = useState(false);
  const [pendingMapping, setPendingMapping] = useState<Record<string, string> | null>(null);
  // Always ask fresh — do NOT persist source/description between uploads
  const [pendingSourceLabel, setPendingSourceLabel] = useState<string>("");
  const [pendingDataDescription, setPendingDataDescription] = useState<string>("");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const processingRef = useRef<boolean>(false);
  const pausedRef = useRef<boolean>(false);
  const shownPauseWarningsRef = useRef(new Set<string>());
  const activeRunIdRef = useRef(0);
  const browserBatchRef = useRef(false);
  const browserRunLiveRef = useRef(false);
  const browserRunPromiseRef = useRef<Promise<void> | null>(null);
  const currentIndexRef = useRef<number>(persistedProcessing.currentIndex);
  const applyColumnMappingAndProcessRef = useRef<((mapping?: Record<string, string>) => void) | null>(null);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isPollingInFlightRef = useRef(false);
  const pendingPollRef = useRef<string | null>(null);
  const fetchedResultsRef = useRef({ batchId: '', count: 0 });
  const lastUrlProcessingStateRef = useRef<ProcessingSlugState | null>(null);
  // Refs for polling to avoid stale closures
  const leadsRef = useRef(leads);
  const leadDbIdsRef = useRef(leadDbIds);
  const persistenceRef = useRef(persistence);

  useEffect(() => {
    processingRef.current = isProcessing;
  }, [isProcessing]);

  useEffect(() => {
    pausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    if (!batchId || !isPaused || !safetyPauseReason) return;
    const key = `${batchId}:${safetyPauseReason}`;
    if (shownPauseWarningsRef.current.has(key)) return;
    shownPauseWarningsRef.current.add(key);
    setWarningPopupReason(safetyPauseReason);
  }, [batchId, isPaused, safetyPauseReason]);

  const loadUniversityDetails = useCallback((university: University) => {
    if (!onSelectUniversity || requestedDetailsRef.current === university.id) return;
    requestedDetailsRef.current = university.id;
    setUniversityLoadError(false);
    Promise.resolve(onSelectUniversity(university)).then((full) => {
      if (!full || full.id !== university.id) throw new Error('University settings were not returned');
      const ready = normalizeUniversityRecord(full);
      if (!ready.detailsLoaded) throw new Error('University settings are incomplete');
      setSelectedUniversityState((current) => current?.id === university.id ? ready : current);
    }).catch((error) => {
      console.error('Failed to load university settings:', error);
      if (requestedDetailsRef.current !== university.id) return;
      requestedDetailsRef.current = null;
      setUniversityLoadError(true);
    });
  }, [onSelectUniversity]);

  useEffect(() => {
    const preferredId = persistedState.selectedUniversityId || initialSelectedUniversity?.id;
    if (!preferredId) return;
    const freshUniversity = safeUniversities.find((university) => university.id === preferredId);
    const fullUniversity = initialSelectedUniversity?.id === preferredId
      ? normalizeUniversityRecord(initialSelectedUniversity)
      : null;
    setSelectedUniversityState((current) => {
      if (fullUniversity?.detailsLoaded) return fullUniversity;
      if (freshUniversity?.detailsLoaded) return freshUniversity;
      if (current?.id === preferredId && current.detailsLoaded) return current;
      return freshUniversity || fullUniversity || current;
    });
  }, [initialSelectedUniversity, persistedState.selectedUniversityId, safeUniversities]);

  useEffect(() => {
    if (selectedUniversity?.id && !selectedUniversity.detailsLoaded && !universityLoadError) {
      loadUniversityDetails(selectedUniversity);
    }
  }, [selectedUniversity, universityLoadError, loadUniversityDetails]);

  // Keep refs in sync for polling
  useEffect(() => {
    leadsRef.current = leads;
  }, [leads]);
  useEffect(() => {
    leadDbIdsRef.current = leadDbIds;
  }, [leadDbIds]);
  useEffect(() => {
    persistenceRef.current = persistence;
  }, [persistence]);

  useEffect(() => {
    persistence.setProcessing({
      isProcessing,
      isPaused,
      currentIndex: currentIndexRef.current,
      startTime,
      batchId,
    });

    if (onProcessingStateChange) {
      let slugState: ProcessingSlugState = "idle";
      if (isProcessing && isPaused) {
        slugState = "paused";
      } else if (isProcessing) {
        slugState = "processing";
      } else if (leads.length > 0 && processedCount === leads.length) {
        slugState = "complete";
      }

      if (lastUrlProcessingStateRef.current === slugState) return;
      lastUrlProcessingStateRef.current = slugState;
      onProcessingStateChange(slugState);
    }
  }, [isProcessing, isPaused, startTime, batchId, leads.length, processedCount]);

  // ========== POLLING: Real-time batch & lead status sync from DB ==========
  // Uses refs to avoid stale closures - this function is stable and never recreated
  // Read server totals and the visible preview rows; local browser state is not the delivery source of truth.
  const pollBatchProgress = useCallback(async (pollBatchId: string) => {
    if (isPollingInFlightRef.current) {
      pendingPollRef.current = pollBatchId;
      return;
    }
    isPollingInFlightRef.current = true;

    try {
      const { data: batch, error: batchError } = await api
        .from("upload_batches")
        .select("success_count, duplicate_count, fail_count, status, is_paused, is_cancelled, total_leads, safety_pause_reason, execution_mode, limit_hit_index, scheduled_at")
        .eq("id", pollBatchId)
        .maybeSingle();

      if (batchError) throw batchError;
      if (!batch) throw new Error('Batch status was not found');
      if (persistenceRef.current.state.batchId !== pollBatchId) return;

      setIsPaused(Boolean(batch.is_paused));
      setBatchStatus(batch.status || '');
      setBatchScheduledAt(batch.scheduled_at || null);
      setSafetyPauseReason(batch.safety_pause_reason || "");
      setLimitHitIndex(Number.isInteger(batch.limit_hit_index) ? batch.limit_hit_index : null);
      setBatchExecutionMode(batch.execution_mode || '');

      const success = Number(batch.success_count || 0);
      const failed = Number(batch.fail_count || 0);
      const duplicates = Number(batch.duplicate_count || 0);
      const processed = success + failed + duplicates;
      if (batch.execution_mode === 'browser') {
        browserBatchRef.current = true;
        currentIndexRef.current = Math.max(currentIndexRef.current, processed);
        if (!browserRunLiveRef.current && batch.status === 'processing') {
          setIsBackgroundPolling(false);
          setIsProcessing(true);
          setIsPaused(true);
          setAlert({ type: 'warning', message: 'Browser processing stopped when this tab closed. Click Resume to continue from the next lead.' });
        }
      }
      setBatchCounts({ success, failed, duplicates, processed, total: Number(batch.total_leads || 0) });
      setHasBatchSnapshot(true);

      const visibleCount = Math.min(pageSize, leadsRef.current.length, processed);
      const fetched = fetchedResultsRef.current;
      const ranges = batchPreviewRanges(fetched.batchId === pollBatchId, fetched.count, visibleCount);
      const statuses = { ...persistenceRef.current.state.leadStatuses };
      const responses = { ...persistenceRef.current.state.leadResponses };
      let loadedCount = fetched.batchId === pollBatchId ? fetched.count : 0;
      for (const [from, to] of ranges) {
        const { data: results, error: resultError } = await api.from('leads')
          .select('status,api_response,extra_data').eq('batch_id', pollBatchId)
          .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
        if (persistenceRef.current.state.batchId !== pollBatchId) return;
        if (resultError) throw resultError;
        for (const result of results || []) {
          const index = Number(result.extra_data?.lead_index);
          if (!Number.isInteger(index) || index < 0) continue;
          statuses[index] = result.status === 'Success' ? 'success'
            : result.status === 'Duplicate' ? 'duplicate' : 'failed';
          responses[index] = String(result.api_response || 'No partner response');
        }
        loadedCount = from + (results?.length || 0);
        if ((results?.length || 0) < to - from + 1) break;
      }
      fetchedResultsRef.current = { batchId: pollBatchId, count: loadedCount };
      persistenceRef.current.setState({ processedCount: processed, leadStatuses: statuses, leadResponses: responses });

      let partnerExample = '';
      if (failed > 0) {
        const { data: rejected } = await api.from('leads').select('api_response')
          .eq('batch_id', pollBatchId).eq('status', 'Fail').limit(1);
        const response = String(rejected?.[0]?.api_response || '');
        if (response) {
          try {
            const parsed = JSON.parse(response);
            partnerExample = String(parsed?.message || parsed?.error || response);
          } catch {
            partnerExample = response;
          }
          partnerExample = partnerExample.replace(/\s+/g, ' ').slice(0, 160);
        }
      }
      if (persistenceRef.current.state.batchId !== pollBatchId) return;
      setPartnerMessage(partnerExample);

      const isBatchComplete =
        batch.status === "completed" ||
        batch.status === "cancelled" ||
        batch.status === "failed" ||
        (processed >= (batch.total_leads ?? 0) && (batch.total_leads ?? 0) > 0 && !batch.is_paused);

      if (isBatchComplete) {
        if (pollingRef.current) {
          clearInterval(pollingRef.current);
          pollingRef.current = null;
        }
        setIsBackgroundPolling(false);
        setIsProcessing(false);
        setIsPaused(false);

        const counts = `Accepted: ${success}, Duplicate: ${duplicates}, Rejected: ${failed}.`;
        const rejection = partnerExample ? ` Partner response example: ${partnerExample}` : '';
        setAlert({
          type: batch.status === "failed" ? "error" : batch.status === "cancelled" ? "info" : failed === 0 && duplicates === 0 ? "success" : "info",
          message:
            batch.status === "failed"
              ? `Processing stopped. ${counts}${rejection} Review the response CSV before retrying.`
              : batch.status === "cancelled"
              ? `Processing was stopped. ${counts}${rejection}`
              : `Processing complete. ${counts}${rejection}`,
        });
      }
    } catch (error) {
      console.error("[Polling] Error:", error);
      setAlert({ type: 'warning', message: `Could not refresh the server response: ${error instanceof Error ? error.message : String(error)}. Use Upload History to check the batch.` });
    } finally {
      isPollingInFlightRef.current = false;
      const pendingBatchId = pendingPollRef.current;
      pendingPollRef.current = null;
      if (pendingBatchId) void pollBatchProgress(pendingBatchId);
    }
  }, [pageSize]);

  // Start/stop polling when background processing state changes
  useEffect(() => {
    const shouldPoll = Boolean(batchId && isBackgroundPolling);

    if (shouldPoll && batchId) {
      // Initial poll immediately
      pollBatchProgress(batchId);

      // Then poll every 3 seconds
      pollingRef.current = setInterval(() => {
        pollBatchProgress(batchId);
      }, 3000);
    }

    return () => {
      if (pollingRef.current) {
        clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };
  }, [batchId, isBackgroundPolling, pollBatchProgress]);

  useEffect(() => {
    if (batchId && !isBackgroundPolling) pollBatchProgress(batchId);
  }, [batchId, isBackgroundPolling, pollBatchProgress]);

  // If the upload view remounts during an active push, restore the visible
  // processing state instead of dropping back to "Process Now". Polling keeps
  // the aggregate counters aligned with the active batch until it completes.
  useEffect(() => {
    if (batchId && persistedProcessing.isProcessing) {
      setIsProcessing(true);
      setIsPaused(Boolean(persistedProcessing.isPaused));
      setIsBackgroundPolling(true);
      if (persistedProcessing.startTime) {
        setStartTime(persistedProcessing.startTime);
      }
    }
  }, [batchId, persistedProcessing.isProcessing, persistedProcessing.isPaused, persistedProcessing.startTime]);

  const setLeads = useCallback(
    (newLeads: Lead[]) => {
      persistence.setLeads(newLeads);
    },
    [persistence],
  );

  const setFileName = useCallback(
    (name: string) => {
      persistence.setState({ fileName: name });
      if (name && onFileUpload) {
        onFileUpload(name);
      }
    },
    [persistence, onFileUpload],
  );

  const setCsvData = useCallback(
    (data: string) => {
      persistence.setState({ csvData: data });
    },
    [persistence],
  );

  const setProcessedCount = useCallback(
    (count: number) => {
      persistence.setState({ processedCount: count });
    },
    [persistence],
  );

  const setLeadStatuses = useCallback(
    (statuses: Map<number, "pending" | "success" | "failed" | "duplicate">) => {
      persistence.setState({
        leadStatuses: Object.fromEntries(statuses.entries()),
      });
    },
    [persistence],
  );

  const setLeadResponses = useCallback(
    (responses: Map<number, string>) => {
      persistence.setState({
        leadResponses: Object.fromEntries(normalizeResponseMap(responses).entries()),
      });
    },
    [persistence],
  );

  const setLeadPayloads = useCallback(
    (payloads: Map<number, string>) => {
      persistence.setState({
        leadPayloads: Object.fromEntries(payloads.entries()),
      });
    },
    [persistence],
  );

  const setLeadDbIds = useCallback(
    (dbIds: Map<number, string>) => {
      persistence.setState({
        leadDbIds: Object.fromEntries(dbIds.entries()),
      });
    },
    [persistence],
  );

  const setValidationErrors = useCallback(
    (errors: Map<number, string[]>) => {
      persistence.setState({
        validationErrors: Object.fromEntries(errors.entries()),
        hasValidationErrors: errors.size > 0,
      });
    },
    [persistence],
  );

  const setDbDuplicates = useCallback(
    (duplicates: Set<number>) => {
      persistence.setState({ dbDuplicates: Array.from(duplicates) });
    },
    [persistence],
  );

  const setDuplicateAction = useCallback(
    (action: "skip" | "process") => {
      persistence.setState({ duplicateAction: action });
    },
    [persistence],
  );

  const setCsvHeaders = useCallback(
    (headers: string[]) => {
      persistence.setState({ csvHeaders: headers.map((header) => stringifyUiValue(header)).filter(Boolean) });
    },
    [persistence],
  );

  const setTempColumnMapping = useCallback(
    (mapping: Record<string, string>) => {
      persistence.setState({
        tempColumnMapping: Object.fromEntries(
          Object.entries(mapping).map(([key, value]) => [stringifyUiValue(key), stringifyUiValue(value)]),
        ),
      });
    },
    [persistence],
  );

  const setPageSize = useCallback(
    (size: number) => {
      persistence.setState({ pageSize: size });
    },
    [persistence],
  );

  const setBatchId = useCallback(
    (id: string | null) => {
      persistence.setState({ batchId: id });
    },
    [persistence],
  );

  const normalizeUpgradMobile = (value: string) => {
    const rawMobile = (value || "").toString().trim();
    let countryCode = "+91";
    let number = rawMobile.replace(/\D/g, "");
    const plusMatch = rawMobile.match(/^\+(\d{1,3})/);
    if (plusMatch) {
      countryCode = `+${plusMatch[1]}`;
      number = number.slice(plusMatch[1].length);
    } else if (number.length === 12 && number.startsWith("91")) {
      number = number.slice(2);
    } else if (number.length === 11 && number.startsWith("0")) {
      number = number.slice(1);
    }
    return { countryCode, number };
  };

  const normalizeUpgradLead = (lead: Lead): Lead => {
    if ((selectedUniversity?.api_type || "") !== "upgrad") return lead;
    const phone = normalizeUpgradMobile(lead["phone.number"] || lead.mobile || "");
    const programOfInterest = slugifyUpgradCourse(lead.programOfInterest || lead.course || lead.specialization || "");
    return {
      ...lead,
      name: lead.name || [lead.firstname, lead.lastname].filter(Boolean).join(" ").trim(),
      mobile: phone.number,
      "phone.code": lead["phone.code"] || lead["phone.countryCode"] || phone.countryCode,
      "phone.number": phone.number,
      course: lead.course || programOfInterest,
      country: lead.country || "India",
      sendWelcomeMail: "false",
      isDetectLocation: lead.isDetectLocation || "false",
      affiliateSource: lead.affiliateSource || "aff_id=1&sub_aff_id=12",
      "leadSource.platform": lead["leadSource.platform"] || "",
      "leadSource.platformSection": lead["leadSource.platformSection"] || "",
      "extraFields.chatLink": lead["extraFields.chatLink"] || "haptik.com/1234567",
      emailTemplateSuffix: lead.emailTemplateSuffix || "in",
    };
  };

  const slugifyUpgradCourse = (value: string) =>
    (value || "")
      .toString()
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-")
      .replace(/[^a-z0-9-]/g, "");

  const isLeadSquaredCustomUiPublisher = (apiUrl?: string) =>
    (apiUrl || "").toLowerCase().includes("customui.leadsquared.com");

  const addFirstAvailablePayloadAlias = (payload: Record<string, string>, aliases: string[]) => {
    const existingValue = aliases
      .map((key) => payload[key])
      .find((value) => value !== undefined && value !== null && String(value).trim() !== "");

    if (!existingValue) return;

    aliases.forEach((key) => {
      if (!payload[key] || !String(payload[key]).trim()) {
        payload[key] = String(existingValue);
      }
    });
  };

  const addAcademicPayloadAliases = (payload: Record<string, string>) => {
    addFirstAvailablePayloadAlias(payload, ["campus", "Campus"]);
    addFirstAvailablePayloadAlias(payload, ["course", "Course"]);
    addFirstAvailablePayloadAlias(payload, ["specialization", "Specialization", "Specialisation", "specialisation"]);
  };

  const canonicalizePayloadField = (payload: Record<string, string>, canonicalKey: string, aliases: string[]) => {
    const existingValue = [canonicalKey, ...aliases]
      .map((key) => payload[key])
      .find((value) => value !== undefined && value !== null && String(value).trim() !== "");

    if (existingValue !== undefined && existingValue !== null) {
      payload[canonicalKey] = String(existingValue);
    }

    aliases.forEach((key) => {
      if (key !== canonicalKey) delete payload[key];
    });
  };

  const normalizeMerittoNoPaperFormsPayload = (payload: Record<string, string>) => {
    canonicalizePayloadField(payload, "campus", ["Campus"]);
    canonicalizePayloadField(payload, "course", ["Course"]);
    canonicalizePayloadField(payload, "specialization", [
      "Specialization",
      "Specialisation",
      "specialisation",
      "specializationName",
      "specialization_name",
    ]);
  };

  const normalizeCustomUiPublisherPayload = (payload: unknown) => {
    if (!isLeadSquaredCustomUiPublisher(selectedUniversity?.api_url) || Array.isArray(payload) || !payload || typeof payload !== "object") {
      return payload;
    }

    const normalized = { ...(payload as Record<string, string>) };
    addAcademicPayloadAliases(normalized);
    return normalized;
  };

  const normalizeLeadSquaredTrackingFields = (payload: Record<string, string>) => {
    const sourceValue = payload.leadSource || payload.source || "";
    const mediumValue = payload.leadMedium || payload.medium || "";
    const campaignValue = payload.leadCampaign || payload.campaign || "";

    delete payload.source;
    delete payload.medium;
    delete payload.campaign;

    if (sourceValue) payload.leadSource = sourceValue;
    if (mediumValue) payload.leadMedium = mediumValue;
    if (campaignValue) payload.leadCampaign = campaignValue;
  };

  const ensureLeadSquaredTrackingFields = (payload: Record<string, string>) => {
    if (!payload.leadSource && selectedUniversity?.source) payload.leadSource = selectedUniversity.source;
    if (!payload.leadMedium && selectedUniversity?.medium) payload.leadMedium = selectedUniversity.medium;
    if (!payload.leadCampaign && selectedUniversity?.campaign) payload.leadCampaign = selectedUniversity.campaign;
  };

  const buildLeadSquaredAttributePayload = (payload: Record<string, string>) =>
    Object.entries(payload)
      .filter(([_, value]) => value !== undefined && value !== null && String(value).trim() !== "")
      .sort(([left], [right]) => {
        const preferredOrder = [
          "FirstName",
          "EmailAddress",
          "Phone",
          "mx_State",
          "mx_City",
          "mx_Course",
          "leadSource",
          "leadMedium",
          "leadCampaign",
        ];
        const leftIndex = preferredOrder.includes(left) ? preferredOrder.indexOf(left) : preferredOrder.length;
        const rightIndex = preferredOrder.includes(right) ? preferredOrder.indexOf(right) : preferredOrder.length;
        return leftIndex === rightIndex ? 0 : leftIndex - rightIndex;
      })
      .map(([key, value]) => ({ Attribute: key, Value: String(value) }));

  const buildMappedPayloadPreview = (lead: Lead): string => {
    if (!selectedUniversity?.detailsLoaded) return "";
    lead = { ...lead };
    Object.entries(selectedUniversity.default_values || {}).forEach(([key, value]) => {
      if (key.toLowerCase() === "email") return;
      if (!lead[key]?.trim()) lead[key] = value;
    });

    const apiType = selectedUniversity.api_type || "nopaperforms";
    const columnMapping = selectedUniversity.column_mapping || {};
    const customColumns = selectedUniversity.customColumns || [];
    const payloadFields = getPayloadFieldDefinitions(columnMapping);

    const customColumnApiMapping: Record<string, string> = {};
    customColumns.forEach((col: any) => {
      if (col.columnKey && col.apiFieldName) {
        customColumnApiMapping[col.columnKey] = col.apiFieldName;
      }
    });
    addedApiFields.forEach((field) => { customColumnApiMapping[field] = field; });

    const entries = Object.entries(lead).filter(([, v]) => typeof v === "string" && v.trim()) as Array<
      [string, string]
    >;
    if (payloadFields.length > 0) {
      const payload: Record<string, string> = {};

      const payloadFieldKeys = new Set(
        payloadFields
          .flatMap((field) => [field.fieldName, field.sourceKey, field.displayName])
          .filter(Boolean)
          .map((field) => normalizeMappingToken(field as string)),
      );

      payloadFields.forEach((field) => {
        if (!field.fieldName) return;
        let value = "";
        if (field.sourceType === "lead_data") {
          const sourceKey = field.sourceKey?.trim() || field.fieldName;
          value = readPreviewLeadValue(lead, field.fieldName, sourceKey);
        } else if (field.sourceType === "static") {
          value = field.staticValue || "";
        } else if (field.sourceType === "dynamic") {
          switch (field.dynamicType) {
            case "source":
              value = lead.leadSource?.trim() || selectedUniversity.source || "";
              break;
            case "medium":
              value = lead.leadMedium?.trim() || selectedUniversity.medium || "";
              break;
            case "campaign":
              value = lead.leadCampaign?.trim() || selectedUniversity.campaign || "";
              break;
            case "college_id":
              value = selectedUniversity.college_id || "";
              break;
            case "secret_key":
              value = selectedUniversity.secret_key ? "[hidden]" : "";
              break;
          }
        }
        if (value || field.isRequired) payload[field.fieldName] = value;
      });

      entries.forEach(([key, value]) => {
        if (["leadSource", "leadMedium", "leadCampaign"].includes(key)) return;
        if (isMappedCanonicalDuplicate(key, value, payload, payloadFields)) return;
        // Preserve declared fields and explicit mappings, not unrelated CSV/default fields.
        const configured = payloadFields.find(field => normalizeMappingToken(field.fieldName) === normalizeMappingToken(key))?.fieldName;
        const target = customColumnApiMapping[key] || columnMapping[key] || configured || "";
        const mappedKey = payloadFields.find(field => normalizeMappingToken(field.fieldName) === normalizeMappingToken(target))?.fieldName || target;
        if (mappedKey && !payload[mappedKey]) payload[mappedKey] = value;
      });
      Object.entries(columnMapping).forEach(([key, value]) => {
        if (key.startsWith("__static_") && value && !payload[key.replace("__static_", "")]) {
          payload[key.replace("__static_", "")] = value;
        }
      });

      if (apiType === "meritto" || apiType === "nopaperforms") {
        if (selectedUniversity.college_id && !payload.college_id) {
          payload.college_id = selectedUniversity.college_id;
        }
        normalizeMerittoNoPaperFormsPayload(payload);
      }

      if (apiType === "leadsquared") {
        normalizeLeadSquaredTrackingFields(payload);
        ensureLeadSquaredTrackingFields(payload);
        return JSON.stringify(buildLeadSquaredAttributePayload(payload), null, 2);
      }

      const normalizedPayload = normalizeAmityExternalPartnerPayload(normalizeCustomUiPublisherPayload(payload), selectedUniversity.api_url);
      const finalPayload = selectedUniversity.payload_wrapper === "array" ? [normalizedPayload] : normalizedPayload;
      return JSON.stringify(finalPayload, null, 2);
    }

    if (apiType === "leadsquared") {
      const trackingPayload: Record<string, string> = {};
      entries.forEach(([key, value]) => {
        const mappedKey = customColumnApiMapping[key] || columnMapping[key] || key;
        trackingPayload[mappedKey] = value;
      });
      Object.entries(columnMapping).forEach(([key, value]) => {
        if (key.startsWith("__static_") && value) {
          trackingPayload[key.replace("__static_", "")] = value;
        }
      });
      normalizeLeadSquaredTrackingFields(trackingPayload);
      ensureLeadSquaredTrackingFields(trackingPayload);
      return JSON.stringify(buildLeadSquaredAttributePayload(trackingPayload), null, 2);
    }

    if (apiType === "upgrad") {
      const upgradMeta: Record<string, string> = {};
      Object.entries(columnMapping).forEach(([key, value]) => {
        if (key.startsWith("__upgrad_meta_") && value) upgradMeta[key.replace("__upgrad_meta_", "")] = value;
      });
      const get = (upgradField: string, fallbackField: string) => {
        const mappedKey = (columnMapping as any)[`__upgrad_src_${upgradField}`] || fallbackField;
        return (
          (lead as any)[mappedKey] ||
          (lead as any)[upgradField] ||
          (lead as any)[fallbackField] ||
          ""
        ).toString();
      };
      const fullName = (get("firstname", "name") || lead.name || "").trim();
      const parts = fullName.split(/\s+/).filter(Boolean);
      const firstname = (lead.firstname || parts.shift() || fullName || "Lead").trim();
      const lastname =
        lead.lastname ||
        ((columnMapping as any).__upgrad_src_lastname && (lead as any)[(columnMapping as any).__upgrad_src_lastname]) ||
        parts.join(" ") ||
        firstname;
      const phone = normalizeUpgradMobile(lead["phone.number"] || get("mobile", "mobile"));
      const course = (
        lead.course ||
        lead.programOfInterest ||
        get("course", "course") ||
        get("specialization", "specialization")
      )
        .toString()
        .trim();
      const upPayload: Record<string, unknown> = {
        firstname,
        lastname,
        email: get("email", "email"),
        phone: {
          number: phone.number,
          code: lead["phone.code"] || lead["phone.countryCode"] || phone.countryCode,
        },
        course,
        sendWelcomeMail: false,
        city: get("city", "city"),
        state: get("state", "state"),
        country: lead.country || upgradMeta.country || "India",
        isDetectLocation: false,
        affiliateSource: lead.affiliateSource || upgradMeta.affiliateSource || "aff_id=1&sub_aff_id=12",
        leadSource: {
          platform: lead["leadSource.platform"] || "",
          platformSection: lead["leadSource.platformSection"] || "",
        },
        extraFields: {
          chatLink: lead["extraFields.chatLink"] || upgradMeta.chatLink || "haptik.com/1234567",
        },
        emailTemplateSuffix: lead.emailTemplateSuffix || upgradMeta.emailTemplateSuffix || "in",
      };
      Object.entries(columnMapping).forEach(([k, v]) => {
        if (k.startsWith("__static_") && v) {
          const fullKey = k.replace("__static_", "");
          if (["extraFields.LSQID", "sendWelcomeMail", "isDetectLocation"].includes(fullKey)) return;
          if (fullKey.includes(".")) {
            const segs = fullKey.split(".");
            let cur: any = upPayload;
            for (let i = 0; i < segs.length - 1; i++) {
              if (typeof cur[segs[i]] !== "object" || cur[segs[i]] === null) cur[segs[i]] = {};
              cur = cur[segs[i]];
            }
            cur[segs[segs.length - 1]] = v;
          } else {
            (upPayload as any)[fullKey] = v;
          }
        }
      });
      return JSON.stringify(upPayload, null, 2);
    }

    if (apiType === "meritto" || apiType === "nopaperforms") {
      const payload: Record<string, string> = {
        source: lead.leadSource?.trim() || selectedUniversity.source,
        medium: lead.leadMedium?.trim() || selectedUniversity.medium,
        campaign: lead.leadCampaign?.trim() || selectedUniversity.campaign,
      };

      entries.forEach(([key, value]) => {
        const mappedKey = customColumnApiMapping[key] || columnMapping[key] || key;
        if (!["leadSource", "leadMedium", "leadCampaign"].includes(key)) {
          payload[mappedKey] = value;
        }
      });

      // Include static payload fields (e.g. access_key) and __static_* entries
      Object.entries(columnMapping).forEach(([key, value]) => {
        if (key.startsWith("__static_") && value) {
          payload[key.replace("__static_", "")] = value;
        } else if (key.startsWith("__field_") && value) {
          try {
            const f = JSON.parse(value);
            if (f && f.fieldName && f.sourceType === "static" && f.staticValue) {
              payload[f.fieldName] = f.staticValue;
            }
          } catch {
            /* skip */
          }
        }
      });

      if (selectedUniversity.college_id) payload.college_id = selectedUniversity.college_id;
      if (selectedUniversity.secret_key) payload.secret_key = "[hidden]";
      normalizeMerittoNoPaperFormsPayload(payload);

      return JSON.stringify(payload, null, 2);
    }

    const payload: Record<string, string> = {};

    const hasSourceMapping = Object.keys(columnMapping).some((k) => k === "leadSource" || k === "source");
    const hasMediumMapping = Object.keys(columnMapping).some((k) => k === "leadMedium" || k === "medium");
    const hasCampaignMapping = Object.keys(columnMapping).some((k) => k === "leadCampaign" || k === "campaign");

    if (hasSourceMapping) {
      const sourceVal = lead.leadSource?.trim() || selectedUniversity.source || "";
      if (sourceVal) payload[columnMapping["leadSource"] || columnMapping["source"] || "source"] = sourceVal;
    }
    if (hasMediumMapping) {
      const mediumVal = lead.leadMedium?.trim() || selectedUniversity.medium || "";
      if (mediumVal) payload[columnMapping["leadMedium"] || columnMapping["medium"] || "medium"] = mediumVal;
    }
    if (hasCampaignMapping) {
      const campaignVal = lead.leadCampaign?.trim() || selectedUniversity.campaign || "";
      if (campaignVal) payload[columnMapping["leadCampaign"] || columnMapping["campaign"] || "campaign"] = campaignVal;
    }

    entries.forEach(([key, value]) => {
      if (!["leadSource", "leadMedium", "leadCampaign"].includes(key)) {
        if (customColumnApiMapping[key]) {
          payload[customColumnApiMapping[key]] = value;
          return;
        }
        if (columnMapping[key]) {
          payload[columnMapping[key]] = value;
          return;
        }
        payload[key] = value;
      }
    });

    if (columnMapping) {
      Object.entries(columnMapping).forEach(([key, value]) => {
        if (key.startsWith("__static_")) {
          payload[key.replace("__static_", "")] = value;
        }
      });
    }

    const normalizedPayload = normalizeAmityExternalPartnerPayload(normalizeCustomUiPublisherPayload(payload), selectedUniversity.api_url);
    const finalPayload = selectedUniversity.payload_wrapper === "array" ? [normalizedPayload] : normalizedPayload;
    return JSON.stringify(finalPayload, null, 2);
  };

  const handleUniversityChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const uni = safeUniversities.find((u) => u.id === e.target.value);
    clearAll();
    setSelectedUniversityState(uni || null);
    setBatchRate(clampUniversityNumber(uni?.leads_per_minute, 60, 1, 100));
    setBatchConcurrency(clampUniversityNumber(uni?.default_push_concurrency, 2, 1, 5));
    persistence.setState({ selectedUniversityId: uni?.id || null });
    setUniversityLoadError(false);
    if (uni) loadUniversityDetails(uni);
  };

  const handleRateLimitUpdate = (newRate: number) => {
    if (selectedUniversity) {
      setSelectedUniversityState({ ...selectedUniversity, leads_per_minute: newRate });
      setBatchRate(clampUniversityNumber(newRate, 60, 1, 100));
    }
  };

  const handleFileUploadEvent = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedUniversity?.detailsLoaded) return;
    if (file.size > 20 * 1024 * 1024) {
      setAlert({ type: 'error', message: 'CSV files over 20 MB must be split into smaller batches before uploading.' });
      return;
    }

    setFileName(file.name);
    setStartLeadNumber('1');
    setStartRowError('');
    setBatchFieldValues({});

    if (onFileUpload) {
      onFileUpload(file.name);
    }

    const reader = new FileReader();

    reader.onload = (event) => {
      // FileReader callbacks run outside React's event boundary. A malformed
      // CSV or a bad saved mapping must therefore be handled here explicitly;
      // otherwise the modal backdrop can remain mounted and look like a
      // white/black screen with no useful error.
      try {
        const text = typeof event.target?.result === "string" ? event.target.result : "";
        if (!text.trim()) throw new Error("The selected file is empty.");
        setCsvData(text);

        const isUpgradCsv = (selectedUniversity.api_type || "") === "upgrad";
        const { data, headers } = parseCSV(text, { preserveHeaders: true });
      setCsvHeaders(headers);

      if (headers.length === 0 || data.length === 0) {
        setShowColumnMapping(false);
        delete (window as any).__pendingCsvData;
        setAlert({
          type: "error",
          message: "This CSV has no usable header or lead rows. Please use the university sample and try again.",
        });
        return;
      }

      // upGrad-specific pre-flight CSV validation (non-blocking warnings)
      if (isUpgradCsv) {
        const lowerHeaders = headers.map((h) => h.toLowerCase().trim());
        const required = ["firstname", "email", "phone.number", "phone.code", "course"];
        const missing = required.filter((r) => !lowerHeaders.includes(r));
        const issues: string[] = [];
        if (missing.length) {
          issues.push(
            `Missing exact upGrad column(s): ${missing.join(", ")}. Download the upGrad sample and keep these JSON-style headers unchanged.`,
          );
        }
        const mobileKey = headers.find((h) => h.toLowerCase().trim() === "phone.number");
        const courseKey = headers.find((h) => h.toLowerCase().trim() === "course");
        let badMobiles = 0;
        let badCourses = 0;
        let emptyRows = 0;
        data.forEach((row) => {
          const allEmpty = Object.values(row).every((v) => !v || !String(v).trim());
          if (allEmpty) {
            emptyRows++;
            return;
          }
          if (mobileKey) {
            const digits = String(row[mobileKey] || "").replace(/\D/g, "");
            const normalized =
              digits.length === 12 && digits.startsWith("91")
                ? digits.slice(2)
                : digits.length === 11 && digits.startsWith("0")
                  ? digits.slice(1)
                  : digits;
            if (normalized.length !== 10) badMobiles++;
          }
          if (courseKey) {
            const v = String(row[courseKey] || "").trim();
            if (v && !/^[a-z0-9-]+$/.test(v)) badCourses++;
          }
        });
        if (badMobiles)
          issues.push(
            `${badMobiles} row(s) have mobile numbers that aren't 10-digit Indian format (will be auto-normalized; +91/0 prefixes stripped).`,
          );
        if (badCourses)
          issues.push(
            `${badCourses} row(s) use course values with spaces/special characters. Keep course exactly as upGrad JSON expects, e.g. entrepreneurship.`,
          );
        if (emptyRows) issues.push(`${emptyRows} empty row(s) detected - they will be skipped.`);
        if (issues.length) {
          setAlert({
            type: missing.length ? "error" : "warning",
            message: `upGrad CSV check: ${issues.join(" ")}`,
          });
          if (missing.length) return;
        }
      }

      const customColumnKeys = (selectedUniversity.customColumns || []).map((col) => ({
        key: col.columnKey?.toLowerCase(),
        name: col.columnName?.toLowerCase(),
        originalKey: col.columnKey,
      }));

      // Check for saved mapping for this university
      const savedMappingKey = `csv_mapping_${selectedUniversity.id}`;
      const savedMappingRaw = localStorage.getItem(savedMappingKey);
      let savedMapping: Record<string, string> | null = null;
      try {
        if (savedMappingRaw) {
          savedMapping = normalizeCsvMapping(JSON.parse(savedMappingRaw));
          // Replace old/bad cache immediately, so the same broken mapping
          // cannot crash the modal again on the next upload.
          localStorage.setItem(savedMappingKey, JSON.stringify(savedMapping));
        }
      } catch {
        /* ignore */
      }

      // ✅ FIX 2: Always show mapping dialog - pre-fill with saved mapping if available
      if (savedMapping && headers.every((h) => h in savedMapping)) {
        const knownTargets = new Set([
          'name', 'email', 'mobile', 'state', 'city', 'address', 'course', 'specialization',
          'leadSource', 'leadMedium', 'leadCampaign', 'program', 'campus', 'district',
          ...UPGRAD_EXACT_FIELDS,
          ...getPayloadFieldDefinitions(selectedUniversity.column_mapping || {}).flatMap((field) =>
            [field.fieldName, field.sourceKey, field.displayName].filter((value): value is string => Boolean(value))),
          ...(selectedUniversity.customColumns || []).flatMap((column) => [column.columnKey, column.apiFieldName || '']),
        ].map((value) => value.toLowerCase()));
        const inferredFields = Object.entries(savedMapping).filter(([header, target]) =>
          header.toLowerCase() !== target.toLowerCase() && !knownTargets.has(target.toLowerCase()) &&
          /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(target) &&
          !/secret|token|password|authorization|api.?key|access.?key/i.test(target)).map(([, target]) => target);
        try {
          const savedFields = JSON.parse(localStorage.getItem(`csv_added_fields_${selectedUniversity.id}`) || '[]');
          const tracked = Array.isArray(savedFields) ? savedFields.filter((field): field is string =>
            typeof field === 'string' && Object.values(savedMapping).includes(field)) : [];
          setAddedApiFields([...new Set([...tracked, ...inferredFields])]);
        } catch { setAddedApiFields(inferredFields); }
        setLocalColumnMapping(savedMapping);
        setTempColumnMapping(savedMapping);
        (window as any).__pendingCsvData = data;
        setShowColumnMapping(true);
        return;
      }

      const initialMapping: Record<string, string> = {};
      setAddedApiFields([]);
      const usedFields = new Set<string>();
      headers.forEach((header) => {
        const normalizedHeader = header.toLowerCase().trim();

        // University payload fields take priority over generic aliases. This is
        // essential when a partner needs both `program` and `course`: the old
        // generic mapper collapsed `program` into `course` and silently skipped
        // the real course column.
        const payloadTarget = getPayloadTargetForHeader(header, selectedUniversity.column_mapping || {});
        if (payloadTarget && !usedFields.has(payloadTarget)) {
          initialMapping[header] = payloadTarget;
          usedFields.add(payloadTarget);
          return;
        }

        if ((selectedUniversity.api_type || "") === "upgrad" && UPGRAD_EXACT_FIELDS.includes(header)) {
          initialMapping[header] = header;
          usedFields.add(header);
          return;
        }

        const matchedCustomCol = customColumnKeys.find(
          (col) => col.key === normalizedHeader || col.name === normalizedHeader,
        );
        if (matchedCustomCol && !usedFields.has(matchedCustomCol.originalKey)) {
          initialMapping[header] = matchedCustomCol.originalKey;
          usedFields.add(matchedCustomCol.originalKey);
          return;
        }

        const existingMappedKey = Object.entries(selectedUniversity.column_mapping || {}).find(([key, value]) => {
          const cleanKey = key.startsWith("__") ? "" : key.toLowerCase();
          const cleanValue = typeof value === "string" ? value.toLowerCase() : "";
          return cleanKey === normalizedHeader || cleanValue === normalizedHeader;
        });
        if (existingMappedKey && !existingMappedKey[0].startsWith("__") && !usedFields.has(existingMappedKey[0])) {
          initialMapping[header] = existingMappedKey[0];
          usedFields.add(existingMappedKey[0]);
        } else {
          let autoField = "";
          if (["name", "full_name", "fullname", "student_name", "student name"].includes(normalizedHeader)) {
            autoField = "name";
          } else if (
            ["email", "email_id", "emailaddress", "email_address", "email address"].includes(normalizedHeader)
          ) {
            autoField = "email";
          } else if (
            ["mobile", "phone", "mobile_number", "phone_number", "contact", "phone number", "mobile number"].includes(
              normalizedHeader,
            )
          ) {
            autoField = "mobile";
          } else if (["state", "state_name", "state name"].includes(normalizedHeader)) {
            autoField = "state";
          } else if (["city", "city_name", "city name"].includes(normalizedHeader)) {
            autoField = "city";
          } else if (["course", "program", "course_name", "course name", "programme"].includes(normalizedHeader)) {
            autoField = "course";
          } else if (["specialization", "specialisation", "branch", "stream", "spec"].includes(normalizedHeader)) {
            autoField = "specialization";
          } else if (["source", "lead_source", "utm_source", "lead source"].includes(normalizedHeader)) {
            autoField = "leadSource";
          } else if (["medium", "lead_medium", "utm_medium", "lead medium"].includes(normalizedHeader)) {
            autoField = "leadMedium";
          } else if (
            ["campaign", "campaign_name", "campaign_nanme", "campaign_namne", "lead_campaign", "utm_campaign", "lead campaign"].includes(
              normalizedHeader,
            )
          ) {
            autoField = "leadCampaign";
          } else if (["address", "full_address", "street_address", "full address"].includes(normalizedHeader)) {
            autoField = "address";
          }

          if (autoField && !usedFields.has(autoField)) {
            initialMapping[header] = autoField;
            usedFields.add(autoField);
          } else {
            initialMapping[header] = usedFields.has(header) ? "" : header;
            if (initialMapping[header]) usedFields.add(header);
          }
        }
      });

      // ✅ FIX 3: Set localColumnMapping (not persistence) so dialog edits work instantly
        setLocalColumnMapping(initialMapping);
        setShowColumnMapping(true);
        (window as any).__pendingCsvData = data;
      } catch (error) {
        console.error("[Lead Push] CSV parsing failed:", error);
        setShowColumnMapping(false);
        setShowSourceEntry(false);
        setPendingMapping(null);
        setLocalColumnMapping({});
        delete (window as any).__pendingCsvData;
        setAlert({
          type: "error",
          message: error instanceof Error ? error.message : "The CSV could not be parsed. Please re-save it as UTF-8 CSV and try again.",
        });
      }
    };

    reader.readAsText(file);
    reader.onerror = () => {
      setShowColumnMapping(false);
      delete (window as any).__pendingCsvData;
      setAlert({ type: "error", message: "The CSV could not be read. Please re-save it as UTF-8 CSV and try again." });
    };
  };

  const openCsvPicker = () => {
    if (!selectedUniversity?.detailsLoaded || (isProcessing && !isPaused)) return;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  // ✅ FIX 4: Accept mappingOverride so the "Apply" button passes localColumnMapping directly
  const applyColumnMappingAndProcess = useCallback(
    (mappingOverride?: Record<string, string>) => {
      const rawData = (window as any).__pendingCsvData;
      if (!rawData || !selectedUniversity?.detailsLoaded) {
        setShowColumnMapping(false);
        setAlert({ type: "error", message: "The CSV preview expired. Please upload the file again." });
        return;
      }

      try {

      const activeMapping = normalizeCsvMapping(mappingOverride ?? tempColumnMapping);
      if (!Array.isArray(rawData) || rawData.length === 0) {
        setAlert({
          type: "error",
          message:
            "No lead rows found in this file. Please upload a CSV or tab-separated file with at least one data row.",
        });
        return;
      }
      const firstLead = Number(startLeadNumber);
      if (!Number.isInteger(firstLead) || firstLead < 1 || firstLead > rawData.length) {
        setStartRowError(`Choose a lead number from 1 to ${rawData.length}.`);
        setShowSourceEntry(false);
        setShowColumnMapping(true);
        return;
      }
      const selectedRows = rawData.slice(firstLead - 1);

      const fixedDefaults: Record<string, string> = Object.fromEntries(
        Object.entries(selectedUniversity.default_values || {}).filter(([key]) => key.toLowerCase() !== "email"),
      );
      Object.entries(selectedUniversity.column_mapping || {}).forEach(([key, value]) => {
        if (key.startsWith("__fixed_") && key.slice(8).toLowerCase() !== "email" && value) {
          fixedDefaults[key.replace("__fixed_", "")] = value;
        }
      });
      Object.assign(fixedDefaults, batchFieldValues);
      delete fixedDefaults.email;

      // Persist the mapping to localStorage for next upload
      const savedMappingKey = `csv_mapping_${selectedUniversity.id}`;
      localStorage.setItem(savedMappingKey, JSON.stringify(activeMapping));
      localStorage.setItem(`csv_added_fields_${selectedUniversity.id}`, JSON.stringify(
        addedApiFields.filter((field) => Object.values(activeMapping).includes(field)),
      ));
      // Also sync to persistence state
      setTempColumnMapping(activeMapping);

      const mappedLeads: Lead[] = selectedRows.map((row: Record<string, string>) => {
        const lead: Partial<Lead> = { ...fixedDefaults };

        Object.entries(activeMapping).forEach(([csvHeader, targetField]) => {
          const value = row[csvHeader];
          if (value && targetField && targetField.trim() !== "") {
            (lead as any)[targetField] = value;

            // Mirror payload-field aliases back to canonical lead fields so
            // validation (which reads lead.email/mobile/name) doesn't flag them as Missing.
            const tf = targetField.toLowerCase();
            if (!lead.email && ["candidateemail", "candidateemailid", "emailid", "email_id", "emailaddress", "email_address", "email", "emailaddress1"].includes(tf)) {
              lead.email = value;
            }
            if (!lead.mobile && ["candidatemobile", "candidatephone", "phone", "phonenumber", "phone_number", "mobilenumber", "mobile_number", "contact", "contactnumber", "mobile", "mobile_no"].includes(tf)) {
              lead.mobile = value;
            }
            if (!lead.name && ["candidatename", "fullname", "full_name", "studentname", "student_name", "firstname", "name", "studentname1"].includes(tf)) {
              lead.name = value;
            }
            if (!lead.course && ["coursecode", "course_code"].includes(tf)) lead.course = value;
          }
        });

        const locationValue = row.location || row.Location || row.LOCATION || "";
        if (locationValue && (!lead.city?.trim() || !lead.state?.trim())) {
          const [cityPart, ...stateParts] = locationValue
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean);
          if (!lead.city?.trim() && cityPart) lead.city = cityPart;
          if (!lead.state?.trim() && stateParts.length > 0) lead.state = stateParts.join(", ");
        }

        if ((selectedUniversity.api_type || "") === "upgrad") {
          if (!lead.firstname?.trim() && lead.name?.trim()) {
            const [first, ...rest] = lead.name.trim().split(/\s+/);
            lead.firstname = first || "";
            lead.lastname = lead.lastname || rest.join(" ") || first || "";
          }
          if (!lead.name?.trim()) lead.name = [lead.firstname, lead.lastname].filter(Boolean).join(" ").trim();
        }

        if (!lead.leadSource?.trim() && selectedUniversity.source?.trim()) lead.leadSource = selectedUniversity.source;
        if (!lead.leadMedium?.trim() && selectedUniversity.medium?.trim()) lead.leadMedium = selectedUniversity.medium;
        if (!lead.leadCampaign?.trim() && selectedUniversity.campaign?.trim())
          lead.leadCampaign = selectedUniversity.campaign;

        return normalizeLeadRow(normalizeUpgradLead(lead as Lead));
      });

      const payloadMap = new Map<number, string>();
      mappedLeads.forEach((lead, idx) => {
        payloadMap.set(idx, buildMappedPayloadPreview(lead));
      });
      setLeadPayloads(payloadMap);

      const validationConfig = buildValidationConfigFromUniversity({
        customColumns: selectedUniversity.customColumns,
      });

      const { invalidLeads, hasDuplicates } = validateLeads(mappedLeads, validationConfig);

      const errorMap = new Map<number, string[]>();
      invalidLeads.forEach(({ index, errors }) => {
        errorMap.set(index, errors);
      });

      setValidationErrors(errorMap);
      setShowOnlyInvalid(false);
      setShowLeadPreview(true);

      if (invalidLeads.length > 0) {
        setAlert({
          type: "warning",
          message: `${invalidLeads.length} lead(s) have validation errors. ${hasDuplicates ? "Duplicates detected!" : ""} Review and fix before processing.`,
        });
      } else if (hasDuplicates) {
        setAlert({
          type: "warning",
          message: "Duplicate emails or mobile numbers detected in CSV. These may be rejected by the API.",
        });
      }

      setLeads(mappedLeads);
      persistence.setState({ sourceRowStart: firstLead });
      setBatchId(null);
      setIsProcessing(false);
      setIsPaused(false);
      setIsBackgroundPolling(false);
      setBatchStatus('');
      setBatchScheduledAt(null);
      setBatchCounts({ success: 0, failed: 0, duplicates: 0, processed: 0, total: 0 });
      setHasBatchSnapshot(false);
      setPartnerMessage('');
      setLeadStatuses(new Map());
      setLeadResponses(new Map());
      setDbDuplicates(new Set());
      setProcessedCount(0);
      currentIndexRef.current = 0;
      setShowColumnMapping(false);
      setLocalColumnMapping({});
        delete (window as any).__pendingCsvData;
      } catch (error) {
        console.error("[Lead Push] Mapping failed:", error);
        setShowColumnMapping(false);
        setShowSourceEntry(false);
        setPendingMapping(null);
        delete (window as any).__pendingCsvData;
        setAlert({
          type: "error",
          message: error instanceof Error ? error.message : "The column mapping could not be applied. Please upload the CSV again.",
        });
      }
    },
    [
      selectedUniversity,
      startLeadNumber,
      batchFieldValues,
      tempColumnMapping,
      buildMappedPayloadPreview,
      setLeadPayloads,
      setValidationErrors,
      setLeads,
      setLeadStatuses,
      setLeadResponses,
      setDbDuplicates,
      setProcessedCount,
      setTempColumnMapping,
      normalizeUpgradLead,
    ],
  );

  useEffect(() => {
    applyColumnMappingAndProcessRef.current = applyColumnMappingAndProcess;
  }, [applyColumnMappingAndProcess]);

  const checkDbDuplicates = async () => {
    if (!selectedUniversity || leads.length === 0) return;

    setIsCheckingDuplicates(true);
    try {
      const { emails, mobiles } = await checkDatabaseDuplicates(leads, selectedUniversity.id, api);

      const duplicateIndices = new Set<number>();
      leads.forEach((lead, index) => {
        const normalizedEmail = lead.email?.trim().toLowerCase();
        const normalizedMobile = lead.mobile?.replace(/[\s\-().+]/g, "");

        if ((normalizedEmail && emails.has(normalizedEmail)) || (normalizedMobile && mobiles.has(normalizedMobile))) {
          duplicateIndices.add(index);
        }
      });

      setDbDuplicates(duplicateIndices);

      if (duplicateIndices.size > 0) {
        setAlert({
          type: "warning",
          message: `Found ${duplicateIndices.size} lead(s) that already exist in database. You can skip or process them.`,
        });
      } else {
        setAlert({
          type: "success",
          message: "No duplicates found in database. Ready to process!",
        });
      }
    } catch (error) {
      console.error("Error checking duplicates:", error);
      setAlert({ type: "error", message: "Failed to check for duplicates" });
    } finally {
      setIsCheckingDuplicates(false);
    }
  };

  const handleUpdateLead = (index: number, updatedLead: Lead) => {
    const newLeads = [...leads];
    newLeads[index] = updatedLead;
    setLeads(newLeads);
    setDbDuplicates(new Set());

    const newPayloads = new Map(leadPayloads);
    newPayloads.set(index, buildMappedPayloadPreview(updatedLead));
    setLeadPayloads(newPayloads);

    const validationConfig = selectedUniversity
      ? buildValidationConfigFromUniversity({
          customColumns: selectedUniversity.customColumns,
        })
      : undefined;
    const { invalidLeads } = validateLeads(newLeads, validationConfig);
    const newErrors = new Map(invalidLeads.map(({ index: row, errors }) => [row, errors]));
    setValidationErrors(newErrors);
    if (newErrors.size === 0) setShowOnlyInvalid(false);
  };

  const exportFailedLeads = () => {
    if (!isAdmin) return;
    const failedLeads = leads.filter((_, index) => leadStatuses.get(index) === "failed");
    if (failedLeads.length === 0) return;

    const rawCsv = generateLeadsCSV(failedLeads);
    const csvContent = isAdmin ? rawCsv : maskContactText(rawCsv);
    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `failed_leads_${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadRemainingLeads = () => {
    if (!isAdmin) return;
    const remaining = leads.slice(limitHitIndex ?? currentIndexRef.current);
    if (!remaining.length) return;
    const csvContent = isAdmin ? generateLeadsCSV(remaining) : maskContactText(generateLeadsCSV(remaining));
    const url = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `remaining-leads-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const downloadSampleCSV = () => {
    const isUpgrad = (selectedUniversity?.api_type || "") === "upgrad";
    const content = isUpgrad ? UPGRAD_EXACT_SAMPLE_CSV : generateSampleCSV();
    downloadCsv(content, isUpgrad ? "upgrad_sample_leads.csv" : "sample_leads.csv");
  };

  const createBatch = async (status: string = "uploading", scheduledAt?: Date,
    runSourceLabel = sourceLabel.trim() || fileName || 'CSV upload') => {
    if (!selectedUniversity?.detailsLoaded) return null;

    // Don't save CSV data to reduce storage usage
    const { data, error } = await api
      .from("upload_batches")
      .insert({
        university_id: selectedUniversity.id,
        file_name: fileName,
        total_leads: leads.length,
        csv_data: null, // No longer saving CSV to reduce cloud storage
        status,
        is_paused: false,
        is_cancelled: false,
        processed_count: 0,
        current_lead_index: 0,
        source_label: runSourceLabel.trim() || null,
        scheduled_at: scheduledAt?.toISOString() || null,
        leads_per_minute: batchRate,
        push_concurrency: batchConcurrency,
        execution_mode: status === 'uploading' ? 'server' : 'browser',
      })
      .select()
      .single();

    if (error) throw new Error(`Failed to create batch: ${error.message}`);
    return data.id;
  };

  const archiveUploadFiles = async (newBatchId: string) => {
    if (csvData) {
      const originalResponse = await postQueuedUpload(`/api/batches/${newBatchId}/source`, {
        method: 'POST', headers: { 'Content-Type': 'text/csv',
          'X-Filename': `original-${fileName || 'upload.csv'}`.replace(/[^\x20-\x7e]/g, '_') }, body: csvData,
      });
      if (!originalResponse.ok) throw new Error('Could not archive the original file. No leads were sent.');
    }
    const mappedCsv = generateLeadsCSV(leads);
    if (new Blob([mappedCsv]).size > 20 * 1024 * 1024) throw new Error('Mapped CSV exceeds 20 MB. Split this upload into smaller batches.');
    const mappedResponse = await postQueuedUpload(`/api/batches/${newBatchId}/source`, {
      method: 'POST', headers: { 'Content-Type': 'text/csv', 'X-Filename': 'processed-leads.csv' }, body: mappedCsv,
    });
    if (!mappedResponse.ok) throw new Error('Could not archive the mapped file. No leads were sent.');
  };

  // Save the source and queue first; the server continues delivery if this tab closes.
  const startBackgroundProcessing = async (scheduledAt?: Date,
    runSourceLabel = sourceLabel.trim() || fileName || 'CSV upload') => {
    if (!selectedUniversity?.detailsLoaded || leads.length === 0) return;
    if (processingRef.current) return;
    if (batchId) {
      setAlert({ type: 'warning', message: 'This file already has a server batch. Check Upload History and its response CSV before starting a new upload.' });
      return;
    }

    processingRef.current = true;
    browserBatchRef.current = false;
    const runId = ++activeRunIdRef.current;
    setIsProcessing(true);
    setHasBatchSnapshot(false);
    setStartTime(Date.now());
    setAlert({
      type: "info",
      message: `Saving ${leads.length} leads to the server in groups of 100. Keep this page open until queued.${validationErrors.size ? ` ${validationErrors.size} rows have validation warnings and may be rejected by the university.` : ''}`,
    });

    let newBatchId: string | null = null;
    try {
      newBatchId = await createBatch("uploading", scheduledAt, runSourceLabel);
      if (!newBatchId) {
        setAlert({ type: "error", message: "Failed to create batch" });
        setIsProcessing(false);
        processingRef.current = false;
        return;
      }
      setBatchId(newBatchId);

      await archiveUploadFiles(newBatchId);

      const mapping = getApiConfig();
      if (!mapping) throw new Error('University configuration is unavailable');
      const apiConfig = { columnMapping: mapping.columnMapping,
        customColumnMapping: mapping.customColumnMapping, apiTimeoutSeconds: mapping.apiTimeoutSeconds };
      for (let start = 0; start < leads.length; start += 100) {
        const tasks = leads.slice(start, start + 100).map((lead, offset) => ({
          index: start + offset,
          apiConfig,
          leadData: {
            ...lead,
            leadSource: lead.leadSource || selectedUniversity.source,
            leadMedium: lead.leadMedium || selectedUniversity.medium,
            leadCampaign: lead.leadCampaign || selectedUniversity.campaign,
          },
        }));
        const queued = await postQueuedUpload(`/api/batches/${newBatchId}/queue`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tasks }),
        });
        if (!queued.ok) throw new Error('Could not save all leads to the server queue. No leads were sent.');
      }
      const final = await fetch(`/api/batches/${newBatchId}/queue`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ finalize: true }),
      });
      if (!final.ok) throw new Error('Could not confirm the server queue. Check Upload History before retrying.');
      const sealed = await final.json();
      setBatchStatus(sealed.status);
      setIsBackgroundPolling(true);
      setAlert({ type: 'info', message: sealed.status === 'scheduled'
        ? `Queued ${leads.length} leads for ${scheduledAt?.toLocaleString()}. The server will start automatically at ${batchRate} leads/minute.`
        : `Queued ${leads.length} leads.` });
    } catch (error) {
      console.error("Processing error:", error);
      if (newBatchId) {
        await api.from('upload_batches').update({ status: 'failed', error_message: String(error) })
          .eq('id', newBatchId).eq('status', 'uploading');
      }
      setAlert({
        type: "error",
        message: `${error instanceof Error ? error.message : String(error)} Check Upload History before trying again.`,
      });
      processingRef.current = false;
      setIsProcessing(false);
    }
  };

  const scheduleProcessing = async (scheduledAt: Date) => {
    if (!selectedUniversity?.detailsLoaded || leads.length === 0) {
      if (selectedUniversity && !selectedUniversity.detailsLoaded) {
        setAlert({ type: "error", message: "University settings are still loading. Please try again." });
      }
      return;
    }

    setIsScheduling(true);
    try {
      await startBackgroundProcessing(scheduledAt, sourceLabel.trim() || fileName || 'CSV upload');
    } catch (error) {
      console.error("Schedule error:", error);
      setAlert({ type: "error", message: "Failed to schedule: " + String(error) });
    } finally {
      setIsScheduling(false);
      setShowScheduleModal(false);
    }
  };

  // Pre-compute apiConfig once per university to avoid redundant work per lead
  const getApiConfig = useCallback(() => {
    if (!selectedUniversity) return null;
    const customColumnApiMapping: Record<string, string> = {};
    (selectedUniversity.customColumns || []).forEach((col: any) => {
      if (col.columnKey && col.apiFieldName) {
        customColumnApiMapping[col.columnKey] = col.apiFieldName;
      }
    });
    const selectedTargets = new Set(Object.values(tempColumnMapping).map(normalizeMappingToken).filter(Boolean));
    addedApiFields.forEach((field) => {
      if (selectedTargets.has(normalizeMappingToken(field))) customColumnApiMapping[field] = field;
    });
    const columnMapping = Object.fromEntries(
      Object.entries(selectedUniversity.column_mapping || {}).map(([key, value]) => {
        if (!key.startsWith("__field_") || !value) return [key, value];
        try {
          const field = JSON.parse(value) as PayloadFieldDefinition;
          if (field.sourceType === "lead_data" && selectedTargets.has(normalizeMappingToken(field.fieldName))) {
            return [key, JSON.stringify({ ...field, sourceKey: field.fieldName })];
          }
        } catch {
          // Keep malformed legacy configuration unchanged; the Edge Function handles its fallback.
        }
        return [key, value];
      }),
    );

    return {
      apiUrl: selectedUniversity.api_url,
      secretKey: selectedUniversity.secret_key,
      collegeId: selectedUniversity.college_id,
      source: selectedUniversity.source,
      medium: selectedUniversity.medium,
      campaign: selectedUniversity.campaign,
      apiType: selectedUniversity.api_type || "nopaperforms",
      columnMapping,
      customColumnMapping: customColumnApiMapping,
      payloadWrapper: selectedUniversity.payload_wrapper || "object",
      authType: selectedUniversity.auth_type || "secret_key",
      authHeaderKey: selectedUniversity.auth_header_key || "",
      authHeaderValue: selectedUniversity.auth_header_value || "",
      customHeaders: selectedUniversity.custom_headers || {},
      apiTimeoutSeconds:
        clampUniversityNumber(selectedUniversity.api_timeout_seconds, 30, 5, 300),
      universityDefaults: selectedUniversity.default_values || {},
    };
  }, [selectedUniversity, tempColumnMapping, addedApiFields]);

  const runBrowserBatch = async (runBatchId: string, runSourceLabel: string, startIndex: number) => {
    const runId = ++activeRunIdRef.current;
    browserRunLiveRef.current = true;
    processingRef.current = true;
    browserBatchRef.current = true;
    setIsProcessing(true);
    setIsPaused(false);
    setBatchStatus('processing');
    const mapping = getApiConfig();
    if (!mapping || !selectedUniversity) throw new Error('University configuration is unavailable');
    const apiConfig = { columnMapping: mapping.columnMapping,
      customColumnMapping: mapping.customColumnMapping, apiTimeoutSeconds: mapping.apiTimeoutSeconds };
    const interval = 60_000 / Math.max(1, batchRate);
    for (let index = startIndex; index < leads.length; index++) {
      if (!processingRef.current || runId !== activeRunIdRef.current) break;
      const started = Date.now();
      const lead = leads[index];
      const response = await fetch('/api/functions/process-lead', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId: runBatchId, universityId: selectedUniversity.id, sourceLabel: runSourceLabel,
          leadIndex: index, leadData: { ...lead,
            leadSource: lead.leadSource || selectedUniversity.source,
            leadMedium: lead.leadMedium || selectedUniversity.medium,
            leadCampaign: lead.leadCampaign || selectedUniversity.campaign }, apiConfig }) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(`Lead ${index + 1} needs review: ${body.error || response.statusText}. Check Upload History before restarting.`);
      }
      const result = await response.json();
      if (result.status === 'Cancelled') break;
      if (result.status === 'Rate_Limited') {
        const retryAfterMs = Math.min(300_000, Math.max(1_000, Number(result.retryAfterMs) || 10_000));
        setAlert({ type: 'warning', message: `University rate limit reached. Retrying this lead in ${Math.ceil(retryAfterMs / 1000)} seconds.` });
        const retryAt = Date.now() + retryAfterMs;
        while (processingRef.current && runId === activeRunIdRef.current && Date.now() < retryAt) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(250, retryAt - Date.now())));
        }
        index--;
        continue;
      }
      currentIndexRef.current = index + 1;
      await pollBatchProgress(runBatchId);
      if (runId !== activeRunIdRef.current) break;
      if (result.safetyPaused) {
        processingRef.current = false;
        pausedRef.current = true;
        setIsPaused(true);
        setSafetyPauseReason(result.pauseReason || 'Processing paused for review.');
        setLimitHitIndex(Number.isInteger(result.limitHitIndex) ? result.limitHitIndex : null);
        setAlert({ type: 'warning', message: result.pauseReason || 'Processing paused for review.' });
        break;
      }
      if (index < leads.length - 1) {
        const nextAt = started + interval;
        while (processingRef.current && runId === activeRunIdRef.current && Date.now() < nextAt) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(250, nextAt - Date.now())));
        }
      }
    }
    browserRunLiveRef.current = false;
    if (runId === activeRunIdRef.current) {
      await pollBatchProgress(runBatchId);
      if (currentIndexRef.current >= leads.length) {
        processingRef.current = false;
        setIsProcessing(false);
        setAlert({ type: 'success', message: 'Processing complete. Review the response CSV for university results.' });
      }
    }
  };

  const processLeads = async () => {
    if (processingRef.current) return;
    if (batchId) {
      setAlert({ type: 'warning', message: 'This file already has a batch. Check Upload History and its response CSV before starting another run.' });
      return;
    }
    if (!selectedUniversity?.detailsLoaded || leads.length === 0) {
      if (selectedUniversity && !selectedUniversity.detailsLoaded) {
        setAlert({ type: "error", message: "University settings are still loading. Please try again." });
      }
      return;
    }

    const runSourceLabel = sourceLabel.trim() || fileName || 'CSV upload';
    try {
      localStorage.setItem("upload:lastSourceLabel", runSourceLabel);
    } catch {
      /* ignore */
    }

    processingRef.current = true;
    browserBatchRef.current = true;
    browserRunLiveRef.current = true;
    const preparationRunId = ++activeRunIdRef.current;
    currentIndexRef.current = 0;
    setIsProcessing(true);
    setStartTime(Date.now());
    setAlert({ type: 'info', message: 'Processing leads from this browser. Keep this tab open until complete.' });
    let newBatchId: string | null = null;
    try {
      newBatchId = await createBatch('processing', undefined, runSourceLabel);
      if (!newBatchId) throw new Error('Could not create the browser batch');
      setBatchId(newBatchId);
      await archiveUploadFiles(newBatchId);
      if (preparationRunId === activeRunIdRef.current && !pausedRef.current && processingRef.current) {
        const run = runBrowserBatch(newBatchId, runSourceLabel, 0);
        browserRunPromiseRef.current = run;
        await run;
      }
    } catch (error) {
      browserRunLiveRef.current = false;
      if (newBatchId) await api.from('upload_batches').update({ status: 'failed', error_message: String(error) }).eq('id', newBatchId);
      setAlert({ type: 'error', message: `${error instanceof Error ? error.message : String(error)} Review Upload History before retrying.` });
    } finally {
      browserRunPromiseRef.current = null;
      if (!pausedRef.current && currentIndexRef.current < leads.length) { processingRef.current = false; setIsProcessing(false); }
    }
  };

  const controlBatch = async (action: 'pause' | 'stop' | 'continue', continuePastLimit = false) => {
    if (!batchId) return false;
    const cancellation = action === 'stop' ? confirmBatchCancellation() : {};
    if (!cancellation) return false;
    const response = await fetch(`/api/batches/${batchId}/control`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, discussionWith, continuePastLimit, ...cancellation }) });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Could not ${action} this batch`);
    }
  };

  const pauseProcessing = async () => {
    if (batchStatus === 'scheduled') { setAlert({ type: 'info', message: 'This batch has not started yet. Use Stop to cancel it.' }); return; }
    if (!isBackgroundPolling && !browserBatchRef.current) { setAlert({ type: 'warning', message: 'Please wait until all leads are saved to the server queue before pausing.' }); return; }
    try { await controlBatch('pause'); }
    catch (error) { setAlert({ type: "error", message: String(error) }); return; }
    pausedRef.current = true;
    if (browserBatchRef.current) { processingRef.current = false; activeRunIdRef.current++; }
    setIsPaused(true);
    setAlert({ type: "info", message: "Processing paused. Click resume to continue." });
  };

  const resumeProcessing = async (continuePastLimit = false) => {
    try {
      if (browserRunPromiseRef.current) await browserRunPromiseRef.current.catch(() => {});
      if (!browserBatchRef.current || batchStatus === 'paused') await controlBatch('continue', continuePastLimit);
    }
    catch (error) { setAlert({ type: "error", message: String(error) }); return; }
    pausedRef.current = false;
    setIsPaused(false);
    setBatchStatus('processing');
    setIsProcessing(true);
    setIsBackgroundPolling(!browserBatchRef.current);
    setSafetyPauseReason("");
    setWarningPopupReason("");
    shownPauseWarningsRef.current.clear();
    setDiscussionWith("");
    setAlert({ type: 'success', message: 'Batch resumed. Already processed leads will not be sent again.' });
    if (browserBatchRef.current && batchId) {
      try {
        const run = runBrowserBatch(batchId, sourceLabel.trim() || fileName || 'CSV upload', currentIndexRef.current);
        browserRunPromiseRef.current = run;
        await run;
      } catch (error) { browserRunLiveRef.current = false; processingRef.current = false; setIsProcessing(false); setAlert({ type: 'error', message: String(error) }); }
      finally { browserRunPromiseRef.current = null; }
    }
  };

  const stopProcessing = async () => {
    if (batchScheduledAt && !isAdmin) { setAlert({ type: 'error', message: 'Only admins can cancel scheduled batches.' }); return; }
    if (!batchId) return;
    try { if (await controlBatch('stop') === false) return; }
    catch (error) { setAlert({ type: "error", message: String(error) }); return; }
    processingRef.current = false;
    pausedRef.current = false;
    activeRunIdRef.current++;
    setIsProcessing(false);
    setIsPaused(false);
    setIsBackgroundPolling(false);
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
    setAlert({ type: "info", message: "Processing stopped. No new leads will start; deliveries already in flight may finish." });
  };

  const clearAll = () => {
    processingRef.current = false;
    browserBatchRef.current = false;
    browserRunLiveRef.current = false;
    pausedRef.current = false;
    activeRunIdRef.current++;
    setIsBackgroundPolling(false);
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
    setLeads([]);
    setFileName("");
    setCsvData("");
    setLeadStatuses(new Map());
    setLeadResponses(new Map());
    setLeadPayloads(new Map());
    setValidationErrors(new Map());
    setShowOnlyInvalid(false);
    setShowLeadPreview(true);
    setDbDuplicates(new Set());
    setProcessedCount(0);
    setBatchId(null);
    setIsProcessing(false);
    setIsPaused(false);
    setBatchStatus('');
      setBatchScheduledAt(null);
    setSafetyPauseReason('');
    setWarningPopupReason('');
    shownPauseWarningsRef.current.clear();
    setDiscussionWith('');
    setBatchCounts({ success: 0, failed: 0, duplicates: 0, processed: 0, total: 0 });
    setHasBatchSnapshot(false);
    setPartnerMessage('');
    setStartTime(null);
    currentIndexRef.current = 0;
    setCsvHeaders([]);
    setTempColumnMapping({});
    // ✅ FIX 5: Reset local mapping state on clear
    setLocalColumnMapping({});
    setBatchFieldValues({});
    setShowColumnMapping(false);
    setShowSourceEntry(false);
    setShowScheduleModal(false);
    setAlert(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const resetWorkspace = () => {
    if (isProcessing && !isPaused && !isBackgroundPolling) return;
    const hadBatch = Boolean(batchId);
    clearAll();
    onClearFile?.();
    if (hadBatch) setAlert({ type: 'info', message: 'This tab was reset. The batch remains in Queue Monitor and Upload History.' });
  };

  const handlePageSizeChange = (size: number | "custom") => {
    if (size === "custom") {
      const customVal = parseInt(customPageSize, 10);
      if (customVal > 0 && customVal <= leads.length) {
        setPageSize(customVal);
      }
    } else {
      setPageSize(size);
    }
  };

  const successCount = batchId && hasBatchSnapshot ? batchCounts.success : 0;
  const failedCount = batchId && hasBatchSnapshot ? batchCounts.failed : 0;
  const duplicateCount = batchId && hasBatchSnapshot ? batchCounts.duplicates : 0;
  const processedDisplayCount = successCount + failedCount + duplicateCount;
  const totalDisplayCount = batchId && hasBatchSnapshot ? batchCounts.total : leads.length;
  const pendingCount = Math.max(totalDisplayCount - processedDisplayCount, 0);

  const retryAllFailed = async () => {
    if (!batchId || retryingFailed) return;
    setRetryingFailed(true);
    setRetriedFailed(0);
    let lastId = '';
    let retried = 0;
    try {
      while (true) {
        let query = api.from('leads').select('id').eq('batch_id', batchId)
          .in('status', ['Fail', 'failed', 'DLL_Blocked']).order('id', { ascending: true }).limit(10);
        if (lastId) query = query.gt('id', lastId);
        const { data, error } = await query;
        if (error) throw error;
        if (!data?.length) break;
        lastId = data[data.length - 1].id;
        const response = await fetch('/api/functions/retry-leads', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lead_ids: data.map((lead) => lead.id) }) });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Could not retry failed leads');
        const result = await response.json();
        retried += Number(result.retried || 0);
        setRetriedFailed(retried);
      }
      setAlert(retried
        ? { type: 'success', message: `${retried} failed lead${retried === 1 ? '' : 's'} retried. Check Queue Monitor for the new results.` }
        : { type: 'info', message: 'No failed leads remain eligible for retry. Duplicate leads are not sent again.' });
    } catch (error) { setAlert({ type: 'error', message: String(error) }); }
    finally { setRetryingFailed(false); }
  };

  const getEstimatedTime = () => {
    if (!startTime || !selectedUniversity) return null;
    const hasStableSample = processedDisplayCount >= 8;
    const elapsed = (Date.now() - startTime) / 1000;
    // Before two packets complete, use configured throughput instead of a
    // cold-start sample. ETA remains visible, then becomes measured/live.
    const configuredPerLead = 60 / batchRate;
    const avgTimePerLead = hasStableSample ? elapsed / processedDisplayCount : configuredPerLead;
    const secondsRemaining = Math.round(pendingCount * avgTimePerLead);
    const prefix = hasStableSample ? "" : "Initial estimate: ";

    if (secondsRemaining < 60) return `${prefix}${secondsRemaining}s remaining`;
    if (secondsRemaining < 3600) return `${prefix}${Math.round(secondsRemaining / 60)}m remaining`;
    return `${prefix}${Math.round(secondsRemaining / 3600)}h ${Math.round((secondsRemaining % 3600) / 60)}m remaining`;
  };

  const hasOpenUploadModal =
    showColumnMapping || showSourceEntry || showScheduleModal || showSingleLeadForm;
  // The fixed action bars previously used the maximum possible z-index and sat
  // above the mapping dialog. On some screens that left only the dark backdrop
  // visible, which looked like the page had blacked out.
  const showUploadActionBar = Boolean(selectedUniversity || currentFileName || fileName) && !hasOpenUploadModal;
  const hasLoadedLeads = leads.length > 0;
  const isAllProcessed = leads.length > 0 && processedDisplayCount >= leads.length;
  const remainingLeadsAction = isAdmin && batchId && isPaused && (batchCounts.total > batchCounts.processed || limitHitIndex !== null)
    ? batchExecutionMode === 'server' ? <a href={`/api/batches/${batchId}/remaining.csv`}
        className="flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-base font-semibold text-primary-foreground hover:bg-primary/90">
        <Download className="h-5 w-5" /> Download remaining leads for tomorrow
      </a> : leads.length > 0 ? <button type="button" onClick={downloadRemainingLeads}
        className="flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-base font-semibold text-primary-foreground hover:bg-primary/90">
        <Download className="h-5 w-5" /> Download remaining leads for tomorrow
      </button> : <p className="text-sm text-muted-foreground">The original CSV is needed to download remaining rows from a browser push.</p>
    : null;

  return (
    <div className={`space-y-6 ${showUploadActionBar ? "pb-80 sm:pb-48" : ""}`}>
      <Dialog open={Boolean(warningPopupReason)} onOpenChange={(open) => { if (!open) setWarningPopupReason(''); }}>
        <DialogContent className="border-2 border-amber-400 bg-amber-50 text-amber-950 sm:max-w-lg dark:bg-amber-950 dark:text-amber-100">
          <DialogHeader className="items-center text-center sm:items-center sm:text-center">
            <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-amber-200 text-amber-900 dark:bg-amber-800 dark:text-amber-100">
              <AlertTriangle className="h-10 w-10" aria-hidden="true" />
            </div>
            <DialogTitle className="text-xl">{/limit|quota|cap/i.test(warningPopupReason) ? 'Daily limit reached' : 'Consecutive duplicate or failed leads'}</DialogTitle>
            <DialogDescription className="text-base text-amber-900 dark:text-amber-100">{isAdmin ? warningPopupReason : maskContactText(warningPopupReason)}</DialogDescription>
          </DialogHeader>
          <button type="button" className="mt-2 min-h-11 rounded-lg bg-amber-600 px-4 font-semibold text-white hover:bg-amber-700" onClick={() => setWarningPopupReason('')}>Review paused batch</button>
        </DialogContent>
      </Dialog>
      {alert && (
        <div className="mb-6">
          <Alert type={alert.type} message={isAdmin ? alert.message : maskContactText(alert.message)} onClose={() => setAlert(null)} />
        </div>
      )}
      {safetyPauseReason && batchId && isPaused && (
        <div role="alert" className="rounded-xl border-2 border-amber-500 bg-amber-50 p-5 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
          <div className="flex items-start gap-4">
            <AlertTriangle className="h-10 w-10 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
            <div><p className="text-lg font-bold">{/limit|quota|cap/i.test(safetyPauseReason) ? 'Daily limit reached — lead push paused' : 'Consecutive duplicate or failed leads — lead push paused'}</p>
              <p className="mt-1 text-sm">{isAdmin ? safetyPauseReason : maskContactText(safetyPauseReason)}</p>
              {limitHitIndex === null && <p className="mt-1 text-sm">Retry failed leads, or continue with the remaining leads after review. Duplicate leads will not be resent.</p>}</div>
          </div>
          {limitHitIndex !== null && <div className="mt-3">{remainingLeadsAction}</div>}
          {limitHitIndex !== null && <div className="mt-3 flex flex-wrap gap-2"><input aria-label="Discussed with whom" className="min-h-10 rounded-md border bg-background px-3" placeholder="Discussed with whom?" value={discussionWith} onChange={(event) => setDiscussionWith(event.target.value)} maxLength={120} /><button type="button" className="btn-success min-h-10 px-4" disabled={!discussionWith.trim()} onClick={() => resumeProcessing(true)}>Continue despite daily limit</button><p className="w-full text-xs">The university may still reject leads after its own limit. Check the results before continuing again.</p></div>}
          {limitHitIndex === null && <div className="mt-3 flex flex-wrap items-center gap-2">
            <input aria-label="Discussed with whom" className="min-h-10 rounded-md border bg-background px-3 text-foreground" placeholder="Discussed with whom?" value={discussionWith} onChange={(event) => setDiscussionWith(event.target.value)} maxLength={120} />
            <button type="button" className="btn-success min-h-10 px-4" disabled={!discussionWith.trim()} onClick={() => resumeProcessing()}>Continue processing</button>
            {failedCount > 0 && <button type="button" className="min-h-10 rounded-md border border-amber-700 px-4 font-semibold text-amber-950 disabled:opacity-50 dark:text-amber-100" disabled={retryingFailed} onClick={retryAllFailed}>{retryingFailed ? `Retrying ${retriedFailed}…` : `Retry failed (${failedCount})`}</button>}
            {isAdmin && batchId && <a className="rounded-md border px-3 py-2 text-sm font-medium" href={`/api/batches/${batchId}/response.csv`}>Download response CSV</a>}
          </div>}
        </div>
      )}
      {batchId && <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3 text-sm">
        <span>{isPaused ? 'Batch paused.' : batchStatus === 'scheduled' ? 'Batch scheduled.' : 'Batch in progress.'}</span>
        {isAdmin && <a className="font-semibold text-primary underline" href={`/api/batches/${batchId}/response.csv`}>Download response CSV</a>}
      </div>}
      {showUploadActionBar &&
        typeof document !== "undefined" &&
        createPortal(
          <>
            <div className="fixed inset-x-0 bottom-0 z-40 max-h-[55vh] overflow-y-auto border-t border-border bg-card px-4 py-3 shadow-2xl">
              {alert && <p role="alert" className={`mx-auto mb-3 max-w-6xl rounded-md border px-3 py-2 text-sm ${alert.type === 'error' ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-amber-300 bg-amber-50 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100'}`}>
                {isAdmin ? alert.message : maskContactText(alert.message)}
              </p>}
              {limitHitIndex !== null && remainingLeadsAction && <div className="mx-auto mb-3 max-w-6xl">{remainingLeadsAction}</div>}
              <div className="mx-auto flex max-w-6xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {!hasLoadedLeads && batchId && isProcessing
                      ? `Progress: ${batchCounts.processed} / ${batchCounts.total || '…'}`
                      : !hasLoadedLeads
                      ? selectedUniversity
                        ? fileName
                          ? `CSV selected: ${fileName}`
                          : "Select a CSV to push leads"
                        : "Loading upload controls..."
                      : isProcessing
                        ? `Pushing leads: ${processedDisplayCount} / ${leads.length}`
                        : isAllProcessed
                          ? `All visible leads processed: ${processedDisplayCount} / ${leads.length}`
                          : `Ready to push ${leads.length} lead(s)`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasValidationErrors
                      ? `${validationErrors.size} rows have warnings. Process sends every row; edit warnings first if needed.`
                      : batchId && isProcessing
                        ? 'See Queue Monitor or Upload History for details.'
                      : hasLoadedLeads
                        ? "Action buttons stay visible here while you review the preview."
                        : selectedUniversity
                          ? "Upload or re-select the CSV file to load leads and enable pushing."
                          : "Please wait while the university setup loads."}
                  </p>
                </div>

                {hasLoadedLeads && (
                  <div className="mb-3 w-full sm:max-w-md">
                    <label className="mb-1 block text-xs font-medium text-foreground">
                      Source of Data <span className="font-normal text-muted-foreground">(optional)</span>
                    </label>
                    <input
                      type="text"
                      value={sourceLabel}
                      onChange={(e) => setSourceLabel(e.target.value)}
                      placeholder="e.g. Meta Ads – Jan campaign, Justdial export 2026-03"
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none"
                    />
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Saved on the batch so you can find this push later. The CSV name is used if left blank.
                    </p>
                    {!isProcessing && <label className="mt-2 flex items-center gap-2 text-xs font-medium text-foreground">Leads/minute
                      <input aria-label="Leads per minute for this push" type="number" min={1} max={100} step={1} className="w-20 rounded-md border bg-background px-2 py-1 text-sm"
                        value={batchRate} onChange={(event) => setBatchRate(clampUniversityNumber(event.target.value, 60, 1, 100))} />
                    </label>}
                  </div>
                )}

                {batchId && isPaused ? (
                  <button type="button" onClick={resetWorkspace}
                    className="flex min-h-12 w-full items-center justify-center rounded-lg bg-destructive px-5 font-medium text-destructive-foreground sm:w-auto">
                    Reset
                  </button>
                ) : batchId && isProcessing && !hasLoadedLeads ? (
                  <div className="flex w-full gap-2 sm:w-auto">
                    <button type="button" onClick={pauseProcessing} className="btn-primary flex min-h-12 flex-1 items-center justify-center gap-2 sm:flex-none"><Pause className="h-5 w-5" /> Pause</button>
                    <button type="button" onClick={stopProcessing} className="flex min-h-12 flex-1 items-center justify-center rounded-lg bg-destructive px-5 font-medium text-destructive-foreground sm:flex-none">Stop</button>
                  </div>
                ) : !hasLoadedLeads ? (
                  <button
                    onClick={openCsvPicker}
                    disabled={!selectedUniversity?.detailsLoaded || (isProcessing && !isPaused)}
                    className="btn-primary flex min-h-12 w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                  >
                    <Upload className="h-5 w-5" />
                    Upload CSV
                  </button>
                ) : !isProcessing ? (
                  <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    <button type="button" onClick={() => {
                      const next = new Date(Date.now() + 5 * 60_000);
                      setScheduleDate(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`);
                      setScheduleTime(`${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}`);
                      setShowScheduleModal(true);
                    }} disabled={Boolean(batchId) || !selectedUniversity?.detailsLoaded || leads.length === 0 || isAllProcessed}
                      className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg border px-4 font-medium disabled:opacity-50 sm:flex-none">
                      <CalendarClock className="h-4 w-4" /> Schedule
                    </button>
                    <button
                      onClick={processLeads}
                      disabled={Boolean(batchId) || !selectedUniversity?.detailsLoaded || leads.length === 0 || isAllProcessed}
                      className="btn-success flex min-h-12 flex-1 items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
                    >
                      <Rocket className="h-5 w-5" />
                      Continue & Push Leads
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                    {isPaused ? (
                      <button
                        onClick={() => resumeProcessing()}
                        className="btn-success flex min-h-12 items-center justify-center gap-2"
                      >
                        <Play className="h-5 w-5" />
                        Resume
                      </button>
                    ) : (
                      <button
                        onClick={pauseProcessing}
                        className="btn-primary flex min-h-12 items-center justify-center gap-2"
                      >
                        <Pause className="h-5 w-5" />
                        Pause
                      </button>
                    )}
                    <button
                      onClick={stopProcessing}
                      className="flex min-h-12 items-center justify-center rounded-lg bg-destructive px-5 font-medium text-destructive-foreground"
                    >
                      Stop
                    </button>
                  </div>
                )}
              </div>
            </div>

          </>,
          document.body,
        )}

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between mb-8">
        <div>
          <h2 className="font-display text-2xl font-bold text-foreground">Upload Leads</h2>
          <p className="text-muted-foreground">Select a university and upload student leads via CSV</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={resetWorkspace} disabled={isProcessing && !isBackgroundPolling}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-destructive/40 px-3 text-sm font-medium text-destructive hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50">
            <RotateCcw className="h-4 w-4" /> Reset page
          </button>
          {selectedUniversity?.sample_csv_content && (
            <button
              onClick={() => {
                downloadCsv(selectedUniversity.sample_csv_content!, `${selectedUniversity.name}_sample.csv`);
              }}
              className="flex items-center gap-2 text-success hover:underline font-medium"
            >
              <Download className="h-5 w-5" />
              {selectedUniversity.name} Sample
            </button>
          )}
          <button onClick={downloadSampleCSV} className="flex items-center gap-2 text-primary hover:underline">
            <Download className="h-5 w-5" />
            Generic Sample
          </button>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        {/* Left Panel - Upload */}
        <div className="lg:col-span-2 space-y-6">
          {/* University Selection */}
          <div className="card-elevated p-6">
            <h3 className="font-medium text-foreground mb-4">Select University</h3>
            <select
              value={selectedUniversity?.id || ""}
              onChange={handleUniversityChange}
              className="input-field"
              disabled={isProcessing}
            >
              <option value="">Choose a university...</option>
              {safeUniversities.map((uni) => (
                <option key={uni.id} value={uni.id}>
                  {uni.name}
                </option>
              ))}
            </select>
            {selectedUniversity && !selectedUniversity.detailsLoaded && (
              universityLoadError ? (
                <div className="mt-2 flex items-center gap-2 text-sm text-destructive">
                  <span>Could not load university settings.</span>
                  <button type="button" className="font-semibold underline" onClick={() => loadUniversityDetails(selectedUniversity)}>Retry</button>
                </div>
              ) : <p className="mt-2 text-sm text-muted-foreground">Loading university settings before upload...</p>
            )}
          </div>

          {/* File Upload & Single Lead Options */}
          {selectedUniversity && (
            <div className="card-elevated p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-medium text-foreground">Upload Leads CSV</h3>
                <button
                  onClick={() => setShowSingleLeadForm(true)}
                  disabled={!selectedUniversity.detailsLoaded}
                  className="flex items-center gap-2 text-sm text-primary hover:underline"
                >
                  <Plus className="h-4 w-4" />
                  Add Single Lead
                </button>
              </div>
              <button
                type="button"
                className={`upload-zone w-full ${(isProcessing && !isPaused) || !selectedUniversity.detailsLoaded ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                onClick={openCsvPicker}
                disabled={(isProcessing && !isPaused) || !selectedUniversity.detailsLoaded}
              >
                <Upload className="mx-auto h-10 w-10 text-primary mb-3" />
                {fileName ? (
                  <div className="flex items-center justify-center gap-2">
                    <FileText className="h-5 w-5 text-primary" />
                    <span className="text-foreground font-medium">{fileName}</span>
                    <CheckCircle2 className="h-5 w-5 text-success" />
                  </div>
                ) : (
                  <>
                    <p className="text-foreground font-medium mb-1">Drop your CSV file here or click to browse</p>
                    <p className="text-sm text-primary">
                      {(selectedUniversity.api_type || "") === "upgrad"
                        ? "Columns: firstname, lastname, email, phone.number, phone.code, course"
                        : "Columns: Name, Email, Mobile, State, City, Course, Specialization"}
                    </p>
                  </>
                )}
                {isPaused && <p className="mt-3 text-xs text-muted-foreground">Choose another CSV to prepare a separate run. This batch stays paused.</p>}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv"
                onChange={handleFileUploadEvent}
                className="hidden"
                disabled={(isProcessing && !isPaused) || !selectedUniversity.detailsLoaded}
              />
            </div>
          )}

          {leads.length > 0 && (
            <div className="rounded-lg border border-border bg-card p-4 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {isProcessing
                      ? `Pushing leads: ${processedDisplayCount} / ${leads.length}`
                      : `Ready to push ${leads.length} lead(s)`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {(selectedUniversity.api_type || "") === "upgrad"
                      ? "upGrad payload preview below matches the nested JSON sent to the API."
                      : "Review the preview below before pushing."}
                  </p>
                </div>

                {!isProcessing ? (
                  <button
                    onClick={processLeads}
                    disabled={Boolean(batchId) || !selectedUniversity?.detailsLoaded || leads.length === 0 || processedDisplayCount === leads.length}
                    className="btn-success flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Rocket className="h-5 w-5" />
                    Continue & Push Leads
                  </button>
                ) : (
                  <div className="flex gap-2">
                    {isPaused ? (
                      <button onClick={() => resumeProcessing()} className="btn-success flex items-center justify-center gap-2">
                        <Play className="h-5 w-5" />
                        Resume
                      </button>
                    ) : (
                      <button onClick={pauseProcessing} className="btn-primary flex items-center justify-center gap-2">
                        <Pause className="h-5 w-5" />
                        Pause
                      </button>
                    )}
                    <button
                      onClick={stopProcessing}
                      className="rounded-lg bg-destructive px-4 py-3 font-medium text-destructive-foreground"
                    >
                      Stop
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Preview Table */}
          {leads.length > 0 && (
            <div className="card-elevated p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="font-medium text-foreground">Lead Preview ({leads.length} records)</h3>
                  {persistedState.sourceRowStart > 1 && <p className="mt-1 text-xs text-muted-foreground">From file lead #{persistedState.sourceRowStart}; the first {persistedState.sourceRowStart - 1} rows are skipped.</p>}
                  {!showLeadPreview && <p className="mt-1 text-xs text-muted-foreground">Open the preview to review mapped rows before pushing.</p>}
                  {dbDuplicates.size > 0 && (
                    <p className="text-xs text-warning flex items-center gap-1 mt-1">
                      <AlertTriangle className="h-3 w-3" />
                      {dbDuplicates.size} duplicate(s) found in database
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => { setShowLeadPreview((value) => !value); setShowOnlyInvalid(false); }}
                    className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted">
                    {showLeadPreview ? 'Hide preview' : 'View preview'}
                  </button>
                  {hasValidationErrors && <button type="button" onClick={() => { setShowLeadPreview(true); setShowOnlyInvalid((value) => showLeadPreview ? !value : true); }}
                    className="rounded-md border border-warning/50 px-3 py-1.5 text-xs font-medium text-warning hover:bg-warning/10">
                    <AlertTriangle className="mr-1 inline h-3 w-3" />{showLeadPreview && showOnlyInvalid ? 'Show all rows' : `Check ${validationErrors.size} warnings`}
                  </button>}
                  {failedCount > 0 && !isProcessing && (
                    <button
                      onClick={exportFailedLeads}
                      className="flex items-center gap-1 text-sm text-primary hover:underline"
                    >
                      <FileDown className="h-4 w-4" />
                      Export Failed
                    </button>
                  )}
                  <button
                    onClick={resetWorkspace}
                    className="text-sm text-destructive hover:underline"
                    disabled={isProcessing}
                  >
                    Clear All
                  </button>
                </div>
              </div>

              {showLeadPreview && <>
              {hasValidationErrors && (
                <p className="mb-4 text-xs text-warning">Process sends every row; the university may reject rows with missing or invalid data.</p>
              )}

              {processedDisplayCount === 0 && (
                <div className="flex items-center gap-4 mb-4 p-3 bg-muted/50 rounded-lg">
                  <button
                    onClick={checkDbDuplicates}
                    disabled={isCheckingDuplicates}
                    className="flex items-center gap-2 text-sm text-primary hover:underline"
                  >
                    <Search className="h-4 w-4" />
                    {isCheckingDuplicates ? "Checking..." : "Check Database Duplicates"}
                  </button>
                  {dbDuplicates.size > 0 && (
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-muted-foreground">Duplicate action:</span>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="duplicateAction"
                          checked={duplicateAction === "skip"}
                          onChange={() => setDuplicateAction("skip")}
                          className="accent-primary"
                        />
                        <span>Skip</span>
                      </label>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="duplicateAction"
                          checked={duplicateAction === "process"}
                          onChange={() => setDuplicateAction("process")}
                          className="accent-primary"
                        />
                        <span>Process anyway</span>
                      </label>
                    </div>
                  )}
                </div>
              )}

              {isAdmin && (selectedUniversity.api_type || "") === "upgrad" && leadPayloads.has(0) && (
                <div className="mb-4 rounded-lg border border-border bg-background p-4">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-sm font-medium text-foreground">upGrad Request JSON</p>
                    <p className="text-xs text-muted-foreground">First row preview</p>
                  </div>
                  <pre className="max-h-80 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs text-foreground whitespace-pre-wrap">
                    {isAdmin ? leadPayloads.get(0) : maskContactText(leadPayloads.get(0) || '')}
                  </pre>
                </div>
              )}

              <LeadPreviewTable
                leads={showOnlyInvalid && hasValidationErrors
                  ? [...validationErrors.keys()].map((index) => leads[index]).filter(Boolean)
                  : leads.slice(0, pageSize)}
                rowIndices={showOnlyInvalid && hasValidationErrors ? [...validationErrors.keys()] : undefined}
                showStatus={isProcessing || processedDisplayCount > 0 || leadResponses.size > 0 || leadStatuses.size > 0}
                leadStatuses={leadStatuses}
                leadResponses={leadResponses}
                leadPayloads={leadPayloads}
                csvColumnMapping={tempColumnMapping}
                validationErrors={validationErrors}
                dbDuplicates={dbDuplicates}
                onUpdateLead={!isProcessing ? handleUpdateLead : undefined}
                isEditable={!isProcessing && processedDisplayCount === 0}
                maskContacts={!isAdmin}
                showOutgoingRequest={isAdmin}
                requiredFields={(selectedUniversity?.customColumns || [])
                  .filter((column) => column.isRequired && !['name', 'email', 'mobile', 'state', 'city', 'course'].includes(column.columnKey))
                  .map((column) => ({ key: column.columnKey, label: column.columnName }))}
                rowOffset={0}
                sourceRowOffset={(persistedState.sourceRowStart || 1) - 1}
              />

              {processedDisplayCount === 0 && !isProcessing && (
                <div className="mt-4 grid gap-3 rounded-lg border border-border bg-muted/30 p-4 lg:grid-cols-[1fr_auto] lg:items-center">
                  <div>
                    <p className="text-sm font-medium text-foreground">{isAdmin ? 'Review the Request JSON, then push leads.' : 'Review the mapped leads, then push.'}</p>
                    {isAdmin && <p className="text-xs text-muted-foreground">The preview matches the exact upGrad nested payload sent to the API.</p>}
                  </div>
                  <button
                    onClick={processLeads}
                    disabled={Boolean(batchId) || !selectedUniversity?.detailsLoaded || leads.length === 0}
                    className="btn-success flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Rocket className="h-5 w-5" />
                    Continue & Push Leads
                  </button>
                </div>
              )}

              <div className="mt-4 flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {showOnlyInvalid && hasValidationErrors
                    ? `Showing ${validationErrors.size} rows with warnings from ${leads.length} records`
                    : `Showing ${Math.min(pageSize, leads.length)} of ${leads.length} records`}
                </p>
                {!showOnlyInvalid && <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Show:</span>
                  {[10, 20, 50, 100].map((size) => (
                    <button
                      key={size}
                      onClick={() => setPageSize(size)}
                      className={`px-2 py-1 text-sm rounded ${
                        pageSize === size
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:bg-muted/80"
                      }`}
                    >
                      {size}
                    </button>
                  ))}
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      value={customPageSize}
                      onChange={(e) => setCustomPageSize(e.target.value)}
                      placeholder="Custom"
                      className="w-16 px-2 py-1 text-sm border border-border rounded bg-background"
                      min="1"
                      max={leads.length}
                    />
                    <button
                      onClick={() => handlePageSizeChange("custom")}
                      disabled={!customPageSize || parseInt(customPageSize, 10) < 1}
                      className="px-2 py-1 text-sm bg-primary text-primary-foreground rounded disabled:opacity-50"
                    >
                      Go
                    </button>
                  </div>
                </div>}
              </div>
              </>}
            </div>
          )}
        </div>

        {/* Right Panel */}
        <div className="space-y-6">
          {selectedUniversity && (
            <UniversityInfoPanel university={selectedUniversity} onRateLimitUpdate={handleRateLimitUpdate} />
          )}

          {(leads.length > 0 || batchId) && (
            <div className="card-elevated p-6">
              <h3 className="font-medium text-foreground mb-4">Processing Status</h3>
              {selectedUniversity && <p className="mb-2 text-sm text-muted-foreground">Destination: <span className="font-medium text-foreground">{selectedUniversity.name}</span>{isAdmin && selectedUniversity.api_url && <span className="break-all"> · {selectedUniversity.api_url}</span>}</p>}
              {batchId && <p className="mb-4 text-sm text-muted-foreground">Batch status: <span className="font-medium capitalize text-foreground">{hasBatchSnapshot ? batchStatus || 'checking' : 'checking recorded results'}</span></p>}
              {partnerMessage && <p role="status" className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">Partner response: {isAdmin ? partnerMessage : maskContactText(partnerMessage)}</p>}
              {!isProcessing && leads.length > 0 && <label className="mb-4 block rounded-lg border bg-muted/20 p-3 text-sm font-medium text-foreground">
                Leads per minute for this run
                <input type="number" min={1} max={100} step={1} className="input-field mt-2 w-28" value={batchRate}
                  onChange={(event) => setBatchRate(clampUniversityNumber(event.target.value, 60, 1, 100))} />
                <span className="ml-3 text-xs font-normal text-muted-foreground">Server enforced, for Push Now and Schedule for Later.</span>
              </label>}

              <div className="mb-4">
                <div className="flex items-center justify-between text-sm mb-2">
                  <span className="text-muted-foreground">Progress</span>
                  <span className="font-mono text-foreground">
                    {processedDisplayCount} / {totalDisplayCount}
                  </span>
                </div>
                <div className="progress-bar">
                  <div
                    className="progress-bar-fill"
                    style={{ width: `${totalDisplayCount > 0 ? Math.min(100, (processedDisplayCount / totalDisplayCount) * 100) : 0}%` }}
                  />
                </div>
                {isProcessing && !isPaused && getEstimatedTime() && (
                  <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {getEstimatedTime()}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 mb-6 xl:grid-cols-4">
                <div className="text-center p-2 rounded-lg bg-success/10">
                  <p className="font-display text-xl font-bold text-success">{successCount}</p>
                  <p className="text-xs text-muted-foreground">Success</p>
                </div>
                <div className="text-center p-2 rounded-lg bg-destructive/10">
                  <p className="font-display text-xl font-bold text-destructive">{failedCount}</p>
                  <p className="text-xs text-muted-foreground">Failed</p>
                </div>
                <div className="text-center p-2 rounded-lg bg-warning/10">
                  <p className="font-display text-xl font-bold text-warning">{duplicateCount}</p>
                  <p className="text-xs text-muted-foreground">Duplicate</p>
                </div>
                <div className="text-center p-2 rounded-lg bg-muted">
                  <p className="font-display text-xl font-bold text-muted-foreground">{pendingCount}</p>
                  <p className="text-xs text-muted-foreground">Remaining incl. in flight</p>
                </div>
              </div>

              <div className="space-y-2">
                {batchId && ['completed', 'failed', 'paused'].includes(batchStatus) && failedCount > 0 && (
                  <button type="button" onClick={retryAllFailed} disabled={retryingFailed}
                    className="w-full rounded-lg border border-amber-500 px-4 py-3 font-semibold text-amber-700 hover:bg-amber-500/10 disabled:opacity-50">
                    <RotateCcw className="mr-2 inline h-4 w-4" />{retryingFailed ? `Retrying ${retriedFailed}…` : `Retry all failed (${failedCount})`}
                  </button>
                )}
                {leads.length === 0 ? (
                  <p className="text-sm text-muted-foreground">This batch runs on the server. Open Upload History to review its progress.</p>
                ) : !isProcessing ? (
                  <>
                    <button
                      onClick={processLeads}
                      className="btn-success w-full flex items-center justify-center gap-2"
                      disabled={Boolean(batchId) || processedDisplayCount > 0 || !selectedUniversity?.detailsLoaded}
                    >
                      <Rocket className="h-5 w-5" />
                      Process Now
                    </button>
                    {processedDisplayCount === 0 && (
                      <>
                        <button
                          onClick={() => startBackgroundProcessing()}
                          disabled={Boolean(batchId) || processedDisplayCount > 0 || !selectedUniversity?.detailsLoaded}
                          className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg font-medium border border-primary text-primary hover:bg-primary/10"
                        >
                          <Clock className="h-5 w-5" />
                          Process on server now
                        </button>
                        <button
                          onClick={() => {
                            const now = new Date(Date.now() + 5 * 60_000);
                            const defaultDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                            const defaultTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
                            setScheduleDate(defaultDate);
                            setScheduleTime(defaultTime);
                            setShowScheduleModal(true);
                          }}
                          disabled={Boolean(batchId)}
                          className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg font-medium border border-accent text-accent-foreground hover:bg-accent/10 bg-accent/5"
                        >
                          <CalendarClock className="h-5 w-5" />
                          Schedule for Later
                        </button>
                      </>
                    )}
                  </>
                ) : (
                  <div className="flex gap-2">
                    {isPaused ? (
                      <button
                        onClick={() => resumeProcessing()}
                        className="btn-success flex-1 flex items-center justify-center gap-2"
                      >
                        <Play className="h-5 w-5" />
                        Resume
                      </button>
                    ) : (
                      <button
                        onClick={pauseProcessing}
                        className="btn-primary flex-1 flex items-center justify-center gap-2"
                      >
                        <Pause className="h-5 w-5" />
                        Pause
                      </button>
                    )}
                    <button
                      onClick={stopProcessing}
                      className="px-4 py-3 rounded-lg font-medium bg-destructive text-destructive-foreground"
                    >
                      Stop
                    </button>
                  </div>
                )}

              </div>
            </div>
          )}
        </div>
      </div>

      {showSingleLeadForm && selectedUniversity && (
        <SingleLeadForm
          university={selectedUniversity}
          onClose={() => setShowSingleLeadForm(false)}
          onSuccess={() => {
            setAlert({ type: "success", message: "Lead submitted successfully!" });
          }}
        />
      )}

      {/* ✅ FIXED COLUMN MAPPING DIALOG - uses localColumnMapping for instant edits */}
      {showColumnMapping && selectedUniversity && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
          <div className="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-card shadow-xl">
            {/* Header, speed control, and mappings share one scroll area. The
                speed control naturally scrolls out of view; actions never do. */}
            <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="p-6 border-b border-border">
              <h2 className="font-display text-xl font-bold text-foreground">Map CSV Columns</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Match CSV columns to lead fields. Every mapped value is captured; only fields configured in this university’s API integration are sent. Each field can only be used once.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/30 p-3">
                <label htmlFor="batch-concurrency" className="text-sm font-medium text-foreground">Leads in one go</label>
                <select id="batch-concurrency" value={batchConcurrency} onChange={(event) => setBatchConcurrency(Number(event.target.value))}
                  className="input-field w-20 text-sm">
                  {[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">For server processing; browser processing sends one lead at a time at the selected rate.</span>
              </div>
              <div className="mt-3 grid gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="start-lead-number" className="text-sm font-medium text-foreground">Start pushing from lead number</label>
                  <input id="start-lead-number" type="number" min="1" max={(window as any).__pendingCsvData?.length || undefined}
                    step="1" value={startLeadNumber} onChange={(event) => { setStartLeadNumber(event.target.value); setStartRowError(''); }}
                    className="input-field mt-1 w-full text-sm" />
                  <p className="mt-1 text-xs text-muted-foreground">1 is the first data row after the header. Earlier rows are skipped.</p>
                  {startRowError && <p className="mt-1 text-xs text-destructive">{startRowError}</p>}
                </div>
                <div className="text-sm text-muted-foreground sm:self-center">
                  {(() => { const total = Number((window as any).__pendingCsvData?.length || 0); const start = Number(startLeadNumber);
                    return total && Number.isInteger(start) && start >= 1 && start <= total
                      ? `Will push ${total - start + 1} of ${total} leads, starting at #${start}.`
                      : `This file has ${total} data rows.`; })()}
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3">
                <div>
                  <p className="text-sm font-medium text-foreground">Pause after 25 consecutive failed or duplicate results</p>
                  <p className="text-xs text-muted-foreground">For {selectedUniversity.name}. A yellow warning appears when processing pauses. Daily limits remain separate.</p>
                </div>
                {isAdmin ? <button type="button" role="switch" aria-checked={selectedUniversity.pause_on_consecutive_errors !== false}
                  disabled={pauseSettingSaving} onClick={async () => {
                    const enabled = selectedUniversity.pause_on_consecutive_errors === false;
                    setPauseSettingSaving(true);
                    try {
                      const response = await fetch('/api/university-limits', { method: 'POST', credentials: 'same-origin',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ university_id: selectedUniversity.id, field: 'pause_on_consecutive_errors', value: enabled }) });
                      const saved = await response.json();
                      if (!response.ok || saved.value !== enabled) throw new Error(saved.error || 'Setting was not saved');
                      setSelectedUniversityState((current) => current?.id === selectedUniversity.id
                        ? { ...current, pause_on_consecutive_errors: enabled } : current);
                    } catch (error) {
                      setAlert({ type: 'error', message: error instanceof Error ? error.message : 'Could not save pause setting' });
                    } finally { setPauseSettingSaving(false); }
                  }} className={`shrink-0 rounded-full px-4 py-2 text-xs font-semibold ${selectedUniversity.pause_on_consecutive_errors !== false
                    ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-100'
                    : 'bg-muted text-muted-foreground'}`}>
                  {selectedUniversity.pause_on_consecutive_errors !== false ? 'On' : 'Off'}
                </button> : <span className="text-xs font-medium text-muted-foreground">{selectedUniversity.pause_on_consecutive_errors !== false ? 'On' : 'Off'}</span>}
              </div>
            </div>

            <div className="p-6 space-y-4">
              {csvHeaders.map((header) => {
                // ✅ Use localColumnMapping to compute used fields
                const usedByOthers = new Set<string>();
                Object.entries(localColumnMapping).forEach(([h, f]) => {
                  if (h !== header && f && f.trim() !== "") {
                    usedByOthers.add(f);
                  }
                });

                const customColOptions = (selectedUniversity.customColumns || [])
                  .filter((col) => col.columnKey)
                  .map((col) => ({
                    value: col.columnKey,
                    label: col.columnName || col.columnKey,
                  }));

                const payloadFieldOptions = getPayloadFieldDefinitions(selectedUniversity.column_mapping || {})
                  .filter((field) => !field.sourceType || field.sourceType === "lead_data")
                  .map((field) => ({
                    value: field.fieldName?.trim() || field.sourceKey?.trim() || "",
                    label: field.displayName?.trim() || field.fieldName?.trim() || field.sourceKey?.trim() || "",
                  }))
                  .filter((option) => option.value);

                const standardOptions = [
                  ...payloadFieldOptions,
                  ...((selectedUniversity.api_type || "") === "upgrad"
                    ? UPGRAD_EXACT_FIELDS.map((field) => ({ value: field, label: field }))
                    : []),
                  { value: "name", label: "Name" },
                  { value: "email", label: "Email" },
                  { value: "mobile", label: "Mobile" },
                  { value: "state", label: "State" },
                  { value: "city", label: "City" },
                  { value: "address", label: "Address" },
                  { value: "course", label: "Course" },
                  { value: "formId", label: "formId" },
                  { value: "specialization", label: "Specialization" },
                  { value: "leadSource", label: "Source" },
                  { value: "leadMedium", label: "Medium" },
                  { value: "campaign_name", label: "campaign_name" },
                  { value: "program", label: "program" },
                  { value: "campus", label: "campus" },
                  { value: "district", label: "district" },
                  { value: "leadCampaign", label: "Campaign" },
                  { value: "FirstName", label: "FirstName" },
                  { value: "EmailAddress", label: "EmailAddress" },
                  { value: "Phone", label: "Phone" },
                  { value: "discipline", label: "discipline" },
                  { value: "school", label: "school" },
                  { value: "program", label: "program" },
                  { value: "mx_State", label: "mx_State" },
                  { value: "mx_Course", label: "mx_Course" },
                  { value: "mx_City", label: "mx_City" },
                  { value: "mx_Date_Of_Birth", label: "mx_Date_Of_Birth" },
                  { value: "mx_City_New", label: "mx_City_New" },
                  { value: "mx_Discipline_New", label: "mx_Discipline_New" },
                  { value: "mx_Program_New", label: "mx_Program_New" },
                  { value: "field_session", label: "field_session" },
                  { value: "center", label: "center" },
                  { value: "field_program", label: "field_program" },
                  { value: "mx_Btech_Specialisation", label: "mx_Btech_Specialisation" },
                  { value: "course_id", label: "course_id" },
                  { value: "studentName", label: "studentName" },
                  { value: "fatherName", label: "fatherName" },
                  { value: "mobile_no", label: "mobile_no" },
                  { value: "cityname", label: "cityname" },
                  { value: "courseId", label: "courseId" },
                  { value: "center", label: "center" },
                  { value: "Entity4", label: "Entity4" },
                  { value: "faculty", label: "faculty" },
                  { value: "mx_Country", label: "mx_Country" },
                  { value: "mx_Present_State", label: "mx_Present_State" },
                  { value: "mx_Course_Interested_In", label: "mx_Course_Interested_In" },
                  { value: "programName", label: "programName" },
                  { value: "specializationName", label: "specializationName" },
                  { value: "campusId", label: "campusId" },
                  { value: "districtName", label: "districtName" },
                  { value: "emailId", label: "EmailId" },
                  { value: "access_key", label: "access_key" },
                  { value: "Campus", label: "Campus" },
                  { value: "specialization", label: "specialization" },
                  { value: "course", label: "course" }
                ];

                // Payload editors and the legacy standard list can contain the
                // same key more than once. De-duplicate them to prevent unstable
                // React option rendering inside the mapping modal.
                const allOptions = [...new Map([...standardOptions, ...customColOptions].map((opt) => [opt.value, opt])).values()];
                const optionValues = new Set(allOptions.map((option) => option.value));
                if (!optionValues.has(header)) allOptions.push({ value: header, label: `${header} (captured only)` });
                const selectedValue = localColumnMapping[header];
                if (selectedValue && !optionValues.has(selectedValue) && selectedValue !== header) {
                  allOptions.push({ value: selectedValue, label: selectedValue });
                }

                return (
                  <div key={header} className="flex items-center gap-4">
                    <span className="w-1/3 text-sm font-medium text-foreground truncate" title={header}>
                      {header}
                    </span>
                    <span className="text-muted-foreground">→</span>
                    {/* ✅ Bound to localColumnMapping - changes reflect instantly */}
                    <select
                      value={localColumnMapping[header] || ""}
                      onChange={(e) => {
                        if (e.target.value !== "__add_new__") {
                          setLocalColumnMapping((prev) => ({ ...prev, [header]: e.target.value }));
                          return;
                        }
                        const fieldName = window.prompt("Enter the new API field name:")?.trim();
                        if (!fieldName) return;
                        if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(fieldName) ||
                            /secret|token|password|authorization|api.?key|access.?key/i.test(fieldName)) {
                          setAlert({ type: "error", message: "Use a field name starting with a letter, without spaces or credential names." });
                          return;
                        }
                        if (usedByOthers.has(fieldName)) {
                          setAlert({ type: "error", message: `${fieldName} is already mapped to another CSV column.` });
                          return;
                        }
                        setAddedApiFields((fields) => fields.includes(fieldName) ? fields : [...fields, fieldName]);
                        setLocalColumnMapping((prev) => ({ ...prev, [header]: fieldName }));
                      }}
                      className="flex-1 input-field text-sm"
                    >
                      <option value="">-- Skip this column --</option>
                      {allOptions.map((opt) => {
                        const isUsed = usedByOthers.has(opt.value);
                        return (
                          <option key={opt.value} value={opt.value} disabled={isUsed}>
                            {opt.label}
                            {isUsed ? " (already mapped)" : ""}
                          </option>
                        );
                      })}
                      <option value="__add_new__">+ Add new field name...</option>
                    </select>
                  </div>
                );
              })}
              {Object.entries(selectedUniversity.field_options || {}).some(([key, values]) =>
                Array.isArray(values) && values.length > 0 && !/^(name|email|mobile)$/i.test(key) && !/key|secret|token|password|authorization/i.test(key)) &&
                <section className="border-t border-border pt-4">
                  <h3 className="font-medium text-foreground">Fill blank fields for this batch</h3>
                  <p className="mb-3 text-xs text-muted-foreground">Choose saved university values. A nonempty value in the CSV takes priority.</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {Object.entries(selectedUniversity.field_options || {}).filter(([key, values]) =>
                      Array.isArray(values) && values.length > 0 && !/^(name|email|mobile)$/i.test(key) && !/key|secret|token|password|authorization/i.test(key)).map(([key, values]) =>
                      <label key={key} className="text-sm font-medium text-foreground">{key}
                        <select className="input-field mt-1 w-full" value={batchFieldValues[key] || ""}
                          onChange={(event) => setBatchFieldValues((current) => ({ ...current, [key]: event.target.value }))}>
                          <option value="">{selectedUniversity.default_values?.[key] ? `Default: ${selectedUniversity.default_values[key]}` : "No value"}</option>
                          {values.map((value) => <option key={value} value={value}>{value}</option>)}
                        </select>
                      </label>)}
                  </div>
                </section>}
            </div>
            </div>

            <div className="shrink-0 border-t border-border bg-card p-4 sm:p-6 flex items-center justify-between gap-3">
              <button
                onClick={() => {
                  const savedMappingKey = `csv_mapping_${selectedUniversity.id}`;
                  localStorage.removeItem(savedMappingKey);
                  setAlert({ type: "info", message: "Saved column mapping cleared. It will ask again next time." });
                }}
                className="text-sm text-warning hover:underline"
              >
                Reset Saved Mapping
              </button>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => {
                    setShowColumnMapping(false);
                    setCsvHeaders([]);
                    setTempColumnMapping({});
                    setLocalColumnMapping({});
                    setFileName("");
                    setCsvData("");
                    delete (window as any).__pendingCsvData;
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  className="px-6 py-3 rounded-lg font-medium text-muted-foreground hover:bg-muted"
                >
                  Cancel
                </button>
                {/* ✅ Opens "Data Source" entry dialog before applying mapping */}
                <button
                  onClick={() => {
                    const total = Number((window as any).__pendingCsvData?.length || 0);
                    const firstLead = Number(startLeadNumber);
                    if (!Number.isInteger(firstLead) || firstLead < 1 || firstLead > total) {
                      setStartRowError(`Choose a lead number from 1 to ${total}.`);
                      return;
                    }
                    setPendingMapping(localColumnMapping);
                    setShowColumnMapping(false);
                    setShowSourceEntry(true);
                  }}
                  className="btn-primary"
                >
                  Apply Mapping & Continue
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ✅ DATA SOURCE ENTRY DIALOG — shown after column mapping is applied */}
      {showSourceEntry && selectedUniversity && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
          <div className="bg-card rounded-2xl shadow-xl max-w-md w-full overflow-hidden">
            <div className="p-6 border-b border-border">
              <h2 className="font-display text-xl font-bold text-foreground">Tag this Data</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Help track this batch later. Tell us where the data came from and what it is.
              </p>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  Data Source <span className="text-destructive">*</span>
                </label>
                <input
                  type="text"
                  value={pendingSourceLabel}
                  onChange={(e) => setPendingSourceLabel(e.target.value)}
                  placeholder="e.g. Facebook Ads, Justdial, Excel Dec 2026"
                  className="input-field w-full"
                  autoFocus
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Where did this data come from? (campaign, vendor, channel, etc.)
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  What data are you uploading? <span className="text-muted-foreground font-normal">(optional)</span>
                </label>
                <textarea
                  value={pendingDataDescription}
                  onChange={(e) => setPendingDataDescription(e.target.value)}
                  placeholder="e.g. BBA enquiries from Delhi, Nov week-3 ad leads"
                  rows={3}
                  className="input-field w-full resize-none"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Short description — used for reporting & filtering only.
                </p>
              </div>
            </div>
            <div className="p-6 border-t border-border flex items-center justify-end gap-3">
              <button
                onClick={() => {
                  // Back to mapping without losing pending state
                  setShowSourceEntry(false);
                  setShowColumnMapping(true);
                }}
                className="px-6 py-3 rounded-lg font-medium text-muted-foreground hover:bg-muted"
              >
                Back
              </button>
              <button
                onClick={() => {
                  const src = pendingSourceLabel.trim();
                  if (!src) {
                    setAlert({ type: "error", message: "Please enter a Data Source to continue." });
                    return;
                  }
                  const desc = pendingDataDescription.trim();
                  const combined = desc ? `${src} — ${desc}` : src;
                  setSourceLabel(combined);
                  setShowSourceEntry(false);
                  const mapping = pendingMapping || localColumnMapping;
                  setPendingMapping(null);
                  // Reset so next upload always asks fresh
                  setPendingSourceLabel("");
                  setPendingDataDescription("");
                  applyColumnMappingAndProcess(mapping);
                }}
                className="btn-primary"
              >
                Save & Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Schedule Modal */}
      {showScheduleModal && selectedUniversity && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
          <div className="bg-card rounded-2xl shadow-xl max-w-md w-full overflow-hidden">
            <div className="p-6 border-b border-border">
              <h2 className="font-display text-xl font-bold text-foreground flex items-center gap-2">
                <CalendarClock className="h-5 w-5 text-primary" />
                Schedule Processing
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                Leads will be processed automatically at the scheduled time - no need to keep the app open.
              </p>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">University</label>
                <p className="text-sm text-muted-foreground">{selectedUniversity.name}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">Total Leads</label>
                <p className="text-sm text-muted-foreground">
                  {leads.length} leads from {fileName}
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">Rate</label>
                <input aria-label="Scheduled leads per minute" type="number" min={1} max={100} step={1} className="input-field w-28" value={batchRate}
                  onChange={(event) => setBatchRate(clampUniversityNumber(event.target.value, 60, 1, 100))} />
                <p className="mt-1 text-xs text-muted-foreground">The server sends up to this many leads each minute.</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">Date</label>
                  <input
                    type="date"
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="input-field w-full"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">Time</label>
                  <input
                    type="time"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="input-field w-full"
                  />
                </div>
              </div>
              {leads.length > 0 && scheduleDate && scheduleTime && (
                <div className="p-3 bg-muted/50 rounded-lg text-sm text-muted-foreground">
                  <p>
                    Sequential mode sends one lead, waits for its response, then sends the next lead.
                  </p>
                </div>
              )}
            </div>

            <div className="p-6 border-t border-border flex items-center justify-end gap-3">
              <button
                onClick={() => setShowScheduleModal(false)}
                className="px-6 py-3 rounded-lg font-medium text-muted-foreground hover:bg-muted"
                disabled={isScheduling}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  if (!scheduleDate || !scheduleTime) {
                    setAlert({ type: "error", message: "Please select both date and time" });
                    return;
                  }
                  const scheduledAt = new Date(`${scheduleDate}T${scheduleTime}`);
                  if (scheduledAt <= new Date()) {
                    setAlert({ type: "error", message: "Scheduled time must be in the future" });
                    return;
                  }
                  scheduleProcessing(scheduledAt);
                }}
                disabled={isScheduling || !scheduleDate || !scheduleTime}
                className="btn-primary flex items-center gap-2"
              >
                {isScheduling ? (
                  <>
                    <Clock className="h-4 w-4 animate-spin" />
                    Scheduling...
                  </>
                ) : (
                  <>
                    <CalendarClock className="h-4 w-4" />
                    Schedule {leads.length} Leads
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

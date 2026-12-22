import { memo, useMemo, useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { LeadPushHub } from "./LeadPushHub";
import { appCache } from "@/hooks/useAppCache";
import UniversitiesView from "@/components/leadpush/UniversitiesView";
import UTMLinksView from "@/components/leadpush/UTMLinksView";
import UploadLeadsView from "@/components/leadpush/UploadLeadsView";
import UploadHistoryView from "@/components/leadpush/UploadHistoryView";
import ActiveTasksView from "@/components/leadpush/ActiveTasksView";
import MultiPushView from "@/components/leadpush/multipush/MultiPushView";
import PurgeUniversityCacheView from "@/components/leadpush/PurgeUniversityCacheView";
import LandingPagesView from "@/components/leadpush/LandingPagesView";
import LeadPushAdminDashboard from "@/components/leadpush/admin/LeadPushAdminDashboard";

interface LeadPushModuleProps {
  isAdmin: boolean;
  universities: any[];
  logs: any[];
  batches: any[];
  onUniversitiesChange: () => void;
  onAddUniversity: () => void;
  onEditUniversity: (uni: any) => void;
  onDuplicateUniversity: (uni: any) => Promise<void>;
  onDeleteUniversity: (id: string) => void;
  onBulkDeleteUniversities?: (ids: string[]) => void;
  onSelectUploadUniversity: (uni: any) => Promise<any>;
  selectedUploadUniversity: any | null;
  onBulkImport?: (configs: any[]) => void;
}

const USER_ALLOWED_LEAD_PUSH_VIEWS = new Set(["upload", "active-tasks", "history"]);

export function LeadPushModule({
  isAdmin,
  universities,
  logs,
  batches,
  onUniversitiesChange,
  onAddUniversity,
  onEditUniversity,
  onDuplicateUniversity,
  onDeleteUniversity,
  onBulkDeleteUniversities,
  onSelectUploadUniversity,
  selectedUploadUniversity,
  onBulkImport,
}: LeadPushModuleProps) {
  const location = useLocation();

  const { activeView } = useMemo(() => {
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts[0] === "lead-push" && parts[1]) {
      return { activeView: parts[1] };
    }
    return { activeView: "hub" };
  }, [location.pathname]);

  const alphabeticalUniversities = useMemo(() =>
    [...universities].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, {
      sensitivity: 'base', numeric: true,
    })), [universities]);

  useEffect(() => {
    if (activeView !== "hub") {
      appCache.setUniversitySubRoute(activeView);
    }
  }, [activeView]);

  const hubStats = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const totalLeadsToday = (batches || [])
      .filter((batch) => new Date(batch.created_at) >= today)
      .reduce((sum, batch) => sum + (batch.total_leads || 0), 0);

    const totalSuccess = (batches || []).reduce((sum, batch) => sum + (batch.success_count || 0), 0);
    const totalFailed = (batches || []).reduce(
      (sum, batch) => sum + (batch.fail_count || 0) + (batch.duplicate_count || 0),
      0,
    );
    const processed = totalSuccess + totalFailed;

    const pendingLeads = (batches || [])
      .filter((batch) => ["processing", "pending", "paused"].includes(batch.status))
      .reduce(
        (sum, batch) =>
          sum +
          Math.max(
            (batch.total_leads || 0) - (batch.success_count || 0) - (batch.fail_count || 0) - (batch.duplicate_count || 0),
            0,
          ),
        0,
      );

    return {
      totalUniversities: alphabeticalUniversities.length,
      totalLeadsToday,
      successRate: processed > 0 ? Math.round((totalSuccess / processed) * 100) : 0,
      pendingLeads,
    };
  }, [alphabeticalUniversities, batches]);

  if (!isAdmin && location.pathname.startsWith('/lead-push') && !USER_ALLOWED_LEAD_PUSH_VIEWS.has(activeView)) {
    return <Navigate to="/lead-push/upload" replace />;
  }

  switch (activeView) {
    case "universities":
      return (
        <UniversitiesView
          universities={alphabeticalUniversities}
          onAdd={onAddUniversity}
          onEdit={onEditUniversity}
          onDuplicate={onDuplicateUniversity}
          onDelete={onDeleteUniversity}
          onBulkDelete={onBulkDeleteUniversities}
          onRefresh={onUniversitiesChange}
          onBulkImport={onBulkImport}
        />
      );
    case "utm":
      return <UTMLinksView universities={alphabeticalUniversities} onRefresh={onUniversitiesChange} />;
    case "upload":
      return (
        <UploadLeadsView
          universities={alphabeticalUniversities}
          selectedUniversity={selectedUploadUniversity}
          onSelectUniversity={onSelectUploadUniversity}
          onRefreshUniversities={onUniversitiesChange}
        />
      );
    case "history":
      return <UploadHistoryView universities={alphabeticalUniversities} />;
    case "active-tasks":
      return <ActiveTasksView />;
    case "multi-push":
      return <MultiPushView universities={alphabeticalUniversities} />;
    case "landing-pages":
      return <LandingPagesView universities={alphabeticalUniversities} />;
    case "purge-cache":
      return <PurgeUniversityCacheView universities={alphabeticalUniversities} />;
    case "admin":
      return <LeadPushAdminDashboard />;
    case "hub":
    default:
      return <LeadPushHub stats={hubStats} isAdmin={isAdmin} />;
  }
}

export default memo(LeadPushModule);

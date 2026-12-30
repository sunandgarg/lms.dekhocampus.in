import { useState, useEffect, useRef } from "react";
import { RefreshCw, Clock, Zap, Save, ExternalLink, KeyRound, Lock, Gauge } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { api } from "@/integrations/api/client";
import { useToast } from "@/hooks/use-toast";
import { useAdminAuth } from "@/hooks/useAdminAuth";
import { appCache } from "@/hooks/useAppCache";

interface University {
  id: string;
  name: string;
  api_url: string;
  college_id: string;
  source: string;
  medium: string;
  campaign: string;
  leads_per_minute: number;
  leads_per_5_seconds?: number;
  api_type: string;
  publisher_panel_url?: string;
  publisher_id?: string;
  daily_lead_limit?: number | null;
  daily_pushed_count?: number;
  daily_count_reset_at?: string;
  pause_on_consecutive_errors?: boolean;
}

interface UniversityInfoPanelProps {
  university: University;
  onRateLimitUpdate: (newRate: number) => void;
}

interface RateLimitConfig {
  admin_locked: boolean;
  max_leads_per_minute: number;
}

// Module-level cache to avoid re-fetching admin config on every mount
let adminConfigCache: { config: RateLimitConfig | null; timestamp: number } | null = null;
const ADMIN_CACHE_TTL = 60000; // 1 min

export function UniversityInfoPanel({ university, onRateLimitUpdate }: UniversityInfoPanelProps) {
  const [leadsPerMinute, setLeadsPerMinute] = useState(university.leads_per_minute || 90);
  const [leadsPerFiveSeconds, setLeadsPerFiveSeconds] = useState(university.leads_per_5_seconds || 10);
  const [savedFiveSecondLimit, setSavedFiveSecondLimit] = useState(university.leads_per_5_seconds || 10);
  const [isSaving, setIsSaving] = useState(false);
  const [fiveSecondSaving, setFiveSecondSaving] = useState(false);
  const [adminConfig, setAdminConfig] = useState<RateLimitConfig | null>(null);
  const [dllInput, setDllInput] = useState<string>(
    university.daily_lead_limit != null ? String(university.daily_lead_limit) : "",
  );
  const [dllSaving, setDllSaving] = useState(false);
  const [pauseOnErrors, setPauseOnErrors] = useState(university.pause_on_consecutive_errors === true);
  const [pauseSaving, setPauseSaving] = useState(false);
  const [dllUsage, setDllUsage] = useState<{ count: number; limit: number | null }>({
    count: university.daily_pushed_count || 0,
    limit: university.daily_lead_limit ?? null,
  });
  const { toast } = useToast();
  const { isAdmin } = useAdminAuth();
  const onRateLimitUpdateRef = useRef(onRateLimitUpdate);
  onRateLimitUpdateRef.current = onRateLimitUpdate;

  // Cached university details can be ten minutes old after a page refresh.
  // Read the saved limits for this university directly before showing them.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await api
        .from("universities")
        .select("leads_per_minute, leads_per_5_seconds, daily_lead_limit, daily_pushed_count, daily_count_reset_at, pause_on_consecutive_errors")
        .eq("id", university.id)
        .maybeSingle();
      if (cancelled || !data) return;
      const savedRate = Number(data.leads_per_minute);
      if (Number.isInteger(savedRate) && savedRate >= 1 && savedRate <= 100) {
        setLeadsPerMinute(savedRate);
        onRateLimitUpdateRef.current(savedRate);
      }
      const savedFiveSecondRate = Number(data.leads_per_5_seconds);
      const fiveSecondRate = Number.isInteger(savedFiveSecondRate) && savedFiveSecondRate >= 1 && savedFiveSecondRate <= 100
        ? savedFiveSecondRate : 15;
      setLeadsPerFiveSeconds(fiveSecondRate);
      setSavedFiveSecondLimit(fiveSecondRate);
      const today = new Date().toISOString().slice(0, 10);
      const resetDate = (data.daily_count_reset_at || "").slice(0, 10);
      const count = resetDate === today ? (data.daily_pushed_count || 0) : 0;
      setDllUsage({ count, limit: data.daily_lead_limit ?? null });
      setDllInput(data.daily_lead_limit != null ? String(data.daily_lead_limit) : "");
      setPauseOnErrors(data.pause_on_consecutive_errors === true);
    })();
    return () => { cancelled = true; };
  }, [university.id]);


  // Sync state when university prop changes
  useEffect(() => {
    const rate = university.leads_per_minute || 90;
    setLeadsPerMinute(rate);
    setLeadsPerFiveSeconds(university.leads_per_5_seconds || 10);
    setSavedFiveSecondLimit(university.leads_per_5_seconds || 10);
    setPauseOnErrors(university.pause_on_consecutive_errors === true);
  }, [university.id, university.pause_on_consecutive_errors]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Use cache if fresh
      if (adminConfigCache && Date.now() - adminConfigCache.timestamp < ADMIN_CACHE_TTL) {
        const config = adminConfigCache.config;
        if (!cancelled && config) {
          setAdminConfig(config);
          if (config.admin_locked) {
            setLeadsPerMinute(config.max_leads_per_minute);
            onRateLimitUpdateRef.current(config.max_leads_per_minute);
          }
        }
        return;
      }

      const { data } = await api.from('app_settings').select('value').eq('key', 'rate_limit_config').maybeSingle();
      if (cancelled) return;
      let config: RateLimitConfig | null = null;
      if (data?.value) {
        try { config = JSON.parse(data.value); } catch { /* ignore */ }
      }
      adminConfigCache = { config, timestamp: Date.now() };
      if (config) {
        setAdminConfig(config);
        if (config.admin_locked) {
          setLeadsPerMinute(config.max_leads_per_minute);
          onRateLimitUpdateRef.current(config.max_leads_per_minute);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const isLocked = adminConfig?.admin_locked === true;
  const intervalMs = Math.round(60000 / leadsPerMinute);
  const intervalSeconds = (intervalMs / 1000).toFixed(1);
  const leadsPerHour = leadsPerMinute * 60;

  const handleSaveRateLimit = async () => {
    if (isLocked) return;
    setIsSaving(true);
    try {
      const response = await fetch('/api/university-limits', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ university_id: university.id, field: 'leads_per_minute', value: leadsPerMinute }) });
      const saved = await response.json();
      if (!response.ok) throw new Error(saved.error || 'Could not save rate limit');
      if (Number(saved.value) !== leadsPerMinute) throw new Error('The saved rate did not match. Please try again.');
      if (appCache.universities) appCache.setUniversities(appCache.universities.map((item) =>
        item.id === university.id ? { ...item, leads_per_minute: saved.value } : item));
      onRateLimitUpdate(saved.value);
      toast({ title: "Rate limit saved", description: `${saved.value} leads/min for ${university.name}` });
    } catch (error) {
      toast({ title: "Rate limit not saved", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveFiveSecondLimit = async () => {
    if (!isAdmin) return;
    setFiveSecondSaving(true);
    try {
      const response = await fetch('/api/university-limits', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ university_id: university.id, field: 'leads_per_5_seconds', value: leadsPerFiveSeconds }) });
      const saved = await response.json();
      if (!response.ok) throw new Error(saved.error || 'Could not save the 5-second limit');
      if (Number(saved.value) !== leadsPerFiveSeconds) throw new Error('The saved 5-second limit did not match. Please try again.');
      if (appCache.universities) appCache.setUniversities(appCache.universities.map((item) =>
        item.id === university.id ? { ...item, leads_per_5_seconds: saved.value } : item));
      setSavedFiveSecondLimit(Number(saved.value));
      toast({ title: '5-second limit saved', description: `${saved.value} leads per 5 seconds for ${university.name}` });
    } catch (error) {
      toast({ title: '5-second limit not saved', description: error instanceof Error ? error.message : String(error), variant: 'destructive' });
    } finally { setFiveSecondSaving(false); }
  };

  const handleSaveDLL = async () => {
    setDllSaving(true);
    try {
      const trimmed = dllInput.trim();
      const newLimit = trimmed === "" ? null : Number(trimmed);
      const response = await fetch('/api/university-limits', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ university_id: university.id, field: 'daily_lead_limit', value: newLimit }) });
      const saved = await response.json();
      if (!response.ok) throw new Error(saved.error || 'Could not save daily limit');
      if (saved.value !== newLimit) throw new Error('The saved daily limit did not match. Please try again.');
      if (appCache.universities) appCache.setUniversities(appCache.universities.map((item) =>
        item.id === university.id ? { ...item, daily_lead_limit: saved.value } : item));
      setDllUsage((u) => ({ ...u, limit: saved.value }));
      setDllInput(saved.value == null ? '' : String(saved.value));
      toast({
        title: "Daily limit saved",
        description: saved.value == null ? "Unlimited" : `${saved.value} leads/day`,
      });
    } catch (error) {
      toast({ title: "Daily limit not saved", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
    } finally {
      setDllSaving(false);
    }
  };

  const handlePauseSetting = async (enabled: boolean) => {
    setPauseSaving(true);
    try {
      const response = await fetch('/api/university-limits', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ university_id: university.id, field: 'pause_on_consecutive_errors', value: enabled }) });
      const saved = await response.json();
      if (!response.ok) throw new Error(saved.error || 'Could not save pause setting');
      if (saved.value !== enabled) throw new Error('The saved setting did not match. Please try again.');
      setPauseOnErrors(enabled);
      if (appCache.universities) appCache.setUniversities(appCache.universities.map((item) =>
        item.id === university.id ? { ...item, pause_on_consecutive_errors: enabled } : item));
      toast({ title: enabled ? '50-result pause enabled' : '50-result pause disabled',
        description: `Saved for ${university.name}` });
    } catch (error) {
      toast({ title: 'Pause setting not saved', description: error instanceof Error ? error.message : String(error), variant: 'destructive' });
    } finally { setPauseSaving(false); }
  };

  const dllPct = dllUsage.limit && dllUsage.limit > 0 ? Math.min(100, Math.round((dllUsage.count / dllUsage.limit) * 100)) : 0;



  return (
    <div className="space-y-6">
      {/* University Info Card */}
      {isAdmin && (
        <div className="card-elevated p-6">
          <h3 className="font-display text-lg font-bold text-foreground mb-4">{university.name}</h3>
          <div className="space-y-3">
            <div>
              <p className="text-xs text-muted-foreground mb-1">API Endpoint</p>
              <p className="text-sm text-foreground font-mono break-all">{university.api_url}</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-xs text-muted-foreground mb-1">Source</p>
                <p className="text-sm text-foreground font-medium">{university.source}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1">Medium</p>
                <p className="text-sm text-foreground font-medium">{university.medium}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Publisher Panel Info */}
      {(university.publisher_panel_url || university.publisher_id) && (
        <div className="card-elevated p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-500/10">
              <KeyRound className="h-5 w-5 text-blue-500" />
            </div>
            <div>
              <h4 className="font-medium text-foreground">Publisher Panel</h4>
              <p className="text-xs text-muted-foreground">Access your publisher account</p>
            </div>
          </div>
          {university.publisher_id && (
            <div className="mb-3">
              <p className="text-xs text-muted-foreground mb-1">Publisher ID</p>
              <p className="text-sm text-foreground font-mono">{university.publisher_id}</p>
            </div>
          )}
          {university.publisher_panel_url && (
            <a href={university.publisher_panel_url} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 transition-colors text-sm font-medium">
              <ExternalLink className="h-4 w-4" /> Open Publisher Panel
            </a>
          )}
        </div>
      )}

      {/* Rate Limiting Card */}
      <div className="card-elevated p-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
            {isLocked ? <Lock className="h-5 w-5 text-amber-500" /> : <RefreshCw className="h-5 w-5 text-primary" />}
          </div>
          <div>
            <h4 className="font-medium text-foreground">Rate Limiting</h4>
            <p className="text-xs text-muted-foreground">
              {isLocked
                ? `Set by admin: ${adminConfig!.max_leads_per_minute} leads/min (locked)`
                : 'Control lead processing speed (1-100 leads/min)'}
            </p>
          </div>
        </div>

        {isLocked && (
          <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 mb-4 flex items-center gap-2">
            <Lock className="h-4 w-4 text-amber-500 shrink-0" />
            <p className="text-sm text-foreground">
              Rate limit is <strong>locked by admin</strong> at <strong className="text-primary">{adminConfig!.max_leads_per_minute} leads/min</strong>. Contact admin to change.
            </p>
          </div>
        )}

        <div className="mb-4">
          <div className="flex items-center justify-between mb-3">
            <label className="text-sm font-medium text-foreground">Leads per Minute</label>
            <span className="font-display text-2xl font-bold text-primary">{leadsPerMinute}</span>
          </div>
          <Slider
            value={[leadsPerMinute]}
            onValueChange={(val) => !isLocked && setLeadsPerMinute(val[0])}
            min={1}
            max={isLocked ? adminConfig!.max_leads_per_minute : 100}
            step={1}
            className="w-full"
            disabled={isLocked}
          />
          <div className="flex justify-between text-xs text-muted-foreground mt-2">
            <span>1 (slowest)</span><span>25</span><span>50</span><span>75</span><span>100 (fastest)</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 mb-4">
          <div className="flex items-center gap-2 p-3 rounded-lg bg-accent/50">
            <Clock className="h-4 w-4 text-primary" />
            <div>
              <p className="text-xs text-muted-foreground">Interval</p>
              <p className="font-medium text-foreground">{intervalSeconds}s</p>
              <p className="text-xs text-muted-foreground">between leads</p>
            </div>
          </div>
          <div className="flex items-center gap-2 p-3 rounded-lg bg-accent/50">
            <Zap className="h-4 w-4 text-primary" />
            <div>
              <p className="text-xs text-muted-foreground">Throughput</p>
              <p className="font-medium text-foreground">{leadsPerHour.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground">leads/hour</p>
            </div>
          </div>
        </div>

        <div className="p-3 rounded-lg bg-primary/5 border border-primary/20 mb-4">
          <p className="text-xs text-foreground">
            <span className="font-medium">How it works:</span> At{" "}
            <span className="font-bold text-primary">{leadsPerMinute} leads/min</span>, 200 leads complete in ~
            <span className="font-bold text-primary">{Math.ceil(200 / leadsPerMinute)} min</span>. This is the default
            for new runs; choose the rate for each push before it starts.
          </p>
        </div>

        {!isLocked && leadsPerMinute !== university.leads_per_minute && (
          <button onClick={handleSaveRateLimit} disabled={isSaving} className="btn-primary w-full flex items-center justify-center gap-2">
            <Save className="h-4 w-4" />
            {isSaving ? "Saving..." : `Save Rate Limit (${leadsPerMinute}/min)`}
          </button>
        )}
        <div className="mt-5 border-t border-border pt-5">
          <div className="mb-3 flex items-center justify-between">
            <label className="text-sm font-medium text-foreground">Leads per 5 seconds</label>
            <span className="font-display text-2xl font-bold text-primary">{leadsPerFiveSeconds}</span>
          </div>
          <Slider aria-label="Leads per 5 seconds" value={[leadsPerFiveSeconds]}
            onValueChange={(value) => { if (isAdmin) setLeadsPerFiveSeconds(value[0]); }}
            min={1} max={100} step={1} disabled={!isAdmin} />
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>1</span><span>25</span><span>50</span><span>75</span><span>100</span>
          </div>
          <p className="mt-3 text-sm font-medium">{Number((leadsPerFiveSeconds / 5).toFixed(1))} leads/sec equivalent · 5-second limit</p>
          {!isAdmin && <p className="mt-1 text-xs text-muted-foreground">Set by your administrator. Actual speed also depends on the per-minute limit and university response time.</p>}
          <p className="mt-3 text-xs text-muted-foreground">Shared across all batches sent to {university.name}. When full, the same lead waits and retries automatically. Default: 15.</p>
          {isAdmin && <button onClick={handleSaveFiveSecondLimit} disabled={fiveSecondSaving || leadsPerFiveSeconds === savedFiveSecondLimit}
            className="btn-primary mt-3 w-full flex items-center justify-center gap-2 disabled:opacity-50">
            <Save className="h-4 w-4" />{fiveSecondSaving ? 'Saving...' : `Save 5-second limit (${leadsPerFiveSeconds})`}
          </button>}
        </div>
      </div>

      {/* Daily Lead Limit Card */}
      {isAdmin && (
        <div className="card-elevated p-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h4 className="font-medium text-foreground">Pause after 50 failed or duplicate leads</h4>
              <p className="mt-1 text-xs text-muted-foreground">Only for {university.name}. Turn off to keep processing after 50 consecutive failed or duplicate results. Daily limit pauses still apply.</p>
            </div>
            <Switch checked={pauseOnErrors} onCheckedChange={handlePauseSetting} disabled={pauseSaving}
              aria-label={`Pause ${university.name} after 50 failed or duplicate leads`} />
          </div>
        </div>
      )}

      <div className="card-elevated p-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/10">
            <Gauge className="h-5 w-5 text-amber-500" />
          </div>
          <div>
            <h4 className="font-medium text-foreground">Daily Lead Limit (DLL)</h4>
            <p className="text-xs text-muted-foreground">Cap how many leads can be pushed per calendar day. Leave blank for unlimited.</p>
          </div>
        </div>

        <div className="mb-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs text-muted-foreground">Today's usage</span>
            <span className="text-sm font-bold text-foreground">
              {dllUsage.count.toLocaleString()} / {dllUsage.limit == null ? "∞" : dllUsage.limit.toLocaleString()}
            </span>
          </div>
          {dllUsage.limit != null && (
            <div className="h-2 rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full transition-all ${dllPct >= 100 ? "bg-destructive" : dllPct >= 80 ? "bg-amber-500" : "bg-primary"}`}
                style={{ width: `${dllPct}%` }}
              />
            </div>
          )}
        </div>

        <div className="flex gap-2 items-end">
          <div className="flex-1">
            <label className="block text-xs font-medium text-foreground mb-1">Limit per day</label>
            <input
              type="number"
              min={1}
              value={dllInput}
              onChange={(e) => setDllInput(e.target.value)}
              placeholder="Unlimited"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none"
            />
          </div>
          <button onClick={handleSaveDLL} disabled={dllSaving} className="btn-primary flex items-center justify-center gap-2 px-4 py-2">
            <Save className="h-4 w-4" />
            {dllSaving ? "Saving..." : "Save"}
          </button>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          When the daily count reaches the limit, further pushes return <code>DLL_Blocked</code> until midnight.
        </p>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { LayoutDashboard, Users, Zap, Settings, Link2, ClipboardList, Plug, BotMessageSquare, Headset, Building2, ChevronDown, Table2 } from 'lucide-react';
import { useFeatureToggles } from '@/hooks/useFeatureToggles';
import logo from '@/assets/logo.png';

interface TabNavigationProps {
  activeTab: string;
  onTabChange: (tab: string) => void;
  isAdmin?: boolean;
}

const tabs = [
  { id: 'all-leads', label: 'All Leads', icon: ClipboardList, featureKey: 'lms' },
  { id: 'counsellor-sheets', label: 'Counsellor Sheets', icon: Table2, featureKey: 'lms' },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, featureKey: null },
  { id: 'crm', label: 'CRM', icon: Users, featureKey: 'crm' },
  { id: 'lead-push', label: 'Lead Push', icon: Zap, featureKey: 'lead_push' },
  { id: 'connections', label: 'Connections', icon: Plug, featureKey: 'connections' },
  { id: 'automation', label: 'Automation', icon: BotMessageSquare, featureKey: 'automation' },
  { id: 'url-shortener', label: 'URL Shortener', icon: Link2, featureKey: 'url_shortener' },
  { id: 'telecaller-mgmt', label: 'Telecaller', icon: Headset, featureKey: 'telecaller' },
  { id: 'uni-tracker', label: 'Uni Tracker', icon: Building2, featureKey: null, adminOnly: true },
  { id: 'settings', label: 'Settings', icon: Settings, featureKey: null },
];

export function TabNavigation({ activeTab, onTabChange, isAdmin = false }: TabNavigationProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { isFeatureEnabled } = useFeatureToggles();

  const getActiveTabId = () => {
    if (['universities', 'upload', 'history', 'logs'].includes(activeTab)) return 'lead-push';
    if (activeTab === 'marketing') return 'crm';
    return activeTab;
  };
  
  const currentTabId = getActiveTabId();
  const visibleTabs = tabs.filter(tab => {
    if (!isAdmin) return tab.id === 'all-leads' || tab.id === 'counsellor-sheets' || tab.id === 'lead-push';
    if (tab.adminOnly && !isAdmin) return false;
    // Admins always see all tabs; non-admins respect feature toggles
    if (!isAdmin && tab.featureKey && !isFeatureEnabled(tab.featureKey)) return false;
    return true;
  });
  const activeTabObj = visibleTabs.find(t => t.id === currentTabId) || visibleTabs[0];
  const ActiveIcon = activeTabObj?.icon || LayoutDashboard;

  return (
    <nav className="lms-nav" aria-label="Main navigation">
      <div className="lms-nav-desktop hidden h-full flex-col px-3 py-6 lg:flex">
        <div className="mb-9 flex items-center gap-3 px-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white p-1.5"><img src={logo} alt="" className="max-h-full max-w-full object-contain" /></span>
          <span><span className="block text-sm font-bold tracking-tight text-white">DekhoCampus</span><span className="block text-xs text-white/55">Lead workspace</span></span>
        </div>
        <p className="px-4 pb-3 text-[11px] font-bold uppercase tracking-[0.2em] text-white/40">Workspace</p>
        <div className="lms-nav-track flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = currentTabId === tab.id;
            
            return (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                data-active={isActive}
                aria-current={isActive ? 'page' : undefined}
                className="lms-nav-item flex min-h-11 shrink-0 items-center gap-3 px-4 py-2.5 text-left text-sm font-semibold"
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="mt-5 rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-white/65">
          <span className="mb-1 block font-semibold text-white">Your team workspace</span>
          Leads, delivery and follow-ups in one place.
        </div>
      </div>
      <div className="px-4 lg:hidden">
          <button
            onClick={() => setMobileOpen(!mobileOpen)}
            className="flex min-h-12 items-center justify-between w-full py-2 text-sm font-medium"
            aria-expanded={mobileOpen}
          >
            <div className="flex items-center gap-2">
              <ActiveIcon className="h-4 w-4 text-primary" />
              <span className="text-primary font-semibold">{activeTabObj?.label}</span>
            </div>
            <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${mobileOpen ? 'rotate-180' : ''}`} />
          </button>

          {mobileOpen && (
            <div className="grid grid-cols-2 gap-2 pb-3 sm:grid-cols-3">
              {visibleTabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = currentTabId === tab.id;
                
                return (
                  <button
                    key={tab.id}
                    onClick={() => {
                      onTabChange(tab.id);
                      setMobileOpen(false);
                    }}
                    className={`
                      flex min-h-12 items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition-colors
                      ${isActive 
                        ? 'bg-primary/10 text-primary' 
                        : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                      }
                    `}
                  >
                    <Icon className="h-4 w-4" />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          )}
      </div>
    </nav>
  );
}

import { memo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { CRMModuleHub } from './CRMModuleHub';
import { CRMIntake } from './CRMIntake';
import { LeadManagementModule } from './modules/LeadManagementModule';
import { MarketingAutomationModule } from './modules/MarketingAutomationModule';
import { WorkflowAutomationModule } from './modules/WorkflowAutomationModule';
import { ApplicationManagementModule } from './modules/ApplicationManagementModule';
import { AIFeaturesModule } from './modules/AIFeaturesModule';
import { AnalyticsReportingModule } from './modules/AnalyticsReportingModule';
import { PaymentBillingModule } from './modules/PaymentBillingModule';
import { OmnichannelCampaignHub } from './modules/OmnichannelCampaignHub';
import { CRMConfigSettings } from './modules/CRMConfigSettings';
import { FunnelCampaignModule } from './funnel/FunnelCampaignModule';

interface CRMModuleProps {
  universities: React.ComponentProps<typeof LeadManagementModule>['universities'];
}

export function CRMModule({ universities }: CRMModuleProps) {
  const { pathname } = useLocation();
  const [area, activeModule] = pathname.split('/').filter(Boolean);
  if (area !== 'crm') return null;
  if (!activeModule || activeModule === 'hub') return <CRMModuleHub />;

  const pages: Record<string, React.ReactNode> = {
    inbox: <CRMIntake />,
    'lead-management': <LeadManagementModule universities={universities} />,
    'marketing-automation': <MarketingAutomationModule />,
    'workflow-automation': <WorkflowAutomationModule />,
    'application-management': <ApplicationManagementModule />,
    'ai-features': <AIFeaturesModule />,
    'analytics-reporting': <AnalyticsReportingModule />,
    'payment-billing': <PaymentBillingModule />,
    omnichannel: <OmnichannelCampaignHub />,
    'funnel-campaigns': <FunnelCampaignModule />,
    'crm-settings': <CRMConfigSettings />,
    config: <CRMConfigSettings />,
    'mobile-app': <CRMModuleHub mobile />,
  };
  return (
    <>
      <nav aria-label="CRM navigation" className="mx-auto max-w-6xl px-3 py-3 sm:px-6">
        <Link to="/crm" className="inline-flex min-h-9 items-center gap-2 rounded-md px-1 text-sm font-medium hover:underline focus-visible:outline focus-visible:outline-2">
          <ArrowLeft size={16} aria-hidden="true" /> CRM home
        </Link>
      </nav>
      {Object.prototype.hasOwnProperty.call(pages, activeModule) ? pages[activeModule] : <section className="mx-auto max-w-6xl px-3 py-5 sm:px-6">
        <h1 className="text-xl font-semibold">CRM page unavailable</h1>
        <p className="text-sm text-muted-foreground">Use CRM home to open a module.</p>
      </section>}
    </>
  );
}

export default memo(CRMModule);

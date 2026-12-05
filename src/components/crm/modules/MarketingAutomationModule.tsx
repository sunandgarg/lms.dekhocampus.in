import { Navigate, useLocation } from 'react-router-dom';
import { CampaignWorkspace } from '../campaigns/CampaignWorkspace';

export function MarketingAutomationModule() {
  const section = useLocation().pathname.split('/')[3];
  if (section === 'workflows') return <Navigate replace to="/crm/workflow-automation" />;
  if (section === 'leads') return <Navigate replace to="/crm/lead-management" />;
  const view = ['integrations', 'channels', 'settings'].includes(section) ? 'providers'
    : ['analytics', 'dashboard'].includes(section) ? 'report'
    : section === 'sequences' ? 'sequences' : 'campaigns';
  return <CampaignWorkspace kind="marketing" view={view} />;
}

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { DashboardTab } from './DashboardTab';
import { CampaignPerformanceDashboard } from './CampaignPerformanceDashboard';
export function DashboardHome() {
  const [view,setView]=useState('campaigns');
  return <div className="container mx-auto px-4 py-6"><div className="flex gap-2 mb-6"><Button variant={view==='campaigns'?'default':'outline'} onClick={()=>setView('campaigns')}>Campaigns & spend</Button><Button variant={view==='delivery'?'default':'outline'} onClick={()=>setView('delivery')}>Delivery operations</Button></div>{view==='campaigns'?<CampaignPerformanceDashboard/>:<DashboardTab/>}</div>;
}

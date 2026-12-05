import { memo, useState, useMemo, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { DropdownMenu, DropdownMenuContent, DropdownMenuCheckboxItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  ArrowLeft, Plus, Search, LayoutGrid, List, ChevronDown, SlidersHorizontal, Users, Loader2
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { LeadDetailPanel } from '../contacts/LeadDetailPanel';
import { TasksView } from '../tasks/TasksView';
import { ActivitiesView } from '../activities/ActivitiesView';
import { TeamManagement } from '../team/TeamManagement';
import { LeadCaptureView } from '../leads/LeadCaptureView';
import { BulkLeadImport } from '../leads/BulkLeadImport';
import { LeadExport } from '../leads/LeadExport';

const leadSections = [
  { label: 'Leads', path: 'contacts' }, { label: 'Follow-ups', path: 'tasks' }, { label: 'Activity', path: 'activity' },
  { label: 'Team', path: 'team' }, { label: 'Capture forms', path: 'forms' }, { label: 'Import', path: 'import' },
  { label: 'Export', path: 'export' },
];
const DEFAULT_SOURCES = ['Facebook Lead Ads', 'Google Ads', 'Meta Ads', 'Organic', 'Walk-in', 'Referral', 'Website', 'WhatsApp'];

const ALL_COLUMNS = [
  { key: 'name', label: 'Name', default: true },
  { key: 'mobile', label: 'Mobile', default: true },
  { key: 'email', label: 'Email', default: true },
  { key: 'source', label: 'Source', default: true },
  { key: 'stage', label: 'Stage', default: true },
  { key: 'score', label: 'Score', default: true },
  { key: 'course', label: 'Course', default: false },
  { key: 'city', label: 'City', default: false },
  { key: 'counselor', label: 'Counselor', default: true },
  { key: 'createdAt', label: 'Created', default: false },
];

const stageColors: Record<string, string> = {
  'Inquiry': 'bg-blue-500/10 text-blue-600 border-blue-500/20',
  'Follow-up': 'bg-amber-500/10 text-amber-600 border-amber-500/20',
  'Application': 'bg-purple-500/10 text-purple-600 border-purple-500/20',
  'Enrolled': 'bg-green-500/10 text-green-600 border-green-500/20',
  'Lost': 'bg-red-500/10 text-red-600 border-red-500/20',
};

interface LeadManagementModuleProps {
  universities?: any[];
}

export function LeadManagementModule({ universities = [] }: LeadManagementModuleProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<'table' | 'kanban'>('table');
  const [searchTerm, setSearchTerm] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [stageFilter, setStageFilter] = useState('all');
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
  const [visibleColumns, setVisibleColumns] = useState<Set<string>>(new Set(ALL_COLUMNS.filter(c => c.default).map(c => c.key)));
  const [showAddLead, setShowAddLead] = useState(false);
  const section = leadSections.find(item => location.pathname.endsWith('/' + item.path))?.label || 'Leads';
  const [page, setPage] = useState(0);
  const [details, setDetails] = useState<string | null>(null);
  const [bulk, setBulk] = useState<'stage' | 'assign' | null>(null);
  const [bulkValue, setBulkValue] = useState('');
  const [draggedLead, setDraggedLead] = useState<string | null>(null);

  // New lead form state
  const [newLead, setNewLead] = useState({ name: '', mobile: '', email: '', source: '', course: '', city: '' });

  // Fetch pipeline stages
  const { data: stages = [] } = useQuery({
    queryKey: ['pipeline-stages-lead-mgmt'],
    queryFn: async () => {
      const { data, error } = await api.from('pipeline_stages').select('*').order('sort_order');
      if (error) throw error;
      return data;
    },
  });

  const { data: options } = useQuery({
    queryKey: ['crm-lead-options'],
    queryFn: async () => {
      const { data, error } = await api.functions.invoke('crm-lead-ops', { body: { action: 'options' } });
      if (error) throw error;
      return data;
    },
  });
  const configuredSources: string[] = options?.configured_sources || DEFAULT_SOURCES;
  const sources: string[] = [...new Set<string>([...configuredSources, ...(options?.sources || [])])];
  const filterSearch = searchTerm.trim().replace(/[,%_]/g, ' ').slice(0, 100);
  useEffect(() => { setPage(0); setSelectedLeads(new Set()); }, [filterSearch, sourceFilter, stageFilter]);

  const { data: listing, isFetching, isError, refetch } = useQuery({
    queryKey: ['crm-leads-management', page, filterSearch, sourceFilter, stageFilter],
    queryFn: async () => {
      let query = api.from('crm_contacts').select('*', { count: 'exact' })
        .order('created_at', { ascending: false }).order('id', { ascending: false }).range(page * 50, page * 50 + 49);
      if (filterSearch) query = query.or(['name', 'email', 'mobile', 'course', 'city'].map(field => `${field}.ilike.%${filterSearch.toLowerCase()}%`).join(','));
      if (sourceFilter !== 'all') query = query.eq('source', sourceFilter);
      if (stageFilter !== 'all') query = query.eq('stage_id', stageFilter);
      const { data, count, error } = await query;
      if (error) throw error;
      return { contacts: data || [], total: count || 0 };
    },
  });
  const contacts = listing?.contacts || [];
  const stageMap = useMemo(() => Object.fromEntries(stages.map(stage => [stage.id, stage.name])), [stages]);
  const members: Array<{ id: string; full_name: string }> = options?.members || [];
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['crm-leads-management'] });
    queryClient.invalidateQueries({ queryKey: ['crm-lead-options'] });
  };

  // Lead freshness helper (2026 SLA feature)
  const getLeadFreshness = (createdAt: string) => {
    const hours = (Date.now() - new Date(createdAt).getTime()) / 3600000;
    if (hours < 1) return { label: 'Hot', color: 'bg-red-500/10 text-red-600 border-red-500/20' };
    if (hours < 24) return { label: 'Fresh', color: 'bg-green-500/10 text-green-600 border-green-500/20' };
    if (hours < 72) return { label: 'Warm', color: 'bg-amber-500/10 text-amber-600 border-amber-500/20' };
    return { label: 'Aging', color: 'bg-muted text-muted-foreground' };
  };

  // Map contacts to lead format
  const leads = useMemo(() => contacts.map(c => ({
    id: c.id,
    name: c.name,
    email: c.email || '',
    mobile: c.mobile,
    source: c.source || 'Unknown',
    stage: stageMap[c.stage_id] || 'Unassigned',
    stageId: c.stage_id,
    score: c.lead_score || 0,
    course: c.course || '',
    city: c.city || '',
    counselor: members.find(member => member.id === c.assigned_to)?.full_name || (c.assigned_to ? 'Assigned' : 'Unassigned'),
    createdAt: c.created_at ? new Date(c.created_at).toLocaleDateString() : '',
    rawCreatedAt: c.created_at || '',
    freshness: getLeadFreshness(c.created_at || new Date().toISOString()),
  })), [contacts, stageMap, members]);

  // Add lead mutation
  const addLeadMutation = useMutation({
    mutationFn: async () => {
      if (!newLead.name.trim() || !/^[+]?[0-9\s()-]{7,20}$/.test(newLead.mobile.trim())) throw new Error('Enter a name and valid mobile number');
      if (newLead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newLead.email.trim())) throw new Error('Enter a valid email address');
      const defaultStage = stages.find(s => s.is_default) || stages[0];
      const { data, error } = await api.functions.invoke('crm-lead-ops', { body: { action: 'create_contacts', rows: [{
        ...newLead, stage_id: defaultStage?.id || null,
      }] } });
      if (error) throw error;
      if (!data.created) throw new Error('A lead with these contact details already exists');
    },
    onSuccess: () => {
      refresh();
      toast({ title: 'Lead Added', description: 'New lead created successfully' });
      setShowAddLead(false);
      setNewLead({ name: '', mobile: '', email: '', source: '', course: '', city: '' });
    },
    onError: (err: any) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const change = useMutation({
    mutationFn: async (body: { action: 'stage' | 'assign'; ids: string[]; value: string | null }) => {
      const { data, error } = await api.functions.invoke('crm-lead-ops', { body });
      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      refresh();
      setBulk(null);
      setSelectedLeads(new Set());
      toast({ title: `${data.updated} lead${data.updated === 1 ? '' : 's'} updated` });
    },
    onError: error => toast({ title: 'Could not update leads', description: error.message, variant: 'destructive' }),
  });
  const toggleColumn = (key: string) => setVisibleColumns(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });
  const toggleSelectLead = (id: string) => setSelectedLeads(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allSelected = leads.length > 0 && leads.every(lead => selectedLeads.has(lead.id));
  const toggleSelectAll = () => setSelectedLeads(allSelected ? new Set() : new Set(leads.map(lead => lead.id)));
  const getScoreColor = (score: number) => score >= 70 ? 'text-green-500' : score >= 40 ? 'text-amber-500' : 'text-muted-foreground';
  const boardStages = [{ id: '', name: 'Unassigned' }, ...stages];
  const total = listing?.total || 0;
  const goToPage = (next: number) => { setPage(next); setSelectedLeads(new Set()); };

  return (
    <div className="container mx-auto px-4 py-6">
      <div className="mb-6">
        <Button variant="ghost" size="sm" onClick={() => navigate('/crm')} className="mb-3 -ml-2 text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4 mr-1" /> Back to CRM Hub
        </Button>
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2"><Users className="h-6 w-6 text-blue-500" /> Lead management</h1>
            <p className="text-muted-foreground">Track enquiries, counsellor ownership and admissions progress.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => setShowAddLead(true)} className="gap-1"><Plus className="h-3.5 w-3.5" /> Add Lead</Button>
          </div>
        </div>
      </div>

      <nav aria-label="Lead management" className="mb-5 flex flex-wrap gap-2 border-b pb-3">
        {leadSections.map(item => <Button key={item.path} size="sm"
          variant={section === item.label ? 'secondary' : 'ghost'} aria-pressed={section === item.label}
          onClick={() => navigate('/crm/lead-management/' + item.path)}>{item.label}</Button>)}
      </nav>
      {section === 'Follow-ups' && <TasksView />}
      {section === 'Activity' && <ActivitiesView />}
      {section === 'Team' && <TeamManagement />}
      {section === 'Import' && <BulkLeadImport universities={universities} stages={stages} onImportComplete={refresh} />}
      {section === 'Export' && <LeadExport universities={universities} stages={stages} />}
      {section === 'Capture forms' && <LeadCaptureView universities={universities} />}
      {section === 'Leads' && <>
      <div className="flex gap-3 mb-4 flex-wrap items-center">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input aria-label="Search leads" placeholder="Search name, email, phone, course or city" className="pl-9" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
        </div>
        <Select value={sourceFilter} onValueChange={setSourceFilter}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Source" /></SelectTrigger>
          <SelectContent><SelectItem value="all">All Sources</SelectItem>{sources.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={stageFilter} onValueChange={setStageFilter}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Stage" /></SelectTrigger>
          <SelectContent><SelectItem value="all">All Stages</SelectItem>{stages.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
        </Select>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="gap-1"><SlidersHorizontal className="h-3.5 w-3.5" /> Columns <ChevronDown className="h-3 w-3" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {ALL_COLUMNS.map(col => <DropdownMenuCheckboxItem key={col.key} checked={visibleColumns.has(col.key)} onCheckedChange={() => toggleColumn(col.key)}>{col.label}</DropdownMenuCheckboxItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex border rounded-lg overflow-hidden">
          <Button variant={viewMode === 'table' ? 'default' : 'ghost'} size="sm" className="rounded-none" aria-label="Table view" onClick={() => setViewMode('table')}><List className="h-4 w-4" /></Button>
          <Button variant={viewMode === 'kanban' ? 'default' : 'ghost'} size="sm" className="rounded-none" aria-label="Board view" onClick={() => setViewMode('kanban')}><LayoutGrid className="h-4 w-4" /></Button>
        </div>
      </div>

      {selectedLeads.size > 0 && (
        <div className="bg-primary/10 border border-primary/20 rounded-lg p-3 mb-4 flex items-center justify-between">
          <span className="text-sm font-medium">{selectedLeads.size} leads selected</span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => { setBulkValue(''); setBulk('assign'); }}>Assign</Button>
            <Button size="sm" variant="outline" onClick={() => { setBulkValue(''); setBulk('stage'); }}>Change stage</Button>
          </div>
        </div>
      )}

      {isError ? <div role="alert" className="flex items-center gap-3 p-4 text-destructive">Lead list could not load. <Button variant="outline" onClick={() => refetch()}>Try again</Button></div> : isFetching ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : viewMode === 'table' ? (
        <Card><CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b bg-muted/30">
                <th className="p-3 w-10"><Checkbox aria-label="Select all leads on this page" checked={allSelected} onCheckedChange={toggleSelectAll} /></th>
                {ALL_COLUMNS.filter(c => visibleColumns.has(c.key)).map(col => <th key={col.key} className="text-left p-3 font-medium text-muted-foreground whitespace-nowrap">{col.label}</th>)}
                <th className="text-right p-3 font-medium text-muted-foreground">Quick Actions</th>
              </tr></thead>
              <tbody>
                {leads.map(lead => (
                  <tr key={lead.id} className="border-b hover:bg-muted/20">
                    <td className="p-3"><Checkbox aria-label={`Select ${lead.name}`} checked={selectedLeads.has(lead.id)} onCheckedChange={() => toggleSelectLead(lead.id)} /></td>
                    {visibleColumns.has('name') && <td className="p-3"><div className="flex items-center gap-2"><Button variant="link" className="h-auto p-0 text-left font-medium" onClick={() => setDetails(lead.id)}>{lead.name}</Button><Badge className={cn("text-[10px] px-1.5 py-0", lead.freshness.color)}>{lead.freshness.label}</Badge></div></td>}
                    {visibleColumns.has('mobile') && <td className="p-3 font-mono text-xs">{lead.mobile}</td>}
                    {visibleColumns.has('email') && <td className="p-3 text-xs">{lead.email}</td>}
                    {visibleColumns.has('source') && <td className="p-3"><Badge variant="secondary" className="text-xs">{lead.source}</Badge></td>}
                    {visibleColumns.has('stage') && <td className="p-3"><Badge className={cn("text-xs", stageColors[lead.stage] || 'bg-muted text-muted-foreground')}>{lead.stage}</Badge></td>}
                    {visibleColumns.has('score') && <td className="p-3"><span className={cn("font-bold", getScoreColor(lead.score))}>{lead.score}</span></td>}
                    {visibleColumns.has('course') && <td className="p-3 text-xs">{lead.course}</td>}
                    {visibleColumns.has('city') && <td className="p-3 text-xs">{lead.city}</td>}
                    {visibleColumns.has('counselor') && <td className="p-3 text-xs">{lead.counselor}</td>}
                    {visibleColumns.has('createdAt') && <td className="p-3 text-xs">{lead.createdAt}</td>}
                    <td className="p-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setDetails(lead.id)}>Open lead</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!leads.length && <p className="p-6 text-center text-sm text-muted-foreground">No leads match your filters.</p>}
        </CardContent></Card>
      ) : (
        <div className="flex gap-4 overflow-x-auto pb-4">
          {boardStages.map(stage => {
            const stageLeads = leads.filter(l => stage.id ? l.stageId === stage.id : !stageMap[l.stageId]);
            return (
              <div key={stage.id} className="min-w-[240px] flex-1" onDragOver={event => event.preventDefault()} onDrop={() => {
                  if (draggedLead && !change.isPending) change.mutate({ action: 'stage', ids: [draggedLead], value: stage.id || null });
                  setDraggedLead(null);
                }}>
                <div className="flex items-center gap-2 mb-3">
                  <Badge className={cn("text-xs", stageColors[stage.name] || 'bg-muted text-muted-foreground')}>{stage.name}</Badge>
                  <span className="text-xs text-muted-foreground">{stageLeads.length}</span>
                </div>
                <div className="space-y-2 min-h-[200px] bg-muted/20 rounded-lg p-2">
                  {stageLeads.map(lead => (
                    <Card key={lead.id} className="cursor-grab active:cursor-grabbing hover:shadow-md transition-shadow" draggable onDragStart={() => setDraggedLead(lead.id)} onDragEnd={() => setDraggedLead(null)}>
                      <CardContent className="p-3">
                        <div className="flex items-start justify-between mb-2">
                          <div>
                            <Button size="sm" variant="link" className="h-auto p-0 text-left" onClick={() => setDetails(lead.id)}>{lead.name}</Button>
                            <p className="text-xs text-muted-foreground">{lead.course} • {lead.city}</p>
                          </div>
                          <span className={cn("text-xs font-bold", getScoreColor(lead.score))}>{lead.score}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <Badge variant="secondary" className="text-[10px]">{lead.source}</Badge>
                          <Select value={lead.stageId || 'none'} onValueChange={value => change.mutate({ action: 'stage', ids: [lead.id], value: value === 'none' ? null : value })}>
                            <SelectTrigger className="h-7 w-28 text-xs" aria-label={`Move ${lead.name}`}><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="none">Unassigned</SelectItem>{stages.map(stage => <SelectItem key={stage.id} value={stage.id}>{stage.name}</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                  {stageLeads.length === 0 && <p className="text-xs text-muted-foreground text-center py-8">No leads</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{total ? `${page * 50 + 1}–${Math.min((page + 1) * 50, total)} of ${total.toLocaleString()} leads` : '0 leads'}</p>
        <div className="flex gap-2"><Button variant="outline" size="sm" disabled={page === 0 || isFetching} onClick={() => goToPage(page - 1)}>Previous</Button>
          <Button variant="outline" size="sm" disabled={(page + 1) * 50 >= total || isFetching} onClick={() => goToPage(page + 1)}>Next</Button></div>
      </div></>}
      {details && <LeadDetailPanel key={details} contactId={details} stages={stages} universities={universities} onClose={() => setDetails(null)} onUpdate={refresh} />}
      <Sheet open={!!bulk} onOpenChange={open => { if (!open) setBulk(null); }}>
        <SheetContent>
          <SheetHeader><SheetTitle>{bulk === 'assign' ? 'Assign counsellor' : 'Change stage'}</SheetTitle>
            <SheetDescription>{selectedLeads.size} selected leads on this page</SheetDescription></SheetHeader>
          <div className="mt-5 space-y-3">
            <Select value={bulkValue} onValueChange={setBulkValue}>
              <SelectTrigger aria-label={bulk === 'assign' ? 'Counsellor' : 'Stage'}><SelectValue placeholder="Choose a destination" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Unassigned</SelectItem>
                {bulk === 'assign' ? members.map(member => <SelectItem key={member.id} value={member.id}>{member.full_name}</SelectItem>)
                  : stages.map(stage => <SelectItem key={stage.id} value={stage.id}>{stage.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button disabled={!bulkValue || change.isPending} onClick={() => bulk && change.mutate({ action: bulk, ids: [...selectedLeads], value: bulkValue === 'none' ? null : bulkValue })}>
              {change.isPending ? 'Applying…' : 'Apply to selected leads'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={showAddLead} onOpenChange={setShowAddLead}>
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Add New Lead</SheetTitle>
            <SheetDescription>Enter lead details to add to the pipeline</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 mt-6">
            <div><Label>Full Name *</Label><Input placeholder="Enter name" value={newLead.name} onChange={e => setNewLead(p => ({ ...p, name: e.target.value }))} /></div>
            <div><Label>Mobile *</Label><Input placeholder="+91 9876543210" value={newLead.mobile} onChange={e => setNewLead(p => ({ ...p, mobile: e.target.value }))} /></div>
            <div><Label>Email</Label><Input placeholder="email@example.com" type="email" value={newLead.email} onChange={e => setNewLead(p => ({ ...p, email: e.target.value }))} /></div>
            <div><Label>Source</Label>
              <Select value={newLead.source} onValueChange={v => setNewLead(p => ({ ...p, source: v }))}>
                <SelectTrigger><SelectValue placeholder="Select source" /></SelectTrigger>
                <SelectContent>{configuredSources.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Course</Label><Input placeholder="MBA, B.Tech, etc." value={newLead.course} onChange={e => setNewLead(p => ({ ...p, course: e.target.value }))} /></div>
            <div><Label>City</Label><Input placeholder="City name" value={newLead.city} onChange={e => setNewLead(p => ({ ...p, city: e.target.value }))} /></div>
            <Button className="w-full mt-4" onClick={() => addLeadMutation.mutate()} disabled={addLeadMutation.isPending}>
              {addLeadMutation.isPending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Adding...</> : 'Add Lead'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

export default memo(LeadManagementModule);

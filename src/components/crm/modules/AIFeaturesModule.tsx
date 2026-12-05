import { useState, memo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/integrations/api/client';
import { 
  ArrowLeft, 
  Bot, 
  MessageSquare, 
  BarChart3,
  Sparkles,
  PhoneCall,
  Users,
  Zap,
  Brain,
  Target,
  Loader2,
  RefreshCw
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { Textarea } from '@/components/ui/textarea';

// Sub-tabs for AI Features
const AI_TABS = [
  { id: 'overview', label: 'Overview', icon: Sparkles },
  { id: 'lead-scoring', label: 'Lead Scoring', icon: Target },
  { id: 'call-analysis', label: 'Call Analysis', icon: BarChart3 },
  { id: 'email-generator', label: 'Email Drafts', icon: MessageSquare },
  { id: 'predictions', label: 'Follow-up Queue', icon: Brain },
];

// AI Lead Scoring Component
const LeadScoringTab = memo(() => {
  const { toast } = useToast();
  const [isScoring, setIsScoring] = useState(false);
  const queryClient = useQueryClient();

  // Fetch contacts for scoring
  const { data: contacts = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['crm-contacts-for-scoring'],
    queryFn: async () => {
      const { data, error } = await api
        .from('crm_contacts')
        .select('id,name,mobile,email,city,state,course,source,lead_score,lead_quality')
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      return data;
    },
  });

  const scoreRecentLeads = async () => {
    if (isScoring || !contacts.length) return;
    setIsScoring(true);
    let saved = 0;
    try {
      for (const contact of contacts) {
        const { data, error } = await api.functions.invoke('ai-gateway', {
          body: { action: 'score_lead', data: { lead: contact } },
        });
        if (error || !data?.success) throw error || new Error('Scoring did not return a result');
        const { data: row, error: saveError } = await api.from('crm_contacts').update({
          lead_score: data.score, lead_quality: data.quality, lead_score_updated_at: new Date().toISOString(),
        }).eq('id', contact.id).select('id').single();
        if (saveError || !row) throw saveError || new Error('The contact is no longer available');
        saved++;
      }
      toast({ title: `Saved scores for ${saved} leads` });
    } catch (error) {
      toast({ title: `Saved ${saved} of ${contacts.length} scores`, description: error instanceof Error ? error.message : 'Could not score the remaining leads', variant: 'destructive' });
    } finally {
      await Promise.all(['crm-contacts-for-scoring', 'ai-overview-scored', 'crm-leads-management', 'crm-report'].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] })));
      setIsScoring(false);
    }
  };

  const scoredLeads = contacts.filter(c => c.lead_score != null);
  const hotLeads = contacts.filter(c => c.lead_quality === 'hot').length;
  const warmLeads = contacts.filter(c => c.lead_quality === 'warm').length;
  const coldLeads = contacts.filter(c => c.lead_quality === 'cold').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Lead Scoring</h3>
          <p className="text-sm text-muted-foreground">
            Apply rule-based scores to the 50 most recent CRM leads.
          </p>
        </div>
        <Button onClick={scoreRecentLeads} disabled={isScoring || isLoading || isError || !contacts.length}>
          {isScoring ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Scoring...
            </>
          ) : (
            <>
              <RefreshCw className="h-4 w-4 mr-2" />
              Score recent leads
            </>
          )}
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-3xl font-bold">{contacts.length}</p>
            <p className="text-sm text-muted-foreground">Recent leads</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-3xl font-bold text-red-500">{hotLeads}</p>
            <p className="text-sm text-muted-foreground">Hot Leads</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-3xl font-bold text-yellow-500">{warmLeads}</p>
            <p className="text-sm text-muted-foreground">Warm Leads</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <p className="text-3xl font-bold text-blue-500">{coldLeads}</p>
            <p className="text-sm text-muted-foreground">Cold Leads</p>
          </CardContent>
        </Card>
      </div>

      {/* Lead List */}
      <Card>
        <CardHeader>
          <CardTitle>Scored Leads</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-center py-8 text-muted-foreground">Loading...</div>
          ) : isError ? (
            <p role="alert" className="text-sm text-destructive">Could not load leads. <Button variant="link" onClick={() => refetch()}>Retry</Button></p>
          ) : scoredLeads.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              No leads scored yet. Click "Score recent leads" to start.
            </div>
          ) : (
            <div className="space-y-3">
              {scoredLeads.map((lead) => (
                <div key={lead.id} className="flex items-center justify-between p-3 border rounded-lg">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                      {lead.name?.charAt(0) || 'L'}
                    </div>
                    <div>
                      <p className="font-medium">{lead.name}</p>
                      <p className="text-sm text-muted-foreground">{lead.email || lead.mobile}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <p className="text-lg font-bold">{lead.lead_score}</p>
                      <Badge variant={
                        lead.lead_quality === 'hot' ? 'destructive' :
                        lead.lead_quality === 'warm' ? 'default' : 'secondary'
                      }>
                        {lead.lead_quality}
                      </Badge>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
});

LeadScoringTab.displayName = 'LeadScoringTab';

// Call Analysis Component
const CallAnalysisTab = memo(() => {
  const { toast } = useToast();
  const [transcript, setTranscript] = useState('');
  const [duration, setDuration] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<any>(null);

  const handleAnalyze = async () => {
    if (!transcript.trim()) {
      toast({ title: 'Please enter a call transcript', variant: 'destructive' });
      return;
    }

    if (duration && (!Number.isInteger(Number(duration)) || Number(duration) < 1 || Number(duration) > 14400)) {
      toast({ title: 'Enter a call length from 1 to 14,400 seconds', variant: 'destructive' });
      return;
    }
    setIsAnalyzing(true);
    setAnalysis(null);
    try {
      const { data, error } = await api.functions.invoke('ai-gateway', {
        body: {
          action: 'analyze_call',
          data: { transcript, ...(duration ? { duration: Number(duration) } : {}) },
        },
      });

      if (error) throw error;
      setAnalysis(data.analysis);
      toast({ title: 'Analysis Complete' });
    } catch (error) {
      toast({ title: 'Error analyzing call', variant: 'destructive' });
    } finally {
      setIsAnalyzing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold">Call Analysis</h3>
        <p className="text-sm text-muted-foreground">
          Find keyword signals in a transcript and review the suggested follow-up.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Call Transcript</CardTitle>
            <CardDescription>
              Paste or type the call conversation
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Textarea
              placeholder="Enter call transcript here...&#10;&#10;Example:&#10;Counselor: Hello, this is [Name] from [University]. Am I speaking with [Student]?&#10;Student: Yes, speaking.&#10;Counselor: I wanted to discuss our MBA program that you showed interest in..."
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              className="min-h-[200px]" aria-label="Call transcript" maxLength={20000}
            />
            <label className="grid gap-1 text-sm font-medium">Call length in seconds (optional)
              <Input type="number" min={1} max={14400} value={duration} onChange={(event) => setDuration(event.target.value)} />
            </label>
            <Button onClick={handleAnalyze} disabled={isAnalyzing || !transcript.trim()} className="w-full">
              {isAnalyzing ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Analyzing...
                </>
              ) : (
                <>
                  <Brain className="h-4 w-4 mr-2" />
                  Analyze Call
                </>
              )}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Analysis Results</CardTitle>
          </CardHeader>
          <CardContent>
            {analysis ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
                  <span>Sentiment</span>
                  <Badge variant={
                    analysis.sentiment === 'positive' ? 'default' :
                    analysis.sentiment === 'negative' ? 'destructive' : 'secondary'
                  }>
                    {analysis.sentiment}
                  </Badge>
                </div>
                <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
                  <span>Outcome</span>
                  <Badge variant="outline">{analysis.outcome?.replace(/_/g, ' ')}</Badge>
                </div>
                <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
                  <span>Positive Signals</span>
                  <span className="font-bold text-green-500">{analysis.positive_signals}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
                  <span>Negative Signals</span>
                  <span className="font-bold text-red-500">{analysis.negative_signals}</span>
                </div>
                {duration && <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
                  <span>Length category</span>
                  <Badge>{analysis.duration_quality}</Badge>
                </div>}
                <div className="p-3 bg-primary/10 rounded-lg">
                  <p className="text-sm font-medium mb-1">Suggested Next Action:</p>
                  <p className="text-sm">{analysis.suggested_next_action}</p>
                </div>
              </div>
            ) : (
              <div className="text-center py-12 text-muted-foreground">
                <Brain className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Enter a transcript and click analyze</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
});

CallAnalysisTab.displayName = 'CallAnalysisTab';

// Email Generator Component
const EmailGeneratorTab = memo(() => {
  const { toast } = useToast();
  const [templateType, setTemplateType] = useState('welcome');
  const [leadName, setLeadName] = useState('');
  const [course, setCourse] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedEmail, setGeneratedEmail] = useState<{ subject: string; content: string } | null>(null);

  const templateTypes = [
    { id: 'welcome', label: 'Welcome Email' },
    { id: 'follow_up', label: 'Follow-up' },
    { id: 'reminder', label: 'Application Reminder' },
    { id: 'callback', label: 'Callback Request' },
  ];

  const handleGenerate = async () => {
    setIsGenerating(true);
    try {
      const { data, error } = await api.functions.invoke('ai-gateway', {
        body: {
          action: 'generate_email',
          data: {
            template_type: templateType,
            lead: { name: leadName || 'Student', course: course },
          },
        },
      });

      if (error) throw error;
      setGeneratedEmail({ subject: data.subject, content: data.content });
      toast({ title: 'Email Generated' });
    } catch (error) {
      toast({ title: 'Error generating email', variant: 'destructive' });
    } finally {
      setIsGenerating(false);
    }
  };

  const copyEmail = async () => {
    if (generatedEmail) {
      try {
        await navigator.clipboard.writeText(`Subject: ${generatedEmail.subject}\n\n${generatedEmail.content}`);
        toast({ title: 'Copied to clipboard' });
      } catch {
        toast({ title: 'Could not copy the draft', description: 'Select and copy the draft text.', variant: 'destructive' });
      }
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold">Email Drafts</h3>
        <p className="text-sm text-muted-foreground">
          Personalize a template for a counsellor to review.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Generate Email</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-sm font-medium">Template Type</label>
              <div className="grid grid-cols-2 gap-2 mt-2">
                {templateTypes.map((t) => (
                  <Button
                    key={t.id}
                    variant={templateType === t.id ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setTemplateType(t.id)}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <Label className="text-sm font-medium">Lead Name (optional)</Label>
              <Input
                placeholder="Enter lead name"
                value={leadName}
                onChange={(e) => setLeadName(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label className="text-sm font-medium">Course/Program (optional)</Label>
              <Input
                placeholder="e.g., MBA, BBA"
                value={course}
                onChange={(e) => setCourse(e.target.value)}
                className="mt-1"
              />
            </div>
            <Button onClick={handleGenerate} disabled={isGenerating} className="w-full">
              {isGenerating ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Generating...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4 mr-2" />
                  Generate Email
                </>
              )}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Generated Email</CardTitle>
            {generatedEmail && (
              <Button variant="outline" size="sm" onClick={copyEmail}>
                Copy
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {generatedEmail ? (
              <div className="space-y-3">
                <div className="p-3 bg-muted rounded-lg">
                  <p className="text-xs text-muted-foreground">Subject</p>
                  <Input aria-label="Email subject" value={generatedEmail.subject} onChange={(event) => setGeneratedEmail({ ...generatedEmail, subject: event.target.value })} />
                </div>
                <div className="p-3 bg-muted rounded-lg">
                  <p className="text-xs text-muted-foreground mb-2">Body</p>
                  <Textarea aria-label="Email body" rows={9} value={generatedEmail.content} onChange={(event) => setGeneratedEmail({ ...generatedEmail, content: event.target.value })} />
                </div>
              </div>
            ) : (
              <div className="text-center py-12 text-muted-foreground">
                <MessageSquare className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Select a template and generate</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
});

EmailGeneratorTab.displayName = 'EmailGeneratorTab';

const FollowUpQueue = memo(() => {
  const contacts = useQuery({
    queryKey: ['crm-assistant-follow-ups'],
    queryFn: async () => {
      const { data, error } = await api.from('crm_contacts')
        .select('id,name,course,next_follow_up,last_contacted_at,pipeline_stages(name)')
        .not('next_follow_up', 'is', null)
        .lte('next_follow_up', new Date().toISOString())
        .order('next_follow_up')
        .limit(200);
      if (error) throw error;
      return data || [];
    },
  });
  const open = (contacts.data || []).filter((lead) => !['Enrolled', 'Lost'].includes(lead.pipeline_stages?.name)).slice(0, 50);
  const formatTime = (value: string) => new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div><CardTitle>Follow-ups due</CardTitle><CardDescription className="mt-2">Up to 50 open leads with overdue follow-ups, earliest first. Times are IST.</CardDescription></div>
        <Button variant="outline" size="sm" onClick={() => contacts.refetch()} disabled={contacts.isFetching}><RefreshCw className="mr-2 size-4" /> Refresh</Button>
      </CardHeader>
      <CardContent>
        {contacts.isLoading ? <p role="status" className="text-muted-foreground">Loading follow-ups…</p>
          : contacts.isError ? <p role="alert" className="text-destructive">Could not load follow-ups.</p>
          : !open.length ? <p className="text-sm text-muted-foreground">No overdue follow-ups in the current queue.</p>
          : <ul className="divide-y">
            {open.map((lead) => <li key={lead.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
              <div><p className="font-medium">{lead.name}</p><p className="text-muted-foreground">{lead.course || 'Course unspecified'} · {lead.pipeline_stages?.name || 'Stage unspecified'}</p></div>
              <div><p>{formatTime(lead.next_follow_up)}</p><p className="text-muted-foreground">{lead.last_contacted_at ? `Last contacted ${formatTime(lead.last_contacted_at)}` : 'No contact logged'}</p></div>
            </li>)}
          </ul>}
      </CardContent>
    </Card>
  );
});

FollowUpQueue.displayName = 'FollowUpQueue';

// Overview Tab
const OverviewTab = memo(({ onSelect }: { onSelect: (tab: string) => void }) => {
  const scored = useQuery({
    queryKey: ['ai-overview-scored'],
    queryFn: async () => {
      const { count, error } = await api
        .from('crm_contacts')
        .select('id', { count: 'exact', head: true })
        .not('lead_score', 'is', null)
        .gt('lead_score', 0);
      if (error) throw error;
      return count || 0;
    },
  });

  const activities = useQuery({
    queryKey: ['ai-overview-activities'],
    queryFn: async () => {
      const { count, error } = await api
        .from('crm_activities')
        .select('id', { count: 'exact', head: true })
        .eq('type', 'call');
      if (error) throw error;
      return count || 0;
    },
  });

  const contacts = useQuery({
    queryKey: ['ai-overview-contacts'],
    queryFn: async () => {
      const { count, error } = await api
        .from('crm_contacts')
        .select('id', { count: 'exact', head: true });
      if (error) throw error;
      return count || 0;
    },
  });

  const scoredCount = scored.data || 0;
  const activitiesCount = activities.data || 0;
  const totalContacts = contacts.data || 0;
  const summaryFailed = scored.isError || activities.isError || contacts.isError;
  const summaryLoading = scored.isLoading || activities.isLoading || contacts.isLoading;
  const aiStats = [
    { label: 'Call Activities', value: activitiesCount.toLocaleString(), icon: PhoneCall, color: 'text-blue-500' },
    { label: 'Leads Scored', value: scoredCount.toLocaleString(), icon: Target, color: 'text-green-500' },
    { label: 'Total Contacts', value: totalContacts.toLocaleString(), icon: Users, color: 'text-purple-500' },
    { label: 'Score Coverage', value: totalContacts > 0 ? `${Math.round((scoredCount / totalContacts) * 100)}%` : '0%', icon: Brain, color: 'text-orange-500' },
  ];

  return (
    <div className="space-y-6">
      {summaryFailed && <p role="alert" className="text-sm text-destructive">Could not load assistant totals. <Button variant="link" onClick={() => { scored.refetch(); activities.refetch(); contacts.refetch(); }}>Retry</Button></p>}
      {summaryLoading && <p role="status" className="text-sm text-muted-foreground">Loading assistant totals…</p>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {!summaryFailed && !summaryLoading && aiStats.map((stat, idx) => {
          const Icon = stat.icon;
          return (
            <Card key={idx}>
              <CardContent className="p-6">
                <div className="flex items-center gap-3">
                  <div className={cn("p-2 rounded-lg bg-muted", stat.color)}>
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="flex-1">
                    <p className="text-sm text-muted-foreground">{stat.label}</p>
                    <div className="flex items-end justify-between mt-1">
                      <span className="text-2xl font-bold">{stat.value}</span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-primary" />
            CRM Assistant
          </CardTitle>
          <CardDescription>
            Counsellor tools powered by CRM records, scoring rules and templates.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Button variant="outline" className="h-auto py-4 flex-col gap-2" onClick={() => onSelect('lead-scoring')}>
              <Target className="h-5 w-5" />
              <span className="text-sm">Lead Scoring</span>
            </Button>
            <Button variant="outline" className="h-auto py-4 flex-col gap-2" onClick={() => onSelect('call-analysis')}>
              <BarChart3 className="h-5 w-5" />
              <span className="text-sm">Call Analysis</span>
            </Button>
            <Button variant="outline" className="h-auto py-4 flex-col gap-2" onClick={() => onSelect('email-generator')}>
              <MessageSquare className="h-5 w-5" />
              <span className="text-sm">Email Generator</span>
            </Button>
            <Button variant="outline" className="h-auto py-4 flex-col gap-2" onClick={() => onSelect('predictions')}>
              <Brain className="h-5 w-5" />
              <span className="text-sm">Follow-up Queue</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
});

OverviewTab.displayName = 'OverviewTab';

// Main Component
export function AIFeaturesModule() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('overview');

  const handleBack = () => {
    navigate('/crm');
  };

  return (
    <div className="container mx-auto px-4 py-6">
      <div className="mb-6">
        <Button 
          variant="ghost" 
          size="sm" 
          onClick={handleBack}
          className="mb-3 -ml-2 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4 mr-1" />
          Back to CRM Hub
        </Button>
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <Bot className="h-6 w-6 text-purple-500" />
          AI Features
        </h1>
        <p className="text-muted-foreground">
          Score recent leads, review call signals, draft emails and find follow-ups that are due.
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        <TabsList className="bg-card border border-border p-1 h-auto flex-wrap">
          {AI_TABS.map((tab) => {
            const Icon = tab.icon;
            return (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                className="flex items-center gap-2 px-4 py-2.5 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </TabsTrigger>
            );
          })}
        </TabsList>

        <TabsContent value="overview">
          <OverviewTab onSelect={setActiveTab} />
        </TabsContent>

        <TabsContent value="lead-scoring">
          <LeadScoringTab />
        </TabsContent>

        <TabsContent value="call-analysis">
          <CallAnalysisTab />
        </TabsContent>

        <TabsContent value="email-generator">
          <EmailGeneratorTab />
        </TabsContent>

        <TabsContent value="predictions">
          <FollowUpQueue />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default memo(AIFeaturesModule);

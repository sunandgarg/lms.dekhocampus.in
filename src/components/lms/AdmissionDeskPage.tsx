import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { CounsellorEntryPanel } from './CounsellorEntryPanel';

export function AdmissionDeskPage() {
  return <section className="mx-auto max-w-[1400px] px-4 py-5 md:px-8">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Admission Desk</h1>
        <p className="mt-1 text-sm text-muted-foreground">Enter a student, choose colleges, and see each university’s response.</p>
      </div>
      <Link to="/counsellor-sheets" className="inline-flex min-h-10 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium hover:bg-muted/50">
        View assigned leads <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
    <CounsellorEntryPanel />
  </section>;
}

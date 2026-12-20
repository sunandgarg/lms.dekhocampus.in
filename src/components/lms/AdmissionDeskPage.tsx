import { CounsellorEntryPanel } from './CounsellorEntryPanel';

export function AdmissionDeskPage() {
  return <section className="mx-auto max-w-[1400px] px-4 py-5 md:px-8">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Pronto</h1>
        <p className="mt-1 text-sm text-muted-foreground">Enter a student, choose colleges, and see each university’s response.</p>
      </div>

    </div>
    <CounsellorEntryPanel />
  </section>;
}

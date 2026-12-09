import { useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export const MISSING_VALUE = '__missing__';

export function LeadFilterChoice({ label, value, options, onChange, allValue = 'all' }: {
  label: string; value: string; options: string[]; onChange: (value: string) => void; allValue?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matches = options.filter((option) => option.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const choose = (next: string) => { onChange(next); setOpen(false); setQuery(''); };
  return <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery(''); }}>
    <PopoverTrigger asChild><Button type="button" variant="outline" role="combobox" aria-label={`Filter by ${label.toLowerCase()}`}
      aria-expanded={open} className="w-full justify-between gap-2 font-normal">
      <span className="truncate">{value === allValue ? `All ${label.toLowerCase()}` : value === MISSING_VALUE ? `${label} not provided` : value}</span>
      <ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
    </Button></PopoverTrigger>
    <PopoverContent align="start" className="w-[min(90vw,340px)] p-2">
      <div className="relative mb-2"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input autoFocus aria-label={`Search ${label.toLowerCase()}`} value={query} onChange={(event) => setQuery(event.target.value)} className="pl-9" placeholder={`Search ${label.toLowerCase()}…`} /></div>
      <div className="max-h-64 overflow-y-auto" aria-label={label}>
        {[[allValue, `All ${label.toLowerCase()}`], [MISSING_VALUE, 'Not provided'], ...matches.slice(0, 100).map((option) => [option, option])].map(([option, title]) =>
          <button key={option} type="button" aria-pressed={value === option} onClick={() => choose(option)}
            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted">
            <span className="min-w-0 break-words">{title}</span>{value === option && <Check className="h-4 w-4 shrink-0 text-primary" />}
          </button>)}
        {!matches.length && query && <p className="px-2 py-3 text-sm text-muted-foreground">No matching values</p>}
        {matches.length > 100 && <p className="px-2 py-2 text-xs text-muted-foreground">Showing 100 of {matches.length}. Type more to narrow.</p>}
      </div>
    </PopoverContent>
  </Popover>;
}

export type ReportRange = { from: string; to: string };
export type Period = 'Today' | 'Yesterday' | 'Last 7 days' | 'Current totals' | ReportRange;

const dayMs = 86_400_000;
const offsetIST = 330 * 60_000;

export function indiaToday(now = Date.now()): string {
  return new Date(now + offsetIST).toISOString().slice(0, 10);
}

export function reportRange(period: Period, today: string): ReportRange | null {
  if (typeof period !== 'string') return period;
  if (period === 'Current totals') return null;
  const earlier = (days: number) => new Date(Date.parse(today) - days * dayMs).toISOString().slice(0, 10);
  if (period === 'Yesterday') {
    const yesterday = earlier(1);
    return { from: yesterday, to: yesterday };
  }
  return { from: period === 'Last 7 days' ? earlier(6) : today, to: today };
}

export function dateError({ from, to }: ReportRange, today: string): string {
  const valid = (value: string) => /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
  if (!valid(from) || !valid(to)) return 'Choose both dates.';
  if (from > to) return 'The start date must come before or on the end date.';
  if (to > today) return 'Choose today or an earlier date.';
  return '';
}

const RESULT_PAGE_SIZE = 1000;
const RESULT_OVERLAP = 20;

export function batchPreviewRanges(
  sameBatch: boolean,
  fetchedCount: number,
  visibleCount: number,
): Array<[number, number]> {
  if (sameBatch && fetchedCount >= visibleCount) return [];
  const start = sameBatch ? Math.max(0, fetchedCount - RESULT_OVERLAP) : 0;
  const ranges: Array<[number, number]> = [];
  for (let from = start; from < visibleCount; from += RESULT_PAGE_SIZE) {
    ranges.push([from, Math.min(from + RESULT_PAGE_SIZE, visibleCount) - 1]);
  }
  return ranges;
}

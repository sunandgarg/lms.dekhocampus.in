// Fetch metadata in bounded requests; never present a silently truncated list.
export async function fetchBatchPages(makeQuery) {
  const rows = new Map();
  const pageSize = 500;
  for (let offset = 0; offset <= 100000; offset += pageSize) {
    const { data, error } = await makeQuery().range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const row of data || []) rows.set(row.id, row);
    if ((data || []).length < pageSize) return [...rows.values()];
  }
  throw new Error('Too much history to load. Narrow the date range and try again.');
}

export function historyDate(batch, basis = 'activity') {
  return basis === 'upload' ? batch.created_at : (batch.scheduled_at || batch.completed_at || batch.created_at);
}

export function matchesHistoryWindow(batch, basis, from, to) {
  const within = value => { const date = new Date(value).getTime(); return Number.isFinite(date) && date >= from && date <= to; };
  return within(historyDate(batch, basis)) || (basis !== 'upload' && within(batch.created_at));
}

export function pendingOnHistoryDay(batch, to) {
  return Boolean(batch.scheduled_at) && new Date(batch.scheduled_at).getTime() > to
    && new Date(batch.created_at).getTime() <= to;
}

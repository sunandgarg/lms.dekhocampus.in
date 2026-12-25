import { partnerResponseSummary } from './access.mjs';

export function prontoOrigin(batch = {}) {
  const name = String(batch.file_name || '');
  if (name.startsWith('Generic Push:')) return 'Automation / inbound route';
  if (name.startsWith('Retry of ')) return 'Lead retry';
  if (batch.scheduled_at) return 'Scheduled Lead Push';
  if (name === 'Pronto manual entry') return 'Pronto';
  if (name === 'All Leads selection') return 'All Leads / Pronto';
  if (batch.execution_mode || name) return 'Lead Push';
  return 'Earlier delivery';
}

export function summarizeProntoHistory(universityIds, history) {
  return universityIds.map(universityId => {
    const rows = history.filter(row => row.data.university_id === universityId);
    // A later duplicate or failure must never hide an earlier acceptance.
    const chosen = rows.find(row => String(row.data.status).toLowerCase() === 'success') ||
      rows.find(row => String(row.data.status).toLowerCase() === 'duplicate') || rows[0];
    const describe = row => ({
      status: row.data.status,
      message: partnerResponseSummary(row.data.api_response || ''),
      occurred_at: row.data.created_at || row.created_at || null,
      origin: prontoOrigin(row.batch || {}),
    });
    return { university_id: universityId, ...(chosen ? describe(chosen) : {
      status: 'Not attempted', message: 'No earlier result for this university.', occurred_at: null, origin: null,
    }), latest_result: chosen && chosen !== rows[0] ? describe(rows[0]) : null };
  });
}

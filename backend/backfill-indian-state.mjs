import mysql from 'mysql2/promise';
import { normalizeIndianState } from './indian-state.mjs';

const db = await mysql.createConnection({
  host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'lms',
  password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'lms',
});

let lastId = '';
let checked = 0;
let corrected = 0;
const dryRun = process.argv.includes('--dry-run');
const changes = new Map();
try {
  while (true) {
    const [rows] = await db.execute(`SELECT id, data FROM lms_records
      WHERE collection = 'inbound_leads' AND id > ? ORDER BY id LIMIT 500`, [lastId]);
    if (!rows.length) break;
    for (const row of rows) {
      lastId = row.id;
      const lead = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      const extra = lead.extra_data || {};
      const submitted = String(extra.original_state || extra.state || extra.State || '').trim();
      const canonical = normalizeIndianState(submitted);
      checked++;
      if (!submitted || canonical === submitted || extra.state === canonical) continue;
      if (dryRun) changes.set(`${submitted} → ${canonical}`, (changes.get(`${submitted} → ${canonical}`) || 0) + 1);
      if (!dryRun) await db.execute(`UPDATE lms_records SET data = JSON_SET(data,
        '$.extra_data.state', ?, '$.extra_data.original_state', ?)
        WHERE collection = 'inbound_leads' AND id = ?`, [canonical, submitted, row.id]);
      corrected++;
    }
  }
  console.log(JSON.stringify({ dryRun, checked, corrected, ...(dryRun ? { changes: [...changes].sort((a, b) => b[1] - a[1]) } : {}) }));
} finally { await db.end(); }

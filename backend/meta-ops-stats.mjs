import { canUpload } from './access.mjs';
import { reportRange } from './university-delivery-report.mjs';
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const number = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;

// Read saved Meta snapshots only. Never expose account credentials, invoices,
// student records, other advertising providers or admin reporting controls.
export async function metaOpsStats(db, user, input) {
  if (!await canUpload(db, user)) throw Object.assign(new Error('Lead Push access required'), {status:403});
  reportRange(input.from, input.to);
  const [saved] = await db.execute(`SELECT data FROM lms_records WHERE collection='_meta_spend_daily'
    AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.day')) >= ? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.day')) <= ?`, [input.from,input.to]);
  const [syncRows] = await db.execute("SELECT data FROM lms_records WHERE collection='_meta_spend_sync' AND id='status'");
  const sync = parse(syncRows[0]?.data) || {};
  const campaigns = new Map();
  for (const record of saved) {
    const snapshot = parse(record.data);
    if (!snapshot || snapshot.day < input.from || snapshot.day > input.to) continue;
    for (const row of snapshot.campaigns || []) {
      const key = `${snapshot.account_id}:${row.campaign_id}:${row.currency}`;
      const entry = campaigns.get(key) || {account_id:String(snapshot.account_id),account_name:String(snapshot.account_name||''),campaign_id:String(row.campaign_id),campaign:String(row.campaign||''),currency:/^[A-Z]{3}$/.test(row.currency)?row.currency:'XXX',spend:0,impressions:0,clicks:0,meta_leads:0,leads_reported:true};
      entry.spend += number(row.spend); entry.impressions += number(row.impressions); entry.clicks += number(row.clicks);
      if(row.meta_leads !== null && row.meta_leads !== undefined){entry.meta_leads += number(row.meta_leads);}else{entry.leads_reported=false;}
      campaigns.set(key, entry);
    }
  }
  return {from:input.from,to:input.to,campaigns:[...campaigns.values()],last_synced_at:sync.last_success_at||null,
    accounts:Object.entries(sync.accounts||{}).map(([id,a])=>({id,name:String(a.name||id),last_synced_at:a.last_success_at||null})),
    needs_attention:sync.status!=='ok',alerts:(sync.errors||[]).map(e=>({account_name:String(sync.accounts?.[e.account_id]?.name||e.account_id||'Meta accounts'),reason:'Meta statistics sync needs attention. Ask an administrator to check the connection.'}))};
}

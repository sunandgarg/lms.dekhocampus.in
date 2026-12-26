import { createHash, randomUUID } from 'node:crypto';
import { isAdmin } from './access.mjs';
import { reportRange } from './university-delivery-report.mjs';
const PROFILES = '_campaign_reporting_profiles';
const COSTS = '_campaign_reporting_daily_costs';
const AUDIT = '_campaign_reporting_changes';
const KEY = /^(?:(?:google|microsoft):\d{1,18}:\d{1,30}|meta:\d{5,30}|local:[a-f0-9]{64}|manual:[a-f0-9-]{36})$/;
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const recordId = value => createHash('sha256').update(value).digest('hex').slice(0,32);
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
export function validateCampaignCost(input, today = new Date(Date.now()+19800000).toISOString().slice(0,10)) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Enter campaign details.');
  const g = input.g || `manual:${randomUUID()}`;
  const name = text(input.name, 160), channel = text(input.channel, 80);
  if (!KEY.test(g) || !name || !channel) fail('Choose a campaign, give it a name, and choose where you advertise.');
  if (!['paid','unpaid','unknown'].includes(input.kind)) fail('Choose paid, unpaid, or not sure.');
  const result = { g, name, channel, kind: input.kind };
  if (input.spend != null) {
    const {day, amount, currency} = input.spend;
    reportRange(day,day);
    if (day > today) fail('Enter actual spending for today or a past date.');
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(String(amount)) || !['INR','USD','GBP','EUR','AED'].includes(currency)) fail('Enter a valid amount with up to two decimal places and choose a currency.');
    if(input.kind !== 'paid') fail('Mark this as a paid campaign before adding spending.');
    result.spend = {day, amount:Math.round(Number(amount)*100)/100, currency};
  }
  return result;
}
export async function saveCampaignCost(db, user, input) {
  if (!isAdmin(user)) throw Object.assign(new Error('Admin access required'),{status:403});
  const value = validateCampaignCost(input);
  const profileId = recordId(value.g);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [old] = await connection.execute('SELECT data FROM lms_records WHERE collection=? AND id=? FOR UPDATE',[PROFILES,profileId]);
    const profile={g:value.g,name:value.name,channel:value.channel,kind:value.kind,updated_at:new Date().toISOString(),updated_by:user.id};
    await connection.execute('INSERT INTO lms_records(collection,id,data) VALUES(?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)',[PROFILES,profileId,JSON.stringify(profile)]);
    let previousSpend = null;
    if(value.spend) {
      const id=recordId(`${value.g}|${value.spend.day}`);
      const [previous]=await connection.execute('SELECT data FROM lms_records WHERE collection=? AND id=? FOR UPDATE',[COSTS,id]);
      previousSpend=previous[0]?parse(previous[0].data):null;
      const entry={...value.spend,g:value.g,updated_at:profile.updated_at,updated_by:user.id};
      await connection.execute('INSERT INTO lms_records(collection,id,data) VALUES(?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)',[COSTS,id,JSON.stringify(entry)]);
    }
    await connection.execute('INSERT INTO lms_records(collection,id,data) VALUES(?,?,?)',[AUDIT,randomUUID(),JSON.stringify({at:profile.updated_at,user_id:user.id,previous_profile:old[0]?parse(old[0].data):null,profile,previous_spend:previousSpend,spend:value.spend||null})]);
    await connection.commit(); return {ok:true,g:value.g};
  }catch(error){await connection.rollback();throw error;}finally{connection.release();}
}
export async function campaignCosts(db, from, to) {
  reportRange(from,to);
  const [profiles]=await db.execute('SELECT data FROM lms_records WHERE collection=?',[PROFILES]);
  const [entries]=await db.execute(`SELECT data FROM lms_records WHERE collection=? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.day')) >= ? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.day')) <= ?`,[COSTS,from,to]);
  return {profiles:profiles.map(r=>parse(r.data)),entries:entries.map(r=>{const {g,day,amount,currency}=parse(r.data);return {g,day,amount,currency};})};
}

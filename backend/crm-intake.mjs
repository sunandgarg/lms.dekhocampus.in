import { createHash } from 'node:crypto';
import { executeRecords } from './records.mjs';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 25;

function bad(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function intakeIdentity(lead) {
  const email = String(lead.email || '').trim().toLowerCase();
  const contactEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.slice(0, 254) : '';
  const digits = String(lead.mobile || '').replace(/\D/g, '');
  if (!contactEmail && digits.length < 7) return null;
  const mobile = digits.length >= 7 ? digits.slice(-10) : '';
  const hash = createHash('sha256').update(JSON.stringify(['crm-intake', contactEmail, mobile])).digest('hex');
  return { email: contactEmail, mobile, id: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}` };
}

export async function crmIntake(db, user, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('Invalid enquiry request');
  if (input.action === 'list') {
    const page = Number(input.page ?? 0);
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) bad('Invalid inbox page');
    const search = String(input.search || '').trim().slice(0, 100).replace(/[!%_]/g, '!$&');
    const match = search ? `AND CONCAT_WS(' ', l.record_email, l.record_mobile, l.data->>'$.name',
      l.data->>'$.source', l.data->>'$.campaign', l.data->>'$.course', l.data->>'$.city') LIKE ? ESCAPE '!'` : '';
    const [rows] = await db.execute(`SELECT l.id, l.created_at, l.data->>'$.name' AS name,
      l.data->>'$.source' AS source, l.data->>'$.campaign' AS campaign, l.data->>'$.course' AS course,
      l.data->>'$.city' AS city, saved.id IS NOT NULL AS imported
      FROM lms_records l LEFT JOIN lms_records saved ON saved.collection = 'crm_intake_links' AND saved.id = l.id
      WHERE l.collection = 'inbound_leads' AND NULLIF(l.data->>'$.deleted_at', 'null') IS NULL ${match}
      ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`, [
      ...(search ? [`%${search}%`] : []), PAGE_SIZE + 1, page * PAGE_SIZE,
    ]);
    return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
  }

  if (input.action !== 'import' || !Array.isArray(input.ids) || !input.ids.length ||
      input.ids.length > PAGE_SIZE || input.ids.some((id) => typeof id !== 'string' || !ID.test(id))) {
    bad('Select up to 25 enquiries');
  }
  const ids = [...new Set(input.ids.map((id) => id.toLowerCase()))].sort();
  const connection = await db.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.beginTransaction();
    const [{ data: stage }, [rows]] = await Promise.all([
      executeRecords(connection, { table: 'pipeline_stages', select: 'id', single: true,
        filters: [{ field: 'is_default', op: 'eq', value: true }] }),
      connection.execute(`SELECT id, data FROM lms_records WHERE collection = 'inbound_leads'
        AND id IN (${ids.map(() => '?').join(', ')}) AND NULLIF(data->>'$.deleted_at', 'null') IS NULL
        ORDER BY id FOR UPDATE`, ids),
    ]);
    const totals = { created: 0, linked: 0, alreadyImported: 0, unavailable: ids.length - rows.length };
    const enquiries = rows.map((row) => ({ ...row, identity: intakeIdentity(row.data) }));
    enquiries.sort((a, b) => (a.identity?.id || '').localeCompare(b.identity?.id || '') || a.id.localeCompare(b.id));
    for (const { id, data, identity } of enquiries) {
      if (!identity) { totals.unavailable++; continue; }
      const [existingLink] = await connection.execute(`SELECT id FROM lms_records
        WHERE collection = 'crm_intake_links' AND id = ?`, [id]);
      if (existingLink.length) { totals.alreadyImported++; continue; }
      const [contacts] = await connection.execute(`SELECT id FROM lms_records WHERE collection = 'crm_contacts'
        AND ${identity.email ? 'record_email = ?' : "COALESCE(record_email, '') IN ('', 'null')"}
        AND ${identity.mobile ? "RIGHT(REGEXP_REPLACE(record_mobile, '[^0-9]', ''), 10) = ?" : "COALESCE(record_mobile, '') IN ('', 'null')"}
        ORDER BY created_at, id LIMIT 1`, [identity.email, identity.mobile].filter(Boolean));
      const contactId = contacts[0]?.id || identity.id;
      if (!contacts.length) {
        const values = {
          id: contactId, name: String(data.name || 'Unnamed enquiry').slice(0, 255),
          email: identity.email || null, mobile: identity.mobile || null, city: data.city || null,
          state: data.extra_data?.state || null, course: data.course || null, source: data.source || null,
          stage_id: stage?.id || null, priority: 'medium',
          custom_fields: { inbound_enquiry_id: id, campaign: data.campaign || '', medium: data.extra_data?.attribution_medium || '' },
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        };
        await connection.execute(`INSERT INTO lms_records (collection, id, data)
          VALUES ('crm_contacts', ?, ?) ON DUPLICATE KEY UPDATE id = id`, [contactId, JSON.stringify(values)]);
        const [[contact]] = await connection.execute("SELECT data FROM lms_records WHERE collection = 'crm_contacts' AND id = ?", [contactId]);
        if (contact.data.custom_fields?.inbound_enquiry_id === id) totals.created++;
        else totals.linked++;
      } else totals.linked++;
      await connection.execute("INSERT INTO lms_records (collection, id, data) VALUES ('crm_intake_links', ?, ?)", [
        id, JSON.stringify({ id, contact_id: contactId, created_by: user.id }),
      ]);
      await executeRecords(connection, { table: 'crm_activities', action: 'insert', values: {
        contact_id: contactId, type: 'system', title: 'Enquiry added from CRM Inbox',
        description: [data.source, data.campaign].filter(Boolean).join(' · ').slice(0, 500) || null,
        created_by: user.id, metadata: { inbound_enquiry_id: id },
      } });
    }
    await connection.commit();
    return totals;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

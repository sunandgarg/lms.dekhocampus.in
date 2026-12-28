import { metaOpsStats } from './meta-ops-stats.mjs';
import { connectSearchAds, requestSearchSync, linkSearchCampaign, syncSearchAds } from './search-ads.mjs';
import { isTestLead, batchContainsTestLeads } from './test-leads.mjs';
import { routingSettings, runCounsellorRouting } from './counsellor-routing.mjs';
import { counsellorPushCsv, pushExportInput } from './counsellor-push-report.mjs';
import { syncMetaSpend } from './meta-spend-sync.mjs';
import { inboxRecords } from './inbox-read-cache.mjs';
import { saveCampaignCost } from './campaign-costs.mjs';
import { createServer } from 'node:http';
import { campaignResultLeads, campaignPerformance, connectMetaReporting } from './campaign-performance.mjs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { batchArchiveBaseName, saveSourceFile, streamBatchZip } from './archive.mjs';
import { clearSessionCookie, createSession, findLoginUser, sessionCookie, sessionUser, signOut, verifyPassword } from './auth.mjs';
import { executeRecords } from './records.mjs';
import { processLead, processLeadBatch } from './lead-processor.mjs';
import { resolveShortUrl } from './redirect.mjs';
import { manageUsers } from './admin-users.mjs';
import { receiveLead } from './inbound.mjs';
import { createGenericConnection, genericLeadRequest, listGenericConnections, receiveGenericLead, updateGenericConnection } from './generic-inbound.mjs';
import { processQueue, serverIp, verifyDomain } from './misc-functions.mjs';
import { prontoOnly, canCounsel, canUpload, isAdmin, partnerResponseSummary, requireOwnedBatch, userRecords } from './access.mjs';
import { hideLeads, prepareLeadDeletion } from './lead-visibility.mjs';
import { queueMatchingAutomations, queueSelectedLeads } from './all-leads-push.mjs';
import { batchReport, remainingLeadReport } from './report.mjs';
import { universityDeliveryReport, universityDeliveryCsv, reportRange } from './university-delivery-report.mjs';
import { maskContactData } from './mask-contact.mjs';
import { historyTransaction } from './history-details.mjs';
import { testApi, testCustomIntegration } from './test-integrations.mjs';
import { exportData, importData } from './db-transfer.mjs';
import { aiGateway } from './ai.mjs';
import { handleAdWebhook, verifyMeta } from './ad-webhooks.mjs';
import { receiveEmailEvents } from './email-webhook.mjs';
import { authorizeShortApi, shortAnalytics, shorten } from './short-api.mjs';
import { retryInboundDelivery, retryLeads, runAutoRetries, runLocationRetries } from './retry.mjs';
import { sourceReview } from './source-review.mjs';
import { counsellorSheet } from './counsellor-sheet.mjs';
import { counsellorDelivery } from './counsellor-delivery.mjs';
import { counsellorEntry } from './counsellor-entry.mjs';
import { updateUniversityLimits } from './university-limits.mjs';
import { recordLeadDownload } from './lead-downloads.mjs';
import { crmIntake } from './crm-intake.mjs';
import { crmAdmissions, crmAnalytics, crmFees } from './crm-admissions.mjs';
import { crmCampaigns, tickCrmCampaigns } from './crm-campaigns.mjs';
import { crmLeadOps, runCrmLeadWorkflows } from './crm-lead-ops.mjs';
import { getCrmCaptureForm, submitCrmCaptureForm } from './crm-public-form.mjs';
import { enqueueLeads, sealQueue, workQueue, recoverQueue, controlBatch, activateScheduledBatches } from './queue.mjs';
import { Readable } from 'node:stream';
import { isIP } from 'node:net';

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const loginAttempts = new Map();

function send(response, status, data, extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  response.end(JSON.stringify(data));
}

async function readBody(request, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error('Request body is too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(body) {
  try { return JSON.parse(body.toString('utf8')); }
  catch {
    const error = new Error('Invalid JSON');
    error.status = 400;
    throw error;
  }
}

async function readJson(request) { return parseJson(await readBody(request, MAX_JSON_BYTES)); }

function clientUser(user) {
  return {
    id: user.id,
    email: user.email,
    user_metadata: { full_name: user.full_name },
    role: user.role,
    is_approved: Boolean(user.is_approved),
  };
}

function sameOrigin(request, host) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === host; }
  catch { return false; }
}

function requestAddress(request) {
  const remote = request.socket.remoteAddress || '';
  const forwarded = request.headers['x-real-ip'];
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) && isIP(forwarded)
    ? forwarded : remote || 'unknown';
}

function checkRateLimit(address) {
  const now = Date.now();
  const attempts = (loginAttempts.get(address) || []).filter((time) => now - time < 15 * 60 * 1000);
  if (attempts.length >= 10) return false;
  attempts.push(now);
  loginAttempts.set(address, attempts);
  if (loginAttempts.size > 10000) {
    for (const [key, list] of loginAttempts) {
      if (list.every((time) => now - time >= 15 * 60 * 1000)) loginAttempts.delete(key);
    }
  }
  return true;
}

function requireAdmin(user) {
  if (!isAdmin(user)) {
    const error = new Error('Admin access required');
    error.status = 403;
    throw error;
  }
}

function checkBatchId(value) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value || '')) {
    const error = new Error('Invalid batch ID');
    error.status = 400;
    throw error;
  }
}

export function makeHandler({ db, s3, bucket, secureCookies = true, host = 'lms.dekhocampus.com' }) {
  let activeSourceUploads = 0;
  return async (request, response) => {
    try {
      const url = new URL(request.url, `http://${host}`);
      const method = request.method || 'GET';
      if (url.pathname === '/api/health' && method === 'GET') {
        await db.query('SELECT 1');
        return send(response, 200, { ok: true });
      }
      if (url.pathname === '/api/redirect/resolve' && method === 'GET') {
        const target = await resolveShortUrl(db, {
          code: url.searchParams.get('code'), header: url.searchParams.get('header'),
          userAgent: request.headers['user-agent'], referrer: request.headers.referer,
          ip: request.socket.remoteAddress,
        });
        return target ? send(response, 200, { original_url: target }) : send(response, 404, { error: 'Short URL not found' });
      }
      if (url.pathname === '/api/shorten' && method === 'POST') {
        const key = await authorizeShortApi(db, request.headers.authorization, 'create');
        return send(response, 200, await shorten(db, key, await readJson(request), host));
      }
      const analytics = /^\/api\/analytics\/([A-Za-z0-9]{3,64})$/.exec(url.pathname);
      if (analytics && method === 'GET') {
        const key = await authorizeShortApi(db, request.headers.authorization, 'read');
        return send(response, 200, await shortAnalytics(db, key, analytics[1]));
      }
      if (url.pathname === '/api/inbound/lead' && method === 'OPTIONS') {
        response.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '3600' });
        return response.end();
      }
      if (url.pathname === '/api/inbound/lead' && method === 'POST') {
        const authorization = request.headers.authorization || '';
        const bearerKey = authorization.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : '';
        const payload = await readJson(request);
        const result = await receiveLead({ db, s3, bucket, payload, bearerKey });
        return send(response, 200, result, { 'Access-Control-Allow-Origin': '*' });
      }
      if (url.pathname === '/api/inbound/generic-lead' && method === 'POST') {
        const { token, payload } = genericLeadRequest(request.headers.authorization, await readJson(request));
        return send(response, 202, await receiveGenericLead({ db, s3, bucket, token,
          payload, idempotencyKey: request.headers['idempotency-key'] }));
      }
      if (url.pathname === '/api/webhooks/meta-ads-webhook' && method === 'GET') {
        if (url.searchParams.get('hub.mode') !== 'subscribe') return send(response, 400, { error: 'Invalid verification mode' });
        const challenge = await verifyMeta(db, url.searchParams.get('hub.verify_token'), url.searchParams.get('hub.challenge'));
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return response.end(challenge);
      }
      const adWebhook = /^\/api\/webhooks\/(meta|google)-ads-webhook$/.exec(url.pathname);
      if (adWebhook && method === 'POST') {
        const rawBody = await readBody(request, MAX_JSON_BYTES);
        const result = await handleAdWebhook({ db, s3, bucket,
          platform: adWebhook[1] === 'meta' ? 'facebook' : 'google',
          key: url.searchParams.get('key'), payload: parseJson(rawBody), rawBody,
          signature: request.headers['x-hub-signature-256'] });
        return send(response, 200, result);
      }
      if (url.pathname === '/api/webhooks/netcore-email-webhook' && method === 'POST') {
        return send(response, 200, await receiveEmailEvents(db, url.searchParams.get('key'), await readJson(request)));
      }
      if (method !== 'GET' && !sameOrigin(request, host)) return send(response, 403, { error: 'Invalid request origin' });
      const captureForm = /^\/api\/crm\/public-forms\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (captureForm && method === 'GET') return send(response, 200, await getCrmCaptureForm(db, captureForm[1]));
      if (captureForm && method === 'POST') {
        const input = parseJson(await readBody(request, 48_000));
        return send(response, 201, await submitCrmCaptureForm(db, captureForm[1], input, requestAddress(request)));
      }
      if (url.pathname === '/api/auth/login' && method === 'POST') {
        if (!checkRateLimit(requestAddress(request))) return send(response, 429, { error: 'Too many login attempts' });
        const { email, password } = await readJson(request);
        const user = await findLoginUser(db, email);
        if (!user || !await verifyPassword(String(password || ''), user.password_hash) || !user.is_approved) {
          return send(response, 401, { error: 'Invalid email or password' });
        }
        const token = await createSession(db, user.id);
        await db.execute('UPDATE lms_users SET last_sign_in_at = NOW(3) WHERE id = ?', [user.id]);
        return send(response, 200, { user: clientUser(user) }, { 'Set-Cookie': sessionCookie(token, secureCookies) });
      }
      if (url.pathname === '/api/auth/logout' && method === 'POST') {
        await signOut(db, request);
        return send(response, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(secureCookies) });
      }

      const user = await sessionUser(db, request);
      if (!user || !user.is_approved) return send(response, 401, { error: 'Sign in required' });
      if (url.pathname === '/api/auth/me' && method === 'GET') return send(response, 200, { user: clientUser(user) });

      if (await prontoOnly(db, user) && !['/api/counsellor-entry', '/api/records', '/api/rpc/has_role', '/api/rpc/is_user_approved'].includes(url.pathname)) return send(response, 403, { error: 'Pronto access only' });

      if (url.pathname === '/api/analytics/meta-stats' && method === 'GET') {
        return send(response, 200, await metaOpsStats(db, user, Object.fromEntries(url.searchParams)));
      }

      if (url.pathname === '/api/analytics/campaign-result-leads' && method === 'GET') {
        requireAdmin(user);
        return send(response, 200, await campaignResultLeads(db, user, Object.fromEntries(url.searchParams)));
      }
      if (url.pathname === '/api/analytics/campaign-performance' && method === 'GET') {
        requireAdmin(user);
        return send(response, 200, await campaignPerformance(db, user, Object.fromEntries(url.searchParams)));
      }
      if (url.pathname === '/api/analytics/campaign-costs' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await saveCampaignCost(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/analytics/search-ads' && method === 'POST') {
        requireAdmin(user);
        const input=await readJson(request);
        return send(response,200,await (input.action==='sync'?requestSearchSync:input.action==='link'?linkSearchCampaign:connectSearchAds)(db,user,input));
      }
      if (url.pathname === '/api/analytics/meta-reporting' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await connectMetaReporting(db, user, await readJson(request)));
      }

      if (url.pathname === '/api/functions/crm-intake' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await crmIntake(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/functions/crm-lead-ops' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await crmLeadOps(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/functions/crm-admissions' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await crmAdmissions(db, user, await readJson(request), { s3, bucket }));
      }
      if (url.pathname === '/api/functions/crm-analytics' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await crmAnalytics(db, await readJson(request)));
      }
      if (url.pathname === '/api/functions/crm-fees' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await crmFees(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/crm/campaigns' && ['GET', 'POST'].includes(method)) {
        requireAdmin(user);
        const input = method === 'GET' ? Object.fromEntries(url.searchParams) : await readJson(request);
        return send(response, 200, await crmCampaigns(db, user, input, method));
      }

      if (url.pathname === '/api/lead-downloads' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Lead Push access required' });
        return send(response, 200, await recordLeadDownload(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/lead-downloads' && method === 'GET') {
        requireAdmin(user);
        const [summary] = await db.execute('SELECT u.email, COUNT(*) AS downloads, SUM(d.lead_count) AS leads FROM lms_lead_downloads d JOIN lms_users u ON u.id = d.user_id GROUP BY d.user_id,u.email ORDER BY downloads DESC');
        const [recent] = await db.execute('SELECT u.email,d.scope,d.lead_count,d.created_at FROM lms_lead_downloads d JOIN lms_users u ON u.id = d.user_id ORDER BY d.created_at DESC LIMIT 50');
        return send(response, 200, { summary, recent });
      }

      if (url.pathname === '/api/counsellor-routing' && ['GET','POST'].includes(method)) {
        return send(response,200,await routingSettings(db,user,method==='POST'?await readJson(request):{}));
      }
      if (url.pathname === '/api/counsellor-sheet' && method === 'GET') {
        if (!await canCounsel(db, user) || !isAdmin(user) && await canUpload(db, user)) return send(response, 403, { error: 'Counsellor access required' });
        return send(response, 200, await counsellorSheet(db, user, Object.fromEntries(url.searchParams)));
      }
      if (url.pathname === '/api/counsellor-sheet' && method === 'PATCH') {
        if (!await canCounsel(db, user) || !isAdmin(user) && await canUpload(db, user)) return send(response, 403, { error: 'Counsellor access required' });
        return send(response, 200, await counsellorSheet(db, user, { action: 'update', ...await readJson(request) }));
      }
      if (url.pathname === '/api/counsellor-sheet' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await counsellorSheet(db, user, { action: 'assign_many', ...await readJson(request) }));
      }
      if (url.pathname === '/api/counsellor-sheet-delivery' && method === 'POST') {
        if (!await canCounsel(db, user) || !isAdmin(user) && await canUpload(db, user)) return send(response,403,{error:'Counsellor access required'});
        return send(response,200,await counsellorDelivery(db,user,await readJson(request)));
      }
      if (url.pathname === '/api/counsellor-entry' && method === 'POST') {
        if (!await canCounsel(db, user) || !isAdmin(user) && await canUpload(db, user)) return send(response, 403, { error: 'Counsellor access required' });
        return send(response, 200, await counsellorEntry(db, user, await readJson(request)));
      }

      if (url.pathname === '/api/functions/university-delivery-report' && method === 'POST') {
        return send(response, 200, await universityDeliveryReport(db, await readJson(request)));
      }
      if (url.pathname === '/api/reports/counsellor-pushes.csv' && method === 'GET') {
        requireAdmin(user);
        const input=Object.fromEntries(url.searchParams);
        const {range,owner,metric,university}=pushExportInput(input);
        const stream=counsellorPushCsv(db,user,input);
        const first=await stream.next();
        response.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="counsellor-pushes-${owner}-${input.summary==='1'?'comparison':university.length?'selected-universities':'all-universities'}-${metric}-${range.from}-to-${range.to}.csv"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        try {
          let part=first;
          while(!part.done&&!response.destroyed){
            if(!response.write(part.value))await new Promise(resolve=>{const done=()=>{response.off('drain',done);response.off('close',done);resolve();};response.once('drain',done);response.once('close',done);});
            if(response.destroyed)break;
            part=await stream.next();
          }
        } finally {await stream.return();}
        return response.end();
      }

      if (url.pathname === '/api/reports/university-deliveries.csv' && method === 'GET') {
        requireAdmin(user);
        const from = url.searchParams.get('from');
        const to = url.searchParams.get('to');
        reportRange(from, to);
        const actionOnly = url.searchParams.get('action') === '1';
        const reviewOnly = url.searchParams.get('review') === '1';
        const campaign = url.searchParams.get('campaign') || '';
        if (campaign.length > 200) return send(response, 400, { error: 'Campaign is too long' });
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="university-${reviewOnly ? 'failed-duplicate' : actionOnly ? 'failed' : 'deliveries'}-${from}-to-${to}.csv"`,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        for await (const row of universityDeliveryCsv(db, { from, to, actionOnly, reviewOnly, campaign })) response.write(row);
        return response.end();
      }

      if (url.pathname === '/api/functions/all-leads-excluded-batches' && method === 'POST') {
        await readJson(request);
        const { data } = await executeRecords(db, { table: 'upload_batches', select: 'id,file_name',
          order: [{ field: 'created_at', ascending: false }], limit: 1000 });
        return send(response, 200, { ids: data.filter((batch) =>
          !/^(API_|facebook_ads_|google_ads_|bing_ads_|LandingPage:)/i.test(batch.file_name || '')).map((batch) => batch.id) });
      }
      if (url.pathname === '/api/functions/source-review' && method === 'POST') {
        return send(response, 200, await sourceReview(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/functions/all-leads-deliveries' && method === 'POST') {
        const ids = (await readJson(request)).lead_ids;
        if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) {
          return send(response, 400, { error: 'Choose up to 500 valid incoming leads' });
        }
        if (!ids.length) return send(response, 200, { deliveries: {} });
        const { data: leads } = await executeRecords(db, { table: 'inbound_leads', select: 'id,batch_ids',
          filters: [{ field: 'id', op: 'in', value: ids }, { field: 'deleted_at', op: 'is', value: null }], limit: ids.length });
        const batchIds = [...new Set(leads.flatMap((lead) => Array.isArray(lead.batch_ids) ? lead.batch_ids : []))];
        const batches = [];
        for (let offset = 0; offset < batchIds.length; offset += 500) {
          const { data } = await executeRecords(db, { table: 'upload_batches',
            select: '*,universities(name)',
            filters: [{ field: 'id', op: 'in', value: batchIds.slice(offset, offset + 500) }], limit: 500 });
          batches.push(...data.map((batch) => ({ id: batch.id, university_id: batch.university_id, status: batch.status,
            success_count: batch.success_count, duplicate_count: batch.duplicate_count,
            fail_count: batch.fail_count, error_message: batch.error_message,
            universities: batch.universities })));
        }
        const byId = new Map(batches.map((batch) => [batch.id, batch]));
        const deliveries = Object.fromEntries(leads.map((lead) => [lead.id,
          (lead.batch_ids || []).map((id) => byId.get(id)).filter(Boolean)]));
        return send(response, 200, { deliveries: isAdmin(user) ? deliveries : Object.fromEntries(
          Object.entries(deliveries).map(([id, rows]) => [id, rows.map((batch) =>
            ({ ...maskContactData(batch), universities: batch.universities }))])) });
      }
      if (url.pathname === '/api/functions/push-selected-leads' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        return send(response, 200, await queueSelectedLeads(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/functions/run-selected-automations' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        return send(response, 200, await queueMatchingAutomations(db, user, await readJson(request)));
      }
      if (url.pathname === '/api/functions/university-delivery-json' && method === 'POST') {
        requireAdmin(user);
        const batchId = (await readJson(request)).batch_id;
        checkBatchId(batchId);
        const [rows] = await db.execute('SELECT request_key, response_key FROM lms_transactions WHERE batch_id = ? ORDER BY created_at DESC LIMIT 1', [batchId]);
        if (!rows.length) return send(response, 404, { error: 'No saved university transaction for this delivery' });
        const load = async (key) => key ? JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body.transformToString()) : null;
        return send(response, 200, { request: await load(rows[0].request_key), response: await load(rows[0].response_key) });
      }
      if (['/api/functions/delete-leads/prepare', '/api/functions/delete-leads%2Fprepare'].includes(url.pathname) && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, prepareLeadDeletion(user, (await readJson(request)).lead_ids));
      }
      if (url.pathname === '/api/functions/delete-leads' && method === 'POST') {
        requireAdmin(user);
        const input = await readJson(request);
        return send(response, 200, await hideLeads(db, user, input.lead_ids, {
          token: input.token, reason: input.reason, confirmation: input.confirmation,
          ip: isIP(String(request.headers['x-real-ip'] || '')) ? String(request.headers['x-real-ip']) : request.socket.remoteAddress || '',
        }));
      }

      if (url.pathname === '/api/generic-connections' && method === 'GET') {
        requireAdmin(user);
        return send(response, 200, { connections: await listGenericConnections(db) });
      }
      if (url.pathname === '/api/generic-connections' && method === 'POST') {
        requireAdmin(user);
        return send(response, 201, await createGenericConnection(db, await readJson(request), user.id));
      }
      const genericConnection = /^\/api\/generic-connections\/([0-9a-f-]{36})$/.exec(url.pathname);
      if (genericConnection && method === 'PATCH') {
        requireAdmin(user);
        return send(response, 200, { connection: await updateGenericConnection(db, genericConnection[1], await readJson(request)) });
      }
      const inboundArchive = /^\/api\/inbound\/generic-leads\/([0-9a-f-]{36})\/archive\.zip$/.exec(url.pathname);
      if (inboundArchive && method === 'GET') {
        requireAdmin(user);
        checkBatchId(inboundArchive[1]);
        const { data: lead } = await executeRecords(db, { table: 'inbound_leads', select: '*',
          filters: [{ field: 'id', op: 'eq', value: inboundArchive[1] }], single: true });
        if (!lead) return send(response, 404, { error: 'Lead not found' });
        if (isTestLead(lead)) return send(response, 409, { error: 'Test leads are excluded from downloads' });
        response.writeHead(200, { 'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="inbound-lead-${lead.id}.zip"`,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return streamBatchZip({ s3, bucket, batchId: lead.id, output: response });
      }

      if (url.pathname === '/api/db/export' && method === 'GET') {
        requireAdmin(user);
        response.writeHead(200, { 'Content-Type': 'application/json',
          'Content-Disposition': `attachment; filename="lms-data-${new Date().toISOString().slice(0, 10)}.json"`,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        await new Promise((resolve, reject) => Readable.from(exportData(db)).pipe(response).on('finish', resolve).on('error', reject));
        return;
      }
      if (url.pathname === '/api/functions/db-import-export' && method === 'POST') {
        requireAdmin(user);
        const input = await readJson(request);
        if (input.action !== 'import') return send(response, 400, { error: 'Use the data export download' });
        return send(response, 200, await importData(db, input));
      }

      if (url.pathname === '/api/records' && method === 'POST') {
        const query = await readJson(request);
        return send(response, 200, await inboxRecords(db, user, query));
      }

      if (url.pathname === '/api/university-limits' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Lead Push access required' });
        const input = await readJson(request);
        if (['pause_on_consecutive_errors', 'leads_per_5_seconds'].includes(input.field)) requireAdmin(user);
        return send(response, 200, await updateUniversityLimits(db, input));
      }

      if (url.pathname === '/api/functions/admin-user-management' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await manageUsers(db, await readJson(request), user));
      }
      if (url.pathname === '/api/functions/server-ip' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await serverIp());
      }
      if (url.pathname === '/api/functions/test-api' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await testApi(await readJson(request), { s3, bucket }));
      }
      if (url.pathname === '/api/functions/test-custom-integration' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await testCustomIntegration(await readJson(request)));
      }
      if (url.pathname === '/api/functions/ai-gateway' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, aiGateway(await readJson(request)));
      }
      if (url.pathname === '/api/functions/retry-leads' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        const body = await readJson(request);
        if (body.force) requireAdmin(user);
        const result = await retryLeads({ db, s3, bucket, leadIds: body.lead_ids, userId: user.id, force: body.force === true, recheck: body.recheck === true });
        return send(response, 200, isAdmin(user) ? result : maskContactData(result));
      }
      if (url.pathname === '/api/functions/retry-inbound-delivery' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        const body = await readJson(request);
        const result = await retryInboundDelivery({ db, s3, bucket,
          batchId: body.batch_id, userId: user.id });
        return send(response, 200, isAdmin(user) ? result : maskContactData(result));
      }
      if (url.pathname === '/api/functions/process-queue' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        const batchId = (await readJson(request)).batchId;
        if (batchId) await requireOwnedBatch(db, user, batchId);
        else requireAdmin(user);
        return send(response, 200, await processQueue(db, batchId));
      }
      if (url.pathname === '/api/functions/verify-domain' && method === 'POST') {
        requireAdmin(user);
        return send(response, 200, await verifyDomain(db, await readJson(request), user));
      }

      const rpc = /^\/api\/rpc\/([a-z_]+)$/.exec(url.pathname);
      if (rpc && method === 'POST') {
        const args = await readJson(request);
        if (rpc[1] === 'has_role') return send(response, 200, Boolean(args._user_id === user.id && (user.role === args._role || args._role === 'admin' && user.role === 'super_admin')));
        if (rpc[1] === 'is_user_approved') return send(response, 200, Boolean(args._user_id === user.id && user.is_approved));
        if (rpc[1].startsWith('increment_batch_')) {
          requireAdmin(user);
          const field = { increment_batch_success: 'success_count', increment_batch_duplicate: 'duplicate_count', increment_batch_fail: 'fail_count' }[rpc[1]];
          if (!field) return send(response, 404, { error: 'Unknown RPC' });
          const [rows] = await db.execute('SELECT data FROM lms_records WHERE collection = ? AND id = ? LIMIT 1', ['upload_batches', args.batch_uuid]);
          if (!rows.length) return send(response, 404, { error: 'Batch not found' });
          const batch = typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data;
          batch[field] = Number(batch[field] || 0) + 1;
          await db.execute('UPDATE lms_records SET data = ? WHERE collection = ? AND id = ?', [JSON.stringify(batch), 'upload_batches', args.batch_uuid]);
          return send(response, 200, null);
        }
        return send(response, 404, { error: 'Unknown RPC' });
      }

      if (url.pathname === '/api/functions/process-lead' && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        const body = await readJson(request);
        const tasks = Array.isArray(body.tasks) ? body.tasks : [body];
        for (const task of tasks) await requireOwnedBatch(db, user, task.batchId);
        const result = Array.isArray(body.tasks)
          ? await processLeadBatch({ db, s3, bucket, tasks: body.tasks, concurrency: body.concurrency, userId: user.id })
          : await processLead({ db, s3, bucket, task: body, userId: user.id });
        const summarize = (item) => ({ ...item, response: partnerResponseSummary(item.response) });
        return send(response, 200, isAdmin(user) ? result : maskContactData(Array.isArray(result) ? result.map(summarize) : summarize(result)));
      }

      const source = /^\/api\/batches\/([^/]+)\/source$/.exec(url.pathname);
      if (source && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        checkBatchId(source[1]);
        await requireOwnedBatch(db, user, source[1]);
        if (!bucket) throw new Error('Archive bucket is not configured');
        if (activeSourceUploads >= 2) return send(response, 429, { error: 'Archive uploads are busy. Retry shortly.' }, { 'Retry-After': '2' });
        activeSourceUploads++;
        try {
          const filename = request.headers['x-filename'] || 'source.csv';
          const body = await readBody(request, MAX_FILE_BYTES);
          const key = await saveSourceFile({ s3, bucket, batchId: source[1], filename, body });
          return send(response, 200, { key });
        } finally { activeSourceUploads--; }
      }

      const queue = /^\/api\/batches\/([^/]+)\/queue$/.exec(url.pathname);
      if (queue && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        checkBatchId(queue[1]);
        await requireOwnedBatch(db, user, queue[1]);
        const input = await readJson(request);
        return send(response, 200, input.finalize
          ? await sealQueue(db, queue[1]) : await enqueueLeads(db, queue[1], input.tasks));
      }

      const batchControl = /^\/api\/batches\/([^/]+)\/control$/.exec(url.pathname);
      if (batchControl && method === 'POST') {
        if (!await canUpload(db, user)) return send(response, 403, { error: 'Access denied' });
        checkBatchId(batchControl[1]);
        await requireOwnedBatch(db, user, batchControl[1]);
        const { action, discussionWith, continuePastLimit, cancellationReason, confirmed } = await readJson(request);
        return send(response, 200, await controlBatch(db, batchControl[1], action, discussionWith, continuePastLimit === true, {actor:user,reason:cancellationReason,confirmed}));
      }

      const responseCsv = /^\/api\/batches\/([^/]+)\/response\.csv$/.exec(url.pathname);
      const historyDetails = /^\/api\/batches\/([^/]+)\/history$/.exec(url.pathname);
      if (historyDetails && method === 'GET') {
        requireAdmin(user);
        checkBatchId(historyDetails[1]);
        const { data: batch } = await executeRecords(db, { table: 'upload_batches', select: 'id,file_name,source_label',
          filters: [{ field: 'id', op: 'eq', value: historyDetails[1] }], single: true });
        if (!batch) return send(response, 404, { error: 'Batch not found' });
        const page = Number(url.searchParams.get('page') || 0);
        if (!Number.isSafeInteger(page) || page < 0 || page > 10000) return send(response, 400, { error: 'Invalid page' });
        const [rows] = await db.execute(`SELECT id, request_key, response_key, status, http_status, created_at
          FROM lms_transactions WHERE batch_id = ? ORDER BY created_at, id LIMIT 21 OFFSET ?`, [batch.id, page * 20]);
        const load = async (key) => key ? JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body.transformToString()) : null;
        const entries = await Promise.all(rows.slice(0, 20).map(async (row) => {
          try { return historyTransaction(row, await load(row.request_key), await load(row.response_key), isAdmin(user)); }
          catch { return { id: row.id, created_at: row.created_at, status: row.status, error: 'Saved request unavailable' }; }
        }));
        return send(response, 200, { entries, has_more: rows.length > 20,
          intake_key: batch.file_name?.startsWith('Generic Push:') ? 'Key stored as a hash; manage it in Connections' : null });
      }
      if (responseCsv && method === 'GET') {
        requireAdmin(user);
        checkBatchId(responseCsv[1]);
        await requireOwnedBatch(db, user, responseCsv[1]);
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="lead-responses-${isAdmin(user) ? 'full' : 'masked'}-${responseCsv[1]}.csv"`,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        for await (const row of batchReport(db, responseCsv[1], { masked: !isAdmin(user) })) response.write(row);
        return response.end();
      }

      const remainingCsv = /^\/api\/batches\/([^/]+)\/remaining\.csv$/.exec(url.pathname);
      if (remainingCsv && method === 'GET') {
        requireAdmin(user);
        checkBatchId(remainingCsv[1]);
        await requireOwnedBatch(db, user, remainingCsv[1]);
        const [batchRows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ?", [remainingCsv[1]]);
        const batch = batchRows[0]?.data;
        if (batch?.execution_mode !== 'server' || batch.status !== 'paused') return send(response, 409, { error: 'A paused server batch is required' });
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="remaining-leads-${isAdmin(user) ? 'full' : 'masked'}-${remainingCsv[1]}.csv"`,
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        for await (const row of remainingLeadReport(db, remainingCsv[1], { masked: !isAdmin(user) })) response.write(row);
        return response.end();
      }

      const archive = /^\/api\/batches\/([^/]+)\/archive\.zip$/.exec(url.pathname);
      if (archive && method === 'GET') {
        requireAdmin(user);
        checkBatchId(archive[1]);
        await requireOwnedBatch(db, user, archive[1]);
        if (await batchContainsTestLeads(db, archive[1])) return send(response, 409, { error: 'This archive contains test leads. Download the filtered response CSV instead.' });
        if (!bucket) throw new Error('Archive bucket is not configured');
        const [batchRows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'upload_batches' AND id = ?", [archive[1]]);
        const batch = batchRows[0]?.data;
        if (!batch) return send(response, 404, { error: 'Batch not found' });
        const [universityRows] = await db.execute("SELECT data FROM lms_records WHERE collection = 'universities' AND id = ?", [batch.university_id]);
        const archiveName = batchArchiveBaseName(batch, universityRows[0]?.data?.name);
        const migrationNote = batch?.historical_import_without_source
          ? 'Historical batch metadata was imported from the November 20, 2026 database backup. The backup contained batch counts, but no original CSV data, lead rows, or transaction files for this batch. The full original backup is retained privately in S3 under migrations/2026-11-20/source-postgres-backup.tar.gz. The included report.csv therefore cannot reconstruct individual historical leads.\n'
          : null;
        response.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${archiveName}.zip"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return streamBatchZip({ s3, bucket, batchId: archive[1], output: response,
          reportRows: batchReport(db, archive[1]), migrationNote, archiveName });
      }

      return send(response, 404, { error: 'Not found' });
    } catch (error) {
      console.error('API request failed:', error);
      if (!response.headersSent) send(response, error.status || 500, { error: error.status ? error.message : 'Internal server error' });
      else response.destroy(error);
    }
  };
}

export async function start() {
  const db = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'lms',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'lms',
    connectionLimit: 4,
    enableKeepAlive: true,
  });
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  for (const statement of schema.split(';').map((part) => part.trim()).filter(Boolean)) await db.query(statement);
  await recoverQueue(db);
  const s3 = new S3Client({ region: process.env.AWS_REGION || 'ap-south-1' });
  const server = createServer(makeHandler({ db, s3, bucket: process.env.ARCHIVE_BUCKET }));
  server.listen(Number(process.env.PORT || 3000), '127.0.0.1');
  const retryTimer = setInterval(() => runAutoRetries({ db, s3, bucket: process.env.ARCHIVE_BUCKET })
    .catch((error) => console.error('Automatic retry scan failed:', error)), 60_000);
  const locationRetryTimer = setInterval(() => runLocationRetries({ db, s3, bucket: process.env.ARCHIVE_BUCKET })
    .catch((error) => console.error('Location retry scan failed:', error)), 10_000);
  const crmWorkflowTimer = setInterval(() => runCrmLeadWorkflows(db)
    .catch((error) => console.error('CRM workflow scan failed:', error.message)), 30_000);
  let routingBusy=false;
  const routingTimer=setInterval(async()=>{if(routingBusy)return;routingBusy=true;try{await runCounsellorRouting(db);}catch(error){console.error('Counsellor assignment failed:',error.message);}finally{routingBusy=false;}},10_000);
  const crmCampaignTimer = setInterval(() => tickCrmCampaigns(db)
    .catch((error) => console.error('CRM campaign queue scan failed:', error.message)), 5_000);
  let searchAdsBusy=false;
  const syncSearch=async()=>{if(searchAdsBusy)return;searchAdsBusy=true;try{await syncSearchAds(db);}catch{console.error('Search advertising sync failed; retrying.');}finally{searchAdsBusy=false;}};
  const searchAdsTimer=setInterval(syncSearch,60000);
  void syncSearch();
  let metaSyncBusy = false;
  const syncSpend = async () => {
    if (metaSyncBusy) return;
    metaSyncBusy = true;
    try { await syncMetaSpend(db); } catch { console.error('Meta spending background sync failed; will retry.'); }
    finally { metaSyncBusy = false; }
  };
  const metaSpendTimer = setInterval(syncSpend, 60_000);
  void syncSpend(); // Catch up after a restart without waiting for a dashboard visit.
  let activeQueueWorkers = 0;
  let lastScheduleScan = 0;
  let scheduleScanBusy = false;
  const queueTimer = setInterval(() => {
    if (!scheduleScanBusy && Date.now() - lastScheduleScan >= 5000) {
      lastScheduleScan = Date.now();
      scheduleScanBusy = true;
      activateScheduledBatches(db).catch((error) => console.error('Schedule scan failed:', error))
        .finally(() => { scheduleScanBusy = false; });
    }
    if (activeQueueWorkers >= 5) return;
    activeQueueWorkers++;
    workQueue({ db, s3, bucket: process.env.ARCHIVE_BUCKET })
      .catch((error) => console.error('Lead queue worker failed:', error))
      .finally(() => { activeQueueWorkers--; });
  }, 100);
  server.on('close', () => {
    for (const timer of [routingTimer, retryTimer, locationRetryTimer, queueTimer, crmWorkflowTimer, crmCampaignTimer, metaSpendTimer, searchAdsTimer]) clearInterval(timer);
    db.end();
  });
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  start().catch((error) => { console.error(error); process.exitCode = 1; });
}

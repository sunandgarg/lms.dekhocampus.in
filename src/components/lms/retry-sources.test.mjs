import test from 'node:test';
import assert from 'node:assert/strict';
import { retrySources, retryResultRows, retryHistoryForSelection, retryCandidatesForUniversities, waitForRetry, runRetryPair } from './retry-sources.ts';

test('retry can target any combination of failed universities', () => {
  const candidates = [{ universityId: 'amity' }, { universityId: 'lpu' }, { universityId: 'amity' }, { universityId: 'srm' }];
  assert.deepEqual(retryCandidatesForUniversities(candidates, ['amity', 'srm']),
    [candidates[0], candidates[2], candidates[3]]);
  assert.deepEqual(retryCandidatesForUniversities(candidates, []), []);
});

test('retrying a visible lead includes failed deliveries from the same contact history', () => {
  const all = [
    { id: 'new', contact: 'student', isInbound: true, deliveries: [{ id: 'amity', status: 'completed', fail_count: 1 }] },
    { id: 'old', contact: 'student', isInbound: true, deliveries: [{ id: 'lpu', status: 'completed', fail_count: 1 }] },
    { id: 'other', contact: 'different', isInbound: true, deliveries: [{ id: 'unrelated', status: 'completed', fail_count: 1 }] },
  ];
  const history = retryHistoryForSelection([all[0]], all, (lead) => lead.contact);
  assert.deepEqual(retrySources(history).batchIds, ['amity', 'lpu']);
});

test('paused retries wait for Continue, and Stop leaves the remaining leads unsent', async () => {
  const control = { current: 'paused' };
  const resume = { current: null };
  let settled = false;
  const pending = waitForRetry(control, resume).then((allowed) => { settled = true; return allowed; });
  await Promise.resolve();
  assert.equal(settled, false);
  control.current = 'running';
  resume.current();
  assert.equal(await pending, true);
  assert.equal(resume.current, null);

  control.current = 'paused';
  const stopping = waitForRetry(control, resume);
  control.current = 'stopped';
  resume.current();
  assert.equal(await stopping, false);
});

test('a large selection only checks deliveries with failures, including partial batches', () => {
  const selected = Array.from({ length: 10_000 }, (_, index) => ({
    id: `incoming-${index}`, isInbound: true, status: 'Received',
    deliveries: [{ id: `batch-${index}`, status: 'completed',
      success_count: index < 5 ? 9995 : 1, fail_count: index < 5 ? 5 : 0 }],
  }));
  const result = retrySources(selected);
  assert.equal(result.directIds.length, 0);
  assert.deepEqual(result.batchIds, ['batch-0', 'batch-1', 'batch-2', 'batch-3', 'batch-4']);
});

test('direct failed lead and a chosen university batch stay separate', () => {
  const selected = [{ id: 'failed-lead', status: 'Failed', deliveries: [] }];
  assert.deepEqual(retrySources(selected), { directIds: ['failed-lead'], batchIds: [] });
  assert.deepEqual(retrySources(selected, 'chosen-batch'), { directIds: [], batchIds: ['chosen-batch'] });
});

test('retry results identify the university and only offer sent incoming leads for another destination', () => {
  const candidates = [
    { id: 'failed-lpu', universityId: 'lpu', universityName: 'LPU', inboundId: 'incoming-1', name: 'Student One', email: 'one@example.com', mobile: '9***9' },
    { id: 'accepted-lpu', universityId: 'lpu', universityName: 'LPU', inboundId: 'incoming-2' },
  ];
  assert.deepEqual(retryResultRows(candidates, [
    { lead_id: 'failed-lpu', status: 'Fail' },
    { lead_id: 'accepted-lpu', skipped: true, reason: 'Already accepted' },
  ]), [
    { universityId: 'lpu', universityName: 'LPU', name: 'Student One', email: 'one@example.com', mobile: '9***9', status: 'Fail', reason: undefined, batchId: undefined, leadId: 'failed-lpu', inboundId: 'incoming-1' },
    { universityId: 'lpu', universityName: 'LPU', name: undefined, email: undefined, mobile: undefined, status: 'Skipped', reason: 'Already accepted', batchId: undefined, leadId: 'accepted-lpu', inboundId: undefined },
  ]);
});


test('one retry per contact and university across a selection, without merging masked contacts',()=>{
 const first={id:'a',universityId:'amity',email:'Student@example.com',mobile:'+91 9876543210'};
 const repeated={...first,id:'b',email:' student@example.com ',mobile:'9876543210'};
 const lpu={...first,id:'c',universityId:'lpu'};
 const masked={id:'d',universityId:'amity',email:'s***@example.com',mobile:'9****0',inboundId:'one'};
 const other={...masked,id:'e',inboundId:'two'};
 assert.deepEqual(retryCandidatesForUniversities([first,repeated,lpu,masked,other],['amity','lpu']),[first,lpu,masked,other]);
});


test('retry pair reports a fast partner without waiting for the other and preserves partial successes', async () => {
 const pending = new Map(), results = [];
 const job = runRetryPair(['slow','fast'], id => new Promise((resolve,reject)=>pending.set(id,{resolve,reject})), result => results.push(result));
 assert.equal(pending.size,2);
 pending.get('fast').resolve('accepted');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(results,['accepted']);
 const rejection=assert.rejects(job,/unavailable/);
 pending.get('slow').reject(Error('unavailable'));
 await rejection;
 assert.deepEqual(results,['accepted']);
 let called=false;
 await assert.rejects(runRetryPair([1,2,3],async()=>{called=true},()=>{}),/At most two/);
 assert.equal(called,false);
});

test('explicit repeated retry includes completed university history',()=>{
 const selected=[{id:'i',isInbound:true,status:'Pushed',deliveries:[{id:'a',status:'completed',fail_count:0},{id:'b',status:'failed',fail_count:1}]}];
 assert.deepEqual(retrySources(selected,undefined,true).batchIds,['a','b']);
});

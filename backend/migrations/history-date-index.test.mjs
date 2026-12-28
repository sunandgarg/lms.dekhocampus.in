import test from 'node:test';
import assert from 'node:assert/strict';
import {addHistoryDateIndex} from './history-date-index.mjs';

test('history index is batch-scoped and never falls back to a blocking ALTER', async () => {
  const statements=[];
  const db={query:async(sql)=>{statements.push(sql);return [[]];}};
  await addHistoryDateIndex(db);
  assert.match(statements[0],/lock_wait_timeout = 1/);
  const alters=statements.filter(sql=>sql.startsWith('ALTER'));
  assert.equal(alters.length,2);
  assert.ok(alters[0].indexOf('$.scheduled_at') < alters[0].indexOf('$.completed_at'));
  assert.ok(alters[0].indexOf('$.completed_at') < alters[0].indexOf('$.created_at'));
  assert.match(alters[0],/CASE WHEN collection = 'upload_batches'.*ELSE NULL END/);
  for(const sql of alters)assert.match(sql,/ALGORITHM=INPLACE, LOCK=NONE/);
});

test('refuses to index a partial unscoped column from a failed attempt', async () => {
  const statements=[];
  const db={query:async(sql)=>{
    statements.push(sql);
    if(sql.startsWith('SHOW COLUMNS'))return [[{Extra:'VIRTUAL GENERATED'}]];
    if(sql.includes('GENERATION_EXPRESSION'))return [[{expression:'cast(json_unquote(data) as datetime)'}]];
    return [[]];
  }};
  await assert.rejects(addHistoryDateIndex(db),/not batch-scoped/);
  assert.equal(statements.some(sql=>sql.startsWith('ALTER')),false);
});

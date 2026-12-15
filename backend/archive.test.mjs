import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { test } from 'node:test';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { archiveAndDeliver, batchArchiveBaseName, saveSourceFile, saveTransactionCsv, streamBatchZip } from './archive.mjs';

const batchId = '5fcce38a-97ba-4f97-a457-d8ab5fd73173';

test('lead input is saved before delivery without partner credentials', async () => {
  const writes = [];
  const s3 = { send: async (command) => { writes.push(command.input); return {}; } };
  const result = await archiveAndDeliver({
    s3, bucket: 'archive', batchId,
    input: { leadData: { phone: '123' }, apiConfig: { secretKey: 'private' },
      outbound: { url: 'https://partner.example/leads?key=private', headers: { Authorization: 'Bearer private' },
        body: { name: 'Alice', secret_key: 'private' } } },
    deliver: async () => { assert.equal(writes.length, 1); return { status: 'Success' }; },
  });
  assert.deepEqual(result, { status: 'Success' });
  assert.equal(writes.length, 2);
  assert.doesNotMatch(writes[0].Body, /private/);
  assert.match(writes[0].Body, /Alice/);
  assert.match(writes[1].Body, /Success/);
});

test('short custom header secrets are also removed from downloadable requests', async () => {
  const writes = [];
  await archiveAndDeliver({
    s3: { send: async (command) => { writes.push(command.input); return {}; } },
    bucket: 'archive', batchId,
    input: { apiConfig: { customHeaders: { 'X-Partner': 'abc' } },
      outbound: { headers: { 'X-Partner': 'abc' }, body: { partnerCode: 'abc' } } },
    deliver: async () => ({ status: 'Success', response: 'Partner echoed abc in its reply' }),
  });
  assert.doesNotMatch(writes[0].Body, /abc/);
  assert.doesNotMatch(writes[1].Body, /abc/);
});

test('delivery does not start when request archive fails', async () => {
  let delivered = false;
  await assert.rejects(archiveAndDeliver({
    s3: { send: async () => { throw new Error('S3 unavailable'); } },
    bucket: 'archive', batchId, input: {},
    deliver: async () => { delivered = true; },
  }), /S3 unavailable/);
  assert.equal(delivered, false);
});

test('failed delivery is archived as a failure', async () => {
  const writes = [];
  await assert.rejects(archiveAndDeliver({
    s3: { send: async (command) => { writes.push(command.input); return {}; } },
    bucket: 'archive', batchId, input: { leadData: { phone: '123' } },
    deliver: async () => { throw new Error('Partner timeout'); },
  }), /Partner timeout/);
  assert.equal(writes.length, 2);
  assert.match(writes[1].Body, /Partner timeout/);
});

test('source files use a safe batch-scoped key', async () => {
  let saved;
  const key = await saveSourceFile({
    s3: { send: async (command) => { saved = command.input; } },
    bucket: 'archive', batchId, filename: '../leads.csv', body: Buffer.from('name\nA'),
  });
  assert.match(key, new RegExp(`^batches/${batchId}/source/[0-9a-f-]{36}-\\.\\._leads\\.csv$`));
  assert.equal(saved.Body.toString(), 'name\nA');
});

test('archive filename contains university, India date, and uploaded data name', () => {
  assert.equal(batchArchiveBaseName({ created_at: '2026-12-14T19:30:00.000Z', file_name: 'December leads.csv' }, 'LPU'),
    'LPU - 2026-12-15 - December leads');
  assert.doesNotMatch(batchArchiveBaseName({ file_name: 'bad\r\nfile.csv' }, 'Uni/Name'), /[\r\n/]/);
});

test('each partner result gets an encrypted S3 CSV with adjacent status and color', async () => {
  let saved;
  await saveTransactionCsv({ s3: { send: async (command) => { saved = command.input; } },
    bucket: 'archive', batchId, transactionId: batchId,
    leadData: { name: '=unsafe', course: 'Aviation' }, result: { status: 'Duplicate', response: 'Already exists' } });
  assert.match(saved.Key, /transactions\/.+\/response\.csv$/);
  assert.match(saved.Body, /"delivery_status","status_color","partner_response"/);
  assert.match(saved.Body, /"Duplicate","Red","Already exists"/);
  assert.match(saved.Body, /"'=unsafe"/);
  assert.equal(saved.ServerSideEncryption, 'AES256');
});

test('batch ZIP can be regenerated from saved S3 objects', async () => {
  const output = new PassThrough();
  const bytes = buffer(output);
  const s3 = { send: async (command) => {
    if (command instanceof ListObjectsV2Command) return {
      Contents: [{ Key: `batches/${batchId}/source/leads.csv` }],
    };
    if (command instanceof GetObjectCommand) return { Body: Readable.from(['name\nA']) };
    throw new Error('Unexpected S3 command');
  } };
  await streamBatchZip({ s3, bucket: 'archive', batchId, output, migrationNote: 'Historical source unavailable' });
  const zip = await bytes;
  assert.equal(zip.subarray(0, 4).toString('hex'), '504b0304');
  assert.match(zip.toString(), /source\/leads.csv/);
  assert.match(zip.toString(), /MIGRATION-NOTE.txt/);
});

test('batch ZIP gives archived source files the university, date, and data name', async () => {
  const output = new PassThrough();
  const bytes = buffer(output);
  const s3 = { send: async (command) => {
    if (command instanceof ListObjectsV2Command) return { Contents: [
      { Key: `batches/${batchId}/source/5fcce38a-97ba-4f97-a457-d8ab5fd73173-original-students.csv` },
      { Key: `batches/${batchId}/transactions/${batchId}/request.json` },
      { Key: `batches/${batchId}/transactions/${batchId}/response.json` },
    ] };
    if (command instanceof GetObjectCommand) return { Body: Readable.from(['saved']) };
    throw new Error('Unexpected S3 command');
  } };
  await streamBatchZip({ s3, bucket: 'archive', batchId, output,
    archiveName: 'LPU - 2026-12-15 - students' });
  const zip = (await bytes).toString();
  assert.match(zip, /source\/LPU - 2026-12-15 - students - original-students.csv/);
  assert.match(zip, /request.json/);
  assert.match(zip, /response.json/);
});

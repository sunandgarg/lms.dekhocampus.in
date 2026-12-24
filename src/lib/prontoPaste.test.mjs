import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProntoPaste } from './prontoPaste.mjs';
test('Excel row fills contact fields in any order with CRLF and country prefix', () => {
 assert.deepEqual(parseProntoPaste('Aman Sharma\tAMAN@example.com\t+91 98765 43210\r\n'), {name:'Aman Sharma',email:'aman@example.com',mobile:'9876543210'});
 assert.equal(parseProntoPaste('9876543210\tAman Sharma\taman@example.com').name,'Aman Sharma');
});
test('rejects multiple rows, missing cells and ambiguous contacts', () => {
 for (const value of ['A\ta@b.com\t9876543210\nB\tb@b.com\t9876543211','A\t\t9876543210','A\ta@b.com\t987654321','a@b.com\tb@b.com\t9876543210']) assert.throws(()=>parseProntoPaste(value));
});

test('multiple rows accept headers and flexible column order without losing invalid rows',async()=>{
 const {parseProntoTable}=await import('./prontoPaste.mjs');
 const rows=parseProntoTable('Email\tMobile\tName\na@example.org\t9876543210\tAman Sharma\nbad\t123\tBad Row\na@example.org\t9876543210\tAman Sharma');
 assert.equal(rows.length,3);assert.equal(rows[0].name,'Aman Sharma');assert.ok(rows[1].error);assert.match(rows[2].error,/Repeated/);
 const twenty=Array.from({length:20},(_,i)=>`Student Name\ts${i}@example.org\t9876543210`).join('\n');
 assert.equal(parseProntoTable(twenty).filter(row=>!row.error).length,20);
 assert.throws(()=>parseProntoTable(Array(101).fill('Name\ta@b.com\t9876543210').join('\n')),/100/);
});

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

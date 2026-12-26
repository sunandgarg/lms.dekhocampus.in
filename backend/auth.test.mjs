import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, readCookie, sessionCookie, clearSessionCookie } from './auth.mjs';

test('password hashes are salted and verified', async () => {
  const first = await hashPassword('a-long-test-password');
  const second = await hashPassword('a-long-test-password');
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('a-long-test-password', first), true);
  assert.equal(await verifyPassword('incorrect-password', first), false);
  assert.equal(await verifyPassword('a-long-test-password', 'bad-hash'), false);
});

test('session cookie is secure and HTTP only', () => {
  const cookie = sessionCookie('test-token');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Secure/);
  assert.equal(readCookie({ headers: { cookie: 'other=1; lms_session=test-token; another=2' } }), 'test-token');
  assert.match(clearSessionCookie(), /Max-Age=0/);
});


test('only explicit unique login aliases resolve, preserving existing email and username login', async () => {
  const {findLoginUser}=await import('./auth.mjs');
  const user={id:'counsellor-1',email:'pooja@dekhocampus.com'};
  let calls=0;
  const db={execute:async(sql,args)=>{calls++;assert.equal(args[0],'pooja');return sql.includes('login_aliases')?[[user]]:[[]];}};
  assert.equal((await findLoginUser(db,' Pooja ')).id,user.id);assert.equal(calls,2);
  assert.equal(await findLoginUser({execute:async()=>[[]]},'unknown'),null);
  assert.equal(await findLoginUser({execute:async(sql)=>sql.includes('login_aliases')?[[user,user]]:[[]]},'pooja'),null);
  calls=0;
  assert.equal((await findLoginUser({execute:async()=>{calls++;return [[user]];}},user.email)).id,user.id);
  assert.equal(calls,1);
});

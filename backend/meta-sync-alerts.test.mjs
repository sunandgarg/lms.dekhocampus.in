import test from 'node:test';
import assert from 'node:assert/strict';
import { metaSyncAlerts } from '../src/components/dashboard/meta-sync-alerts.ts';
const base={accounts:[],errors:[]};
test('token failures identify the affected account and ask for reconnect',()=>{
 const alerts=metaSyncAlerts({...base,errors:[{account_id:'1331452808749081',message:'Meta token expired. Reconnect this account.'}]});
 assert.equal(alerts[0].account,'MyCollegeApply');assert.equal(alerts[0].reconnect,true);
});
test('background failures remain visible even when current report succeeds',()=>{
 const alerts=metaSyncAlerts({...base,auto_sync:{status:'needs_attention',accounts:{'12345':{name:'Other account'}},errors:[{account_id:'12345',message:'Daily report unavailable'}]}});
 assert.equal(alerts[0].account,'Other account');assert.equal(alerts[0].reconnect,false);
});
test('stale scheduler alerts name both accounts; healthy sync has no alert',()=>{
 const meta={...base,auto_sync:{status:'ok',attempted_at:'2026-12-23T10:00:00Z',accounts:{'12345':{name:'First'},'67890':{name:'Second'}}}};
 assert.equal(metaSyncAlerts(meta,Date.parse('2026-12-23T11:00:00Z')).length,0);
 assert.deepEqual(metaSyncAlerts(meta,Date.parse('2026-12-23T13:00:00Z')).map(a=>a.account),['First','Second']);
});
test('temporary limits do not tell admins to reconnect a valid token',()=>{
 const [alert]=metaSyncAlerts({...base,errors:[{account_id:'3847208532189248',message:'Meta request limit reached. Automatic sync will retry; no reconnection is needed.'}]});
 assert.equal(alert.account,'DekhoCampus');assert.equal(alert.reconnect,false);
});

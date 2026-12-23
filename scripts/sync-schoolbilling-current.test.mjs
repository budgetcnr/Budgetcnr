import test from 'node:test';
import assert from 'node:assert/strict';
import {plan,execute} from './sync-schoolbilling-current.mjs';

const ver='fixture-active';
const b=()=>({schema:'cnr-schoolbilling-current-preview-v1',
 current:{revised_at:'2026-11-17T07:12:54.938Z',checksum:'a'.repeat(64),rooms:['ม.2/1'],
 rows:[{student_id:'10001',class_room:'ม.2/1',academic_year:2569,semester:2,outstanding_cents:300}]},
 arrears:{revised_at:'2026-12-09T05:21:17.683Z',as_of:'2026-09-10',checksum:'b'.repeat(64),rooms:['ม.2/1'],pending_roster_rows:0,
 rows:[{student_id:'10001',class_room:'ม.2/1',academic_year:2569,semester:1,outstanding_cents:0}]}});
const e=(id,student_id,semester,outstanding_cents)=>({id,student_id,semester,outstanding_cents,
 import_version:ver,source_id:'seed',academic_year:2569,class_room:'ม.2/1',item:'ยอดค้างค่าเทอม'});
const r=(id,total_cents)=>({id:'r'+id,student_id:id,source_id:'seed',total_cents,import_version:ver,
 details_available:1,payment_note:'keep'});
function seed(){return {fee_sources:[{id:'version:seed',source_id:'seed',import_version:ver,
 class_room:'ม.2/1',title:'previous',url:'',as_of:'2026-09-10',total_cents:2500,row_count:2,complete:1}],
 fee_entries:[e('a','10001',2,800),e('b','10001',1,600),e('c','10002',2,1100)],
 fee_reports:[r('10001',1400),r('10002',1100)]};}

test('changes only explicit, reconciled keys and keeps notes and absent/blank balances',()=>{
 const {counts,next}=plan(b(),seed(),[],'weekly-test');
 assert.deepEqual(counts,{arrears:0,current:1,absent:1,newAccounts:0,blocked:0});
 assert.deepEqual(next.fee_entries.map(r=>r.outstanding_cents).sort(),[300,600,1100].sort());
 assert.deepEqual(next.fee_reports.map(r=>[r.total_cents,r.payment_note]).sort(),[[900,'keep'],[1100,'keep']].sort());
});
test('rejects an overlapping historical term and malformed money',()=>{
 const x=b();x.current.rows[0].semester=1;
 assert.throws(()=>plan(x,seed(),[],'next'),/overlap/);
 const y=b();y.current.rows[0].outstanding_cents=-1;
 assert.throws(()=>plan(y,seed(),[],'next'));
});
test('after activation the same bundle computes no changes, and replays are refused',()=>{
 const x=b();const {next}=plan(x,seed(),[],'fixture-next');
 assert.equal(plan(x,next,[],'unused').next,null);
 x.current.revised_at='2026-10-27T00:00:00Z';
 assert.throws(()=>plan(x,next,[],'unused'),/Older/);
});
function fakeDb(stagedWriteFails=false){
 let active=ver;
 const db=seed();
 let sqls=[];
 return {sqls,active:()=>active,query:async(sql,params=[])=>{
 sqls.push(sql);
 if(sql.startsWith('SELECT version'))return [{version:active}];
 if(sql.startsWith('SELECT student_id'))return [];
 const [v,offset]=params;
 let m=/^SELECT \* FROM (\w+) WHERE/.exec(sql);
 if(m)return db[m[1]].filter(x=>x.import_version===v).sort((a,b)=>a.id.localeCompare(b.id)).slice(offset,offset+250);
 if(m=/^DELETE FROM (\w+) WHERE/.exec(sql)){
   if(active!==v)db[m[1]]=db[m[1]].filter(x=>x.import_version!==v);
   return [];
 }
 if(m=/^INSERT INTO (\w+) \(([^)]+)\)/.exec(sql)){
   if(stagedWriteFails)throw Error('Fixture write failure');
   const cols=m[2].split(',');
   for(let i=0;i<params.length;i+=cols.length)db[m[1]].push(Object.fromEntries(cols.map((c,j)=>[c,params[i+j]])));
   return [];
 }
 if(sql.startsWith('UPDATE fee_import_state')) {if(active===offset)active=v;return [];}
 throw Error('Unknown SQL');
 }};
}
test('preview executes only SELECTs and successful apply verifies then activates once',async()=>{
 const s=fakeDb();assert.equal((await execute(b(),s.query)).outcome,'preview');
 assert(s.sqls.every(x=>x.startsWith('SELECT ')));
 assert.equal(s.active(),ver);
 assert.equal((await execute(b(),s.query,true)).outcome,'activated');
 assert.notEqual(s.active(),ver);
 assert.equal((await execute(b(),s.query,true)).outcome,'no_change');
 assert.equal(s.sqls.filter(x=>x.startsWith('UPDATE fee_import_state')).length,1);
});
test('failed staging never points the site at partial data',async()=>{
 const s=fakeDb(true);await assert.rejects(()=>execute(b(),s.query,true),/Fixture write failure/);
 assert.equal(s.active(),ver);
 assert(!s.sqls.some(x=>x.startsWith('UPDATE fee_import_state')));
});

test('guard rejects changed live baseline and inaccurate projected total before writes',async()=>{const s=fakeDb();const wrong={active:'other',checksum:'a'.repeat(64),rows:1,excluded:undefined,old:1900,next:1400,changed:1,blocked:0};await assert.rejects(()=>execute(b(),s.query,true,wrong));assert(!s.sqls.some(q=>q.startsWith('DELETE')||q.startsWith('UPDATE')||q.startsWith('INSERT')));const t=fakeDb();const mismatched={...wrong,active:ver,next:123};await assert.rejects(()=>execute(b(),t.query,true,mismatched));assert(!t.sqls.some(q=>q.startsWith('DELETE')||q.startsWith('UPDATE')||q.startsWith('INSERT')));});
test('report and source IDs match live portal lookup',()=>{const {next}=plan(b(),seed(),[],'portal');for(const r of next.fee_reports)assert.equal(r.id,'portal:'+r.student_id);for(const s of next.fee_sources)assert.equal(s.id,'portal:'+s.source_id);});
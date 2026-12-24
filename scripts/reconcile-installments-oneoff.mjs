import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {openBundle} from './tuition-transfer.mjs';
import {execute} from './sync-schoolbilling-current.mjs';
let stage='source validation';
try {
 const apply=process.argv.includes('--apply');
 assert(process.env.GITHUB_REF==='refs/heads/ops/reconcile-installments-20261224'&&process.env.GITHUB_EVENT_NAME==='push');
 const secret=process.env.ROSTER_CREDENTIAL_KEY,token=process.env.CLOUDFLARE_D1_API_TOKEN;
 assert(secret&&token);
 const compressed=openBundle(JSON.parse(await readFile(new URL('../cloudflare/reconcile-installments.enc.json',import.meta.url),'utf8')),secret);
 assert(compressed.codec==='gzip-json-v1');
 const b=JSON.parse(gunzipSync(Buffer.from(compressed.data,'base64'),{maxOutputLength:4000000}).toString('utf8'));
 const age=Date.now()-Date.parse(b.current.revised_at);
 assert(age>=-60000&&age<3*60*60*1000);
 assert(b.schema==='cnr-schoolbilling-current-preview-v1'&&b.current.rooms.length===55&&b.current.rows.length===1556&&b.unknown===2&&b.corrected.length===3);
 assert(new Set(b.corrected.map(r=>r.student_id)).size===3&&b.corrected.every(r=>r.receipt_total_cents===320000&&b.current.rows.some(s=>s.student_id===r.student_id&&s.class_room===r.class_room&&s.outstanding_cents===0)));
 assert(b.current.rows.reduce((a,r)=>a+r.outstanding_cents,0)===417535000);
 const endpoint='https://api.cloudflare.com/client/v4/accounts/dd35a924592f7b7a82dd21bba6aed1f6/d1/database/0a340b56-cc53-4e0c-9dd0-c4343aadbdf3/query';
 async function query(sql,params=[]){
   if(!apply)assert(/^\s*SELECT\b/i.test(sql),'preview not read only');
   const r=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(60000)});
   const j=await r.json();assert(r.ok&&j.success&&j.result.every(x=>x.success),'D1 query rejected');
   return j.result.flatMap(x=>x.results||[]);
 }
 stage='active preflight';
 const [active]=await query("SELECT version FROM fee_import_state WHERE id='active'");
 assert(active?.version);
 const [total]=await query('SELECT COALESCE(SUM(outstanding_cents),0) AS n FROM fee_entries WHERE import_version=? AND academic_year=2569 AND semester=2',[active.version]);
 let previous=[];
 for(const s of b.corrected){
   const [r]=await query('SELECT COALESCE(SUM(outstanding_cents),0) AS n FROM fee_entries WHERE import_version=? AND student_id=? AND academic_year=2569 AND semester=2',[active.version,s.student_id]);
   previous.push(Number(r.n));
 }
 assert.equal(Number(total.n),418665000,'active total changed');
 assert(previous.every(x=>x===320000),'unexpected corrected prior balance');
 const guard={active:active.version,checksum:b.current.checksum,rows:1556,excluded:2,old:418665000,next:417705000,changed:3,blocked:3};
 stage='compare complete source and historical invariants';
 const result=await execute(b,query,apply,guard);
 assert(result.outcome===(apply?'activated':'preview'));
 if(apply){
   stage='post-activation readback';
   const [v]=await query("SELECT version FROM fee_import_state WHERE id='active'");
   const [sum]=await query('SELECT COALESCE(SUM(outstanding_cents),0) AS n FROM fee_entries WHERE import_version=? AND academic_year=2569 AND semester=2',[v.version]);
   assert.equal(Number(sum.n),guard.next);
   for(const s of b.corrected){
     const [r]=await query('SELECT COALESCE(SUM(outstanding_cents),0) AS n FROM fee_entries WHERE import_version=? AND student_id=? AND academic_year=2569 AND semester=2',[v.version,s.student_id]);
     assert(Number(r.n)===0);
   }
 }
 console.log('CNR_INSTALLMENTS_'+(apply?'ACTIVATED':'PREVIEW')+' '+JSON.stringify({changed:3,prior:guard.old/100,final:guard.next/100,source:4175350,protectedExceptions:2,blocked:3,historicalUnchanged:true}));
}catch(e){console.error('CNR_INSTALLMENTS_STOPPED stage='+stage+'; no student records or credentials logged.');process.exitCode=1}

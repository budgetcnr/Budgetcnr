import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';import {readFile} from 'node:fs/promises';import {pathToFileURL} from 'node:url';import {openBundle} from './tuition-transfer.mjs';
const norm=s=>String(s??'').replace(/\s+/g,'');
export function plan(s,row,secret){
 assert(/^G\d{12}$/.test(s.g)&&/^\d{5}$/.test(s.id)&&/^ม\.[1-6]\/\d+$/.test(s.room),'invalid authorized scope');
 assert(row&&row.student_id===s.id&&norm(row.full_name)===norm(s.name)&&row.class_room===s.room,'identity mismatch');
 if(row.status!==undefined)assert(row.status==='กำลังศึกษา','not active');
 const password=s.g.slice(1);
 const hash=createHmac('sha256',secret).update(s.id+':'+password).digest('hex');
 assert(!row.credential_hash||row.credential_hash===hash,'existing different credential; not reset');
 return {password,hash,write:!row.credential_hash};
}
const api='https://api.cloudflare.com/client/v4/accounts/dd35a924592f7b7a82dd21bba6aed1f6/d1/database/0a340b56-cc53-4e0c-9dd0-c4343aadbdf3/query';
async function call(body){
 const r=await fetch(api,{method:'POST',headers:{Authorization:'Bearer '+process.env.CLOUDFLARE_D1_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
 const j=await r.json();assert(r.ok&&j.success&&Array.isArray(j.result)&&j.result.every(t=>t.success),'D1 rejected request');return j.result;
}
async function query(sql,params=[]){return(await call({sql,params})).flatMap(r=>r.results||[])}
async function main(){
 let stage='payload';
 try{
  const secret=process.env.ROSTER_CREDENTIAL_KEY;
  assert(secret&&process.env.CLOUDFLARE_D1_API_TOKEN,'missing secret');
  const p=openBundle(JSON.parse(await readFile(new URL('../cloudflare/activate-g-oneoff.enc.json',import.meta.url),'utf8')),secret);
  assert(p.op==='activate-g-20261224'&&Array.isArray(p.students)&&p.students.length===3&&new Set(p.students.map(s=>s.id)).size===3&&Date.now()<=Date.parse(p.expires)&&Date.now()>Date.parse(p.expires)-7200000,'scope/expiry invalid');
  stage='live deployment';
  const html=await fetch('https://budgetcnr.budget-cnr.workers.dev/tuition/',{cache:'no-store',signal:AbortSignal.timeout(20000)});
  assert(html.ok&&(await html.text()).includes('student-numeric-d7886f5f90c2'),'requested 12-digit UI not live');
  stage='identity preflight';
  const checks=[];
  for(const s of p.students){
   const rows=await query('SELECT student_id,full_name,class_room,status,credential_hash FROM student_roster WHERE student_id=?',[s.id]);
   assert(rows.length===1);
   checks.push({s,row:rows[0],...plan(s,rows[0],secret)});
  }
  console.log('CNR_G_PREVIEW '+JSON.stringify({students:checks.length,needsActivation:checks.filter(c=>c.write).length}));
  if(!process.argv.includes('--apply'))return;
  stage='guarded update';
  const batch=checks.filter(c=>c.write).map(c=>({sql:"UPDATE student_roster SET credential_hash=? WHERE student_id=? AND full_name=? AND class_room=? AND status=? AND (credential_hash IS NULL OR credential_hash='')",params:[c.hash,c.s.id,c.row.full_name,c.row.class_room,c.row.status]}));
  if(batch.length)await call({batch});
  stage='readback';
  for(const c of checks){
   const rows=await query('SELECT student_id,full_name,class_room,status,credential_hash FROM student_roster WHERE student_id=?',[c.s.id]);
   assert(rows.length===1&&rows[0].credential_hash===c.hash&&norm(rows[0].full_name)===norm(c.s.name)&&rows[0].class_room===c.s.room);
  }
  stage='production login verification';
  let verified=0;
  for(const c of checks){
   const r=await fetch('https://budgetcnr.budget-cnr.workers.dev/tuition/api/student-check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({studentId:c.s.id,nationalId:c.password}),signal:AbortSignal.timeout(60000)});
   assert(r.ok,'production login refused');
   const j=await r.json();assert(j.demo===false&&j.student?.studentId===c.s.id&&norm(j.student?.fullName)===norm(c.s.name)&&j.student?.classRoom===c.s.room,'identity/scope verification failed');
   verified++;
  }
  console.log('CNR_G_ACTIVATED '+JSON.stringify({accounts:checks.length,updated:batch.length,productionLoginsVerified:verified}));
 }catch(e){console.error('CNR_G_STOPPED stage='+stage+'; no credentials logged.');process.exitCode=1;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();

import assert from 'node:assert/strict';
import {readFile,appendFile} from 'node:fs/promises';
import {createHmac,randomBytes,pbkdf2Sync,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {openBundle} from './tuition-transfer.mjs';
const OP='coadvisor-20261224';
const ROOM='ม.2/9';
const norm=s=>String(s||'').trim().replace(/^(ครู|นาย|นางสาว|นาง)\s*/,'').replace(/\s+/g,'');
export function derive(secret, id, password, salt=randomBytes(16).toString('hex')){
 return 'v1$'+salt+'$'+pbkdf2Sync(secret+':'+id+':'+password,salt,100000,32,'sha256').toString('hex');
}
export function studentStatus(row,secret,id,national){
 if(!row)return 'missing';
 if(!row.credential_hash)return 'unset';
 const known=createHmac('sha256',secret).update(id+':'+national).digest('hex');
 return row.credential_hash===known?'original_code_only':'configured_unknown';
}
export function plan(p, candidates, roomRows, assigned, secret){
 assert(p.op===OP&&p.room===ROOM&&/^\d{6}$/.test(p.personnel)&&/^\d{8}$/.test(p.password)&&norm(p.name).length>1,'scope input invalid');
 assert(candidates.length<=1,'identity collision');
 const t=candidates[0];
 if(t)assert(norm(t.full_name)===norm(p.name)&&(!t.personnel_id||t.personnel_id===p.personnel),'teacher identity mismatch');
 const id=t?.id??'person-'+randomUUID().replaceAll('-','').slice(0,20);
 const others=roomRows.filter(r=>r.teacher_id!==id);
 assert(others.length===1&&roomRows.length<=2,'expected exactly one retained advisor');
 const keep=others[0].teacher_id, assignment=roomRows.length===1;
 assert(roomRows.length===1||roomRows.some(r=>r.teacher_id===id),'unknown second advisor');
 let mode=t?(Number(t.login_enabled)===1?'existing':'enable'):'create';
 if(mode==='enable'){
  assert(assigned.every(a=>a.class_room===ROOM),'disabled teacher has unrelated existing scope');
  assert(!t.personnel_id||!t.credential_hash||t.credential_hash===derive(secret,p.personnel,p.password,t.credential_hash.split('$')[1]),'disabled account has a different credential; no reset');
 }
 if(mode==='existing')assert(t.personnel_id===p.personnel&&t.credential_hash,'existing account identity not configured');
 const credential=mode==='existing'?t.credential_hash:derive(secret,p.personnel,p.password);
 return {id, keep, assignment, mode, credential, matchPassword: mode!=='existing'||credential===derive(secret,p.personnel,p.password,credential.split('$')[1])};
}
const account='dd35a924592f7b7a82dd21bba6aed1f6', database='0a340b56-cc53-4e0c-9dd0-c4343aadbdf3';
const url='https://api.cloudflare.com/client/v4/accounts/'+account+'/d1/database/'+database+'/query';
async function api(body){
 const r=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+process.env.CLOUDFLARE_D1_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
 const data=await r.json();
 assert(r.ok&&data.success&&Array.isArray(data.result)&&data.result.every(x=>x.success),'D1 query rejected');
 return data.result;
}
async function query(sql,params=[]){return (await api({sql,params})).flatMap(r=>r.results||[])}
const stmt=(sql,params=[])=>({sql,params});
function roomGuard(plan,p){
 return {sql:'(SELECT COUNT(*) FROM teacher_advisory_rooms WHERE class_room=?)=? AND EXISTS (SELECT 1 FROM teacher_advisory_rooms WHERE class_room=? AND teacher_id=?)',params:[p.room,plan.assignment?1:2,p.room,plan.keep]};
}
async function main(){
 let stage='validated payload';
 try{
 const secret=process.env.ROSTER_CREDENTIAL_KEY;
 assert(secret&&process.env.CLOUDFLARE_D1_API_TOKEN,'missing secrets');
 const p=openBundle(JSON.parse(await readFile(new URL('../cloudflare/coadvisor-oneoff.enc.json',import.meta.url),'utf8')),secret);
 assert(p.op===OP&&p.room===ROOM&&Date.now()<=Date.parse(p.expires)&&Date.now()>Date.parse(p.expires)-2*60*60*1000,'expired payload');
 assert(Array.isArray(p.students)&&p.students.length===3&&p.students.every(x=>/^\d{5}$/.test(x.id)&&/^G\d{12}$/.test(x.code)),'invalid read-only cases');
 stage='student read-only status';
 const statuses=[];
 for(const s of p.students){
  const rows=await query('SELECT credential_hash FROM student_roster WHERE student_id=?',[s.id]);
  assert(rows.length<=1);
  statuses.push(studentStatus(rows[0],secret,s.id,s.code));
 }
 console.log('CNR_STUDENT_STATUS '+JSON.stringify(statuses));
 stage='teacher preflight';
 const key=norm(p.name);
 const variants=[key,'ครู'+key,'นาย'+key,'นาง'+key,'นางสาว'+key];
 const candidates=await query("SELECT id,full_name,personnel_id,credential_hash,login_enabled,import_version FROM teacher_roster WHERE personnel_id=? OR replace(trim(full_name),' ','') IN (?,?,?,?,?)",[p.personnel,...variants]);
 const roomRows=await query('SELECT id,teacher_id,class_room FROM teacher_advisory_rooms WHERE class_room=? ORDER BY id',[p.room]);
 const assigned=candidates.length===1?await query('SELECT class_room FROM teacher_advisory_rooms WHERE teacher_id=? ORDER BY class_room',[candidates[0].id]):[];
 const count=Number((await query('SELECT COUNT(*) AS n FROM student_roster WHERE class_room=?',[p.room]))[0].n);
 assert(count>0,'room does not exist');
 const pl=plan(p,candidates,roomRows,assigned,secret);
 console.log('CNR_COADVISOR_PREVIEW '+JSON.stringify({mode:pl.mode,addAssignment:pl.assignment,retained:1,students:count,passwordMatches:pl.matchPassword}));
 if(!process.argv.includes('--apply'))return;
 stage='guarded batch';
 const g=roomGuard(pl,p);
 const statements=[];
 if(pl.mode==='create'){
  statements.push(stmt("INSERT INTO teacher_roster (id,full_name,department,rank,personnel_id,credential_hash,source_url,source_academic_year,import_version,login_enabled) SELECT ?,?,'','',?,?,'',2569,?,0 WHERE "+g.sql+" AND NOT EXISTS (SELECT 1 FROM teacher_roster WHERE personnel_id=?)",[pl.id,p.name,p.personnel,pl.credential,OP,...g.params,p.personnel]));
 }
 if(pl.assignment){
  statements.push(stmt("INSERT INTO teacher_advisory_rooms (id,teacher_id,class_room,source,import_version) SELECT ?,?,?,?,? WHERE "+g.sql+" AND EXISTS(SELECT 1 FROM teacher_roster WHERE id=? AND (personnel_id IS NULL OR personnel_id=?)) AND NOT EXISTS(SELECT 1 FROM teacher_advisory_rooms WHERE teacher_id=? AND class_room=?)",[pl.id+':'+p.room,pl.id,p.room,'user-confirmed',OP,...g.params,pl.id,p.personnel,pl.id,p.room]));
 }
 if(pl.mode!=='existing'){
  statements.push(stmt("UPDATE teacher_roster SET personnel_id=?,credential_hash=?,login_enabled=1,import_version=? WHERE id=? AND (personnel_id IS NULL OR personnel_id=?) AND login_enabled=0 AND EXISTS(SELECT 1 FROM teacher_advisory_rooms WHERE teacher_id=? AND class_room=?) AND (SELECT COUNT(*) FROM teacher_advisory_rooms WHERE class_room=?)=2 AND EXISTS(SELECT 1 FROM teacher_advisory_rooms WHERE teacher_id=? AND class_room=?) AND NOT EXISTS(SELECT 1 FROM teacher_advisory_rooms WHERE teacher_id=? AND class_room<>?)",[p.personnel,pl.credential,OP,pl.id,p.personnel,pl.id,p.room,p.room,pl.keep,p.room,pl.id,p.room]));
 }
 if(statements.length)await api({batch:statements});
 stage='readback';
 const afterRoom=await query('SELECT teacher_id FROM teacher_advisory_rooms WHERE class_room=? ORDER BY teacher_id',[p.room]);
 assert.deepEqual(afterRoom.map(r=>r.teacher_id).sort(),[pl.keep,pl.id].sort(),'room verification failed');
 const after=await query('SELECT id,full_name,personnel_id,credential_hash,login_enabled FROM teacher_roster WHERE id=?',[pl.id]);
 assert(after.length===1&&after[0].personnel_id===p.personnel&&norm(after[0].full_name)===key&&after[0].credential_hash===pl.credential&&Number(after[0].login_enabled)===1,'account verification failed');
 const actualAssigned=await query('SELECT class_room FROM teacher_advisory_rooms WHERE teacher_id=? ORDER BY class_room',[pl.id]);
 const expected=[...new Set([...assigned.map(r=>r.class_room),p.room])].sort();
 assert.deepEqual([...new Set(actualAssigned.map(r=>r.class_room))].sort(),expected,'scope verification failed');
 // Authenticate once with the supplied password only if it matches the verified hash; never log response records.
 stage='login verification';
 let login='existing_password_retained';
 if(pl.matchPassword){
  const response=await fetch('https://budgetcnr.budget-cnr.workers.dev/tuition/api/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({teacherId:p.personnel,password:p.password}),signal:AbortSignal.timeout(60000)});
  assert(response.ok,'profile updated but login verification failed');
  const result=await response.json();
  assert(!result.demo&&result.teacher?.id===p.personnel&&norm(result.teacher?.name)===key&&result.teacher?.classRoom.split(',').map(t=>t.trim()).sort().join('|')===expected.join('|'),'login scope verification failed');
  assert(result.students?.some(s=>s.classRoom===p.room)&&result.students.every(s=>expected.includes(s.classRoom)),'student scope verification failed');
  login='verified';
 }
 console.log('CNR_COADVISOR_ACTIVATED '+JSON.stringify({mode:pl.mode,retained:1,advisorCount:2,roomStudents:count,login,otherScopes:expected.length-1}));
 }catch(e){console.error('CNR_COADVISOR_STOPPED stage='+stage+'; no credentials logged.');process.exitCode=1;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();

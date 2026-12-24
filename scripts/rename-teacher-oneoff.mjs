import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {pathToFileURL} from 'node:url';import {openBundle} from './tuition-transfer.mjs';
const normalize=s=>String(s??'').trim().replace(/^(นาย|นางสาว|นาง|ครู)\s*/,'').replace(/\s+/g,'');
const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function replaceAdvisor(value,p){
 const pattern=p.oldName.split(/\s+/).map(esc).join('\\s*');
 const full=new RegExp('(^|[\\s,;/&]+)(?:(?:ครู|นาย|นางสาว|นาง)\\s*)?'+pattern+'(?=$|[\\s,;/&])','gu');
 let result=value.replace(full,(_m,spaces)=>spaces+'ครู'+p.newName);
 // Only replace a title + short given name when the name is standalone or clearly separated.
 const short=new RegExp('(^|[\\s,;/&]+)(?:ครู|นาย|นางสาว|นาง)\\s*'+esc(p.oldGiven)+'(?=$|[;,/&]|\\s+(?:ครู|นาย|นางสาว|นาง))','gu');
 return result.replace(short,(_m,spaces)=>spaces+'ครู'+p.newName);
}
const endpoint='https://api.cloudflare.com/client/v4/accounts/dd35a924592f7b7a82dd21bba6aed1f6/d1/database/0a340b56-cc53-4e0c-9dd0-c4343aadbdf3/query';
async function api(body){
 const r=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+process.env.CLOUDFLARE_D1_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
 const j=await r.json();assert(r.ok&&j.success&&j.result.every(x=>x.success),'D1 rejected');return j.result;
}
const query=async(sql,params=[])=>(await api({sql,params})).flatMap(x=>x.results||[]);
const same=(a,b)=>assert.deepEqual(a,b);
async function main() {
 let stage='payload';
 try{
 const secret=process.env.ROSTER_CREDENTIAL_KEY;
 assert(secret&&process.env.CLOUDFLARE_D1_API_TOKEN);
 const p=openBundle(JSON.parse(await readFile(new URL('../cloudflare/rename-teacher-oneoff.enc.json',import.meta.url),'utf8')),secret);
 assert(p.op==='rename-teacher-20261224'&&/^\d{5,6}$/.test(p.personnel)&&p.oldName.startsWith(p.oldGiven+' ')&&p.newName.length>3&&Date.now()<=Date.parse(p.expires)&&Date.now()>Date.parse(p.expires)-7200000);
 stage='identity lookup';
 const oldNorm=normalize(p.oldName),newNorm=normalize(p.newName);
 const candidates=await query("SELECT * FROM teacher_roster WHERE personnel_id=? OR full_name LIKE ? OR full_name LIKE ?",[p.personnel,'%'+p.oldGiven+'%','%'+p.newName.split(' ')[0]+'%']);
 const matches=candidates.filter(t=>[oldNorm,newNorm].includes(normalize(t.full_name)));
 console.log('CNR_RENAME_IDENTITY '+JSON.stringify({candidates:candidates.length,exactNameMatches:matches.length,personnelMatches:candidates.filter(t=>t.personnel_id===p.personnel).length}));
 stage='exact name identity';
 assert(matches.length===1,'name not uniquely identified');
 const old=matches[0];
 // The person is identified by exact old or new full name; the source personnel code
 // may be absent in the live roster, but never rename a different account with that code.
 assert(!candidates.some(t=>t.id!==old.id&&t.personnel_id===p.personnel),'personnel code belongs to another account');
 assert(!old.personnel_id||old.personnel_id===p.personnel,'source personnel code conflict');
 stage='display name collision';
 const currentNames=await query("SELECT id,full_name FROM teacher_roster WHERE replace(full_name,' ','') LIKE ?",['%'+newNorm+'%']);
 assert(!currentNames.some(t=>t.id!==old.id&&normalize(t.full_name)===newNorm),'new name belongs to another account');
 const rooms=await query('SELECT * FROM teacher_advisory_rooms WHERE teacher_id=? ORDER BY id',[old.id]);
 stage='advisor references';
 const rows=await query('SELECT student_id,advisor FROM student_roster WHERE advisor LIKE ? ORDER BY student_id',['%'+p.oldGiven+'%']);
 const replacements=rows.map(r=>({...r,newAdvisor:replaceAdvisor(r.advisor,p)}));
 console.log('CNR_RENAME_REFERENCES '+JSON.stringify({rows:rows.length,unmatched:replacements.filter(r=>r.advisor===r.newAdvisor||r.newAdvisor.includes(p.oldGiven)).length}));
 assert(replacements.every(r=>r.advisor!==r.newAdvisor&&!r.newAdvisor.includes(p.oldGiven)),'ambiguous advisor text; no writes');
 const groups=new Map();
 for(const r of replacements)groups.set(r.advisor,r.newAdvisor);
 console.log('CNR_RENAME_PREVIEW '+JSON.stringify({teacherChanged:old.full_name!==p.newName,studentAdvisorRows:rows.length,advisoryRooms:rooms.length}));
 if(!process.argv.includes('--apply'))return;
 stage='guarded batch';
 const batch=[];
 if(old.full_name!==p.newName)batch.push({sql:'UPDATE teacher_roster SET full_name=? WHERE id=? AND personnel_id IS ? AND full_name=?',[ 'params']:[p.newName,old.id,old.personnel_id,old.full_name]});
 for(const [before,after] of groups)batch.push({sql:'UPDATE student_roster SET advisor=? WHERE advisor=? AND EXISTS (SELECT 1 FROM teacher_roster WHERE id=? AND personnel_id IS ? AND full_name=?)',params:[after,before,old.id,old.personnel_id,p.newName]});
 if(batch.length)await api({batch});
 stage='readback';
 const [after]=await query('SELECT * FROM teacher_roster WHERE id=?',[old.id]);
 same(after,{...old,full_name:p.newName});
 same(await query('SELECT * FROM teacher_advisory_rooms WHERE teacher_id=? ORDER BY id',[old.id]),rooms);
 for(const r of replacements) {
    const x=await query('SELECT advisor FROM student_roster WHERE student_id=?',[r.student_id]);
    same(x,[{advisor:r.newAdvisor}]);
 }
 assert.equal((await query('SELECT COUNT(*) AS n FROM student_roster WHERE advisor LIKE ?',['%'+p.oldGiven+'%']))[0].n,0);
 console.log('CNR_RENAME_VERIFIED '+JSON.stringify({teacher:1,studentAdvisorRows:rows.length,advisoryRooms:rooms.length,credentialsUnchanged:true}));
 }catch(e){console.error('CNR_RENAME_STOPPED stage='+stage+'; no personal data logged.');process.exitCode=1;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main()

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,appendFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {openBundle} from './tuition-transfer.mjs';

const columns = {
 fee_sources:['id','source_id','import_version','class_room','title','url','as_of','total_cents','row_count','complete'],
 fee_entries:['id','student_id','import_version','source_id','academic_year','semester','class_room','item','outstanding_cents'],
 fee_reports:['id','student_id','import_version','source_id','total_cents','details_available','payment_note'],
};
const nowterm = (y,s) => y===2569 && s===2;
const room = /^ม\.[1-6]\/[1-9]\d?$/u;
const idre = /^\d{4,10}$/;
const sid = r => [r.student_id,r.academic_year,r.semester].join(':');
const money = x => Number.isSafeInteger(x) && x>=0;
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const versionOf = (active,bundle) => 'tuition-schoolbilling-'+createHash('sha256')
  .update(JSON.stringify([active,bundle])).digest('hex').slice(0,24);

export function plan(b,old,roster,version) {
 assert.equal(b.schema,'cnr-schoolbilling-current-preview-v1');
 const list=['current'];
 const activeSources=new Map(old.fee_sources.map(s=>[s.source_id,s]));
 const oldReports=new Map(old.fee_reports.map(s=>[s.student_id,s]));
 const oldRows=new Map();
 for(const r of old.fee_entries) {
   const key=sid(r);
   const group=oldRows.get(key)??[];
   group.push(r);oldRows.set(key,group);
 }
 const rosterSet = new Set(roster.map(r=>r.student_id));
 const replacements = new Map();
 const deltas = new Map();
 const changedRooms=new Map();
 const counts={current:0,arrears:0,blocked:0,absent:0,newAccounts:0};
 for(const scope of list) {
   const data=b[scope], rooms=new Set(data.rooms);
   assert(/^([0-9]{4})-[0-9]{2}-[0-9]{2}T/.test(data.revised_at)&&Number.isFinite(Date.parse(data.revised_at)));
   assert(Date.parse(data.revised_at)<=Date.now()+60000,'Source is future dated');
   assert(/^[a-f0-9]{64}$/.test(data.checksum));
   assert(rooms.size===data.rooms.length && rooms.size>0 && [...rooms].every(r=>room.test(r)));
   assert(data.rows.length>0 && data.rows.length<50000);
   if(scope==='arrears') {
     assert(/^\d{4}-\d{2}-\d{2}$/.test(data.as_of));
     assert(Number.isSafeInteger(data.pending_roster_rows) && data.pending_roster_rows>=0);
     counts.newAccounts=data.pending_roster_rows;
   }
   const marker='weekly-revision:'+scope;
   const prevMarker=activeSources.get(marker);
   if(prevMarker) {
     assert(prevMarker.as_of && Date.parse(prevMarker.as_of)<=Date.parse(data.revised_at),'Older source revision');
     assert(prevMarker.as_of!==data.revised_at || prevMarker.url===data.checksum,'Source changed without revision');
   }
   const seen = new Set();
   const seenStudents = new Set();
   for(const row of data.rows) {
     const {student_id,class_room,academic_year,semester,outstanding_cents}=row;
     assert(idre.test(student_id)&&rooms.has(class_room)&&Number.isInteger(academic_year)&&[1,2].includes(semester)&&money(outstanding_cents));
     assert(scope==='current' ? nowterm(academic_year,semester) :
       academic_year>=2500 && (academic_year<2569 || (academic_year===2569 && semester===1)), 'Scope overlap');
     const key=sid(row);
     assert(!seen.has(key),'Duplicate key');
     seen.add(key);
     seenStudents.add(student_id);
     const entries=oldRows.get(key)??[];
     const before=entries.reduce((n,e)=>n+e.outstanding_cents,0);
     assert(money(before));
     if(before===outstanding_cents) continue;
     if(!rosterSet.has(student_id)&&!oldReports.has(student_id)&&!entries.length) {
       ++counts.blocked; continue; // No account creation via a fee workbook.
     }
     if(scope==='arrears') {
       // Blank historical cells parse to zero; keep any existing positive balance.
       if(outstanding_cents===0&&before>0) {++counts.blocked;continue;}
       if(entries.some(e=>{
         const src=activeSources.get(e.source_id);
         return src && /^\d{4}-\d{2}-\d{2}$/.test(src.as_of) && src.as_of>data.as_of;
       })) {++counts.blocked;continue;}
     }
     const source_id='schoolbilling:'+scope+':'+class_room;
     changedRooms.set(source_id,{scope,class_room});
     replacements.set(key,{student_id,class_room,academic_year,semester,outstanding_cents,
       item:'ยอดค้างค่าเทอม',source_id});
     const diff=deltas.get(student_id)??{value:0,source_id};
     diff.value+=outstanding_cents-before; diff.source_id=source_id; deltas.set(student_id,diff);
     ++counts[scope];
   }
   for(const r of old.fee_entries) if(rooms.has(r.class_room)&&r.outstanding_cents>0&&
     (scope==='current'?nowterm(r.academic_year,r.semester):!nowterm(r.academic_year,r.semester)&&r.academic_year<=2569) &&
     !seenStudents.has(r.student_id)) ++counts.absent;
 }
 if(!replacements.size) return {counts,next:null};
 const newRows=old.fee_entries.filter(r=>!replacements.has(sid(r))).concat([...replacements.values()])
   .map((r,i)=>({...r,id:version+':e:'+i,import_version:version}));
 const oldSums=new Map();
 for(const r of old.fee_entries) oldSums.set(r.student_id,(oldSums.get(r.student_id)??0)+r.outstanding_cents);
 const reports=old.fee_reports.filter(r=>!deltas.has(r.student_id)).map(r=>({...r,id:version+':'+r.student_id,import_version:version}));
 for(const [student_id,diff] of deltas) {
   const prev=oldReports.get(student_id);
   const total_cents=(prev?.total_cents??oldSums.get(student_id)??0)+diff.value;
   assert(money(total_cents),'Invalid patched report balance');
   reports.push({id:version+':'+student_id,import_version:version,student_id,
     source_id:prev?.source_id??diff.source_id,total_cents,
     details_available:prev?.details_available??1,payment_note:prev?.payment_note??''});
 }
 for(const [source_id,x] of changedRooms) {
   const data=b[x.scope];
   activeSources.set(source_id,{source_id,class_room:x.class_room,title:'Verified SchoolBilling reports',
     url:'',as_of:data.revised_at.slice(0,10),total_cents:0,row_count:0,complete:0});
 }
 for(const scope of list) {
   const data=b[scope],source_id='weekly-revision:'+scope;
   activeSources.set(source_id,{source_id,class_room:'',title:'SchoolBilling current-term revision',
     url:data.checksum,as_of:data.revised_at,total_cents:0,row_count:0,complete:0});
 }
 const sums=new Map();
 for(const r of reports){
   assert(activeSources.has(r.source_id),'Missing report source');
   const s=sums.get(r.source_id)??{amount:0,count:0};
   s.amount+=r.total_cents; s.count++;sums.set(r.source_id,s);
 }
 for(const r of newRows) assert(activeSources.has(r.source_id),'Missing entry source');
 const sources=[...activeSources.values()].map(s=>({...s,id:version+':'+s.source_id,import_version:version,
   total_cents:sums.get(s.source_id)?.amount??0,row_count:sums.get(s.source_id)?.count??0}));
 const next={fee_entries:newRows,fee_reports:reports,fee_sources:sources};
 for(const [t,rs] of Object.entries(next)) {
    assert.equal(new Set(rs.map(r=>r.id)).size,rs.length);
    for(const r of rs) assert(columns[t].every(c=>Object.hasOwn(r,c)));
 }
 return {counts,next};
}

export async function execute(b,query,apply=false,guard=null) {
 const [active] = await query("SELECT version FROM fee_import_state WHERE id='active'");
 assert(active?.version,'Active version missing');
 if(guard) assert.equal(active.version,guard.active,'Live snapshot changed since preview');
 const old={};
 const select = async(t,v) => {
   const rows=[];
   for(let page=0;page<400;page++) {
     const part=await query('SELECT * FROM '+t+' WHERE import_version=? ORDER BY id LIMIT 250 OFFSET ?',[v,page*250]);
     rows.push(...part);
     if(part.length<250) return rows;
   }
   throw Error('Snapshot row limit reached');
 };
 for(const t of Object.keys(columns)) old[t]=await select(t,active.version);
 // Existing records can be updated with no roster read. Only new fee records
 // need to establish that the student already has a valid account.
 const studentIds=new Set(b.current.rows.map(r=>r.student_id));
 for(const r of old.fee_entries) studentIds.delete(r.student_id);
 for(const r of old.fee_reports) studentIds.delete(r.student_id);
 const request=[...studentIds].filter(x=>idre.test(x)), roster=[];
 for(let i=0;i<request.length;i+=80) {
   const group=request.slice(i,i+80);
   roster.push(...await query('SELECT student_id FROM student_roster WHERE student_id IN ('+group.map(()=>'?').join(',')+')',group));
 }
 const version=versionOf(active.version,b);
 const {counts,next}=plan(b,old,roster,version);
 if(guard) {
   const sumCurrent = rs => rs.filter(r=>nowterm(r.academic_year,r.semester)).reduce((a,r)=>a+r.outstanding_cents,0);
   assert(next);
   const compared={active:active.version,checksum:b.current.checksum,rows:b.current.rows.length,excluded:b.unknown,old:sumCurrent(old.fee_entries),next:sumCurrent(next.fee_entries),changed:counts.current,blocked:counts.blocked};
   if(guard.digest) assert.equal(createHash('sha256').update(JSON.stringify(compared)).digest('hex'),guard.digest,'Approved preview no longer matches');
   else assert.deepEqual(compared,guard);
   const hist=rs=>rs.filter(r=>!nowterm(r.academic_year,r.semester)).map(r=>[r.student_id,r.academic_year,r.semester,r.class_room,r.item,r.source_id,r.outstanding_cents]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
   assert(same(hist(old.fee_entries),hist(next.fee_entries)),'Historical scope modified');
 }
 if (!next) return {outcome:'no_change',counts};
 if (!apply) return {outcome:'preview',counts};
 for(const t of Object.keys(columns)) {
   assert.notEqual(version,active.version);
   await query("DELETE FROM "+t+" WHERE import_version=? AND NOT EXISTS (SELECT 1 FROM fee_import_state WHERE id='active' AND version=?)",[version,version]);
   const cols=columns[t],size=Math.floor(90/cols.length);
   for(let i=0;i<next[t].length;i+=size) {
     const group=next[t].slice(i,i+size);
     await query('INSERT INTO '+t+' ('+cols.join(',')+') VALUES '+group.map(()=> '('+cols.map(()=>'?').join(',')+')').join(','),group.flatMap(r=>cols.map(c=>r[c])));
   }
   const canon=rows=>rows.map(r=>cols.map(c=>r[c])).sort((a,b)=>a[0].localeCompare(b[0]));
   assert(same(canon(await select(t,version)),canon(next[t])),'Snapshot readback failed');
 }
 await query("UPDATE fee_import_state SET version=? WHERE id='active' AND version=?",[version,active.version]);
 const [verified]=await query("SELECT version FROM fee_import_state WHERE id='active'");
 assert.equal(verified?.version,version,'Another import switched the active version');
 return {outcome:'activated',counts};
}

async function main() {
 const [,,path,...args]=process.argv,apply=args.includes('--apply');
 assert(path&&!path.startsWith('--'));
 if(apply) assert(process.env.GITHUB_REF==='refs/heads/main'&&process.env.GITHUB_EVENT_NAME==='push','Production apply guard');
 const token=process.env.CLOUDFLARE_D1_API_TOKEN;
 assert(token);
 const endpoint='https://api.cloudflare.com/client/v4/accounts/dd35a924592f7b7a82dd21bba6aed1f6/d1/database/0a340b56-cc53-4e0c-9dd0-c4343aadbdf3/query';
 const query=async(sql,params=[])=>{
   if(!apply) assert(/^\s*SELECT\b/i.test(sql),'Preview can only read D1');
   const r=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,
     'Content-Type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(30000)});
   if(!r.ok) throw Error('D1 request rejected');
   const payload=await r.json();
   assert(payload.success&&payload.result.every(r=>r.success),'D1 query failed');
   return payload.result.flatMap(r=>r.results??[]);
 };
 const envelope=await readFile(path,'utf8');
 assert.equal(createHash('sha256').update(envelope).digest('hex'),'8365bac08461480830d56d3bbce7ae2e8b72fa7939730fc569978f5f92aa7b68','Not the approved preview payload');
 const compressed=openBundle(JSON.parse(envelope),process.env.ROSTER_CREDENTIAL_KEY);
 assert.equal(compressed.codec,'gzip-json-v1');
 const b=JSON.parse(gunzipSync(Buffer.from(compressed.data,'base64'),{maxOutputLength:4_000_000}).toString('utf8'));
 const admitted=Date.parse(b.current.revised_at), age=Date.now()-admitted;
 assert(Number.isFinite(age)&&age>=-60000&&age<3*60*60*1000,'Expired SchoolBilling preview');
 const r=await execute(b,query,apply,{"active":"tuition-weekly-eae41718c22e4b5e38ea4350","digest":"7435a7e7250daca770f7d818b70b98df0233a872d7372a94daea4da23b756da1"});
 const message= ['CNR_SCHOOLBILLING_CURRENT',r.outcome,
   (r.counts.absent||r.counts.blocked||r.counts.newAccounts)?'review_required':'no_exceptions'].join(' ');
 console.log(message);
 if(process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,message+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) main().catch(()=>{
 console.error('CNR_SCHOOLBILLING_CURRENT failed. Not confirmed active. No student records or amounts printed.');
 process.exitCode=1;
});

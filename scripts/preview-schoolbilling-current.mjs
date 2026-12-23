import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {openBundle,sealBundle} from './tuition-transfer.mjs';
const money=v=>Number.isSafeInteger(v)&&v>=0;
const idre=/^\d{5}$/;
export function compare(b,old,roster,reports) {
  assert.equal(b.schema,'cnr-schoolbilling-current-preview-v1');
  assert(Number.isFinite(Date.parse(b.current.revised_at)));
  const ids=new Set(), rooms=new Set(b.current.rooms);
  assert(rooms.size===b.current.rooms.length&&rooms.size>0&&[...rooms].every(r=>/^ม\.[1-6]\/\d{1,2}$/.test(r)));
  assert(b.unknown>=0&&Number.isSafeInteger(b.unknown));
  const oldMap=new Map(old.map(r=>[r.student_id,r.cents]));
  assert(oldMap.size===old.length&&old.every(r=>/^\d{4,10}$/.test(r.student_id)&&money(r.cents)));
  const known=new Set(roster.map(r=>r.student_id)), reportMap=new Map(reports.map(r=>[r.student_id,r.total_cents]));
  const stats={source_rows:0,source_cents:0,excluded_source:b.unknown,old_rows:old.length,old_cents:old.reduce((n,r)=>n+r.cents,0),changed:0,unchanged:0,missing_account:0,report_conflict:0,decrease_cents:0,increase_cents:0,removed_from_source:0,preserved_cents:0,cleared:0};
  for(const r of b.current.rows){
    assert(idre.test(r.student_id)&&rooms.has(r.class_room)&&r.academic_year===2569&&r.semester===2&&money(r.outstanding_cents)&&!ids.has(r.student_id));
    ids.add(r.student_id);
    stats.source_rows++;stats.source_cents+=r.outstanding_cents;
    const before=oldMap.get(r.student_id)??0, after=r.outstanding_cents, delta=after-before;
    if(!delta){stats.unchanged++;continue;}
    if(!oldMap.has(r.student_id)&&!known.has(r.student_id)&&!reportMap.has(r.student_id)){stats.missing_account++;continue;}
    const report=reportMap.get(r.student_id);
    if(report!==undefined&&(!money(report)||report<before||!money(report+delta))){stats.report_conflict++;continue;}
    stats.changed++;
    if(delta<0)stats.decrease_cents-=delta;
    if(delta>0)stats.increase_cents+=delta;
    if(before>0&&after===0)stats.cleared++;
  }
  for(const r of old)if(r.cents>0&&!ids.has(r.student_id)){stats.removed_from_source++;stats.preserved_cents+=r.cents;}
  return stats;
}
async function run(){
 const token=process.env.CLOUDFLARE_D1_API_TOKEN;
 assert(token);
 const endpoint='https://api.cloudflare.com/client/v4/accounts/dd35a924592f7b7a82dd21bba6aed1f6/d1/database/0a340b56-cc53-4e0c-9dd0-c4343aadbdf3/query';
 const q=async(sql,params=[])=>{
   assert(/^\s*SELECT\b/i.test(sql)&&!sql.includes(';'),'Read only');
   const r=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(30000)});
   assert(r.ok); const b=await r.json(); assert(b.success&&b.result.every(x=>x.success));return b.result.flatMap(x=>x.results??[]);
 };
 const wrapped=openBundle(JSON.parse(await readFile(process.argv[2],'utf8')),process.env.ROSTER_CREDENTIAL_KEY);
 assert.equal(wrapped.codec,'gzip-json-v1');
 const b=JSON.parse(gunzipSync(Buffer.from(wrapped.data,'base64'),{maxOutputLength:4_000_000}).toString('utf8'));
 const [{version}]=await q("SELECT version FROM fee_import_state WHERE id='active'");assert(version);
 const paginate=async(sql,params)=>{const rows=[];for(let p=0;p<500;p++){const a=await q(sql+' LIMIT 250 OFFSET ?',[...params,p*250]);rows.push(...a);if(a.length<250)return rows;}throw Error('Row limit');};
 const old=await paginate('SELECT student_id,SUM(outstanding_cents) AS cents FROM fee_entries WHERE import_version=? AND academic_year=2569 AND semester=2 GROUP BY student_id ORDER BY student_id',[version]);
 const reports=await paginate('SELECT student_id,total_cents FROM fee_reports WHERE import_version=? ORDER BY student_id',[version]);
 const roster=[];const ids=b.current.rows.map(x=>x.student_id);for(let p=0;p<ids.length;p+=80){let batch=ids.slice(p,p+80);roster.push(...await q('SELECT student_id FROM student_roster WHERE student_id IN ('+batch.map(()=>'?').join(',')+')',batch));}
 const stats=compare(b,old,roster,reports);
 const [active]=await q("SELECT version FROM fee_import_state WHERE id='active'");assert.equal(active.version,version);
 console.log('SCHOOLBILLING_PREVIEW_OK');
 console.log('SCHOOLBILLING_ENCRYPTED_RECEIPT '+JSON.stringify(sealBundle({version,stats,checksum:b.current.checksum},b.receipt_public)));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(()=>{console.error('SCHOOLBILLING_PREVIEW_FAILED — no writes attempted');process.exitCode=1;});

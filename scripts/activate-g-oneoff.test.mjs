import assert from 'node:assert/strict';import test from 'node:test';
import {plan} from './activate-g-oneoff.mjs';
const sample={id:'12345',name:'Example Student',room:'ม.1/1',g:'G123456789012'};
const row={student_id:sample.id,full_name:sample.name,class_room:sample.room,credential_hash:null};
test('strip exactly G from authorized identity and hash 12 digits',()=>{
 const p=plan(sample,row,'sample-key');assert.equal(p.password,'123456789012');assert.equal(p.hash.length,64);assert.equal(p.write,true)
});
test('fail closed on different name, room, student ID, status or existing password',()=>{
 for(const r of [{...row,full_name:'Another'}, {...row,class_room:'ม.1/2'}, {...row,student_id:'98765'}, {...row,credential_hash:'existing'},null])assert.throws(()=>plan(sample,r,'sample-key'))
});
test('preserve existing matching credential, reject malformed code',()=>{
 const p=plan(sample,row,'sample-key');assert.equal(plan(sample,{...row,credential_hash:p.hash},'sample-key').write,false);
 assert.throws(()=>plan({...sample,g:'G123'},row,'sample-key'));
});

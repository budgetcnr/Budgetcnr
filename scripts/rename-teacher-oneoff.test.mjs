import test from 'node:test';import assert from 'node:assert/strict';import {replaceAdvisor} from './rename-teacher-oneoff.mjs';
const p={oldGiven:'Example',oldName:'Example Person',newName:'New Person'};
test('rename full name and title, retain co-advisor',()=>assert.equal(replaceAdvisor('ครูExample Person ครูOther Person',p),'ครูNew Person ครูOther Person'));
test('rename only an exact short name',()=>assert.equal(replaceAdvisor('ครูExample',p),'ครูNew Person'));
test('never alter unmatched names',()=>{assert.equal(replaceAdvisor('ครูExample2 Person',p),'ครูExample2 Person');assert.equal(replaceAdvisor('ครูOther Person',p),'ครูOther Person')});

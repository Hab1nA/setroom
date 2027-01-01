import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,backupOf,validateBackup} from '../server/store.js';
import {database,song,event} from './helpers.js';
test('songs, wishes, performances and corrected snapshots accept exactly one language category',async()=>{
 const store=new Store(database()),generation=(await store.read()).meta.generation;
 const id=await store.saveSong({...song(),generation});
 const eid=await store.savePerformance({...event(id,{status:'已完成'}),generation});
 for(const languages of [[],['日语'],['中文'],['仅日语','全语种'],['unknown']]){
  await assert.rejects(store.saveSong({...song(),languages,generation}),/仅日语/);
  await assert.rejects(store.saveWish({...song(),languages,initiator:'ko',supporters:'',generation}),/仅日语/);
  await assert.rejects(store.savePerformance({...event(id),languages,generation}),/仅日语/);
 }
 const raw=await store.read(),archived=raw.performances.find(e=>e.id===eid);
 await assert.rejects(store.savePerformance({...archived,generation,items:[{...raw.items[0],snapshot:{...raw.items[0].snapshot,languages:['日语']}}]},eid),/仅日语/);
});
test('legacy backups are converted to the two language categories and invalid values are rejected',async()=>{
 const store=new Store(database()),generation=(await store.read()).meta.generation;
 const id=await store.saveSong({...song('旧歌'),languages:['全语种'],generation});
 const eid=await store.savePerformance({...event(id,{status:'已完成'}),generation});
 const before=await store.read();
 const old=structuredClone({...backupOf(before),version:2});
 old.songs[0].languages=['中文'];
 old.performances[0].languages=['未注明'];
 old.items[0].snapshot.languages=['未注明'];
 const converted=validateBackup(old);
 assert.deepEqual(converted.songs[0].languages,['全语种']);
 assert.deepEqual(converted.performances[0].languages,['仅日语']);
 assert.deepEqual(converted.items[0].snapshot.languages,['仅日语']);
 const newBackup=backupOf(before);assert.equal(newBackup.version,4);
 assert.deepEqual(validateBackup(newBackup).songs,before.songs);
 const invalid=structuredClone(newBackup);invalid.songs[0].languages=['中文'];assert.throws(()=>validateBackup(invalid),/仅日语/);
 const unknown=structuredClone(old);unknown.songs[0].languages=['不认识的语言'];assert.throws(()=>validateBackup(unknown),/无法识别/);
 await store.restore(old,generation);
 const after=await store.read();
 assert.deepEqual(after.songs[0].languages,['全语种']);
 assert.deepEqual(after.items[0].snapshot.languages,['仅日语']);
 assert.equal(after.performances.find(e=>e.id===eid).status,'已完成');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,stateOf,backupOf,validateBackup} from '../server/store.js';
import {database,song} from './helpers.js';

test('schedule entries validate fields, keep revisions and sort by date/time', async () => {
  const store = new Store(database()), generation = (await store.read()).meta.generation;
  const first = await store.saveSchedule({title:'周五排练', date:'2027-02-05', time:'19:30', kind:'排练', location:'排练室', note:'带新谱', generation});
  const second = await store.saveSchedule({title:'采买', date:'2027-02-03', generation}); // defaults: kind 排练, empty time/location/note
  const raw = await store.read();
  const state = stateOf(raw);
  assert.deepEqual(state.schedule.map(s => s.title), ['采买', '周五排练']);
  assert.equal(raw.schedule.find(s => s.id === second).kind, '排练');
  assert.equal(raw.schedule.find(s => s.id === second).time, '');
  assert.equal(raw.schedule.find(s => s.id === first).time, '19:30');

  for (const invalid of [
    {title:'', date:'2027-02-05'},
    {title:'x', date:'2027-02-30'},
    {title:'x', date:'2027-02-05', time:'25:00'},
    {title:'x', date:'2027-02-05', time:'9:5'},
    {title:'x', date:'2027-02-05', kind:'其他类型'},
    {title:'x', date:'2027-02-05', note:123},
  ]) await assert.rejects(store.saveSchedule({...invalid, generation}), e => e.status === 400);

  await store.saveSchedule({title:'周五排练（改期）', date:'2027-02-06', time:'19:00', kind:'演出', location:'', note:'', generation, revision:1}, first);
  await assert.rejects(store.saveSchedule({title:'旧窗口', date:'2027-02-05', generation, revision:1}, first), e => e.status === 409);
  const updated = (await store.read()).schedule.find(s => s.id === first);
  assert.equal(updated.title, '周五排练（改期）');
  assert.equal(updated.revision, 2);
  assert.equal(updated.kind, '演出');
  await store.delete('schedule', second, {generation, revision:1});
  assert.equal((await store.read()).schedule.length, 1);
});

test('schedule round-trips through backups; legacy backups keep existing schedule', async () => {
  const store = new Store(database()), generation = (await store.read()).meta.generation;
  await store.saveSchedule({title:'集合', date:'2027-03-01', time:'13:00', kind:'其他', location:'西门', note:'别迟到', generation});
  const original = await store.read(), backup = backupOf(original);
  assert.equal(backup.schedule.length, 1);
  assert.equal(validateBackup(backup).schedule[0].title, '集合');

  const invalid = structuredClone(backup);
  invalid.schedule[0].kind = '无效';
  await assert.rejects(store.restore(invalid, generation), /日程类型/);
  assert.deepEqual(await store.read(), original);

  // Older backups (no schedule field) preserve current schedule.
  const legacy = structuredClone(backup);
  delete legacy.schedule;
  assert.equal(validateBackup(legacy).schedule, null);
  await store.restore(legacy, generation);
  assert.deepEqual((await store.read()).schedule, original.schedule);

  // Backup with an explicit empty schedule clears it.
  const nextGen = (await store.read()).meta.generation;
  await store.restore({...structuredClone(backup), schedule: []}, nextGen);
  assert.equal((await store.read()).schedule.length, 0);
  const freshGen = (await store.read()).meta.generation;
  await store.restore(backup, freshGen);
  assert.equal((await store.read()).schedule[0].title, '集合');
  assert.throws(() => validateBackup({...backup, schedule: 'nope'}), /日程格式/);
  assert.throws(() => validateBackup({...backup, schedule: [backup.schedule[0], {...backup.schedule[0]}]}), /重复的日程标识/);
});

test('schedule entries do not leak into the public live projection', async () => {
  const store = new Store(database()), generation = (await store.read()).meta.generation;
  const songId = await store.saveSong({...song('曲目'), generation});
  await store.saveSchedule({title:'内部排练', date:'2027-02-01', note:'内部备注', generation});
  const raw = await store.read();
  const {publicLiveOf} = await import('../server/store.js');
  const text = JSON.stringify(publicLiveOf(raw));
  assert.ok(!text.includes('内部排练'));
  assert.ok(!text.includes('内部备注'));
  assert.equal(publicLiveOf(raw).performances.length, 0);
  assert.equal(typeof songId, 'string');
});

test('dates are limited to the supported 1900-2100 calendar range', async () => {
  const store = new Store(database()), generation = (await store.read()).meta.generation;
  for (const date of ['1899-12-31', '2101-01-01', '0001-01-01', '9999-12-31']) {
    await assert.rejects(store.saveSchedule({title:'越界', date, generation}), e => e.status === 400, date);
    await assert.rejects(store.savePerformance({name:'越界', date, organizer:'', venue:'', languages:['仅日语'], status:'计划中', items:[], generation}), e => e.status === 400, date);
  }
  const id = await store.saveSchedule({title:'边界', date:'1900-01-01', generation});
  assert.equal((await store.read()).schedule.find(x => x.id === id).date, '1900-01-01');
  const max = await store.saveSchedule({title:'边界', date:'2100-12-31', generation});
  assert.equal((await store.read()).schedule.find(x => x.id === max).date, '2100-12-31');
});

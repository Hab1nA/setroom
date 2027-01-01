import {readFileSync} from 'node:fs';
import {openDatabase} from '../server/sqlite.js';
export function database() {
  const db = openDatabase(':memory:');
  db.sqlite.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  return db;
}
export const song = (name='测试曲目') => ({name,version:'原版',languages:['仅日语'],status:'可演'});
export const event = (song_id,extra={}) => ({name:'测试演出',date:'2026-09-01',organizer:'测试主办',venue:'测试场地',languages:['仅日语'],status:'计划中',items:[{song_id,note:'返场'}],...extra});

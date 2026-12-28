// Runs only in the experiment worker. No collector writes, alerts or live
// pricing state. Keep the previous successful report if a refresh fails.
import { workerData } from 'node:worker_threads';
import { mkdir, rename, readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { pool } from '../../../common/db/pool.js';
import { collectSamples } from './source.js';
import { margin } from './models.js';

const {file}=workerData;
const previous=await readFile(file).then(data=>JSON.parse(gunzipSync(data)),error=>{
  if (error.code!=='ENOENT') throw error;
});
const db=await pool.connect();
let report;
try {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await db.query("SET LOCAL statement_timeout='60s'; SET LOCAL max_parallel_workers_per_gather=0; SET LOCAL lock_timeout='2s'");
  const {rows:[{asof}]}=await db.query('SELECT now() AS asof');
  report={asof,margin,version:1,samples:await collectSamples(db,previous?.samples)};
} finally {
  await db.query('ROLLBACK');
  db.release();
  await pool.end();
}
const temporary=file+'.'+randomUUID()+'.tmp';
await mkdir(dirname(file),{recursive:true,mode:0o700});
try {
  await writeFile(temporary,gzipSync(JSON.stringify(report),{level:4}),{flag:'wx',mode:0o600});
  await rename(temporary,file);
} finally {
  await unlink(temporary).catch(()=>{});
}

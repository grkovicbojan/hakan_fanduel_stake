import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { env } from '../../../common/config/env.js';

// Never merge snapshots across databases, including isolated test clusters.
const sourceId=createHash('sha256').update(JSON.stringify([env.dbHost,env.dbPort,env.dbName])).digest('hex').slice(0,16);
export const reportFile=fileURLToPath(new URL('../../../../data/experiments/alt-v1-'+sourceId+'.json.gz',import.meta.url));
let running;
let lastAttempt=0;

// At most one reader for the whole portal. A cold open builds a snapshot;
// reopening within an hour is a file read, not another scan of the ledger.
function rebuild() {
  if (!running) {
    lastAttempt=Date.now();
    running=new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./run.js',import.meta.url),{workerData:{file:reportFile},execArgv:[]});
      worker.once('error',reject);
      worker.once('exit',code=>code===0?resolve():reject(new Error('Experiment worker stopped')));
    }).finally(()=>{running=null;});
  }
  return running;
}

export function mountExperiment(router) {
  const serve=async(req,res,next)=>{
    try {
      const force=req.method==='POST';
      if (force && !req.admin) return res.sendStatus(403);
      const saved=await stat(reportFile).catch(e=>{if(e.code!=='ENOENT') throw e;});
      const needsBuild=!saved || Date.now()-saved.mtimeMs>=3600000 || force;
      if (needsBuild) {
        if (!running && Date.now()-lastAttempt<30000) {
          if (force || !saved) return res.status(429).json({message:'Please wait 30 seconds between experiment runs.'});
        } else {
          try { await rebuild(); }
          catch(e) {
            console.error('Model comparison failed:',e.code || e.name);
            if (!saved || force) return res.status(503).json({message:'Experiment unavailable. The previous report was not changed.'});
            res.set('X-Experiment-Stale','1');
          }
        }
      }
      res.type('application/json').vary('Accept-Encoding');
      if (req.acceptsEncodings('gzip')) {
        res.set('Content-Encoding','gzip');
        await pipeline(createReadStream(reportFile),res);
      } else await pipeline(createReadStream(reportFile),createGunzip(),res);
    } catch(e) {
      if (e.code!=='ERR_STREAM_PREMATURE_CLOSE') next(e);
    }
  };
  router.get('/model-comparison',serve);
  router.post('/model-comparison',serve);
}

import express from 'express';
import { TRACKER,canAccess } from '../../../../shared/projects.mjs';
import { route,UserError } from '../../common/http.js';
import { pool } from '../../common/db/pool.js';
import { settingsFrom } from './pricing.js';
import { bookNow,study,track } from './store.js';
import { report } from './report.js';

export function performanceRouter() {
  const router=express.Router();
  router.use((req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(!canAccess(req.user,TRACKER) || req.get('sec-fetch-site')==='cross-site' ||
      (req.method==='POST' && (!req.is('application/json') || req.get('x-portal-request')!=='1')))
      return res.sendStatus(403);
    next();
  });
  router.get('/access',(req,res)=>res.json({admin:req.user.isAdmin}));
  router.get('/report',route(async(req,res)=>res.json(await report(req.query))));
  router.get('/picks',route(async(req,res)=>{
    const {settings}=await study();
    const {candidates}=await bookNow(pool,settings);
    const saved=await pool.query('SELECT id,fd_game,player_key FROM paper_bets WHERE fd_game=ANY($1::text[])',
      [[...new Set(candidates.map(r=>r.fdGame))]]);
    const tracked=new Map(saved.rows.map(b=>[b.fd_game+':'+b.player_key,b.id]));
    res.json(candidates.map(r=>({...r,tracked:tracked.get(r.fdGame+':'+r.playerKey)})));
  }));
  router.post('/track',route(async(req,res)=>res.json(await track(req.body))));
  router.post('/settings',route(async(req,res)=>{
    if(!req.user.isAdmin) return res.sendStatus(403);
    const settings=settingsFrom(req.body);
    await pool.query('UPDATE paper_study SET settings=$1 WHERE id',[settings]);
    res.json(settings);
  }));
  router.get('/bets/:id',route(async(req,res)=>{
    if(!/^[1-9]\d{0,15}$/.test(req.params.id)) throw new UserError('Invalid entry.');
    const {rows:[bet]}=await pool.query('SELECT * FROM paper_bets WHERE id=$1',[req.params.id]);
    if(!bet) throw new UserError('Entry not found.');
    const {rows:ticks}=await pool.query(`SELECT at,quote FROM paper_ticks WHERE bet_id=$1
      AND ($2::timestamptz IS NULL OR at<$2) ORDER BY at,id`,[bet.id,bet.closed_at]);
    res.json({bet,ticks});
  }));
  return router;
}

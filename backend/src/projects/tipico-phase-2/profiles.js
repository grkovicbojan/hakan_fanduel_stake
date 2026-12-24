import { pool } from "../../common/db/pool.js";
import { playerKey } from "../../common/lines/normalize.js";
import { UserError } from "../../common/http.js";

// Only use known roster identifiers. They are not betting selection IDs
// and cannot be inferred from the participant's name or the fixture number.
const known = new Map([
  ["rudygobert","rudy-gobert-2178"],
  ["dylanharper","dylan-harper-3414"]
]);
const base = "https://sportsbook.fanduel.com/teams/nba/roster/";

export function validateProfile(key,value) {
  let url;
  try { url=new URL(value); } catch { return null; }
  const match=url.pathname.match(/^\/teams\/nba\/roster\/([a-z0-9-]+)-(\d+)(?:\/player-props)?\/?$/i);
  if (url.origin!=="https://sportsbook.fanduel.com" || url.username || url.password ||
      !match || playerKey(match[1])!==key) return null;
  return base+match[1]+"-"+match[2]+"/player-props";
}

export async function rosterPage(key) {
  const {rows:[profile]}=await pool.query("SELECT url FROM p2_profiles WHERE player_key=$1",[key]);
  if (profile) return validateProfile(key,profile.url);
  return known.has(key) ? base+known.get(key)+"/player-props" : null;
}

export function mountProfiles(router,route) {
  router.post("/profile",route(async(req,res)=>{
    if (!req.admin) return res.sendStatus(403);
    const {key,url}=req.body;
    if (typeof key!=="string" || !/^[a-z]{2,100}$/.test(key)) throw new UserError("Choose a recorded player.");
    const profile=validateProfile(key,url);
    if (url!=="" && !profile) throw new UserError("Use this player's official FanDuel NBA roster or Player Props link.");
    const {rowCount}=await pool.query(`INSERT INTO p2_profiles(player_key,url) SELECT $1,$2
      WHERE EXISTS(SELECT 1 FROM line_mainline_history WHERE book='fanduel' AND player_key=$1)
      ON CONFLICT(player_key) DO UPDATE SET url=excluded.url`,[key,profile]);
    if (!rowCount) throw new UserError("Unknown player.");
    res.json({profile});
  }));
}

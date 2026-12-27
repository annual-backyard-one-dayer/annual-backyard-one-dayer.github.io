/* Backyard One-Dayer — match-day scorer (Firebase Realtime Database edition) */
const firebaseConfig = {
  apiKey: "AIzaSyBR_Z-sYQ0iRaRhsUlSU7fwfDBswjDnAwU",
  authDomain: "annual-backyard-one-dayer.firebaseapp.com",
  databaseURL: "https://annual-backyard-one-dayer-default-rtdb.firebaseio.com",
  projectId: "annual-backyard-one-dayer",
  storageBucket: "annual-backyard-one-dayer.firebasestorage.app",
  messagingSenderId: "663366620414",
  appId: "1:663366620414:web:6a099ddb52f830d69f01af"
};

const HOW = ['Bowled','Caught','Caught & bowled','LBW','Stumped','Run out','Hit wicket'];
const NEEDS_FIELDER = {'Caught':1,'Stumped':1,'Run out':1};
const $app = document.getElementById('app'), $strip = document.getElementById('strip');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const other = t => t === 'Green' ? 'Blue' : 'Green';
const ord = n => n + (['th','st','nd','rd'][(n%100>10&&n%100<14)?0:(n%10<4?n%10:0)] || 'th');
const clone = o => JSON.parse(JSON.stringify(o));
const lsGet = k => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch(e) { return null; } };
const lsSet = (k,v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch(e) {} };
const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.keys(v).sort((a,b)=>a-b).map(k=>v[k]) : []);

let db = null, auth = null, me = null;   // me = signed-in scorer user
let canWrite = false, saveState = 'saved';
let players = [], matches = [], VOTES = {};
let M = null, D = null, V = 'home', UI = {};
let loaded = {players:false, matches:false};

/* ---------------- Realtime Database tidy-up (it drops empty arrays and nulls) ---------------- */
function normalize(m){
  if (!m) return m;
  m.teams = m.teams || {}; m.teams.Green = arr(m.teams.Green); m.teams.Blue = arr(m.teams.Blue);
  m.debutants = arr(m.debutants); m.wicketsToEnd = m.wicketsToEnd || {Green:1, Blue:1};
  m.innings = arr(m.innings).map(i => {
    i.batters = arr(i.batters); i.crease = arr(i.crease); i.complete = !!i.complete;
    i.overs = arr(i.overs).map(o => ({...o, bowler:o.bowler||'', lines:arr(o.lines).map(l=>({b:l.b, runs:l.runs||0, balls:l.balls==null?null:l.balls})), wkts:arr(o.wkts).map(w=>({...w, fielder:w.fielder||'', newIdx:w.newIdx==null?null:w.newIdx})), newBatters:arr(o.newBatters), creaseBefore:arr(o.creaseBefore), added:o.added||0}));
    if (i.card) i.card = arr(i.card).map(c=>({fielder:'', bowler:'', ...c}));
    return i;
  });
  m.potm = m.potm || {}; m.potm.votes = arr(m.potm.votes);
  return m;
}

/* ---------------- persistence ---------------- */
let saveChain = Promise.resolve();
function persistLocal(){ if (!M) return; lsSet('match_'+M.id, M); lsSet('draft_'+M.id, D); const ids = new Set(lsGet('localIds')||[]); if (!ids.has(M.id)) { ids.add(M.id); lsSet('localIds', [...ids]); } }
let online = true;
function save(){
  if (!M) return;
  M.updatedAt = Date.now();
  persistLocal();
  if (!db || !canWrite) return;
  const body = clone(M);
  saveState = 'saving'; paintSave();
  saveChain = saveChain.then(() => db.ref('matches/'+M.id).set(body)).then(() => { saveState = 'saved'; paintSave(); })
    .catch(e => { saveState = 'error'; UI.permErr = /permission/i.test(String(e && e.message)); paintSave(); });
}
function savePlayers(){ if (db && canWrite) saveChain = saveChain.then(() => db.ref('players').set(players)).catch(()=>{}); }
function paintSave(){
  const el = document.getElementById('savestate'); if (!el) return;
  if (!canWrite) { el.textContent = ''; return; }
  el.textContent = !online ? 'Offline: saved on this device, will sync when back online' : ({saving:'Saving…', saved:'Saved', error: UI.permErr ? 'Couldn’t save: database rules not set up' : 'Couldn’t save online — kept on this device'}[saveState] || '');
  if (!online) { el.style.color = 'var(--warn)'; return; }
  el.style.color = saveState === 'error' ? 'var(--danger)' : 'var(--muted)';
}

/* ---------------- derived figures ---------------- */
function innTeam(k){ return k % 2 === 0 ? M.battingFirst : other(M.battingFirst); }
function curInn(){ return M.innings[M.innings.length-1]; }
function isCur(inn){ return inn === curInn() && M.status === 'live' && !inn.complete; }
function overList(inn){ return (D && isCur(inn) && canWrite) ? inn.overs.concat([D]) : inn.overs; }
function histFigures(inn){
  const bat = inn.card.map((c,i) => ({name:c.name, pos:i+1, runs:+c.runs||0, balls:0, bk:false, out: c.how==='Not out' ? null : {how:c.how, fielder:c.fielder, bowler:c.bowler}}));
  const bowl = {}, order = [];
  bat.forEach(b => { const o = b.out; if (!o || !o.bowler || o.how==='Run out' || o.how==='Unknown') return; if (!bowl[o.bowler]) { bowl[o.bowler] = {name:o.bowler, overs:null, runs:null, wkts:0, maidens:null}; order.push(o.bowler); } bowl[o.bowler].wkts++; });
  return {bat, bowl: order.map(n=>bowl[n]), runs: bat.reduce((a,b)=>a+b.runs,0), wkts: bat.filter(b=>b.out).length, overs:null};
}
function innFigures(inn){
  if (inn.card) return histFigures(inn);
  const withDraft = D && isCur(inn) && canWrite;
  const names = inn.batters.concat(withDraft ? D.newBatters : []);
  const bat = names.map((n,i) => ({name:n, pos:i+1, runs:0, balls:0, bk:false, out:null}));
  const bowl = {}, bowlOrder = [];
  overList(inn).forEach(o => {
    if (!o.bowler) return countLines(o, bat, null);
    if (!bowl[o.bowler]) { bowl[o.bowler] = {name:o.bowler, overs:0, runs:0, wkts:0, maidens:0}; bowlOrder.push(o.bowler); }
    const bw = bowl[o.bowler]; if (o !== D) bw.overs++;
    const r = countLines(o, bat, bw);
    if (o !== D && r === 0) bw.maidens++;
  });
  overList(inn).forEach(o => o.wkts.forEach(w => { if (bat[w.b]) bat[w.b].out = w; if (w.how !== 'Run out' && bowl[w.bowler]) bowl[w.bowler].wkts++; }));
  const runs = bat.reduce((a,b)=>a+b.runs,0), wkts = bat.filter(b=>b.out).length;
  return {bat, bowl: bowlOrder.map(n=>bowl[n]), runs, wkts, overs: inn.overs.length};
}
function countLines(o, bat, bw){ let r = 0; o.lines.forEach(l => { const b = bat[l.b]; if (!b) return; b.runs += +l.runs||0; r += +l.runs||0; if (l.balls != null && l.balls !== '') { b.balls += +l.balls; b.bk = true; } }); if (bw) bw.runs += r; return r; }
function teamTotal(team){ return M.innings.filter(i=>i.team===team).reduce((a,i)=>a+innFigures(i).runs,0); }
function matchBowling(name){ let o=0,r=0,w=0; M.innings.forEach(i => innFigures(i).bowl.forEach(b => { if (b.name===name){o+=b.overs||0;r+=b.runs||0;w+=b.wkts;} })); return {o,r,w}; }
function isFinalInnings(inn){ return M.innings.indexOf(inn) === M.inningsPerSide*2 - 1; }
function result(){
  const g = teamTotal('Green'), b = teamTotal('Blue');
  if (M.drawn) return {winner:'Tie', drawn:true, margin:0, wkts:null, g, b};
  if (g === b) return {winner:'Tie', margin:0, wkts:null, g, b};
  const winner = g > b ? 'Green' : 'Blue', last = M.innings[M.innings.length-1];
  let wkts = null;
  if (last && last.team === winner && winner !== M.battingFirst) wkts = Math.max(0, (M.wicketsToEnd[winner]||0) - innFigures(last).wkts);
  return {winner, margin: Math.abs(g-b), wkts, g, b};
}
function resultText(r){
  if (r.drawn) return 'Match drawn' + (M && M.drawReason ? ` (${M.drawReason})` : '');
  if (r.winner === 'Tie') return 'Match tied';
  if (r.wkts != null) return `${r.winner} won by ${r.wkts} wicket${r.wkts===1?'':'s'}`;
  return `${r.winner} won by ${r.margin} run${r.margin===1?'':'s'}`;
}
function leadText(team){
  if (M.status === 'complete') return resultText(result());
  const us = teamTotal(team), them = teamTotal(other(team)), inn = curInn();
  if (inn && inn.team === team && isFinalInnings(inn) && !inn.complete) { const need = them - us + 1; return need > 0 ? `${team} need ${need} to win` : `${team} have won`; }
  const d = us - them;
  return d > 0 ? `${team} lead by ${d}` : d < 0 ? `${team} trail by ${-d}` : 'Scores level';
}
function howText(w){
  if (!w) return 'not out';
  switch (w.how) {
    case 'Unknown': return 'out (not recorded)';
    case 'Caught': return `c ${w.fielder||'?'} b ${w.bowler}`;
    case 'Caught & bowled': return `c & b ${w.bowler}`;
    case 'Bowled': return `b ${w.bowler}`;
    case 'LBW': return `lbw b ${w.bowler}`;
    case 'Stumped': return `st ${w.fielder||'?'} b ${w.bowler}`;
    case 'Run out': return `run out (${w.fielder||'?'})`;
    case 'Hit wicket': return `hit wicket b ${w.bowler}`;
  } return w.how;
}
function fmtDate(d){ if (/^\d{4}-\d{2}-\d{2}$/.test(d||'')) { try { return new Date(d+'T12:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric'}); } catch(e) {} } return d||''; }
function withMatch(m, fn){ const keep = M; M = m; try { return fn(); } finally { M = keep; } }

/* ---------------- Player of the Match: impact score ---------------- */
function bigWkt(runs, mode){ if (mode === 'per10') return Math.floor(runs/10); if (mode === 'quarter') return runs >= 20 ? runs/4 : 0; return runs >= 30 ? 5 : 0; }
function careerBefore(m){
  // Best score and best innings haul for each player in earlier real matches (practice matches never count)
  const bestR = {}, bestW = {}, played = {};
  matches.forEach(x => { const f = x.full;
    if (!f || f.practice || f.status !== 'complete' || f.id === m.id) return;
    if (!m.practice && !(+f.matchNo < +m.matchNo)) return;
    ['Green','Blue'].forEach(t => (f.teams[t]||[]).forEach(n => played[n] = (played[n]||0) + 1));
    withMatch(f, () => f.innings.forEach(inn => { const fi = innFigures(inn), wc = {};
      fi.bat.forEach(b => { bestR[b.name] = Math.max(bestR[b.name] ?? 0, b.runs); const o = b.out; if (o && o.bowler && o.how !== 'Run out' && o.how !== 'Unknown') wc[o.bowler] = (wc[o.bowler]||0) + 1; });
      Object.keys(fi.bat.reduce((a,b)=>(a[b.name]=1,a),{})).forEach(n => bestW[n] = Math.max(bestW[n] ?? 0, 0));
      Object.entries(wc).forEach(([n,c]) => bestW[n] = Math.max(bestW[n] ?? 0, c)); }));
  });
  return {bestR, bestW, played};
}
function impact(m, opts = {}){
  const extras = opts.extras !== false;
  const cb = extras ? careerBefore(m) : {bestR:{}, bestW:{}, played:{}};
  // a personal best only means something once a player has at least two previous matches
  const vet = n => (cb.played[n]||0) >= 2;
  const vetR = {has: vet}, vetW = {has: vet};
  return withMatch(m, () => {
    if (!M || M.status !== 'complete' || !M.innings.length) return null;
    const r = result();
    const maxNo = Math.max(...M.innings.map(i=>i.no));
    const close = !r.drawn && (r.winner === 'Tie' || (r.wkts != null ? r.wkts <= 2 : r.margin <= 15));
    const wLast = close ? 1.5 : (r.wkts == null && r.margin <= 30 ? 1.25 : 1);
    const pts = {}, st = {}, team = {};
    const add = (n, v, k) => { if (!n) return; pts[n] = (pts[n]||0) + v; st[n] = st[n] || {r:0,w:0,f:0,notes:[]}; if (k) st[n][k[0]] += k[1]; };
    const note = (n, t) => { st[n] = st[n] || {r:0,w:0,f:0,notes:[]}; st[n].notes.push(t); };
    ['Green','Blue'].forEach(t => M.teams[t].forEach(n => team[n] = t));
    let incomplete = false;
    const orderOk = +M.year >= 2024; // batting orders before 2024 weren't reliably recorded
    M.innings.forEach(inn => {
      const f = innFigures(inn), w = inn.no === maxNo ? wLast : 1, wc = {};
      f.bat.forEach((b, i) => {
        team[b.name] = team[b.name] || inn.team;
        add(b.name, (b.runs + (b.runs >= 10 && f.runs ? 20*b.runs/f.runs*Math.min(1, f.runs/100) : 0) + (b.runs>=50?10:0) + (b.runs>=100?15:0)) * w, ['r', b.runs]);
        if (orderOk && b.pos <= 3 && b.runs >= 30) { add(b.name, 5 * w); note(b.name, `Top-order ${b.runs} batting at ${b.pos}`); }
        if (extras && b.runs >= 20) {
          const nextBest = Math.max(0, ...f.bat.filter((_,j)=>j!==i).map(x=>x.runs));
          if (b.runs >= 30 && f.wkts >= 3 && b.runs >= 2.5 * nextBest) { add(b.name, 15 * w); note(b.name, `Lone hand: ${b.runs} when no one else passed ${nextBest}`); }
          const prev = cb.bestR[b.name];
          if (vetR.has(b.name) && b.runs > prev) { add(b.name, Math.min(40, 5 + 0.5*(b.runs-prev)) * w); note(b.name, `New personal best ${b.runs} (previous best ${prev})`); }
        }
        if (extras) cb.bestR[b.name] = Math.max(cb.bestR[b.name] ?? 0, b.runs);
        const o = b.out; if (!o) return;
        if (o.how === 'Unknown') { incomplete = true; return; }
        if (o.bowler && o.how !== 'Run out') { add(o.bowler, (20 + (b.pos<=3 && orderOk ? 2 : 0) + bigWkt(b.runs, opts.bigWkt)) * w, ['w',1]); team[o.bowler] = team[o.bowler] || other(inn.team); wc[o.bowler] = (wc[o.bowler]||0) + 1; }
        if (o.fielder && NEEDS_FIELDER[o.how]) { add(o.fielder, ((o.how==='Run out'?8:4) + (b.runs>=30?2:0)) * w, ['f',1]); team[o.fielder] = team[o.fielder] || other(inn.team); }
      });
      if (extras) Object.entries(wc).forEach(([n, c]) => {
        if (c >= 3 && c > f.wkts / 2) { add(n, 15 * w); note(n, `Took ${c} of the ${f.wkts} wickets in an innings`); }
        const prev = cb.bestW[n];
        if (vetW.has(n) && c >= 3 && c > prev) { add(n, Math.min(25, 8 + 5*(c-prev)) * w); note(n, `Best-ever innings haul: ${c} wickets (previous best ${prev})`); }
      });
      if (extras) { f.bat.forEach(b => cb.bestW[b.name] = Math.max(cb.bestW[b.name] ?? 0, 0)); Object.entries(wc).forEach(([n, c]) => cb.bestW[n] = Math.max(cb.bestW[n] ?? 0, c)); }
    });
    if (extras && opts.setup !== false && r.winner !== 'Tie') {
      // The winning side's decisive innings: the round where they gained most on the other team
      let best = null;
      M.innings.filter(i => i.team === r.winner).forEach(i => {
        const opp = M.innings.find(j => j.team !== r.winner && j.no === i.no); if (!opp) return;
        const gain = innFigures(i).runs - innFigures(opp).runs;
        if (gain > 0 && (!best || gain > best.gain)) best = {inn: i, gain};
      });
      if (best) {
        const bf = innFigures(best.inn), bat = bf.bat.slice().sort((x,y)=>y.runs-x.runs)[0];
        const share = bat && bf.runs ? bat.runs / bf.runs : 0;
        if (bat && bat.runs >= 30 && share >= 0.4) { add(bat.name, 15 * Math.min(1, share / 0.6)); note(bat.name, `Set up the win: ${bat.runs} of ${bf.runs} in the innings that swung the match (${r.winner} gained ${best.gain} runs)`); }
      }
    }
    const rank = Object.keys(pts).map(n => ({name:n, pts:pts[n], team:team[n], ...st[n]})).sort((a,b)=>b.pts-a.pts);
    if (!rank.length) return null;
    let pick = rank[0], reason = '';
    if (r.winner !== 'Tie') {
      const bw = rank.find(x=>x.team===r.winner), bl = rank.find(x=>x.team!==r.winner);
      pick = bw || rank[0];
      if (bw && bl) {
        if (bl.pts >= 1.5*bw.pts) { pick = bl; reason = 'From the losing side: head and shoulders above anyone on the winning team.'; }
        else if (close && bl.pts >= 1.15*bw.pts) { pick = bl; reason = 'From the losing side: a match-winning effort in a close game.'; }
      }
    }
    return {pick, reason, top: opts.all ? rank.slice(0,6) : rank.slice(0,3), ranked: rank, incomplete, noAward: !!r.drawn};
  });
}
function statLine(x){ const p = []; if (x.r) p.push(`${x.r} run${x.r===1?'':'s'}`); if (x.w) p.push(`${x.w} wicket${x.w===1?'':'s'}`); if (x.f) p.push(`${x.f} catch${x.f===1?'':'es'}/run out${x.f===1?'':'s'}`); return p.join(' · ') || '—'; }

/* ---------------- strip ---------------- */
function paintStrip(){
  if (!M || M.status === 'setup' || !M.innings.length || M.historic || !['score','card','openers','awards'].includes(V)) { $strip.hidden = true; return; }
  const inn = curInn(), f = innFigures(inn), team = inn.team;
  const crease = (D && isCur(inn) && canWrite) ? D.crease : inn.crease;
  const bats = crease.map(i => f.bat[i]).filter(Boolean);
  const bowler = (D && isCur(inn) && canWrite && D.bowler) ? D.bowler : (inn.overs.length ? inn.overs[inn.overs.length-1].bowler : '');
  const bf = bowler ? f.bowl.find(b=>b.name===bowler) : null;
  const overNo = inn.overs.length + (D && isCur(inn) && canWrite ? 1 : 0);
  $strip.hidden = false;
  $strip.innerHTML = `<div class="strip-in" role="status" aria-label="Live score">
    <div class="s-logo"><img src="img/logo-inverted.png" alt=""></div>
    <div class="s-team ${team}">${CAP(team,'cap-strip')}<span class="t">${esc(team)}</span><span class="sc">${f.wkts}/${f.runs}</span><span class="ov">${ord(inn.no)} inns · ${inn.complete ? 'complete' : 'over '+Math.max(overNo,1)}</span></div>
    <div class="s-bat">${bats.length ? bats.map(b=>`<div class="ln"><span>${esc(b.name)}</span><span><b>${b.runs}${b.out?'':'*'}</b>${b.bk?`<span class="bl">(${b.balls})</span>`:''}</span></div>`).join('') : '<div class="ln"><span>Innings complete</span></div>'}</div>
    <div class="s-bowl"><span class="lab">Bowling</span><span class="fig">${bowler ? `${esc(bowler)} <b>${bf?bf.wkts:0}–${bf?bf.runs:0}</b> <span style="color:var(--strip-muted)">(${bf?bf.overs:0} ov)</span>` : '—'}</span></div>
    <div class="s-lead">${esc(leadText(team))}</div>
  </div>`;
}

/* ---------------- views ---------------- */
/* Keep the scorer's screen awake on match day: until 4pm Brisbane time (UTC+10, no daylight saving) on 27 Dec 2026,
   which is 6am on 27 Dec in England, whatever clock the laptop is set to. Then normal again. */
const WAKE_UNTIL = new Date(Date.UTC(2026, 11, 27, 6, 0, 0));
let wakeLock = null, wakeBusy = false;
async function keepAwake(){
  const want = canWrite && Date.now() < WAKE_UNTIL.getTime() && document.visibilityState === 'visible' && 'wakeLock' in navigator;
  if (!want) { if (wakeLock) { try { await wakeLock.release(); } catch(e) {} wakeLock = null; } return; }
  if (wakeLock || wakeBusy) return; wakeBusy = true;
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch(e) {}
  wakeBusy = false;
}
document.addEventListener('visibilitychange', keepAwake);
setInterval(keepAwake, 60000);
function render(){
  keepAwake();
  const keep = {}; document.querySelectorAll('.listscroll[id]').forEach(el => keep[el.id] = el.scrollTop); const wy = window.scrollY;
  const f = {player:vPlayer, honours:vHonours, home:vHome, login:vLogin, setup:vSetup, openers:vOpeners, score:vScore, card:vCard, awards:vAwards, vote:vVote, admin:vAdmin}[V] || vHome;
  $app.innerHTML = f();
  paintStrip(); paintSave();
  Object.entries(keep).forEach(([id, top]) => { const el = document.getElementById(id); if (el) el.scrollTop = top; }); if (Math.abs(window.scrollY - wy) > 2 && (V === 'setup' || (V === 'honours' && UI.htab === 'odds'))) window.scrollTo(0, wy);
  if (UI.focus) { const el = document.getElementById(UI.focus); if (el) el.focus(); UI.focus = null; }
  if (document.getElementById('qr')) drawQr();
}
const CAP = () => '';
const HERO = () => `<div class="hero-photo"><img class="hero-img" src="img/hero-pitch.jpg" alt="A One Dayer match in progress on the backyard pitch"><img class="hero-logo" src="img/logo.png" alt="Annual Backyard One Dayer"></div>`;
const LOGO = (cls, alt='Annual Backyard One Dayer') => `<picture class="${cls}"><source srcset="img/logo-inverted.png" media="(prefers-color-scheme: dark)"><img src="img/logo.png" alt="${alt}"></picture>`;
function topbar(title, sub){
  if (V === 'home') return `${HERO()}<span id="savestate" class="savestate muted" style="align-self:flex-end;margin-top:-10px"></span>`;
  if (M && M.practice && !['home','login','vote','admin'].includes(V)) sub = 'Practice · ' + (sub||'');
  return `<div class="row spread"><div class="row" style="gap:14px;flex-wrap:nowrap;min-width:0"><a href="#" data-act="home" class="logo-link" aria-label="All matches">${LOGO('logo-sm','')}</a><div style="min-width:0"><div class="eyebrow">${esc(sub||'Backyard One-Dayer')}</div><h1>${esc(title)}</h1></div></div>
  <div class="row"><span id="savestate" class="savestate muted"></span>${V!=='home'?`<button class="ghost" data-act="home">All matches</button>`:''}</div></div>`;
}

function vHome(){
  const rank = x => x.full && x.full.practice ? 1e9 : (+(x.full && x.full.matchNo) || 0);
  const list = matches.slice().sort((a,b)=>rank(b)-rank(a));
  const open = matches.find(m => m.full && m.full.voting === 'open');
  const done = matches.filter(m=>m.full && !m.full.practice && m.status==='complete');
  const w = {Green:0, Blue:0, Tie:0, Draw:0}; done.forEach(m => { try { const r = withMatch(m.full, result); w[r.drawn ? 'Draw' : r.winner]++; } catch(e) {} });
  const needsSetup = canWrite && (UI.readDenied || (loaded.players && loaded.matches && (!players.length || !done.length)));
  return `${topbar('One-Dayer Scorer')}
  ${!online && db ? '<div class="notice warn">You’re offline. Everything still works: scores are saved on this device and sync when the connection comes back.</div>' : ''}
  ${open ? `<div class="notice good row spread"><span><b>Players’ Player voting is open</b> for ${open.full.practice?'the practice match':'Match '+esc(open.full.matchNo)}.</span><a class="btnlink primary" href="#vote">Vote now</a></div>` : ''}
  ${needsSetup ? `<div class="notice warn row spread"><span>Finish setting up: publish the database rules and load your past matches.</span><button class="primary" data-act="view" data-v="admin">Finish setup</button></div>` : ''}
  ${done.length ? `<div class="card" style="gap:6px"><div class="eyebrow">Overall · ${done.length} matches</div>
      <div class="row" style="justify-content:center;gap:28px;flex-wrap:nowrap">
        <div class="tally-team">${CAP('Green','cap-lg')}<div style="text-align:center"><div class="teamtag Green" style="font-size:20px">Green</div><div class="tnum tally" style="color:var(--green)">${w.Green}</div></div></div>
        <div style="font-family:var(--display);font-size:28px;color:var(--muted)">v</div>
        <div class="tally-team"><div style="text-align:center"><div class="teamtag Blue" style="font-size:20px">Blue</div><div class="tnum tally" style="color:var(--blue)">${w.Blue}</div></div>${CAP('Blue','cap-lg')}</div>
      </div>${w.Tie||w.Draw?`<div class="muted small" style="text-align:center">${[w.Draw?w.Draw+' drawn':'', w.Tie?w.Tie+' tied':''].filter(Boolean).join(' · ')}</div>`:''}
      <div class="row" style="justify-content:center"><button class="primary" data-act="view" data-v="honours">Honour’s Board</button></div></div>` : ''}
  ${(() => { const F = funFacts(); if (!F.length) return ''; if (UI.dyk == null || UI.dyk >= F.length) UI.dyk = Math.floor(Math.random() * F.length); const f = F[UI.dyk];
    return `<div class="card dyk"><div class="row spread"><div class="eyebrow">Did you know?</div><span class="muted small">${esc(f.cat)}</span></div><p class="dyk-text">${f.html}</p>
      <div class="row spread"><button class="ghost" data-act="dyknext">Another one</button><button class="ghost" data-act="dykall">See them all</button></div></div>`; })()}
  <div class="card"><div class="row spread"><h2>Matches</h2>${canWrite?`<div class="row"><button data-act="newpractice">Practice match</button><button class="primary big" data-act="newmatch">New match</button></div>`:''}</div>
  ${UI.readDenied ? '<p class="muted">The database isn’t open yet. The scorer needs to finish setup.</p>' : !loaded.matches ? '<p class="muted">Loading matches…</p>' : list.length ? `<div class="mlist">${list.map(m=>{ const s = m.summary||''; return `<div class="mitem"><div><b style="font-family:var(--display);font-size:20px">${m.full&&m.full.practice?'Practice':'Match '+esc((m.full&&m.full.matchNo)||'')}</b> <span class="muted small">${esc(fmtDate(m.date))}</span><br>${/^(Green|Blue) won/.test(s) ? `${CAP(s.split(' ')[0],'cap-xs')}<span class="teamtag ${s.split(' ')[0]}">${s.split(' ')[0]}</span> ${esc(s.slice(s.indexOf(' ')+1))}` : `<span class="small">${esc(s)}</span>`}</div>
     <div class="row">${m.full&&m.full.practice?'<span class="pill debut">Practice</span>':''}${m.status==='live'&&!(m.full&&m.full.practice)?'<span class="pill">Live</span>':''}<button data-act="open" data-id="${esc(m.id)}">${m.status!=='complete'&&canWrite?'Continue':m.status!=='complete'?'Watch live':'View'}</button>
     ${canWrite && m.full && m.full.practice ? (UI.del===m.id ? `<span class="small">Delete it?</span><button class="danger" data-act="dodel" data-id="${esc(m.id)}">Delete</button><button class="ghost" data-act="nodel">Keep</button>` : `<button class="ghost" data-act="askdel" data-id="${esc(m.id)}">Delete</button>`) : ''}</div></div>`; }).join('')}</div>`
    : `<p class="muted">No matches yet.</p>`}
  </div>
  <div class="row spread small muted"><span>${players.length} players on the books</span>
    ${canWrite ? `<span class="row"><span>Signed in as scorer</span><button class="ghost" data-act="view" data-v="admin">Setup</button><button class="ghost" data-act="signout">Sign out</button></span>` : `<button class="ghost" data-act="view" data-v="login">Scorer sign in</button>`}</div>`;
}

/* ---- login / admin ---- */
function vLogin(){
  return `${topbar('Scorer sign in')}
  <div class="card" style="max-width:440px"><p class="muted small">Only the scorer needs to sign in. Everyone else can watch and vote without an account.</p>
    <label class="field">Email<input type="email" id="l-email" autocomplete="username" value="${esc(UI.lemail||'')}"></label>
    <label class="field">Password<input type="password" id="l-pass" autocomplete="current-password"></label>
    ${UI.lerr?`<div class="err">${esc(UI.lerr)}</div>`:''}
    <div class="row"><button class="primary" data-act="login">Sign in</button></div></div>`;
}
function rulesText(uid){
  const S = `auth != null && auth.uid === '${uid}'`;
  return JSON.stringify({rules:{
    ".read": true,
    "players": {".write": S},
    "matches": {".write": S},
    "votes": {"$match": {".write": S, "$device": {
      ".write": `(!data.exists() && newData.exists() && root.child('matches').child($match).child('voting').val() === 'open') || (${S})`,
      ".validate": "!newData.exists() || (newData.child('name').isString() && newData.child('name').val().length < 60)"}}}
  }}, null, 2);
}
function vAdmin(){
  if (!canWrite) return vLogin();
  const done = matches.filter(m=>m.full && !m.full.practice && m.status==='complete').length;
  return `${topbar('Setup')}
  <div class="card"><h2>1. Database rules</h2>
    <p class="muted small">These let everyone watch and vote, but only your login can change scores. In Firebase, open <b>Realtime Database</b>, then the <b>Rules</b> tab. Replace everything there with the text below and click <b>Publish</b>. You only need to do this once.</p>
    <textarea id="rulesbox" readonly style="width:100%;min-height:220px;font-family:ui-monospace,Menlo,monospace;font-size:13px">${esc(rulesText(me.uid))}</textarea>
    <div class="row"><button data-act="copyrules">Copy rules</button><span id="copymsg" class="small muted"></span></div></div>
  <div class="card"><h2>2. Past matches and players</h2>
    <p class="muted small">Loads the 12 matches from 2014 to 2025 and the original 27 players. Safe to run again: it only refreshes those 12 matches, and never removes players added since or touches matches from 2026 on.</p>
    <p class="small">${done} past matches and ${players.length} players loaded.</p>
    ${UI.imp?`<div class="notice ${UI.imp.bad?'bad':'good'}">${esc(UI.imp.t)}</div>`:''}
    <div class="row"><button class="primary" data-act="import">Load past matches and players</button></div></div>
  <div class="card"><h2>3. Backup</h2><p class="muted small">Download every match as a spreadsheet: one row per batter per innings, plus bowling, results and players. Worth doing once a year after the match.</p>
    <div class="row"><button class="primary" data-act="exportall">Download every match</button></div></div>`;
}
async function importHistory(){
  UI.imp = {t:'Loading…'}; render();
  try {
    const seed = await (await fetch('seed.json', {cache:'no-store'})).json();
    // merge, never remove: keep anyone added since (new debutants), in heritage order
    const have = players.slice(), merged = seed.players.map(sp => have.find(p => p.name === sp.name) || sp);
    have.forEach(p => { if (!merged.some(x => x.name === p.name)) merged.push(p); });
    const upd = {players: merged};
    Object.values(seed.matches).forEach(m => upd['matches/'+m.id] = m);
    await db.ref().update(upd);
    UI.imp = {t:`Done: ${Object.keys(seed.matches).length} past matches loaded and ${merged.length} players on the list (anyone added since was kept).`};
    loaded.players = loaded.matches = false; subscribe();
  } catch(e) {
    UI.imp = {bad:1, t: /permission/i.test(String(e && e.message)) ? 'Firebase refused the save. Publish the database rules in step 1 first, then try again.' : 'Something went wrong loading the history. Check the internet connection and try again.'};
  }
  render();
}

/* ---- setup ---- */
function setupDefaults(){ UI.s = {date: new Date().toISOString().slice(0,10), pick:{}, newp:[], wk:{Green:null,Blue:null}, ips:3, toss:null, q:'', err:'', practice:false}; }
function teamList(t){ const all = players.map(p=>p.name).concat(UI.s.newp); return all.filter(n=>UI.s.pick[n]===t); }
function suggestedWk(t){ return Math.max(1, teamList(t).length - 1); }
function wkFor(t){ return UI.s.wk[t] ?? suggestedWk(t); }
function vSetup(){
  const s = UI.s, year = (s.date||'').slice(0,4);
  const all = players.map(p=>p.name).concat(s.newp);
  const q = s.q.trim().toLowerCase();
  const shown = all.filter(n=>!q || n.toLowerCase().includes(q));
  const box = t => { const l = teamList(t); return `<div class="teambox ${t}"><div class="row spread"><span class="row" style="gap:10px">${CAP(t,'cap-md')}<span class="teamtag ${t}" style="font-size:22px">${t}</span></span><span class="tnum">${l.length} player${l.length===1?"":"s"}</span></div>
     <div class="small">${l.length ? l.map(n=>esc(n)+(s.newp.includes(n)?' <span class="pill debut">Debut</span>':'')).join(', ') : '<span class="muted">No one picked yet</span>'}</div>
     <div class="row spread"><span class="small">Wickets to bowl ${t} out</span>
       <span class="stepper"><button aria-label="Fewer wickets" data-act="wk" data-t="${t}" data-d="-1">−</button><span class="v tnum">${wkFor(t)}</span><button aria-label="More wickets" data-act="wk" data-t="${t}" data-d="1">+</button></span></div>
     <div class="muted small">${l.length>1 ? `Suggested ${suggestedWk(t)} (${l.length} players). Change it if someone will bat twice.` : 'Pick at least 2 players.'}</div></div>`; };
  return `${topbar(s.practice ? 'Practice match setup' : 'Match setup', s.practice ? 'Practice · not saved to your records' : 'New match')}
  <div class="card">
    <label class="row" style="gap:8px;cursor:pointer"><input type="checkbox" id="s-practice" ${s.practice?'checked':''}> <span><b>Practice match</b> <span class="muted small">— kept separate from real matches, and new players aren’t added to the list</span></span></label>
    <div class="grid2">
    <label class="field">Match date<input type="date" id="s-date" value="${esc(s.date)}"></label>
    <label class="field">Innings per side<span class="stepper"><button aria-label="Fewer innings" data-act="ips" data-d="-1">−</button><span class="v tnum">${s.ips}</span><button aria-label="More innings" data-act="ips" data-d="1">+</button></span></label>
  </div><p class="muted small">You can end the match early or add another round of innings on the day.</p></div>
  <div class="card"><div class="row spread"><h2>Who’s playing</h2><span class="muted small">Tap Green or Blue next to each player</span></div>
    <div class="row"><input type="text" id="s-q" placeholder="Search players" value="${esc(s.q)}" style="flex:1"></div>
    <div class="listscroll" id="pick-list"><div class="picklist">${shown.map(n=>`<div class="prow ${s.pick[n]||''}"><span class="muted tnum small pnum">${s.newp.includes(n)?'New':'#'+(all.indexOf(n)+1)}</span><span class="pname">${esc(n)}${s.newp.includes(n)?' <span class="pill debut">Debut '+esc(year)+'</span>':''}</span>
      <div class="seg"><button class="Green ${s.pick[n]==='Green'?'on':''}" data-act="pick" data-n="${esc(n)}" data-t="Green" aria-label="${esc(n)} plays for Green">Green</button><button class="Blue ${s.pick[n]==='Blue'?'on':''}" data-act="pick" data-n="${esc(n)}" data-t="Blue" aria-label="${esc(n)} plays for Blue">Blue</button></div></div>`).join('') || '<span class="muted">No players match that search.</span>'}</div></div>
    <div class="row"><input type="text" id="s-new" placeholder="New player, e.g. A. Smith" style="flex:1"><button data-act="addp">Add new player</button></div>
    <span class="muted small">New players are marked as debutants for ${esc(year)} and added to the player list.</span>
  </div>
  <div class="teams2">${box('Green')}${box('Blue')}</div>
  <div class="card"><h2>Coin toss</h2><p class="muted small">Who’s batting first?</p>
    <div class="toss"><button class="Green ${s.toss==='Green'?'on':''}" data-act="toss" data-t="Green">${CAP('Green','cap-md')}Green bat</button><button class="Blue ${s.toss==='Blue'?'on':''}" data-act="toss" data-t="Blue">${CAP('Blue','cap-md')}Blue bat</button></div>
    ${s.err?`<div class="err">${esc(s.err)}</div>`:''}
    <div class="row"><button class="primary big" data-act="start">Start match</button></div>
  </div>`;
}
function startMatch(){
  const s = UI.s, year = +(s.date||'').slice(0,4);
  const g = teamList('Green'), b = teamList('Blue');
  const fail = m => { s.err = m; render(); };
  if (!year) return fail('Choose the match date.');
  if (g.length < 2 || b.length < 2) return fail('Each team needs at least 2 players.');
  if (!s.toss) return fail('Choose who bats first.');
  let id = String(year), k = 2;
  if (s.practice) { id = 'practice'; matches = matches.filter(m=>m.id!=='practice'); try { localStorage.removeItem('draft_practice'); } catch(e) {} if (db) db.ref('votes/practice').remove().catch(()=>{}); }
  else {
    while (matches.some(m=>m.id===id)) id = year+'-'+(k++);
    s.newp.filter(n=>s.pick[n]).forEach(n => { if (!players.some(p=>p.name===n)) players.push({name:n, debut:year}); });
    savePlayers();
  }
  M = {id, year, date:s.date, practice:!!s.practice, matchNo: s.practice ? null : 1 + Math.max(0, ...matches.filter(m=>m.full&&!m.full.practice).map(m=>+m.full.matchNo||0)),
       teams:{Green:g, Blue:b}, debutants:s.newp.filter(n=>s.pick[n]), wicketsToEnd:{Green:wkFor('Green'), Blue:wkFor('Blue')},
       inningsPerSide:s.ips, battingFirst:s.toss, status:'live', innings:[], potm:{votes:[]}, voting:'none'};
  D = null; UI.o = {}; V = 'openers'; save(); refreshListEntry(); render();
}
async function deleteMatch(id){
  matches = matches.filter(m=>m.id!==id);
  try { localStorage.removeItem('match_'+id); localStorage.removeItem('draft_'+id); } catch(e) {}
  if (db && canWrite) { try { await db.ref('matches/'+id).remove(); await db.ref('votes/'+id).remove(); } catch(e) {} }
}

/* ---- openers ---- */
function vOpeners(){
  const k = M.innings.length, team = innTeam(k), field = other(team), no = Math.floor(k/2)+1;
  if (!canWrite) return vCard();
  const o = UI.o || (UI.o = {});
  const opt = (list, sel, ph) => `<option value="">${ph}</option>` + list.map(n=>`<option ${n===sel?'selected':''}>${esc(n)}</option>`).join('');
  return `${topbar(`${team} — ${ord(no)} innings`, `${M.year} · Start of innings`)}
  <div class="card"><div class="grid2">
    <label class="field">Opening batter<select id="o-b1">${opt(M.teams[team], o.b1, 'Choose batter')}</select></label>
    <label class="field">Opening batter<select id="o-b2">${opt(M.teams[team], o.b2, 'Choose batter')}</select></label>
    <label class="field">First bowler (${field})<select id="o-bw">${opt(M.teams[field], o.bw, 'Choose bowler')}</select></label>
  </div>
  <p class="muted small">${team} are bowled out after ${M.wicketsToEnd[team]} wickets.</p>
  ${o.err?`<div class="err">${esc(o.err)}</div>`:''}
  <div class="row"><button class="primary big" data-act="openinn">Start innings</button>${M.innings.length?`<button data-act="undo">Undo last over</button>`:''}</div></div>`;
}
function openInnings(){
  const o = UI.o, k = M.innings.length, team = innTeam(k);
  o.b1 = document.getElementById('o-b1').value; o.b2 = document.getElementById('o-b2').value; o.bw = document.getElementById('o-bw').value;
  if (!o.b1 || !o.b2) { o.err = 'Choose both opening batters.'; return render(); }
  if (o.b1 === o.b2) { o.err = 'Choose two different openers.'; return render(); }
  if (!o.bw) { o.err = 'Choose the first bowler.'; return render(); }
  M.innings.push({no: Math.floor(k/2)+1, team, batters:[o.b1, o.b2], crease:[0,1], overs:[], complete:false});
  D = newDraft(o.bw); UI.o = {}; V = 'score'; save(); refreshListEntry(); render();
}
function newDraft(bowler){ const inn = curInn(); return {bowler: bowler||'', lines: inn.crease.map(b=>({b, runs:0, balls:null})), wkts:[], newBatters:[], creaseBefore:[...inn.crease], crease:[...inn.crease]}; }

/* ---- score ---- */
function wktsSoFar(){ return innFigures(curInn()).wkts; }
function vScore(){
  if (!canWrite || !M.innings.length) return canWrite ? vOpeners() : vCard();
  const inn = curInn(), team = inn.team, field = other(team);
  if (inn.complete) return vInningsDone();
  if (!D) D = newDraft('');
  const f = innFigures(inn), target = M.wicketsToEnd[team];
  const prevBowler = inn.overs.length ? inn.overs[inn.overs.length-1].bowler : '';
  const allOut = f.wkts >= target;
  const chaseWon = isFinalInnings(inn) && teamTotal(team) > teamTotal(field);
  const w = UI.w;
  const lines = D.lines.map((l,li) => { const b = f.bat[l.b]; const out = D.wkts.some(x=>x.b===l.b);
    return `<div class="bname ${out?'out':''}">${esc(b.name)}<span class="sub">${out?howText(b.out):'on '+(b.runs - (+l.runs||0))}${inn.batters.concat(D.newBatters).filter(n=>n===b.name).length>1?' · batting again':''}</span></div>
      <div><div class="cnt"><button aria-label="One fewer run for ${esc(b.name)}" data-act="adj" data-li="${li}" data-k="runs" data-d="-1">−</button><input type="number" inputmode="numeric" min="0" id="r-${li}" data-li="${li}" data-k="runs" value="${l.runs}" aria-label="Runs this over for ${esc(b.name)}"><button aria-label="One more run for ${esc(b.name)}" data-act="adj" data-li="${li}" data-k="runs" data-d="1">+</button></div>
        <div class="quick" style="margin-top:4px">${[4,6].map(x=>`<button data-act="adj" data-li="${li}" data-k="runs" data-d="${x}">+${x}</button>`).join('')}</div></div>
      <div class="cnt"><button aria-label="One fewer ball for ${esc(b.name)}" data-act="adj" data-li="${li}" data-k="balls" data-d="-1">−</button><input class="balls" type="number" inputmode="numeric" min="0" id="b-${li}" data-li="${li}" data-k="balls" value="${l.balls??''}" placeholder="–" aria-label="Balls faced this over by ${esc(b.name)}"><button aria-label="One more ball for ${esc(b.name)}" data-act="adj" data-li="${li}" data-k="balls" data-d="1">+</button></div>`; }).join('');
  const ballsSum = D.lines.reduce((a,l)=>a+(l.balls==null||l.balls===''?0:+l.balls),0), ballsAny = D.lines.some(l=>l.balls!=null&&l.balls!=='');
  const thisOver = D.lines.reduce((a,l)=>a+(+l.runs||0),0);
  return `${topbar(`${team} — ${ord(inn.no)} innings`, `${M.year} · Over ${inn.overs.length+1}`)}
  ${chaseWon ? `<div class="notice good row spread"><span><b>${team} have passed ${field}’s total.</b> Finish the over and end the match.</span><button class="primary" data-act="askend" data-what="match">End match</button></div>` : ''}
  <div class="card">
    <div class="row"><label class="field" style="flex:1;max-width:340px">Bowler (${field})<select id="d-bowler"><option value="">Choose bowler</option>${M.teams[field].map(n=>`<option ${n===D.bowler?'selected':''}>${esc(n)}</option>`).join('')}</select></label>
      ${D.bowler && D.bowler===prevBowler ? `<span class="notice warn small">${esc(D.bowler)} also bowled the last over</span>` : ''}
      ${D.bowler ? (()=>{const mb = matchBowling(D.bowler); return `<span class="muted small">Today: ${mb.w}–${mb.r} off ${mb.o} overs</span>`;})() : ''}</div>
    <div class="lines"><div class="hd">At the crease</div><div class="hd c">Runs this over</div><div class="hd c">Balls faced (optional)</div>${lines}</div>
    <div class="row spread small muted"><span>This over: <b class="tnum" style="color:var(--ink)">${thisOver}</b> runs${D.wkts.length?`, ${D.wkts.length} wicket${D.wkts.length>1?'s':''}`:''}</span>
      ${ballsAny && ballsSum !== 6 ? `<span class="notice warn" style="padding:3px 10px">Balls entered add up to ${ballsSum}, not 6</span>` : ''}</div>
    ${w ? wicketPanel(f, team, field, target) : ''}
    ${UI.err ? `<div class="err">${esc(UI.err)}</div>` : ''}
    ${UI.ask ? confirmBox() : ''}
    <div class="actions">
      ${!w && !allOut ? `<button class="danger" data-act="wicket">Wicket</button>` : ''}
      ${D.wkts.length && !w ? `<button data-act="undowk">Undo wicket</button>` : ''}
      <button data-act="undo">Undo last over</button>
      <button data-act="view" data-v="card">Full scorecard</button>
      <button class="ghost" data-act="askend" data-what="innings">End innings</button>
      <button class="primary big push" data-act="complete">${allOut ? 'Complete over — innings over' : 'Complete over'}</button>
    </div>
    ${allOut ? `<div class="notice warn">That’s ${target} wickets: ${team} are all out. Check the runs, then complete the over.</div>` : ''}
  </div>`;
}
function wicketPanel(f, team, field, target){
  const w = UI.w; const crease = D.crease.map(i=>f.bat[i]);
  const ends = wktsSoFar() + 1 >= target;
  const outOpts = crease.map(b=>`<button class="${w.b===f.bat.indexOf(b)?'on':''}" data-act="wsel" data-k="b" data-v="${f.bat.indexOf(b)}">${esc(b.name)}</button>`).join('');
  const atCrease = new Set(crease.map(b=>b.name)), batted = new Set(f.bat.map(b=>b.name));
  const nextOpts = M.teams[team].filter(n=>!atCrease.has(n)).map(n=>`<option ${n===w.next?'selected':''} value="${esc(n)}">${esc(n)}${batted.has(n)?' (bats again)':''}</option>`).join('');
  return `<div class="wpanel"><h3>Wicket</h3>
    <div><div class="small muted" style="margin-bottom:6px">Who’s out?</div><div class="chips">${outOpts}</div></div>
    <div class="grid2">
      <label class="field">How out<select id="w-how">${HOW.map(h=>`<option ${h===w.how?'selected':''}>${h}</option>`).join('')}</select></label>
      ${NEEDS_FIELDER[w.how] ? `<label class="field">${w.how==='Caught'?'Caught by':w.how==='Stumped'?'Stumped by':'Run out by'} (${field})<select id="w-f"><option value="">Choose fielder</option>${M.teams[field].map(n=>`<option ${n===w.fielder?'selected':''}>${esc(n)}</option>`).join('')}</select></label>` : ''}
      ${ends ? `<div class="notice warn">This wicket bowls ${team} out.</div>` : `<label class="field">Next batter in<select id="w-next"><option value="">Choose batter</option>${nextOpts}</select></label>`}
    </div>
    <span class="small muted">Make sure the out batter’s runs for this over are entered. The new batter gets their own row for the rest of the over.</span>
    ${w.err?`<div class="err">${esc(w.err)}</div>`:''}
    <div class="row"><button class="primary" data-act="wconfirm">Confirm wicket</button><button class="ghost" data-act="wcancel">Cancel</button></div></div>`;
}
function confirmBox(){
  const a = UI.ask;
  const msg = a === 'innings' ? `End ${curInn().team}’s innings now? This over will be completed first.` : a === 'match' ? 'End the match now? The current over will be completed first.' : a === 'undo' ? 'Undo the last completed over? It reopens so you can fix it.' : '';
  return `<div class="confirm"><span>${msg}</span><button class="primary" data-act="doask">Yes</button>${a === 'match' ? '<button data-act="mkdraw">End as a draw (abandoned)</button>' : ''}<button class="ghost" data-act="noask">Cancel</button></div>`;
}
function readDraftInputs(){ if (!D) return; const bw = document.getElementById('d-bowler'); if (bw) D.bowler = bw.value; }
function completeOver(){
  readDraftInputs();
  if (!D.bowler) { UI.err = 'Choose the bowler before completing the over.'; return false; }
  const inn = curInn();
  inn.overs.push({bowler:D.bowler, lines:D.lines.map(l=>({b:l.b, runs:+l.runs||0, balls:(l.balls===''||l.balls==null)?null:+l.balls})), wkts:D.wkts.map(w=>({b:w.b,how:w.how,fielder:w.fielder||'',bowler:w.bowler,newIdx:w.newIdx??null})), added:D.newBatters.length, newBatters:[...D.newBatters], creaseBefore:D.creaseBefore});
  inn.batters.push(...D.newBatters);
  inn.crease = D.crease;
  if (innFigures(inn).wkts >= M.wicketsToEnd[inn.team]) inn.complete = true;
  D = null; UI.err = '';
  return true;
}
function undoOver(){
  let inn = curInn();
  if (!inn) { D = null; UI.o = {}; V = 'openers'; return; }
  if (!inn.overs.length) { M.innings.pop(); D = null; UI.o = {}; V = 'openers'; return; }
  const o = inn.overs.pop();
  const names = o.added ? inn.batters.splice(inn.batters.length - o.added, o.added) : [];
  inn.crease = o.creaseBefore; inn.complete = false;
  if (M.status === 'complete') M.status = 'live';
  D = {bowler:o.bowler, lines:o.lines.map(l=>({...l})), wkts:[], newBatters:[], creaseBefore:[...o.creaseBefore], crease:[...o.creaseBefore]};
  let k = 0;
  o.wkts.forEach(w => {
    const prev = [...D.crease];
    if (w.newIdx != null) { D.newBatters.push(names[k++]); D.crease = D.crease.map(x=>x===w.b?w.newIdx:x); }
    else D.crease = D.crease.filter(x=>x!==w.b);
    D.wkts.push({...w, prevCrease:prev});
  });
  V = 'score';
}
function vInningsDone(){
  const inn = curInn(), f = innFigures(inn), k = M.innings.length, total = M.inningsPerSide*2;
  const more = k < total, nextTeam = innTeam(k), nextNo = Math.floor(k/2)+1;
  return `${topbar(`${inn.team} ${f.wkts}/${f.runs}`, `${M.year} · ${ord(inn.no)} innings complete`)}
  <div class="card"><p>${esc(leadText(inn.team))}. Match totals: Green ${teamTotal('Green')}, Blue ${teamTotal('Blue')}.</p>
    ${UI.ask ? confirmBox() : ''}
    <div class="row">${more ? `<button class="primary big" data-act="nextinn">Start ${nextTeam}’s ${ord(nextNo)} innings</button>` : `<button class="primary big" data-act="endmatch">Finish match</button><button data-act="addround">Play another round of innings</button>`}
    ${more ? `<button data-act="askend" data-what="match">End match now</button>` : ''}
    <button data-act="view" data-v="card">Full scorecard</button><button data-act="askundo">Undo last over</button></div></div>
  ${cardHtml(inn)}`;
}

/* ---- scorecard ---- */
// Fall of wickets from the over-by-over record. Ball order inside an over isn't stored, so the score for
// wicket N counts every run in that over by batters who were already in, and none by the batter who replaced them.
function fowList(inn){
  if (inn.card || !inn.overs) return [];
  const f = innFigures(inn), out = []; let score = 0, k = 0;
  overList(inn).forEach((o, oi) => {
    const lines = o.lines || [], add = maxIdx => lines.filter(l => l.b <= maxIdx).reduce((a,l)=>a+(+l.runs||0),0);
    (o.wkts || []).forEach(w => { k++; out.push({k, score: score + add(k), name: f.bat[w.b] ? f.bat[w.b].name : '', over: oi + 1}); });
    score += lines.reduce((a,l)=>a+(+l.runs||0),0);
  });
  return out;
}
function cardHtml(inn){
  const f = innFigures(inn);
  return `<div class="card"><div class="row spread"><h2 class="row" style="gap:10px">${CAP(inn.team,'cap-sm')}<span><span class="teamtag ${inn.team}">${inn.team}</span> · ${ord(inn.no)} innings</span></h2><span class="tnum" style="font-family:var(--display);font-size:26px;font-weight:700">${f.wkts}/${f.runs}</span></div>
  <div class="tablewrap"><table><thead><tr><th>#</th><th>Batter</th><th></th><th class="n">R</th><th class="n">B</th><th class="n">SR</th></tr></thead><tbody>
  ${f.bat.map(b=>`<tr><td class="tnum muted">${b.pos}</td><td>${pLink(b.name)}</td><td class="howout">${esc(howText(b.out))}</td><td class="n"><b>${b.runs}</b></td><td class="n">${b.bk?b.balls:'–'}</td><td class="n">${b.bk&&b.balls?(b.runs/b.balls*100).toFixed(0):'–'}</td></tr>`).join('')}
  <tr class="tot"><td></td><td>Total</td><td class="howout">${f.overs==null?'':f.overs+' overs'}</td><td class="n">${f.runs}</td><td></td><td></td></tr></tbody></table></div>
  ${f.bowl.length ? `<div class="tablewrap"><table><thead><tr><th>Bowler</th><th class="n">O</th><th class="n">M</th><th class="n">R</th><th class="n">W</th><th class="n">Econ</th></tr></thead><tbody>
  ${f.bowl.map(b=>`<tr><td>${pLink(b.name)}</td><td class="n">${b.overs??'–'}</td><td class="n">${b.maidens??'–'}</td><td class="n">${b.runs??'–'}</td><td class="n"><b>${b.wkts}</b></td><td class="n">${b.overs?(b.runs/b.overs).toFixed(1):'–'}</td></tr>`).join('')}</tbody></table></div>` : ''}
  ${(() => { const fw = fowList(inn); return fw.length ? `<div class="fow"><span class="eyebrow">Fall of wickets</span><p class="small">${fw.map(x=>`<b class="tnum">${x.k}-${x.score}</b> (${esc(x.name)}, ov ${x.over})`).join(' · ')}</p><p class="muted small">Exact balls within an over aren’t recorded, so each score is worked out from the runs in that over by the batters already in.</p></div>` : ''; })()}
  ${inn.card ? '<p class="muted small">Scored before the app: runs and dismissals only. Balls faced and bowlers’ overs and runs weren’t recorded.</p>' : ''}</div>`;
}
function awardsBanner(){
  if (M.status !== 'complete') return '';
  const imp = impact(M), pp = M.playersPlayer;
  if (!imp && !pp) return '';
  return `<div class="awards">
    ${imp ? (imp.noAward ? `<div class="award"><span class="eyebrow">Player of the Match</span><b>Not awarded</b><span class="small muted">Match abandoned. Leading performer: ${esc(imp.pick.name)} (${esc(statLine(imp.pick))})</span></div>` : `<div class="award"><span class="eyebrow">Player of the Match</span><b>${esc(imp.pick.name)}</b><span class="small muted">${esc(statLine(imp.pick))}</span></div>`) : ''}
    <div class="award"><span class="eyebrow">Players’ Player</span><b>${pp ? esc(pp) : '—'}</b><span class="small muted">${pp ? 'Voted by the players' : M.voting==='open' ? 'Voting is open' : M.historic ? 'Not recorded' : 'Not voted yet'}</span></div>
    <button data-act="view" data-v="awards">Awards details</button></div>`;
}
function vCard(){
  const r = result();
  const sel = Math.min(UI.tab ?? (M.innings.length-1), M.innings.length-1);
  const live = M.status !== 'complete';
  return `${topbar(`Green ${r.g} · Blue ${r.b}`, `${M.practice?'':'Match '+(M.matchNo||'')+' · '}${fmtDate(M.date)} · ${live ? (canWrite?'Scorecard':'Live') : resultText(r)}`)}
  ${!canWrite && live ? '<div class="notice good small">Live: updates at the end of each over.</div>' : ''}
  ${UI.fromHon ? '<div class="row"><button class="primary" data-act="backhon">Back to Honour’s Board</button></div>' : ''}
  ${UI.fromPlayer ? `<div class="row"><button class="primary" data-act="backplayer">Back to ${esc(UI.fromPlayer.UI.pname)}</button></div>` : ''}
  ${awardsBanner()}
  ${UI.msg ? `<div class="notice bad">${esc(UI.msg)}</div>` : ''}
  <div class="row">${canWrite && live ? `<button class="primary" data-act="view" data-v="score">Back to scoring</button>` : ''}
    ${canWrite && !live ? `<button data-act="view" data-v="awards">Awards</button>` : ''}
    ${canWrite && !M.practice ? (M.drawn ? `<button data-act="undraw">Undo the draw</button>` : `<button data-act="mkdraw">Call it a draw (abandoned)</button>`) : ''}
    <button data-act="export">Download match spreadsheet</button></div>
  ${M.innings.length ? `<div class="tabs">${M.innings.map((i,k)=>`<button class="${k===sel?'on':''}" data-act="tab" data-k="${k}">${i.team} ${ord(i.no)}</button>`).join('')}</div>${cardHtml(M.innings[sel])}` : '<div class="card"><p class="muted">No overs bowled yet.</p></div>'}`;
}

/* ---- awards (scorer + viewers) ---- */
function voteUrl(){ return location.origin + location.pathname + '#vote'; }
function tally(id){ const t = {}; Object.values(VOTES[id]||{}).forEach(v => { if (v && v.name) t[v.name] = (t[v.name]||0)+1; }); return Object.entries(t).sort((a,b)=>b[1]-a[1]); }
function vAwards(){
  const imp = impact(M), nv = Object.keys(VOTES[M.id]||{}).length;
  const rows = tally(M.id), top = rows.length ? rows[0][1] : 0, leaders = rows.filter(x=>x[1]===top).map(x=>x[0]);
  return `${topbar('Awards', `${M.practice?'':'Match '+(M.matchNo||'')+' · '}${resultText(result())}`)}
  <div class="card"><div class="row spread"><h2>Player of the Match</h2><span class="pill">Picked on the numbers</span></div>
    ${imp ? `${imp.noAward ? `<div class="bigmsg" style="padding:8px 0;text-align:left">Not awarded</div><div class="notice warn small">This match was abandoned, so there’s no official Player of the Match and it doesn’t count towards anyone’s tally. Leading performer on the day: <b>${esc(imp.pick.name)}</b>.</div>` : `<div class="bigmsg" style="padding:8px 0;text-align:left">${esc(imp.pick.name)}</div>`}
      ${imp.reason && !imp.noAward ? `<div class="notice warn small">${esc(imp.reason)}</div>` : ''}
      <div class="tablewrap"><table><thead><tr><th>Top three</th><th>Team</th><th>Contribution</th><th class="n">Points</th></tr></thead><tbody>
      ${imp.top.map(x=>`<tr><td><b>${pLink(x.name)}</b></td><td><span class="row" style="gap:6px;flex-wrap:nowrap">${CAP(x.team,'cap-xs')}<span class="teamtag ${x.team}">${x.team}</span></span></td><td class="small">${esc(statLine(x))}${(x.notes||[]).map(t=>`<div class="muted" style="font-size:13px">★ ${esc(t)}</div>`).join('')}</td><td class="n">${Math.round(x.pts)}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted small">Points: 1 per run, plus a bonus for a big share of the innings (smaller in short innings), 10 for a fifty and 15 more for a hundred. 20 per wicket, plus 2 for a top-three batter and 5 for one already on 30+. A top-three batter making 30+ earns 5 extra (both top-order bonuses count from 2024, when batting orders were recorded reliably). 4 per catch or stumping and 8 per run out, plus 2 if the batter had made 30+. Bonuses for a new personal best (once a player has two previous matches), a lone hand (30+ when no one else got near), a best-ever bowling haul, taking most of an innings’ wickets, and the top score in the innings that set up the win. Final-innings efforts count up to 1.5 times in a close match. A losing player only wins if they’re 50% clear of everyone on the winning side, or 15% clear in a close match.</p>
      ${imp.incomplete ? '<p class="small notice warn">Some dismissals weren’t recorded for this match, so this pick is based on incomplete records.</p>' : ''}`
      : '<p class="muted">Available once the match is finished.</p>'}
  </div>
  <div class="card"><div class="row spread"><h2>Players’ Player</h2><span class="pill">Voted by the players</span></div>
    ${M.playersPlayer ? `<div class="notice good">Players’ Player: <b>${esc(M.playersPlayer)}</b></div>` : ''}
    ${M.historic ? '<p class="muted">Not recorded for this match.</p>' : !canWrite ? (M.voting==='open' ? `<a class="btnlink primary" href="#vote">Vote now</a>` : '<p class="muted">Voting isn’t open.</p>') :
      M.voting === 'open' ? `<p>Voting is open. Everyone scans the code or opens the link on their phone: one vote per phone, and votes stay hidden until you close voting.</p>
        <div class="qrwrap"><div id="qr" aria-label="QR code for the voting link"></div><div style="display:flex;flex-direction:column;gap:8px;min-width:0"><code class="small" style="word-break:break-all">${esc(voteUrl())}</code><button data-act="copylink">Copy voting link</button><span id="copymsg" class="small muted"></span><span class="bigmsg" style="padding:0;text-align:left">${nv} vote${nv===1?'':'s'}</span></div></div>
        <div class="row"><button class="primary" data-act="closevote">Close voting and show result</button></div>`
      : M.voting === 'closed' ? `${rows.length ? rows.map(([n,c])=>`<div class="row" style="gap:12px"><span style="width:150px">${esc(n)}</span><div class="bar" style="width:${Math.max(4,c/top*55)}%"></div><span class="tnum">${c}</span></div>`).join('') : '<p class="muted">No votes were cast.</p>'}
        ${leaders.length > 1 ? `<p class="small">It’s a tie. Choose the winner:</p>` : ''}
        <div class="row">${leaders.map(n=>`<button class="${M.playersPlayer===n?'primary':''}" data-act="setpp" data-n="${esc(n)}">${M.playersPlayer===n?'Winner: ':'Make winner: '}${esc(n)}</button>`).join('')}<button class="ghost" data-act="openvote">Reopen voting</button></div>`
      : `<p class="muted">Open voting when the match is over. Everyone votes on their own phone: no app or account needed.</p><div class="row"><button class="primary" data-act="openvote">Open Players’ Player voting</button></div>`}
  </div>
  <div class="row">${UI.fromHon?'<button class="primary" data-act="backhon">Back to Honour’s Board</button>':''}<button data-act="view" data-v="card">Scorecard</button></div>`;
}
function drawQr(){
  const el = document.getElementById('qr'); UI.qr = false;
  if (!el || typeof QRCode === 'undefined') return;
  el.innerHTML = ''; new QRCode(el, {text: voteUrl(), width: 180, height: 180, correctLevel: QRCode.CorrectLevel.M});
}
function deviceId(){ let d = lsGet('deviceId'); if (!d) { d = 'd' + Math.random().toString(36).slice(2) + Date.now().toString(36); lsSet('deviceId', d); } return d; }
function vVote(){
  const m = matches.map(x=>x.full).find(x => x && x.voting === 'open');
  const head = `${HERO()}<div class="vote-head"><h1>Players’ Player</h1><a class="btnlink ghost" href="#">See the scores</a></div>`;
  if (!loaded.matches) return head + '<div class="card"><p class="muted">Loading…</p></div>';
  if (!m) return head + `<div class="card"><p>Voting isn’t open right now. It opens at the end of the match.</p></div>`;
  const mine = (VOTES[m.id]||{})[deviceId()];
  if (mine) return head + `<div class="card"><div class="bigmsg">Thanks — vote in</div><p class="muted" style="text-align:center">You voted for <b>${esc(mine.name)}</b>. The result is revealed when the scorer closes voting.</p></div>`;
  const ps = m.teams.Green.map(n=>({n,t:'Green'})).concat(m.teams.Blue.map(n=>({n,t:'Blue'})));
  return head + `<div class="card"><p>${m.practice?'Practice match':'Match '+esc(m.matchNo)} · ${esc(withMatch(m, ()=>resultText(result())))}. Who was the best player on the day? One vote per phone.</p>
    ${UI.vpick ? `<div class="confirm"><span>Vote for <b>${esc(UI.vpick)}</b>?</span><button class="primary" data-act="castvote" data-id="${esc(m.id)}">Confirm vote</button><button class="ghost" data-act="vcancel">Change</button></div>` : ''}
    ${UI.verr ? `<div class="err">${esc(UI.verr)}</div>` : ''}
    <div class="votegrid">${ps.map(x=>`<button class="${x.t} ${UI.vpick===x.n?'on':''}" data-act="vpick" data-n="${esc(x.n)}">${esc(x.n)}</button>`).join('')}</div></div>`;
}


/* ---- honour's board ---- */
/* ---------------- Team Picker: player ratings and win odds ----------------
   Each match, every player's Player of the Match points (without the one-off bonuses like
   personal bests) are divided by the average for everyone who played that day, so 1.00 is an
   average player whatever the format. A player's rating is the average of those, with recent
   years counting more (each year back counts 85%), and pulled towards 0.85 by two
   "imaginary" average-ish matches so a player with only one or two games can't look like a superstar.
   Team strength = average rating × the bigger side's size (a short side has someone bat twice).
   Win chance = 1 / (1 + e^(−0.7 × difference in strength)). */
const RATE = {decay: 0.85, k: 2, prior: 0.85, scale: 0.7};
let RCACHE = null;
function playerRatings(before){
  let done = matches.filter(m=>m.full && !m.full.practice && m.status==='complete').map(m=>m.full).sort((a,b)=>(+a.matchNo)-(+b.matchNo));
  if (before) done = done.filter(m => (+m.matchNo) < (+before.matchNo));
  const key = (before ? before.id + '<' : '') + done.map(m=>m.id+':'+(m.updatedAt||0)).join('|');
  RCACHE = RCACHE || {};
  if (RCACHE[key]) return RCACHE[key];
  const now = before ? (+before.year) : Math.max(new Date().getFullYear(), ...done.map(m=>+m.year||0)), acc = {};
  done.forEach(m => withMatch(m, () => {
    const imp = impact(m, {extras:false}); if (!imp) return;
    const all = [...m.teams.Green, ...m.teams.Blue], pts = {}; all.forEach(n => pts[n] = 0);
    imp.ranked.forEach(x => { if (x.name in pts) pts[x.name] = x.pts; });
    const mean = all.reduce((a,n)=>a+pts[n],0) / all.length || 1, w = Math.pow(RATE.decay, now - (+m.year||now));
    const runs = {}, inns = {}, wk = {};
    m.innings.forEach(inn => innFigures(inn).bat.forEach(b => { runs[b.name] = (runs[b.name]||0) + b.runs; inns[b.name] = (inns[b.name]||0) + 1;
      if (b.out && b.out.bowler && !['Run out','Unknown'].includes(b.out.how)) wk[b.out.bowler] = (wk[b.out.bowler]||0) + 1; }));
    all.forEach(n => { const a = acc[n] = acc[n] || {s:0, w:0, g:0, runs:0, inns:0, wk:0, last:0};
      a.s += w * pts[n] / mean; a.w += w; a.g++; a.runs += runs[n]||0; a.inns += inns[n]||0; a.wk += wk[n]||0; a.last = Math.max(a.last, +m.year||0); });
  }));
  const R = {};
  Object.entries(acc).forEach(([n,a]) => R[n] = {r: (a.s + RATE.k*RATE.prior) / (a.w + RATE.k), g: a.g, avg: a.inns ? a.runs/a.inns : 0, wpm: a.wk/a.g, last: a.last});
  RCACHE[key] = R; return R;
}
function pastOdds(){
  const done = matches.filter(m=>m.full && !m.full.practice && m.status==='complete').map(m=>m.full).sort((a,b)=>(+a.matchNo)-(+b.matchNo));
  return done.map(m => { const o = mockOdds(playerRatings(m), m.teams.Green, m.teams.Blue), r = withMatch(m, () => result());
    const fav = Math.abs(o.pg - .5) < .03 ? null : (o.pg > .5 ? 'Green' : 'Blue');
    return {m, o, r, fav, first: !done.some(x => (+x.matchNo) < (+m.matchNo))}; }).reverse();
}
const ratingOf = (R, n) => R[n] ? R[n].r : RATE.prior;
function mockOdds(R, G, B){
  if (!G.length || !B.length) return null;
  const size = Math.max(G.length, B.length), str = t => t.reduce((a,n)=>a+ratingOf(R,n),0) / t.length * size;
  const sg = str(G), sb = str(B), pg = 1 / (1 + Math.exp(-RATE.scale * (sg - sb)));
  return {sg, sb, pg, pb: 1 - pg};
}
function evenTeams(R, names, cur){
  // try every split (sides differ by at most one player) and keep the closest; ties keep more players where they were
  const n = names.length; if (n < 2 || n > 22) return null;
  const r = names.map(x => ratingOf(R, x)), lo = Math.floor(n/2), hi = Math.ceil(n/2);
  let best = null;
  for (let mask = 0; mask < (1 << (n-1)); mask++) {   // last player fixed on Blue to halve the work
    let c = 0; for (let i = 0; i < n-1; i++) if (mask >> i & 1) c++;
    if (c !== lo && c !== hi) continue;
    const G = [], B = []; names.forEach((x,i) => (i < n-1 && (mask >> i & 1) ? G : B).push(x));
    const o = mockOdds(R, G, B), gap = Math.abs(o.pg - 0.5);
    const moves = names.filter(x => cur[x] && cur[x] !== (G.includes(x) ? 'Green' : 'Blue')).length;
    const flip = names.length - moves; // the same split with colours swapped
    const mv = Math.min(moves, flip), swap = flip < moves;
    if (!best || gap < best.gap - 1e-9 || (Math.abs(gap - best.gap) < 1e-9 && mv < best.mv)) best = {gap, mv, G: swap ? B : G, B: swap ? G : B};
  }
  return best;
}

/* ---------------- Did You Know: facts worked out from every completed match ---------------- */
let FCACHE = null;
function funFacts(){
  const ms = matches.filter(m=>m.full && !m.full.practice && m.status==='complete').map(m=>m.full).sort((a,b)=>(+a.matchNo)-(+b.matchNo));
  const key = ms.map(m=>m.id+':'+(m.updatedAt||0)).join('|'); if (FCACHE && FCACHE.key === key) return FCACHE.F;
  const F = [], add = (cat, html) => F.push({cat, html}), P = n => pLink(n), plural = (n, w, ws) => n + ' ' + (n === 1 ? w : (ws || w + 's'));
  const list = a => a.length < 2 ? a.join('') : a.slice(0,-1).join(', ') + ' and ' + a[a.length-1];
  const sur = n => n.includes('. ') ? n.split(' ').slice(-1)[0] : null;
  if (ms.length < 2) { FCACHE = {key, F}; return F; }
  let drawsN = 0;
  const bats = [], totals = [], res = {}, G = {}, W = {}, teamsOf = {}, pairs = {}, how = {};
  ms.forEach(m => withMatch(m, () => {
    const r = res[m.id] = result();
    m.innings.forEach(inn => { const f = innFigures(inn); totals.push({m, team: inn.team, no: inn.no, runs: f.runs, lost: r.winner !== inn.team && r.winner !== 'Tie', last: inn === m.innings[m.innings.length-1]});
      f.bat.forEach(b => { bats.push({m, n: b.name, team: inn.team, runs: b.runs, out: b.out, won: r.winner === inn.team, innRuns: f.runs, no: inn.no});
        const h = b.out ? b.out.how : 'Not out'; how[h] = (how[h]||0) + 1;
        if (b.out && b.out.bowler && !['Run out','Unknown'].includes(b.out.how)) { const k = b.out.bowler + '|' + b.name; pairs[k] = (pairs[k]||0) + 1; } }); });
    ['Green','Blue'].forEach(t => m.teams[t].forEach(n => { G[n] = (G[n]||0) + 1; W[n] = (W[n]||0) + (r.winner === t ? 1 : 0); (teamsOf[n] = teamsOf[n] || []).push(t); }));
  }));
  const yr = m => m.year, wins = {Green:0, Blue:0, Tie:0}; ms.forEach(m => { wins[res[m.id].winner]++; if (res[m.id].drawn) drawsN++; });
  const dec = m => res[m.id].winner !== 'Tie', decided = ms.filter(dec);
  const drawTxt = drawsN ? ` (plus ${plural(drawsN,'draw')})` : '';
  // --- Green v Blue
  add('Green v Blue', wins.Green === wins.Blue ? `After ${plural(ms.length,'match','matches')} it’s dead level: <b>Green ${wins.Green}, Blue ${wins.Blue}</b>${drawTxt}.` : `Green lead Blue <b>${wins.Green}–${wins.Blue}</b>${drawTxt} after ${plural(ms.length,'match','matches')}.`.replace('Green lead Blue <b>'+wins.Green+'–'+wins.Blue, wins.Green > wins.Blue ? 'Green lead Blue <b>'+wins.Green+'–'+wins.Blue : 'Blue lead Green <b>'+wins.Blue+'–'+wins.Green));
  const rg = ms.reduce((a,m)=>a+res[m.id].g,0), rb = ms.reduce((a,m)=>a+res[m.id].b,0);
  add('Green v Blue', `All-time runs: Green <b>${rg.toLocaleString()}</b>, Blue <b>${rb.toLocaleString()}</b>. That’s a gap of just ${plural(Math.abs(rg-rb),'run')} across ${ms.length} years.`);
  let best = {n:0}; let cur = {t:null, n:0, from:null};
  ms.forEach(m => { const w = res[m.id].winner; if (w === cur.t) cur.n++; else cur = {t:w, n:1, from:m}; if (w !== 'Tie' && cur.n > best.n) best = {...cur, to:m}; });
  if (best.n >= 2) add('Green v Blue', `Neither side has won more than <b>${best.n} in a row</b>. The longest run was ${best.t}, ${yr(best.from)}–${yr(best.to)}.`);
  const chase = ms.filter(m => m.battingFirst && res[m.id].winner !== 'Tie' && res[m.id].winner !== m.battingFirst);
  if (chase.length) add('Green v Blue', chase.length === 1 ? `Only <b>once</b> has the team batting second chased down the target: ${chase[0].battingFirst === 'Green' ? 'Blue' : 'Green'} in ${yr(chase[0])}. Bat first and you’ve won ${decided.length-1} of ${decided.length}${drawsN ? ' decided matches' : ''}.` : `The team batting second has won only <b>${chase.length} of ${decided.length}</b> ${drawsN ? 'decided ' : ''}matches (${list(chase.map(yr))}).`);
  // --- big knocks, no reward
  const top = bats.slice().sort((a,b)=>b.runs-a.runs), top3 = top.slice(0,3), lost3 = top3.filter(b=>!b.won).length;
  if (lost3 >= 2) add('Big knocks, no reward', `${lost3 === 3 ? 'The <b>three highest scores ever</b> all came in losing sides' : `${lost3} of the three highest scores ever came in losing sides`}: ${list(top3.map(b=>`${P(b.n)} ${b.runs}${b.out?'':'*'} (${yr(b.m)}${b.won?', won':''})`))}.`);
  const tl = totals.slice().sort((a,b)=>a.runs-b.runs), lo = tl[0], hi = tl[tl.length-1];
  if (lo.m === hi.m && lo.team === hi.team) add('Big knocks, no reward', `In ${yr(lo.m)} ${lo.team} were all out for <b>${lo.runs}</b>, the lowest total ever, then made <b>${hi.runs}</b> in their ${hi.no === lo.no + 1 ? 'very next' : 'next'} innings, the highest total ever.${hi.lost ? ' They still lost.' : ''}`);
  else { add('Big knocks, no reward', `Lowest total ever: <b>${lo.runs}</b> by ${lo.team} in ${yr(lo.m)}. Highest: <b>${hi.runs}</b> by ${hi.team} in ${yr(hi.m)}.`); }
  const share = bats.filter(b => b.innRuns >= 50).sort((a,b)=>b.runs/b.innRuns - a.runs/a.innRuns)[0];
  if (share) add('Big knocks, no reward', `${P(share.n)} made ${share.runs} of ${share.team}’s ${share.innRuns} in ${yr(share.m)}: <b>${Math.round(share.runs/share.innRuns*100)}% of the total</b> on his own.${share.won ? '' : ' They still lost.'}`);
  const lowF = ms.map(m=>m.innings.length ? totals.find(t=>t.m===m && t.last) : null).filter(t=>t && t.lost).sort((a,b)=>b.runs-a.runs)[0];
  if (lowF) add('Big knocks, no reward', `The biggest final innings in a losing cause: ${lowF.team} made <b>${lowF.runs}</b> in ${yr(lowF.m)} and still lost by ${plural(res[lowF.m.id].margin,'run')}.`);
  ms.forEach(m => { const byNo = {}; totals.filter(t=>t.m===m).forEach(t => (byNo[t.no] = byNo[t.no] || []).push(t)); Object.values(byNo).forEach(a => { if (a.length === 2 && a[0].runs === a[1].runs) add('Big knocks, no reward', `In ${yr(m)} both teams made exactly <b>${a[0].runs}</b> in their ${['','first','second','third','fourth'][a[0].no]||''} innings.`); }); });
  // --- the duck pond
  const freq = {}; bats.forEach(b => freq[b.runs] = (freq[b.runs]||0) + 1); const fq = Object.entries(freq).sort((a,b)=>b[1]-a[1]);
  const ducks = bats.filter(b => b.runs === 0 && b.out).length;
  if (fq[0][0] === '0') add('The duck pond', `<b>0 is by far the most common score</b>: ${ducks} ducks in ${bats.length} innings, roughly one innings in ${Math.round(bats.length/ducks)}. Next most common: ${list(fq.slice(1).filter(x=>x[1]===fq[1][1]).map(x=>x[0]))} (${fq[1][1]} each).`);
  const dk = {}, ins = {}, runs = {}, nos = {}, hs = {}; bats.forEach(b => { ins[b.n] = (ins[b.n]||0)+1; runs[b.n] = (runs[b.n]||0)+b.runs; if (!b.out) nos[b.n] = (nos[b.n]||0)+1; if (b.runs===0 && b.out) dk[b.n] = (dk[b.n]||0)+1; hs[b.n] = Math.max(hs[b.n]||0, b.runs); });
  const maxD = Math.max(...Object.values(dk)), dl = Object.keys(dk).filter(n => dk[n] === maxD);
  if (dl.includes(top[0].n)) add('The duck pond', `${P(top[0].n)} has the <b>highest score ever (${top[0].runs})</b> and the <b>most ducks (${maxD})</b>${dl.length > 1 ? `, level with ${list(dl.filter(n=>n!==top[0].n).map(P))}` : ''}.`);
  else add('The duck pond', `Most ducks: ${list(dl.map(P))} with ${maxD}.`);
  const dRate = Object.keys(dk).filter(n => ins[n] >= 15).sort((a,b)=>dk[b]/ins[b]-dk[a]/ins[a])[0];
  if (dRate && !dl.includes(dRate)) add('The duck pond', `${P(dRate)} has ${plural(dk[dRate],'duck')} in ${ins[dRate]} innings, nearly ${dk[dRate]/ins[dRate] >= .45 ? 'half of them' : 'one in ' + Math.round(ins[dRate]/dk[dRate])}.`);
  const capped = Object.keys(ins).filter(n => ins[n] >= 20).sort((a,b)=>hs[a]-hs[b])[0];
  if (capped) add('The duck pond', `${P(capped)} has batted ${ins[capped]} times and <b>never gone past ${hs[capped]}</b>.`);
  const runMan = Object.keys(runs).sort((a,b)=>runs[b]-runs[a])[0];
  add('The duck pond', `${P(runMan)} has scored <b>${runs[runMan].toLocaleString()} runs</b> and been out for a duck ${dk[runMan] ? (dk[runMan] === 1 ? 'only once' : 'only ' + dk[runMan] + ' times') : 'never'} in ${ins[runMan]} innings.`);
  const nineties = bats.filter(b => b.runs >= 90 && b.runs < 100 && b.out);
  if (nineties.length) add('The duck pond', nineties.length === 1 ? `Only one player has ever been out in the nineties: ${P(nineties[0].n)} for ${nineties[0].runs} in ${yr(nineties[0].m)}.` : `Out in the nineties: ${list(nineties.map(b=>`${P(b.n)} (${b.runs}, ${yr(b.m)})`))}.`);
  // --- rivalries and family
  const pr = Object.entries(pairs).sort((a,b)=>b[1]-a[1]);
  if (pr.length) { const [bw, bt] = pr[0][0].split('|'); add('Rivalries and family', `${P(bw)} has dismissed ${P(bt)} <b>${pr[0][1]} times</b>, the most common bowler v batter match-up${pr[1] && pr[1][1] < pr[0][1] ? ` (next best is ${pr[1][1]})` : ''}.`); }
  const fam = {}; Object.entries(pairs).forEach(([k,v]) => { const [a,b] = k.split('|'); if (sur(a) && sur(a) === sur(b) && a !== b) (fam[sur(a)] = fam[sur(a)] || []).push([a,b,v]); });
  Object.entries(fam).sort((a,b)=>b[1].reduce((x,y)=>x+y[2],0)-a[1].reduce((x,y)=>x+y[2],0)).forEach(([sn, l]) => { const t = l.reduce((x,y)=>x+y[2],0); const b = l.sort((x,y)=>y[2]-x[2])[0];
    add('Rivalries and family', l.length === 1 ? `${P(b[0])} has dismissed ${P(b[1])} ${plural(b[2],'time')}. Family dinners must be fun.` : `${sn}s have dismissed other ${sn}s <b>${plural(t,'time')}</b>. Top of the family feud: ${P(b[0])} getting ${P(b[1])} ${plural(b[2],'time')}.`); });
  const ro = how['Run out']||0, st = how['Stumped']||0;
  add('Rivalries and family', `In ${ms.length} years there have been only <b>${plural(ro,'run out')} and ${plural(st,'stumping')}</b>.`);
  // --- loyalty and jinxes
  const ever = Object.keys(G).filter(n => G[n] === ms.length);
  ever.forEach(n => { const t = teamsOf[n], one = t.every(x=>x===t[0]); add('Loyalty and jinxes', one ? `${P(n)} has played <b>all ${ms.length} matches, every one for ${t[0]}</b>.` : `${P(n)} has played all ${ms.length} matches: ${t.filter(x=>x==='Green').length} for Green and ${t.filter(x=>x==='Blue').length} for Blue.`); });
  ['Green','Blue'].forEach(tm => { const l = Object.keys(G).filter(n => G[n] >= 7 && !ever.includes(n) && teamsOf[n].every(x=>x===tm)); if (l.length) add('Loyalty and jinxes', `One-club ${l.length===1?'player':'players'}: ${list(l.map(n=>`${P(n)} (${G[n]})`))} ${l.length===1?'has':'have'} only ever played for ${tm}.`); });
  const DR = {}; ms.forEach(m => { if (!dec(m)) [...m.teams.Green, ...m.teams.Blue].forEach(n => DR[n] = (DR[n]||0) + 1); });
  const unb = Object.keys(G).filter(n => W[n] >= 3 && W[n] + (DR[n]||0) === G[n]); unb.forEach(n => { const both = new Set(teamsOf[n]).size > 1; add('Loyalty and jinxes', `${P(n)} has <b>never lost</b>: ${DR[n] ? `${W[n]} wins and ${plural(DR[n],'draw')}` : `${W[n]} from ${W[n]}`}${both ? ', playing for both sides' : ''}.`); });
  const worst = Object.keys(G).filter(n => G[n] >= 5).sort((a,b)=>W[a]/G[a]-W[b]/G[b])[0];
  if (worst && W[worst]/G[worst] < .3) add('Loyalty and jinxes', `${P(worst)} has won just ${W[worst]} of ${G[worst]} matches.`);
  const once = []; Object.keys(G).forEach(n => { if (G[n] < 4) return; ['Green','Blue'].forEach(t => { if (teamsOf[n].filter(x=>x===t).length !== 1) return; const m = ms.find(x => x.teams[t].includes(n)); once.push({n, t, m, won: res[m.id].winner === t}); }); });
  const onceL = once.filter(o => !o.won), onceW = once.filter(o => o.won);
  if (onceL.length) add('Loyalty and jinxes', `Swapping sides for one match has never paid off for ${list(onceL.map(o => `${P(o.n)} (${o.t}, ${yr(o.m)}${chase.length === 1 && chase[0] === o.m ? ', the year of the only successful chase' : ''})`))}: ${onceL.length === 1 ? 'that side lost' : 'every one of those sides lost'}.${onceW.length ? ` ${list(onceW.map(o=>P(o.n)))} ${onceW.length===1?'is the exception':'are the exceptions'}: one match for ${onceW[0].t}, one win.` : ''}`);
  let streak = null; Object.keys(G).forEach(n => { let k = 0; for (const m of ms) { const t = m.teams.Green.includes(n) ? 'Green' : m.teams.Blue.includes(n) ? 'Blue' : null; if (!t) continue; if (res[m.id].winner === t) k++; else break; } if (k >= 3 && k < G[n] && !unb.includes(n) && (!streak || k > streak.k)) streak = {n, k}; });
  if (streak) add('Loyalty and jinxes', `${P(streak.n)} won the first ${streak.k} matches they played.`);
  const noMax = Object.keys(nos).sort((a,b)=>nos[b]-nos[a])[0];
  if (noMax) add('Loyalty and jinxes', `${P(noMax)} has the most not outs: <b>${nos[noMax]}</b> in ${ins[noMax]} innings.`);
  // ---------- deeper patterns ----------
  const other = t => t === 'Green' ? 'Blue' : 'Green', inT = (m, n) => m.teams.Green.includes(n) ? 'Green' : m.teams.Blue.includes(n) ? 'Blue' : null;
  const wonBy = (m, n) => res[m.id].winner === inT(m, n);
  const IN = []; ms.forEach(m => withMatch(m, () => m.innings.forEach(inn => { const f = innFigures(inn), wk = {}, ct = {};
    f.bat.forEach(b => { if (!b.out) return; if (b.out.bowler && !['Run out','Unknown'].includes(b.out.how)) wk[b.out.bowler] = (wk[b.out.bowler]||0) + 1;
      if (b.out.fielder && b.out.how !== 'Caught & bowled' && ['Caught','Stumped','Run out'].includes(b.out.how)) ct[b.out.fielder] = (ct[b.out.fielder]||0) + 1; });
    IN.push({m, team: inn.team, no: inn.no, runs: f.runs, bat: f.bat, wk, ct}); })));
  const W2 = 'Whenever…';
  // bowler: 2+ wickets in an innings -> match result
  const bowlers = [...new Set(IN.flatMap(i => Object.keys(i.wk)))];
  bowlers.forEach(n => { const hm = decided.filter(m => IN.some(i => i.m === m && (i.wk[n]||0) >= 2)); if (hm.length < 3) return;
    const w = hm.filter(m => wonBy(m, n)).length, rest = decided.filter(m => inT(m, n) && !hm.includes(m)), rw = rest.filter(m => wonBy(m, n)).length;
    if (w === hm.length) add(W2, `Whenever ${P(n)} takes <b>2 or more wickets in an innings, his side wins</b>: ${w} from ${w} (${list(hm.map(yr))}).${rest.length >= 2 && rw === 0 ? ` In his other ${rest.length} matches they’ve lost every time.` : ''}`);
    else if (w === 0) add(W2, `Whenever ${P(n)} takes 2 or more wickets in an innings, his side has <b>lost</b>: 0 from ${hm.length}.`); });
  const ceil = bowlers.map(n => { const l = IN.filter(i => (i.wk[n]||0) >= 2); return {n, k: l.length, mx: l.length ? Math.max(...l.map(i=>i.runs)) : 0, av: l.reduce((a,i)=>a+i.runs,0)/(l.length||1)}; }).filter(x => x.k >= 6).sort((a,b)=>a.mx-b.mx)[0];
  if (ceil) add(W2, `When ${P(ceil.n)} takes 2 or more wickets in an innings, the batting side has <b>never passed ${ceil.mx}</b>. He’s done it ${ceil.k} times and they’ve averaged just ${Math.round(ceil.av)}.`);
  // batter: X+ in an innings -> always won
  const batters = [...new Set(IN.flatMap(i => i.bat.map(b => b.name)))];
  batters.forEach(n => { for (const t of [50,40,30,20]) { const l = IN.filter(i => dec(i.m) && i.bat.some(b => b.name === n && b.runs >= t)); if (l.length < 3) continue;
    const w = l.filter(i => res[i.m.id].winner === i.team).length; if (w !== l.length) continue;
    const yrs = [...new Set(l.map(i => yr(i.m)))];
    add(W2, yrs.length === 1 ? `${P(n)} made <b>${t} or more in all ${l.length} innings</b> he batted in ${yrs[0]}, and his side won.` : `Whenever ${P(n)} makes <b>${t} or more in an innings, his side wins</b>: ${w} from ${w} (${list(yrs)}).`); break; } });
  // batter: under X for the day -> always lost (only where scoring more has won at least once)
  batters.forEach(n => { const day = decided.filter(m => inT(m, n)).map(m => ({m, r: IN.filter(i => i.m === m).reduce((a,i)=>a+i.bat.filter(b=>b.name===n).reduce((x,b)=>x+b.runs,0),0)}));
    for (const t of [50,40,30,20,10]) { const u = day.filter(d => d.r < t), o = day.filter(d => d.r >= t); if (u.length < 3 || o.length < 3) continue;
      if (u.every(d => !wonBy(d.m, n)) && o.filter(d => wonBy(d.m, n)).length / o.length >= .4) { add(W2, `Whenever ${P(n)} has scored <b>under ${t} for the day, his side has lost</b>: ${u.length} out of ${u.length}. When he gets ${t}+ they’ve won ${o.filter(d=>wonBy(d.m,n)).length} of ${o.length}.`); break; } } });
  // first innings
  const FI = 'First innings means nothing';
  const fl = decided.map(m => { const f = IN.filter(i => i.m === m && i.no === 1); if (f.length !== 2 || f[0].runs === f[1].runs) return null; const ld = f[0].runs > f[1].runs ? f[0] : f[1], tr = ld === f[0] ? f[1] : f[0]; return {m, lead: ld.team, by: ld.runs - tr.runs, won: res[m.id].winner === ld.team}; }).filter(Boolean);
  const flw = fl.filter(x => x.won).length;
  if (fl.length >= 4 && flw / fl.length < .5) add(FI, `The team that leads after the first innings has won <b>only ${flw} of ${fl.length}</b> matches. Leading early is practically a curse.`);
  const comeback = fl.filter(x => !x.won && res[x.m.id].winner !== 'Tie').sort((a,b)=>b.by-a.by)[0];
  if (comeback) add(FI, `Biggest comeback: in ${yr(comeback.m)} ${other(comeback.lead)} trailed by <b>${comeback.by}</b> after the first innings and won${res[comeback.m.id].wkts ? ` by ${plural(res[comeback.m.id].wkts,'wicket')}` : ` by ${plural(res[comeback.m.id].margin,'run')}`}.`);
  const lowW = decided.map(m => IN.filter(i => i.m === m).sort((a,b)=>a.runs-b.runs)[0]).filter(i => res[i.m.id].winner === i.team);
  if (lowW.length) { const ex = lowW.filter(i => i.runs < 20).sort((a,b)=>a.runs-b.runs);
    add(FI, `The team with the lowest innings of the day has still won <b>${plural(lowW.length,'time')}</b>.${ex.length ? ' ' + list(ex.map(i => `${i.team} were all out for <b>${i.runs}</b> in ${yr(i.m)}`)) + (ex.length === 1 ? ' and still won.' : ', and both still won.').replace(', and both still won.', ex.length > 2 ? ', and all still won.' : ', and both still won.') : ''}`); }
  const tops = decided.map(m => { const per = {}; IN.filter(i => i.m === m).forEach(i => i.bat.forEach(b => per[b.name] = (per[b.name]||0) + b.runs)); const [n, r] = Object.entries(per).sort((a,b)=>b[1]-a[1])[0]; return {m, n, r, won: wonBy(m, n)}; });
  const tl2 = tops.filter(x => !x.won); if (tl2.length >= decided.length / 3) { const big = tl2.sort((a,b)=>b.r-a.r).slice(0,2);
    add(FI, `The day’s top run-scorer has been on the <b>losing side ${tl2.length} times in ${decided.length}</b>. Biggest hard-luck days: ${list(big.map(x => `${P(x.n)} ${x.r} (${yr(x.m)})`))}.`); }
  // odd couples
  const OC = 'Odd couples', ppl = Object.keys(G);
  for (let i = 0; i < ppl.length; i++) for (let j = i+1; j < ppl.length; j++) { const a = ppl[i], b = ppl[j];
    const tog = decided.filter(m => inT(m, a) && inT(m, a) === inT(m, b)), w = tog.filter(m => wonBy(m, a)).length;
    if (tog.length >= 4 && w === 0) add(OC, `${P(a)} and ${P(b)} have played on the same side ${tog.length} times and <b>lost all ${tog.length}</b>.`);
    if (tog.length >= 4 && w === tog.length && !(W[a] === G[a] || W[b] === G[b])) add(OC, `${P(a)} and ${P(b)} have played on the same side ${tog.length} times and <b>won all ${tog.length}</b>.`); }
  ['Green','Blue'].forEach(t => ppl.forEach(n => { const wi = decided.filter(m => m.teams[t].includes(n)), wo = decided.filter(m => !m.teams[t].includes(n)); if (wi.length < 3 || wo.length < 3) return;
    const a = wi.filter(m => res[m.id].winner === t).length, b = wo.filter(m => res[m.id].winner === t).length;
    if (Math.abs(a/wi.length - b/wo.length) >= .45) add(OC, `${t} have won <b>${a} of ${wi.length}</b> with ${P(n)} and ${b} of ${wo.length} without.`); }));
  const un = decided.filter(m => m.teams.Green.length !== m.teams.Blue.length);
  if (un.length >= 2) { const sw = un.filter(m => res[m.id].winner === (m.teams.Green.length < m.teams.Blue.length ? 'Green' : 'Blue')).length;
    add(OC, `The bigger-team myth: there have been ${plural(un.length,'match','matches')} with uneven sides, and the <b>smaller team won ${sw}</b>${sw ? ` (${list(un.filter(m => res[m.id].winner === (m.teams.Green.length < m.teams.Blue.length ? 'Green' : 'Blue')).map(yr))})` : ''}.`); }
  const cs = []; IN.forEach(i => Object.entries(i.ct).forEach(([n, v]) => cs.push({n, v, m: i.m}))); cs.sort((a,b)=>b.v-a.v);
  if (cs.length && cs[0].v >= 3) { const next = cs.filter(x => x.v >= 3 && x !== cs[0]);
    add(OC, `Safest hands: ${P(cs[0].n)} took <b>${cs[0].v} catches in one innings</b> in ${yr(cs[0].m)}, the most ever.${next.length ? ` The only other ${next.length===1?'player':'players'} with 3 or more: ${list(next.map(x=>`${P(x.n)} (${x.v}, ${yr(x.m)})`))}.` : ''}`); }
  FCACHE = {key, F}; return F;
}

function honoursData(){
  const done = matches.filter(m=>m.full && !m.full.practice && m.status==='complete').map(m=>m.full).sort((a,b)=>(+a.matchNo)-(+b.matchNo));
  const H = {pom:{}, pts:{}, apps:{}, tons:{}, fifties:{}, thirties:{}, ducks:{}, three:{}, six:{}, games:{}, inns:{}, wk:{}, pairs:{}, scores:[], two:{}, defend:{}};
  const push = (o, n, v) => (o[n] = o[n] || []).push(v);
  H.teamInns = []; H.wkFirst = {}; H.wkLast = {}; H.bestDay = {}; H.results = [];
  done.forEach(m => withMatch(m, () => {
    const maxNo = Math.max(...m.innings.map(i=>i.no));
    const imp = impact(m);
    if (imp) { if (!imp.noAward) push(H.pom, imp.pick.name, m); (imp.ranked||[]).forEach(x => H.pts[x.name] = (H.pts[x.name]||0) + x.pts); }
    ['Green','Blue'].forEach(t => m.teams[t].forEach(n => { H.apps[n] = (H.apps[n]||0) + 1; push(H.games, n, m); }));
    const day = {};
    m.innings.forEach(inn => { const f = innFigures(inn);
      const role = inn.no === 1 ? 'first' : '', last = inn.no === maxNo, setting = last && inn.team === m.battingFirst, chasing = last && inn.team !== m.battingFirst;
      H.teamInns.push({m, team:inn.team, no:inn.no, runs:f.runs, wkts:f.wkts, last, first: inn.no === 1});
      f.bat.forEach(b => {
        const rec = {m, v:b.runs, no:!b.out, team:inn.team, inn:inn.no, first: inn.no === 1, setting, chasing};
        push(H.inns, b.name, rec); H.scores.push({name:b.name, ...rec});
        if (b.runs >= 100) push(H.tons, b.name, rec); else if (b.runs >= 50) push(H.fifties, b.name, rec); else if (b.runs >= 30) push(H.thirties, b.name, rec);
        if (b.runs === 0 && b.out) push(H.ducks, b.name, rec);
        const o = b.out; if (o && o.bowler && o.how !== 'Run out' && o.how !== 'Unknown') { const k = o.bowler + '|' + b.name; H.pairs[k] = (H.pairs[k]||0) + 1; }
      });
      f.bowl.forEach(b => { if (inn.no === 1) H.wkFirst[b.name] = (H.wkFirst[b.name]||0) + b.wkts; if (last) H.wkLast[b.name] = (H.wkLast[b.name]||0) + b.wkts; if (b.wkts === 2) push(H.two = H.two || {}, b.name, {m, v:2, team:inn.team, inn:inn.no}); if (b.wkts >= 3) push(H.three, b.name, {m, v:b.wkts, team:inn.team, inn:inn.no}); day[b.name] = (day[b.name]||0) + b.wkts; const w = H.wk[b.name] = H.wk[b.name] || {w:0, best:0, bestM:null}; w.w += b.wkts; if (b.wkts > w.best) { w.best = b.wkts; w.bestM = m; w.bestInn = inn.team+'|'+inn.no; } });
    });
    Object.entries(day).forEach(([n,w]) => { if (w >= 6) push(H.six, n, {m, v:w}); });
    Object.entries(day).forEach(([n,w]) => { if (!H.bestDay[n] || w > H.bestDay[n].v) H.bestDay[n] = {m, v:w}; });
    { // the match's final innings: the side that batted first is defending a total
      const fin = m.innings[m.innings.length-1], won = result().winner === m.battingFirst;
      if (fin && fin.team !== m.battingFirst) innFigures(fin).bowl.forEach(b => { if (!b.wkts) return; const d = H.defend[b.name] = H.defend[b.name] || {w:0, wonW:0, list:[]}; d.w += b.wkts; if (won) d.wonW += b.wkts; d.list.push({m, v:b.wkts, won, inn: fin.team+'|'+fin.no}); });
    }
    H.results.push({m, r: result()});
  }));
  return {done, H};
}
function yearLink(m, label, act, inn){ return `<button class="linkbtn" data-act="${act||'openaward'}" data-id="${esc(m.id)}"${inn?` data-inn="${esc(inn)}"`:''}>${esc(label)}</button>`; }
function rankCells(list, key){ return list.map((r,i) => { const first = list.findIndex(x=>key(x)===key(r)); const tied = list.filter(x=>key(x)===key(r)).length > 1; return (first+1) + (tied?'=':''); }); }
function tallyTable(title, intro, obj, head, fmt){
  const rows = Object.entries(obj).sort((a,b)=>b[1].length-a[1].length || (+a[1][0].m.matchNo)-(+b[1][0].m.matchNo));
  const rk = rankCells(rows, r=>r[1].length);
  return `<div class="card"><h2>${title}</h2>${intro?`<p class="muted small">${intro}</p>`:''}
    ${rows.length ? `<div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">${head}</th><th>When</th></tr></thead><tbody>
    ${rows.map(([n,l],i)=>`<tr><td class="tnum muted">${rk[i]}</td><td><b>${pLink(n)}</b></td><td class="n"><b>${l.length}</b></td><td class="small">${l.map(x=>yearLink(x.m, `${x.m.year}: ${fmt(x)}`, 'openmatch', x.team && x.inn ? x.team+'|'+x.inn : '')).join(' ')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None yet.</p>'}</div>`;
}
function avgRows(H, filt, minInns){
  return Object.entries(H.inns).map(([n,l]) => { const k = l.filter(filt); const runs = k.reduce((a,x)=>a+x.v,0), no = k.filter(x=>x.no).length, outs = k.length - no;
    const hs = k.length ? k.reduce((a,x)=>x.v>a.v||(x.v===a.v&&x.no)?x:a, k[0]) : null;
    return {n, runs, inns:k.length, no, outs, avg: outs ? runs/outs : null, hs}; }).filter(r => r.inns >= minInns && r.avg != null).sort((a,b)=>b.avg-a.avg);
}
function avgTable(title, intro, rows){
  return `<div class="card"><h2>${title}</h2><p class="muted small">${intro}</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Average</th><th class="n">Runs</th><th class="n">Inns</th><th class="n">NO</th><th class="n">Best</th></tr></thead><tbody>
    ${rows.map((r,i)=>`<tr><td class="tnum muted">${i+1}</td><td>${pLink(r.n)}</td><td class="n"><b>${r.avg.toFixed(2)}</b></td><td class="n">${r.runs}</td><td class="n">${r.inns}</td><td class="n">${r.no}</td><td class="n">${r.hs?yearLink(r.hs.m, `${r.hs.v}${r.hs.no?'*':''}`, 'openmatch', r.hs.team+'|'+r.hs.inn):'–'}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No one qualifies yet.</td></tr>'}</tbody></table></div></div>`;
}
function countTable(title, intro, obj, head){
  const rows = Object.entries(obj).filter(([n,v])=>v>0).sort((a,b)=>b[1]-a[1]); const rk = rankCells(rows, r=>r[1]);
  return `<div class="card"><h2>${title}</h2>${intro?`<p class="muted small">${intro}</p>`:''}<div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">${head}</th></tr></thead><tbody>
    ${rows.map(([n,v],i)=>`<tr><td class="tnum muted">${rk[i]}</td><td>${pLink(n)}</td><td class="n"><b>${v}</b></td></tr>`).join('')}</tbody></table></div></div>`;
}
function vHonours(){
  const {done, H} = honoursData();
  const tab = UI.htab || 'heritage';
  const T = (k, label) => `<button class="${tab===k?'on':''}" data-act="htab" data-k="${k}">${label}</button>`;
  let body = '';
  if (tab === 'pom') {
    const rows = Object.entries(H.pom).sort((a,b)=>b[1].length-a[1].length || (+a[1][0].matchNo)-(+b[1][0].matchNo)); const rk = rankCells(rows, r=>r[1].length);
    body = `<div class="card"><h2>Player of the Match</h2><p class="muted small">Tap a year to see that match’s top three and how the points were worked out.</p>
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Awards</th><th>Years</th></tr></thead><tbody>
      ${rows.map(([n,l],i)=>`<tr><td class="tnum muted">${rk[i]}</td><td><b>${pLink(n)}</b></td><td class="n"><b>${l.length}</b></td><td>${l.map(m=>yearLink(m, String(m.year))).join(' ')}</td></tr>`).join('')}</tbody></table></div></div>`;
  }
  const ST = (k, label) => `<button class="${sub===k?'on':''}" data-act="hsub" data-k="${k}">${label}</button>`;
  let sub = '';
  if (tab === 'bat') {
    sub = UI.hsub && UI.hsub.startsWith('b_') ? UI.hsub : 'b_runs';
    let inner = '';
    if (sub === 'b_runs') {
      const rows = Object.entries(H.inns).map(([n,l]) => { const runs = l.reduce((a,x)=>a+x.v,0), no = l.filter(x=>x.no).length, outs = l.length - no, hs = l.reduce((a,x)=>x.v>a.v||(x.v===a.v&&x.no)?x:a, l[0]);
        return {n, runs, inns:l.length, no, avg: outs ? (runs/outs).toFixed(2) : '–', hs}; }).sort((a,b)=>b.runs-a.runs);
      inner = `<div class="card"><h2>Most Total Runs</h2><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Runs</th><th class="n">Inns</th><th class="n">NO</th><th class="n">Avg</th><th class="n">Best</th></tr></thead><tbody>
        ${rows.map((r,i)=>`<tr><td class="tnum muted">${i+1}</td><td>${pLink(r.n)}</td><td class="n"><b>${r.runs}</b></td><td class="n">${r.inns}</td><td class="n">${r.no}</td><td class="n">${r.avg}</td><td class="n">${yearLink(r.hs.m, `${r.hs.v}${r.hs.no?'*':''}`, 'openmatch', r.hs.team+'|'+r.hs.inn)}</td></tr>`).join('')}</tbody></table></div></div>`;
    }
    if (sub === 'b_high') {
      const rows = H.scores.slice().sort((a,b)=>b.v-a.v || (b.no?1:0)-(a.no?1:0)).slice(0, 25); const rk = rankCells(rows, r=>r.v+(r.no?'*':''));
      inner = `<div class="card"><h2>Highest Scores</h2><p class="muted small">The top 25 individual innings. * = not out.</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Score</th><th>Team</th><th>Match</th></tr></thead><tbody>
        ${rows.map((r,i)=>`<tr><td class="tnum muted">${rk[i]}</td><td>${pLink(r.name)}</td><td class="n"><b>${r.v}${r.no?'*':''}</b></td><td><span class="teamtag ${r.team}">${r.team}</span></td><td>${yearLink(r.m, `${r.m.year} · ${ord(r.inn)} inns`, 'openmatch', r.team+'|'+r.inn)}</td></tr>`).join('')}</tbody></table></div></div>`;
    }
    if (sub === 'b_avg') inner = avgTable('Batting Average', 'Runs divided by times out. Minimum 5 innings.', avgRows(H, x=>true, 5));
    if (sub === 'b_no') { const o = {}; Object.entries(H.inns).forEach(([n,l]) => o[n] = l.filter(x=>x.no).length); inner = countTable('Most Not Outs', 'Innings finished not out.', o, 'Not outs'); }
    if (sub === 'b_first') inner = avgTable('1st Innings Average', 'Average in each side’s first innings of the match. Minimum 3 innings.', avgRows(H, x=>x.first, 3));
    if (sub === 'b_set') inner = avgTable('Setting Innings Average', 'Average in the last innings of the side batting first, when they’re setting the target. Minimum 3 innings.', avgRows(H, x=>x.setting, 3));
    if (sub === 'b_chase') inner = avgTable('Chasing Innings Average', 'Average in the last innings of the side batting second, when they’re chasing. Minimum 3 innings.', avgRows(H, x=>x.chasing, 3));
    if (sub === 'b_10') inner = avgTable('Average When 10+', 'Average counting only innings of 10 or more, which shows how big a player goes once they’re in. Minimum 5 such innings.', avgRows(H, x=>x.v>=10, 5));
    if (sub === 'b_tons') inner = tallyTable('Centuries', '', H.tons, 'Hundreds', x => x.v + (x.no?'*':''));
    if (sub === 'b_fifties') inner = tallyTable('Fifties', 'Scores of 50 to 99. Hundreds are on the Centuries tab.', H.fifties, 'Fifties', x => x.v + (x.no?'*':''));
    if (sub === 'b_thirties') inner = tallyTable('Most 30s', 'Scores of 30 to 49.', H.thirties, '30s', x => x.v + (x.no?'*':''));
    if (sub === 'b_ducks') inner = tallyTable('Most Ducks', 'Out for 0 (not-out zeros don’t count).', H.ducks, 'Ducks', x => `${ord(x.inn)} inns`);
    body = `<div class="tabs subtabs">${ST('b_runs','Most Total Runs')}${ST('b_avg','Batting Average')}${ST('b_high','Highest Scores')}${ST('b_tons','Centuries')}${ST('b_fifties','Fifties')}${ST('b_thirties','Most 30s')}${ST('b_ducks','Most Ducks')}${ST('b_no','Most Not Outs')}${ST('b_first','1st Innings Average')}${ST('b_set','Setting Innings Average')}${ST('b_chase','Chasing Innings Average')}${ST('b_10','Average When 10+')}</div>${inner}`;
  }
  if (tab === 'bowl') {
    sub = UI.hsub && UI.hsub.startsWith('w_') ? UI.hsub : 'w_total';
    const note = 'Some dismissals before 2022 weren’t recorded, so older totals may be short.';
    let inner = '';
    if (sub === 'w_total') {
      const rows = Object.entries(H.wk).filter(([n,w])=>w.w>0).sort((a,b)=>b[1].w-a[1].w || b[1].best-a[1].best); const rk = rankCells(rows, r=>r[1].w);
      inner = `<div class="card"><h2>Most Total Wickets</h2><p class="muted small">${note}</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Wickets</th><th class="n">3-wkt inns</th><th class="n">Best innings</th></tr></thead><tbody>
        ${rows.map(([n,w],i)=>`<tr><td class="tnum muted">${rk[i]}</td><td>${pLink(n)}</td><td class="n"><b>${w.w}</b></td><td class="n">${(H.three[n]||[]).length}</td><td class="n">${w.bestM?yearLink(w.bestM, `${w.best} wkts`, 'openmatch', w.bestInn):'–'}</td></tr>`).join('')}</tbody></table></div></div>`;
    }
    if (sub === 'w_defend') { const rows = Object.entries(H.defend).sort((a,b)=>b[1].w-a[1].w || b[1].wonW-a[1].wonW); const rk = rankCells(rows, r=>r[1].w);
      inner = `<div class="card"><h2>Most Wickets Defending a Total</h2><p class="muted small">Wickets in the final innings of the match, bowling for the side that batted first while the other side chases. These are the bowlers who stand up when the match is on the line. ${note}</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Wickets</th><th class="n">In wins</th><th>When</th></tr></thead><tbody>
        ${rows.map(([n,d],i)=>`<tr><td class="tnum muted">${rk[i]}</td><td>${pLink(n)}</td><td class="n"><b>${d.w}</b></td><td class="n">${d.wonW}</td><td class="small">${d.list.map(x=>yearLink(x.m, `${x.m.year}: ${x.v}${x.won?' ✓':''}`, 'openmatch', x.inn)).join(' ')}</td></tr>`).join('')}</tbody></table></div><p class="muted small">✓ = total successfully defended.</p></div>`; }
    if (sub === 'w_two') inner = tallyTable('2 Wicket Innings', 'Exactly two wickets in an innings. ' + note, H.two, 'Times', x => `${x.v} wkts`);
    if (sub === 'w_firstinn') inner = countTable('1st Innings Wickets', 'Wickets taken in each side’s first innings. ' + note, H.wkFirst, 'Wickets');
    if (sub === 'w_lastinn') inner = countTable('Last Innings Wickets', 'Wickets taken in the final innings, when the match is decided. ' + note, H.wkLast, 'Wickets');
    if (sub === 'w_day') { const rows = Object.entries(H.bestDay).filter(([n,x])=>x.v>0).sort((a,b)=>b[1].v-a[1].v); const rk = rankCells(rows, r=>r[1].v);
      inner = `<div class="card"><h2>Most Wickets in a Day</h2><p class="muted small">Each player’s best match haul. ${note}</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Wickets</th><th class="n">Match</th></tr></thead><tbody>
        ${rows.map(([n,x],i)=>`<tr><td class="tnum muted">${rk[i]}</td><td>${pLink(n)}</td><td class="n"><b>${x.v}</b></td><td class="n">${yearLink(x.m, String(x.m.year), 'openmatch')}</td></tr>`).join('')}</tbody></table></div></div>`; }
    if (sub === 'w_three') inner = tallyTable('3 Wicket Innings', 'Three or more wickets in a single innings. ' + note, H.three, 'Times', x => `${x.v} wkts`);
    if (sub === 'w_six') inner = tallyTable('6 Wicket Days', 'Six or more wickets across a whole match. ' + note, H.six, 'Times', x => `${x.v} wkts`);
    if (sub === 'w_h2h') {
      const pairs = Object.entries(H.pairs).map(([k,c]) => { const [bw, bt] = k.split('|'); return {bw, bt, c}; });
      const who = UI.dplayer || '';
      const names = [...new Set(pairs.flatMap(x=>[x.bw,x.bt]))].sort((a,b)=>players.findIndex(p=>p.name===a)-players.findIndex(p=>p.name===b));
      const tbl = (title, list, colA, colB, keyA, keyB) => `<div style="min-width:0"><h3>${title}</h3>${list.length ? `<div class="tablewrap"><table><thead><tr><th>${colA}</th>${colB?`<th>${colB}</th>`:''}<th class="n">Times</th></tr></thead><tbody>${list.map(x=>`<tr><td>${pLink(x[keyA])}</td>${colB?`<td>${pLink(x[keyB])}</td>`:''}<td class="n"><b>${x.c}</b></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">None recorded.</p>'}</div>`;
      inner = `<div class="card"><h2>Dismissals</h2><p class="muted small">Who has got who out, by bowler (catches, bowled, lbw, stumpings; run outs aren’t credited to bowlers). ${note}</p>
        <label class="field" style="max-width:320px">Choose a player<select id="d-player"><option value="">Top match-ups (everyone)</option>${names.map(n=>`<option ${n===who?'selected':''}>${esc(n)}</option>`).join('')}</select></label>
        ${who ? `<div class="grid2">${tbl(`${esc(who)} has dismissed`, pairs.filter(x=>x.bw===who).sort((a,b)=>b.c-a.c), 'Batter', '', 'bt', '')}${tbl(`${esc(who)} has been dismissed by`, pairs.filter(x=>x.bt===who).sort((a,b)=>b.c-a.c), 'Bowler', '', 'bw', '')}</div>`
          : tbl('Most frequent match-ups', pairs.filter(x=>x.c>=2).sort((a,b)=>b.c-a.c), 'Bowler', 'Batter', 'bw', 'bt')}</div>`;
    }
    body = `<div class="tabs subtabs">${ST('w_total','Most Total Wickets')}${ST('w_day','Most Wickets in a Day')}${ST('w_two','2 Wicket Innings')}${ST('w_three','3 Wicket Innings')}${ST('w_six','6 Wicket Days')}${ST('w_firstinn','1st Innings Wickets')}${ST('w_lastinn','Last Innings Wickets')}${ST('w_defend','Most Wickets Defending a Total')}${ST('w_h2h','Dismissals')}</div>${inner}`;
  }
  if (tab === 'team') {
    sub = UI.hsub && UI.hsub.startsWith('t_') ? UI.hsub : 't_sum';
    const TI = H.teamInns, tr = (list, cols) => list.map((x,i)=>`<tr><td class="tnum muted">${i+1}</td><td><span class="teamtag ${x.team}">${x.team}</span></td><td class="n"><b>${x.wkts}/${x.runs}</b></td><td>${yearLink(x.m, `${x.m.year} · ${ord(x.no)} inns`, 'openmatch', x.team+'|'+x.no)}</td></tr>`).join('');
    const tbl = (title, intro, list) => `<div class="card"><h2>${title}</h2>${intro?`<p class="muted small">${intro}</p>`:''}<div class="tablewrap"><table><thead><tr><th>#</th><th>Team</th><th class="n">Score</th><th>Match</th></tr></thead><tbody>${tr(list)}</tbody></table></div></div>`;
    let inner = '';
    if (sub === 't_sum') { const t = {Green:{runs:0,inns:0,first:0,firstN:0,last:0,lastN:0,wins:0}, Blue:{runs:0,inns:0,first:0,firstN:0,last:0,lastN:0,wins:0}};
      TI.forEach(x => { const o = t[x.team]; o.runs += x.runs; o.inns++; if (x.first) { o.first += x.runs; o.firstN++; } if (x.last) { o.last += x.runs; o.lastN++; } });
      H.results.forEach(x => { if (t[x.r.winner]) t[x.r.winner].wins++; });
      const row = (lab, f) => `<tr><td>${lab}</td><td class="n"><b>${f(t.Green)}</b></td><td class="n"><b>${f(t.Blue)}</b></td></tr>`, av = (a,b) => b ? (a/b).toFixed(1) : '–';
      inner = `<div class="card"><h2>Green v Blue</h2><div class="tablewrap"><table><thead><tr><th></th><th class="n"><span class="teamtag Green">Green</span></th><th class="n"><span class="teamtag Blue">Blue</span></th></tr></thead><tbody>
        ${row('Wins', o=>o.wins)}${row('Total runs', o=>o.runs)}${row('Average innings', o=>av(o.runs,o.inns))}${row('Average 1st innings', o=>av(o.first,o.firstN))}${row('Average last innings', o=>av(o.last,o.lastN))}</tbody></table></div></div>`; }
    if (sub === 't_high') inner = tbl('Highest Team Innings', '', TI.slice().sort((a,b)=>b.runs-a.runs).slice(0,10));
    if (sub === 't_low') inner = tbl('Lowest Team Innings', 'Completed innings only (not chases that finished early).', TI.filter(x=>!(x.last && H.results.find(r=>r.m===x.m)?.r.wkts != null && x.team === H.results.find(r=>r.m===x.m).r.winner)).sort((a,b)=>a.runs-b.runs).slice(0,10));
    if (sub === 't_first') inner = tbl('Highest 1st Innings', '', TI.filter(x=>x.first).sort((a,b)=>b.runs-a.runs).slice(0,10));
    if (sub === 't_target') { const rows = H.results.filter(x => !x.r.drawn).map(x => withMatch(x.m, () => { const ch = other(x.m.battingFirst), last = x.m.innings[x.m.innings.length-1];
        const lastRuns = last && last.team === ch ? innFigures(last).runs : 0; return {m:x.m, team:x.m.battingFirst, target: teamTotal(x.m.battingFirst) - (teamTotal(ch) - lastRuns) + 1, won: x.r.winner === x.m.battingFirst}; })).sort((a,b)=>b.target-a.target);
      inner = `<div class="card"><h2>Highest Targets Set</h2><p class="muted small">Runs the chasing side needed to win in the final innings.</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Set by</th><th class="n">Target</th><th>Result</th><th>Match</th></tr></thead><tbody>
        ${rows.map((x,i)=>`<tr><td class="tnum muted">${i+1}</td><td><span class="teamtag ${x.team}">${x.team}</span></td><td class="n"><b>${x.target}</b></td><td class="small">${x.won?'Defended':'Chased down'}</td><td>${yearLink(x.m, String(x.m.year), 'openmatch')}</td></tr>`).join('')}</tbody></table></div></div>`; }
    if (sub === 't_wins') { const rows = H.results.filter(x=>x.r.winner!=='Tie').sort((a,b)=>(b.r.wkts==null?b.r.margin:0)-(a.r.wkts==null?a.r.margin:0));
      inner = `<div class="card"><h2>Biggest Wins</h2><div class="tablewrap"><table><thead><tr><th>#</th><th>Winner</th><th>Result</th><th>Match</th></tr></thead><tbody>
        ${rows.map((x,i)=>`<tr><td class="tnum muted">${i+1}</td><td><span class="teamtag ${x.r.winner}">${x.r.winner}</span></td><td>${esc(resultText(x.r))}</td><td>${yearLink(x.m, String(x.m.year), 'openmatch')}</td></tr>`).join('')}</tbody></table></div></div>`; }
    body = `<div class="tabs subtabs">${ST('t_sum','Green v Blue')}${ST('t_high','Highest Innings')}${ST('t_low','Lowest Innings')}${ST('t_first','Highest 1st Innings')}${ST('t_target','Highest Targets Set')}${ST('t_wins','Biggest Wins')}</div>${inner}`;
  }
  if (tab === 'dyk') {
    const F = funFacts(), cats = [...new Set(F.map(f=>f.cat))];
    body = F.length ? cats.map(c => `<div class="card"><h2>${esc(c)}</h2><ul class="facts">${F.filter(f=>f.cat===c).map(f=>`<li>${f.html}</li>`).join('')}</ul></div>`).join('') + '<p class="muted small">These are worked out from every completed match, so they update themselves after each One-Dayer.</p>'
      : '<div class="card"><p class="muted">Facts appear once a couple of matches are in.</p></div>';
  }
  if (tab === 'odds') {
    const R = playerRatings(), mk = UI.mk = UI.mk || {pick: lsGet('mock_pick') || {}, newp: lsGet('mock_newp') || [], q: ''};
    const all = [...players.map(p=>p.name), ...mk.newp];
    const G = all.filter(n=>mk.pick[n]==='Green'), B = all.filter(n=>mk.pick[n]==='Blue'), o = mockOdds(R, G, B);
    const pct = v => Math.round(Math.min(.99, Math.max(.01, v)) * 100), price = v => '$' + (1 / Math.min(.99, Math.max(.01, v))).toFixed(2);
    const side = t => { const l = (t==='Green'?G:B).slice();
      const bat = l.reduce((a,n)=>a+(R[n]?R[n].avg:0),0), wk = l.reduce((a,n)=>a+(R[n]?R[n].wpm:0),0); const exp = l.reduce((a,n)=>a+(R[n]?R[n].g:0),0);
      return `<div class="card"><div class="row spread"><h2><span class="teamtag ${t}">${t}</span> <span class="muted small">${l.length} player${l.length===1?'':'s'} · ${exp} matches</span></h2>${o?`<b class="tnum">${price(t==='Green'?o.pg:o.pb)}</b>`:''}</div>
        ${l.length ? `<div class="tablewrap"><table class="mk"><thead><tr><th>Player</th><th class="n">Bat avg</th><th class="n">Wkts/ match</th><th class="n hm">Matches</th></tr></thead><tbody>
        ${l.map(n=>`<tr><td>${R[n]?pLink(n):esc(n)+' <span class="pill debut">New</span>'}</td><td class="n">${R[n]?R[n].avg.toFixed(1):'–'}</td><td class="n">${R[n]?R[n].wpm.toFixed(1):'–'}</td><td class="n hm">${R[n]?R[n].g:0}</td></tr>`).join('')}
        <tr><td class="muted small">Team total</td><td class="n">${bat.toFixed(0)}</td><td class="n">${wk.toFixed(1)}</td><td class="n hm"><b>${exp}</b></td></tr></tbody></table></div>` : '<p class="muted small">No one picked yet.</p>'}</div>`; };
    const q = (mk.q||'').toLowerCase(), shown = all.filter(n => !q || n.toLowerCase().includes(q));
    body = `<div class="card"><h2>Team Picker</h2><p class="muted small">Pick two hypothetical sides and see each team’s chance of winning, based on every player’s record in past matches.</p>
      ${o ? `<div class="oddsbox"><div class="oddsrow"><div><span class="teamtag Green">Green</span><div class="oddsbig tnum">${price(o.pg)}</div><div class="muted small">${pct(o.pg)}% chance</div></div>
        <div class="oddsmid muted small">${Math.abs(o.pg-.5) < .03 ? 'Dead even' : (o.pg > .5 ? 'Green' : 'Blue') + ' favourites'}</div>
        <div style="text-align:right"><span class="teamtag Blue">Blue</span><div class="oddsbig tnum">${price(o.pb)}</div><div class="muted small">${pct(o.pb)}% chance</div></div></div>
        <div class="oddsbar"><span class="g" style="width:${(o.pg*100).toFixed(1)}%"></span><span class="b"></span></div>
        ${(()=>{ const e = t => t.reduce((a,n)=>a+(R[n]?R[n].g:0),0), eg = e(G), eb = e(B); return `<p class="small" style="text-align:center;margin:4px 0">Experience: <span class="teamtag Green">Green</span> <b class="tnum">${eg}</b> matches v <b class="tnum">${eb}</b> <span class="teamtag Blue">Blue</span></p>`; })()}${G.length !== B.length ? `<p class="muted small">Uneven sides: the formula assumes someone on the smaller side bats twice.</p>` : ''}</div>`
        : '<p class="muted">Put at least one player on each side to see the odds.</p>'}
      <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:10px"><button data-act="mkeven" ${G.length+B.length<2?'disabled':''}>Make even teams</button><button data-act="mkswap" ${G.length+B.length?'':'disabled'}>Swap sides</button><button data-act="mkclear" ${G.length+B.length+mk.newp.length?'':'disabled'}>Clear</button></div>
      ${UI.mkmsg ? `<p class="muted small">${esc(UI.mkmsg)}</p>` : ''}</div>
      <div class="teams2">${side('Green')}${side('Blue')}</div>
      <div class="card"><div class="row spread"><h2>Players</h2><span class="muted small">Tap Green or Blue next to each player</span></div>
        <div class="row"><input type="text" id="mk-q" placeholder="Search players" value="${esc(mk.q||'')}" style="flex:1"></div>
        <div class="listscroll" id="mk-list"><div class="picklist">${shown.map(n=>`<div class="prow ${mk.pick[n]||''}"><span class="muted tnum small pnum">${mk.newp.includes(n)?'New':'#'+(all.indexOf(n)+1)}</span><span class="pname">${esc(n)}</span>
          <div class="seg"><button class="Green ${mk.pick[n]==='Green'?'on':''}" data-act="mkpick" data-n="${esc(n)}" data-t="Green" aria-label="${esc(n)} to Green">Green</button><button class="Blue ${mk.pick[n]==='Blue'?'on':''}" data-act="mkpick" data-n="${esc(n)}" data-t="Blue" aria-label="${esc(n)} to Blue">Blue</button></div></div>`).join('') || '<span class="muted">No players match that search.</span>'}</div></div>
        <div class="row"><input type="text" id="mk-new" placeholder="Someone new, e.g. A. Smith" style="flex:1"><button data-act="mkaddp">Add newcomer</button></div>
        <span class="muted small">Newcomers are treated as a slightly below-average player until they’ve played.</span></div>
      <details class="card"><summary><b>How the odds are worked out</b></summary><div class="small">
        <p><b>1. Rate every player.</b> For each past match, a player’s Player of the Match points (runs, wickets and catches, without the one-off bonuses like personal bests) are compared with the average for everyone who played that day. 100 means an average performance; 200 means twice the average. This makes a 2-innings year fair against a 4-innings year.</p>
        <p><b>2. Recent form counts more.</b> Each year further back counts 85% as much as the one after it. Every player is also given two “imaginary” matches at ${Math.round(RATE.prior*100)}, so someone with one great game doesn’t look like a superstar, and a newcomer starts at ${Math.round(RATE.prior*100)}.</p>
        <p><b>3. Add up each side.</b> Team strength is the average rating multiplied by the bigger side’s size, so a short side isn’t punished twice (someone bats twice).</p>
        <p><b>4. Turn the gap into odds.</b> Win chance = 1 ÷ (1 + e<sup>−0.7 × gap</sup>), where the gap is the difference in team strength (100 rating = 1.0). An even gap is 50/50; the best six against the weakest six would be about 94/6. The prices are fair odds with no bookie margin.</p>
        <p class="muted">Backyard cricket is unpredictable: when these ratings are worked out using only the matches before each game, they’ve picked the winner a bit more often than a coin toss. Treat it as bragging rights, not a sure thing.</p></div></details>
      ${(() => { const P = pastOdds(); if (!P.length) return ''; const called = P.filter(x => x.fav && x.r.winner !== 'Tie'), right = called.filter(x => x.fav === x.r.winner).length;
        return `<div class="card"><h2>Pre-match odds, every year</h2><p class="muted small">What the formula would have given the actual sides before each match, using only the matches played before it. Fair odds with no bookie margin; the favourite (shorter price) is in bold. Favourites have won ${right} of ${called.length}; 2014 has no earlier matches to go on. Tap a year to load those sides into the picker.</p>
        <div class="tablewrap"><table><thead><tr><th>Year</th><th class="n"><span class="teamtag Green">Green</span></th><th class="n"><span class="teamtag Blue">Blue</span></th><th>Winner</th></tr></thead><tbody>
        ${P.map(x => { const pc = (t, v) => x.first ? '–' : (x.fav === t ? `<b>$${(1/v).toFixed(2)}</b>` : `<span class="muted">$${(1/v).toFixed(2)}</span>`);
          const up = !x.first && x.fav && x.r.winner !== 'Tie' && x.fav !== x.r.winner;
          return `<tr><td><button class="namebtn" data-act="mkload" data-id="${esc(x.m.id)}">${esc(String(x.m.year))}</button></td>
          <td class="n tnum">${pc('Green', x.o.pg)}</td><td class="n tnum">${pc('Blue', x.o.pb)}</td>
          <td>${x.r.winner === 'Tie' ? (x.r.drawn ? 'Draw' : 'Tie') : `<span class="teamtag ${x.r.winner}">${x.r.winner}</span>`}${up ? ' <span class="pill debut">Upset</span>' : ''}</td></tr>`; }).join('')}
        </tbody></table></div></div>`; })()}`;
  }
  if (tab === 'win') {
    const rows = Object.entries(H.games).map(([n,l]) => { let w = 0, t = 0;
      l.forEach(m => withMatch(m, () => { const tm = m.teams.Green.includes(n) ? 'Green' : 'Blue', r = result().winner; if (r === 'Tie') t++; else if (r === tm) w++; }));
      return {n, p:l.length, w, t, l:l.length - w - t, pct: w / l.length}; }).filter(r => r.p >= 3).sort((a,b)=>b.pct-a.pct || b.p-a.p || a.n.localeCompare(b.n));
    const rk = rankCells(rows, r => r.pct.toFixed(4));
    body = `<div class="card"><h2>Best Win %</h2><p class="muted small">Share of matches won. Minimum 3 matches. Draws count as a match played, not a win.</p><div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Win %</th><th class="n">Played</th><th class="n">Won</th><th class="n">Lost</th>${rows.some(r=>r.t)?'<th class="n">Drawn</th>':''}</tr></thead><tbody>
      ${rows.map((r,i)=>`<tr><td class="tnum muted">${rk[i]}</td><td>${pLink(r.n)}</td><td class="n"><b>${Math.round(r.pct*100)}%</b></td><td class="n">${r.p}</td><td class="n">${r.w}</td><td class="n">${r.l}</td>${rows.some(x=>x.t)?`<td class="n">${r.t}</td>`:''}</tr>`).join('')}</tbody></table></div></div>`;
  }
  if (tab === 'heritage') {
    body = `<div class="card"><h2>Heritage Numbers</h2><p class="muted small">Every player in order of debut.</p><div class="tablewrap"><table><thead><tr><th>No.</th><th>Player</th><th class="n">Debut</th><th class="n">Matches</th></tr></thead><tbody>
      ${players.map((p,i)=>`<tr><td class="tnum muted">${i+1}</td><td>${pLink(p.name)}</td><td class="n">${esc(p.debut||'')}</td><td class="n">${H.apps[p.name]||0}</td></tr>`).join('')}</tbody></table></div></div>`;
  }
  if (tab === 'ten') {
    const rows = Object.entries(H.games).filter(([n,l])=>l.length>=10).map(([n,l])=>[n,l.length,l[9]]).sort((a,b)=>(+a[2].matchNo)-(+b[2].matchNo) || b[1]-a[1]);
    body = `<div class="card"><h2>10-Gamers</h2><p class="muted small">Players who’ve played 10 or more matches, in the order they reached 10.</p>
      ${rows.length ? `<div class="tablewrap"><table><thead><tr><th>Player</th><th class="n">Matches</th><th class="n">10th match</th></tr></thead><tbody>
      ${rows.map(([n,c,m])=>`<tr><td><b>${pLink(n)}</b></td><td class="n">${c}</td><td class="n">${yearLink(m, String(m.year), 'openmatch')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No one yet.</p>'}</div>`;
  }
  if (tab === 'points') {
    const rows = Object.entries(H.pts).sort((a,b)=>b[1]-a[1]);
    body = `<div class="card"><h2>Career Points</h2><p class="muted small">Each player’s Player of the Match points added up across every match. “Per match” levels things out for players with fewer games.</p>
      <div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th class="n">Points</th><th class="n">Matches</th><th class="n">Per match</th></tr></thead><tbody>
      ${rows.map(([n,v],i)=>`<tr><td class="tnum muted">${i+1}</td><td>${pLink(n)}</td><td class="n"><b>${Math.round(v)}</b></td><td class="n">${H.apps[n]||0}</td><td class="n">${H.apps[n]?Math.round(v/H.apps[n]):'–'}</td></tr>`).join('')}</tbody></table></div></div>`;
  }
  return `${topbar('Honour’s Board', `${done.length} matches`)}
  <div class="row"><button data-act="exportall">Download every match (spreadsheet)</button><span class="muted small">A full backup of every scorecard, in one spreadsheet.</span></div>
  <div class="tabs">${T('heritage','Heritage Number')}${T('ten','10-Gamers')}${T('pom','Player of the Match')}${T('win','Win %')}${T('odds','Team Picker')}${T('dyk','Did You Know')}${T('bat','Batting Records')}${T('bowl','Bowling Records')}${T('team','Team Records')}${T('points','Career Points')}</div>
  ${body}
  ${tab === 'pom' || tab === 'points' ? `<div class="card"><h3>How Player of the Match is worked out</h3><p class="muted small">1 point per run, plus a bonus for a big share of the innings (smaller in short innings), 10 for a fifty and 15 more for a hundred. 20 per wicket, plus 2 for a top-three batter and 5 for one already on 30+. 4 per catch or stumping and 8 per run out, plus 2 if the batter had made 30+. A top-three batter making 30+ earns 5 extra (top-order bonuses count from 2024). Bonuses for a new personal best (once a player has two previous matches), a lone hand (30+ when no one else got near), a best-ever bowling haul, taking most of an innings’ wickets, and the top score in the innings that set up the win. Final-innings efforts count up to 1.5 times in a close match. A losing player only wins if they’re 50% clear of everyone on the winning side, or 15% clear in a close match.</p></div>` : ''}`;
}


/* ---- player pages ---- */
function avgChart(bat, careerAvg, sel){
  // one bar per year played: that year's batting average (runs ÷ times out)
  const by = {};
  bat.forEach(x => { const y = x.m.year; const o = by[y] = by[y] || {y, runs:0, inns:0, no:0}; o.runs += x.v; o.inns++; if (x.no) o.no++; });
  const yrs = Object.values(by).sort((a,b)=>a.y-b.y).map(o => ({...o, avg: o.inns - o.no ? o.runs / (o.inns - o.no) : null}));
  if (!yrs.length) return '';
  const narrow = (window.innerWidth || 800) < 600, W = narrow ? 360 : 640, H = narrow ? 230 : 250, L = narrow ? 30 : 40, R = 8, T = 22, B = 30, pw = W - L - R, ph = H - T - B;
  const top = Math.max(10, ...yrs.map(o=>o.avg||0), careerAvg||0);
  const step = top > 120 ? 40 : top > 60 ? 20 : top > 30 ? 10 : 5, max = Math.ceil(top / step) * step;
  const yv = v => T + ph - v / max * ph, slot = pw / yrs.length, bw = Math.min(46, slot * 0.62);
  const best = yrs.reduce((a,o)=>(o.avg||0)>(a.avg||0)?o:a, yrs[0]);
  let g = '';
  for (let v = 0; v <= max; v += step) g += `<line x1="${L}" x2="${W-R}" y1="${yv(v)}" y2="${yv(v)}" class="cg${v?'':' base'}"/><text x="${L-6}" y="${yv(v)+4}" class="ct" text-anchor="end">${v}</text>`;
  const bars = yrs.map((o,i) => { const cx = L + slot*i + slot/2, x = cx - bw/2, on = sel == o.y;
    const tip = `${o.y}: ${o.avg==null?'no dismissals':'average '+o.avg.toFixed(1)} · ${o.runs} runs from ${o.inns} innings${o.no?` (${o.no} not out)`:''}`;
    const h = o.avg == null ? 0 : Math.max(2, o.avg / max * ph), y = yv(o.avg||0);
    const shape = o.avg == null ? `<text x="${cx}" y="${yv(0)-6}" class="ct" text-anchor="middle">n/o</text>`
      : `<path d="M${x},${yv(0)} V${y+4} Q${x},${y} ${x+4},${y} H${x+bw-4} Q${x+bw},${y} ${x+bw},${y+4} V${yv(0)} Z" class="cb${on?' on':''}"/>`;
    const lab = (on || o === best) && o.avg != null ? `<text x="${cx}" y="${y-6}" class="cv" text-anchor="middle">${o.avg.toFixed(1)}</text>` : '';
    return `<g class="cbar" data-act="pbar" data-y="${o.y}" tabindex="0" role="button" aria-label="${esc(tip)}"><title>${esc(tip)}</title><rect x="${L+slot*i}" y="${T}" width="${slot}" height="${ph}" fill="transparent"/>${shape}${lab}<text x="${cx}" y="${H-10}" class="ct${on?' strong':''}" text-anchor="middle">${yrs.length>8?"’"+String(o.y).slice(2):o.y}</text></g>`; }).join('');
  const cl = careerAvg ? `<line x1="${L}" x2="${W-R}" y1="${yv(careerAvg)}" y2="${yv(careerAvg)}" class="cl"/><text x="${W-R}" y="${yv(careerAvg)-6}" class="ct" text-anchor="end">Career ${careerAvg.toFixed(1)}</text>` : '';
  const pick = yrs.find(o => o.y == sel);
  return `<div class="card"><div class="row spread"><h3>Batting average by year</h3><span class="muted small">Tap a year for details</span></div>
    <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Batting average for each year played">${g}${bars}${cl}</svg>
    <div class="small ${pick?'':'muted'}" style="min-height:1.4em">${pick ? `<b>${pick.y}:</b> ${pick.avg==null?'no dismissals, so no average':'average <b>'+pick.avg.toFixed(2)+'</b>'} · ${pick.runs} runs from ${pick.inns} innings${pick.no?` (${pick.no} not out)`:''}` : 'Average = runs ÷ times out. “n/o” = never dismissed that year.'}</div></div>`;
}

const pLink = n => `<button class="namebtn" data-act="player" data-n="${esc(n)}">${esc(n)}</button>`;
function vPlayer(){
  const name = UI.pname, {done, H} = honoursData();
  const hi = players.findIndex(p => p.name === name), pinfo = players[hi] || {};
  const rows = [], bat = [], fld = {c:0, ro:0, st:0}; let wk = 0, best = null, bestDay = null, defend = 0, threes = 0;
  const team = {Green:0, Blue:0};
  done.forEach(m => { const t = m.teams.Green.includes(name) ? 'Green' : m.teams.Blue.includes(name) ? 'Blue' : null; if (!t) return;
    withMatch(m, () => { team[t]++;
      const r = result(), imp = impact(m), mine = imp && (imp.ranked||[]).find(x => x.name === name);
      const maxNo = Math.max(...m.innings.map(i=>i.no)), fin = m.innings[m.innings.length-1];
      let scores = [], mw = 0, mc = 0;
      m.innings.forEach(inn => { const f = innFigures(inn), last = inn.no === maxNo;
        f.bat.forEach(b => { if (b.name === name) { scores.push(`${b.runs}${b.out?'':'*'}`); bat.push({m, v:b.runs, no:!b.out, first: inn.no===1, setting: last && inn.team===m.battingFirst, chasing: last && inn.team!==m.battingFirst, key: inn.team+'|'+inn.no}); }
          const o = b.out; if (!o) return;
          if (o.fielder === name && o.how === 'Caught') { fld.c++; mc++; }
          if (o.bowler === name && o.how === 'Caught & bowled') { fld.c++; mc++; }
          if (o.fielder === name && o.how === 'Run out') { fld.ro++; mc++; }
          if (o.fielder === name && o.how === 'Stumped') { fld.st++; mc++; } });
        const b = f.bowl.find(x => x.name === name);
        if (b && b.wkts) { wk += b.wkts; mw += b.wkts; if (b.wkts >= 3) threes++; if (!best || b.wkts > best.v) best = {m, v:b.wkts, key: inn.team+'|'+inn.no}; if (inn === fin && fin.team !== m.battingFirst) defend += b.wkts; }
      });
      if (mw && (!bestDay || mw > bestDay.v)) bestDay = {m, v:mw};
      rows.push({m, t, scores, mw, mc, pts: mine ? mine.pts : 0, won: r.winner === t, tie: r.winner === 'Tie', pom: imp && !imp.noAward && imp.pick.name === name, pp: m.playersPlayer === name});
    }); });
  const agg = l => { const runs = l.reduce((a,x)=>a+x.v,0), no = l.filter(x=>x.no).length, outs = l.length - no; return {runs, inns:l.length, no, avg: outs ? (runs/outs).toFixed(2) : '–'}; };
  const all = agg(bat), hs = bat.length ? bat.reduce((a,x)=>x.v>a.v||(x.v===a.v&&x.no)?x:a, bat[0]) : null;
  const pts = H.pts[name] || 0, rankP = Object.entries(H.pts).sort((a,b)=>b[1]-a[1]).findIndex(x=>x[0]===name) + 1;
  const vs = Object.entries(H.pairs).map(([k,c]) => { const [bw, bt] = k.split('|'); return {bw, bt, c}; });
  const got = vs.filter(x=>x.bw===name).sort((a,b)=>b.c-a.c).slice(0,5), gotBy = vs.filter(x=>x.bt===name).sort((a,b)=>b.c-a.c).slice(0,5);
  const tile = (lab, val, sub) => `<div class="tile"><span class="lab">${lab}</span><span class="val tnum">${val}</span>${sub?`<span class="sub">${sub}</span>`:''}</div>`;
  const kv = list => `<table class="kv"><tbody>${list.map(([k,v])=>`<tr><td>${k}</td><td class="n"><b>${v}</b></td></tr>`).join('')}</tbody></table>`;
  const a = l => agg(l).avg;
  const back = UI.prev ? `<button class="ghost" data-act="pback">Back</button>` : '';
  if (!rows.length && hi < 0) return `${topbar(name)}<div class="card"><p class="muted">No matches found for ${esc(name)}.</p>${back}</div>`;
  return `${topbar(name, hi >= 0 ? `Heritage No. ${hi+1} · Debut ${pinfo.debut||'–'}` : 'Player')}
  <div class="row">${back}${rows.filter(x=>x.pom).map(x=>`<span class="pill g">★ Player of the Match ${x.m.year}</span>`).join('')}${rows.filter(x=>x.pp).map(x=>`<span class="pill b">Players’ Player ${x.m.year}</span>`).join('')}</div>
  <div class="tiles">
    ${tile('Matches', rows.length, `${team.Green} Green · ${team.Blue} Blue`)}
    ${tile('Runs', all.runs, `${all.inns} innings`)}
    ${tile('Average', all.avg, `${all.no} not out`)}
    ${tile('Best score', hs ? `${hs.v}${hs.no?'*':''}` : '–', hs ? String(hs.m.year) : '')}
    ${tile('Wickets', wk, best ? `best ${best.v} in an innings` : '')}
    ${tile('Catches', fld.c, fld.ro || fld.st ? `${fld.ro} run out${fld.ro===1?'':'s'} · ${fld.st} stumping${fld.st===1?'':'s'}` : '')}
  </div>
  <div class="grid2">
    <div class="card"><h3>Batting</h3>${kv([['Innings', all.inns], ['Not outs', all.no], ['Runs', all.runs], ['Average', all.avg],
      ['Hundreds', bat.filter(x=>x.v>=100).length], ['Fifties', bat.filter(x=>x.v>=50&&x.v<100).length], ['30s', bat.filter(x=>x.v>=30&&x.v<50).length], ['Ducks', bat.filter(x=>x.v===0&&!x.no).length],
      ['Average when 10+', a(bat.filter(x=>x.v>=10))], ['1st innings average', a(bat.filter(x=>x.first))], ['Setting innings average', a(bat.filter(x=>x.setting))], ['Chasing innings average', a(bat.filter(x=>x.chasing))]])}</div>
    <div class="card"><h3>Bowling and fielding</h3>${kv([['Wickets', wk], ['Best innings', best ? yearLink(best.m, `${best.v} in ${best.m.year}`, 'openmatch', best.key) : '–'], ['Best match', bestDay ? `${bestDay.v} in ${bestDay.m.year}` : '–'], ['3-wicket innings', threes], ['Wickets defending a total', defend],
      ['Catches', fld.c], ['Run outs', fld.ro], ['Stumpings', fld.st], ['Career points', `${Math.round(pts)} (${rankP ? ord(rankP) : '–'})`]])}
      <p class="muted small">Some dismissals before 2022 weren’t recorded, so older bowling and fielding totals may be short.</p></div>
  </div>
  <div class="grid2">
    <div class="card"><h3>Has dismissed most</h3>${got.length ? kv(got.map(x=>[pLink(x.bt), x.c])) : '<p class="muted small">None recorded.</p>'}</div>
    <div class="card"><h3>Dismissed most by</h3>${gotBy.length ? kv(gotBy.map(x=>[pLink(x.bw), x.c])) : '<p class="muted small">None recorded.</p>'}</div>
  </div>
  <div class="card"><h3>Match by match</h3><div class="tablewrap"><table><thead><tr><th>Match</th><th>Team</th><th>Batting</th><th class="n">Wkts</th><th class="n">Ct</th><th class="n">Points</th><th>Result</th></tr></thead><tbody>
    ${rows.slice().reverse().map(x=>`<tr><td>${yearLink(x.m, String(x.m.year), 'openmatch')}</td><td><span class="teamtag ${x.t}">${x.t}</span></td><td class="small">${esc(x.scores.join(', ') || 'did not bat')}</td><td class="n">${x.mw||'–'}</td><td class="n">${x.mc||'–'}</td><td class="n">${Math.round(x.pts)}</td><td class="small">${x.tie?(withMatch(x.m,result).drawn?'Drawn':'Tied'):x.won?'Won':'Lost'}${x.pom?' · ★ PoM':''}${x.pp?' · Players’ Player':''}</td></tr>`).join('')}</tbody></table></div></div>
  ${avgChart(bat, all.avg === '–' ? null : +all.avg, UI.pbar)}`;
}

/* ---------------- export ---------------- */
function exportAll(){
  if (typeof XLSX === 'undefined') { UI.msg = 'The spreadsheet tool didn’t load. Check the internet connection and try again.'; return render(); }
  const done = matches.filter(m=>m.full && !m.full.practice && m.status==='complete').map(m=>m.full).sort((a,b)=>(+a.matchNo)-(+b.matchNo));
  const inns = [['Match No','Year','Inns','Team','Bat Pos','Batter','How Out','Fielder','Bowler','Runs','Not Out','Balls Faced']];
  const bowl = [['Match No','Year','Inns','Batting Team','Bowler','Overs','Maidens','Runs','Wickets']];
  const mt = [['Match No','Year','Date','Batted First','Innings per Side','Green Total','Blue Total','Winner','Result','Player of the Match','Players’ Player']];
  const apps = {};
  done.forEach(m => withMatch(m, () => {
    const r = result(), imp = impact(m);
    ['Green','Blue'].forEach(t => m.teams[t].forEach(n => apps[n] = (apps[n]||0) + 1));
    m.innings.forEach(i => { const f = innFigures(i);
      f.bat.forEach(b => inns.push([m.matchNo, m.year, i.no, i.team, b.pos, b.name, b.out?b.out.how:'Not out', b.out&&(NEEDS_FIELDER[b.out.how]||b.out.how==='Caught & bowled')?(b.out.fielder||b.out.bowler||''):'', b.out&&b.out.how!=='Run out'&&b.out.how!=='Unknown'?(b.out.bowler||''):'', b.runs, b.out?'':1, b.bk?b.balls:'']));
      f.bowl.forEach(b => bowl.push([m.matchNo, m.year, i.no, i.team, b.name, b.overs??'', b.maidens??'', b.runs??'', b.wkts])); });
    mt.push([m.matchNo, m.year, m.date, m.battingFirst, m.inningsPerSide, r.g, r.b, r.winner, resultText(r), imp?(imp.noAward?'Not awarded (abandoned)':imp.pick.name):'', m.playersPlayer||'']);
  }));
  const pl = [['Heritage No','Player','Debut','Matches']].concat(players.map((p,i)=>[i+1, p.name, p.debut||'', apps[p.name]||0]));
  const wb = XLSX.utils.book_new();
  [['Innings',inns],['Bowling',bowl],['Matches',mt],['Players',pl]].forEach(([n,a]) => { const ws = XLSX.utils.aoa_to_sheet(a); ws['!cols'] = a[0].map(h => ({wch: Math.max(9, String(h).length + 2)})); XLSX.utils.book_append_sheet(wb, ws, n); });
  XLSX.writeFile(wb, `One-Dayer all matches ${new Date().toISOString().slice(0,10)}.xlsx`);
}

function exportXlsx(){
  if (typeof XLSX === 'undefined') { alertMsg('The spreadsheet tool didn’t load. Check the internet connection and try again.'); return; }
  const r = result(), imp = impact(M);
  const inns = [['Year','Inns','Team','Bat Pos','Batter','How Out','Fielder','Bowler','Runs','Not Out','Balls Faced']];
  const bowl = [['Year','Inns','Batting Team','Bowler','Overs','Maidens','Runs','Wickets']];
  M.innings.forEach(i => { const f = innFigures(i);
    f.bat.forEach(b => inns.push([M.year, i.no, i.team, b.pos, b.name, b.out?b.out.how:'Not out', b.out&&(NEEDS_FIELDER[b.out.how]||b.out.how==='Caught & bowled')?(b.out.fielder||b.out.bowler):'', b.out&&b.out.how!=='Run out'?(b.out.bowler||''):'', b.runs, b.out?'':1, b.bk?b.balls:'']));
    f.bowl.forEach(b => bowl.push([M.year, i.no, i.team, b.name, b.overs??'', b.maidens??'', b.runs??'', b.wkts])); });
  const match = [['Year','Date','Batted First','Innings per Side','Green Total','Blue Total','Winner','Result','Player of the Match','Players’ Player'],
    [M.year, M.date, M.battingFirst, M.inningsPerSide, r.g, r.b, r.winner, resultText(r), imp?(imp.noAward?'Not awarded (abandoned)':imp.pick.name):'', M.playersPlayer||'']];
  const team = [['Team','Players']].concat(['Green','Blue'].map(t=>[t, M.teams[t].join(', ')]));
  const deb = [['Player','Debut']].concat((M.debutants||[]).map(n=>[n, M.year]));
  const wb = XLSX.utils.book_new();
  [['Innings',inns],['Bowling',bowl],['Match',match],['Teams',team],['Debutants',deb]].forEach(([n,a]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(a), n));
  XLSX.writeFile(wb, `One-Dayer ${M.practice?'practice':M.year} scorecard.xlsx`);
}
function alertMsg(t){ UI.msg = t; render(); }

/* ---------------- list helpers ---------------- */
function summaryOf(m){ try { return withMatch(m, () => m.practice ? 'Practice match' : m.status==='complete' ? resultText(result()) : 'In progress'); } catch(e) { return ''; } }
function refreshListEntry(){ if (!M) return; const e = {id:M.id, date:M.date, status:M.status, summary:summaryOf(M), full:M}; const i = matches.findIndex(m=>m.id===M.id); if (i>=0) matches[i] = e; else matches.push(e); }
function openMatch(id){
  const m = matches.find(x=>x.id===id); if (!m) return;
  M = clone(m.full); normalize(M); UI = {};
  D = canWrite ? (lsGet('draft_'+id) || null) : null;
  if (D && (!M.innings.length || curInn().complete || D.creaseBefore.join() !== curInn().crease.join())) D = null;
  V = M.status === 'complete' ? 'card' : (!M.innings.length ? 'openers' : (canWrite ? 'score' : 'card'));
  render();
}

/* ---------------- events ---------------- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act;
  if (V === 'score') readDraftInputs();
  switch (a) {
    case 'home': V = 'home'; M = null; D = null; UI = {}; if (location.hash) history.replaceState(null,'',location.pathname); break;
    case 'newmatch': setupDefaults(); V = 'setup'; break;
    case 'newpractice': setupDefaults(); UI.s.practice = true; V = 'setup'; break;
    case 'askdel': UI.del = t.dataset.id; break;
    case 'nodel': UI.del = null; break;
    case 'dodel': UI.del = null; deleteMatch(t.dataset.id).then(render); break;
    case 'open': return openMatch(t.dataset.id);
    case 'login': return doLogin();
    case 'signout': auth && auth.signOut(); break;
    case 'import': return importHistory();
    case 'copyrules': copyText(document.getElementById('rulesbox').value, document.getElementById('rulesbox')); return;
    case 'copylink': copyText(voteUrl()); return;
    case 'pick': { const n = t.dataset.n; if (UI.s.pick[n] === t.dataset.t) delete UI.s.pick[n]; else UI.s.pick[n] = t.dataset.t; UI.s.err=''; break; }
    case 'wk': { const tm = t.dataset.t; UI.s.wk[tm] = Math.max(1, wkFor(tm) + +t.dataset.d); break; }
    case 'ips': UI.s.ips = Math.max(1, Math.min(6, UI.s.ips + +t.dataset.d)); break;
    case 'toss': UI.s.toss = t.dataset.t; UI.s.err=''; break;
    case 'addp': { const el = document.getElementById('s-new'); const n = (el.value||'').trim().replace(/\s+/g,' ');
      if (!n) { UI.s.err = 'Type the new player’s name first.'; break; }
      if (players.some(p=>p.name.toLowerCase()===n.toLowerCase()) || UI.s.newp.some(p=>p.toLowerCase()===n.toLowerCase())) { UI.s.err = `${n} is already on the list.`; break; }
      UI.s.newp.push(n); UI.s.q = ''; UI.s.err=''; UI.focus = 's-new'; break; }
    case 'start': return startMatch();
    case 'openinn': return openInnings();
    case 'adj': { const l = D.lines[+t.dataset.li], k = t.dataset.k; const cur = l[k]==null||l[k]===''?0:+l[k]; l[k] = Math.max(0, cur + +t.dataset.d); persistLocal(); break; }
    case 'wicket': if (!D.bowler) { UI.err = 'Choose the bowler first.'; break; } UI.err=''; UI.w = {b: D.crease.length===1?D.crease[0]:null, how:'Bowled', fielder:'', next:''}; break;
    case 'wsel': UI.w[t.dataset.k] = +t.dataset.v; break;
    case 'wcancel': UI.w = null; break;
    case 'wconfirm': return confirmWicket();
    case 'undowk': { const w = D.wkts.pop(); if (w) { if (w.newIdx != null) { D.lines = D.lines.filter(l=>l.b!==w.newIdx); D.newBatters.pop(); } D.crease = w.prevCrease; } persistLocal(); break; }
    case 'complete': { const inn = curInn(); if (completeOver()) { save(); refreshListEntry(); } if (!inn.complete && !UI.err) D = newDraft(''); break; }
    case 'askend': UI.ask = t.dataset.what; break;
    case 'askundo': UI.ask = 'undo'; break;
    case 'noask': UI.ask = null; break;
    case 'mkdraw': UI.ask = null; M.drawn = true; M.drawReason = M.drawReason || 'abandoned'; M.status = 'complete'; save(); refreshListEntry(); V = 'card'; break;
    case 'undraw': delete M.drawn; delete M.drawReason; save(); refreshListEntry(); break;
    case 'doask': { const w = UI.ask; UI.ask = null;
      if (w === 'undo') { undoOver(); save(); refreshListEntry(); break; }
      const inn = curInn();
      if (!inn.complete && D && (D.lines.some(l=>+l.runs) || D.wkts.length || D.bowler)) { if (!completeOver()) break; }
      inn.complete = true; D = null;
      if (w === 'match') { M.status = 'complete'; V = 'awards'; }
      save(); refreshListEntry(); break; }
    case 'undo': if (V === 'openers') { undoOver(); save(); } else UI.ask = 'undo'; break;
    case 'nextinn': UI.o = {}; V = 'openers'; break;
    case 'endmatch': M.status = 'complete'; V = 'awards'; save(); refreshListEntry(); break;
    case 'addround': M.inningsPerSide++; UI.o = {}; V = 'openers'; save(); break;
    case 'view': V = t.dataset.v; UI.tab = null; if (V === 'honours') UI.fromHon = null; if (V==='score' && M && M.innings.length && !curInn().complete && !D) D = newDraft(''); if (V==='awards') UI.qr = true; break;
    case 'tab': UI.tab = +t.dataset.k; break;
    case 'player': { const prev = {V, M, UI}; UI = {pname: t.dataset.n, prev}; V = 'player'; window.scrollTo(0,0); break; }
    case 'backplayer': { const p = UI.fromPlayer; V = p.V; M = p.M; UI = p.UI; break; }
    case 'pback': { const p = UI.prev; if (p) { V = p.V; M = p.M; UI = p.UI; } else V = 'home'; break; }
    case 'pbar': UI.pbar = UI.pbar == t.dataset.y ? null : t.dataset.y; break;
    case 'mkpick': { const mk = UI.mk, n = t.dataset.n; if (mk.pick[n] === t.dataset.t) delete mk.pick[n]; else mk.pick[n] = t.dataset.t; lsSet('mock_pick', mk.pick); UI.mkmsg = ''; break; }
    case 'mkload': { const m = (matches.find(x => x.id === t.dataset.id) || {}).full; if (!m) break; const mk = UI.mk; mk.pick = {};
      m.teams.Green.forEach(n => mk.pick[n] = 'Green'); m.teams.Blue.forEach(n => mk.pick[n] = 'Blue'); lsSet('mock_pick', mk.pick);
      UI.mkmsg = `Loaded the ${m.year} sides. These odds use everyone’s record now, not just before ${m.year}.`; window.scrollTo(0, 0); break; }
    case 'dyknext': { const n = funFacts().length; if (n > 1) { let k; do { k = Math.floor(Math.random() * n); } while (k === UI.dyk); UI.dyk = k; } break; }
    case 'dykall': V = 'honours'; UI.htab = 'dyk'; window.scrollTo(0, 0); break;
    case 'mkclear': UI.mk.pick = {}; UI.mk.newp = []; lsSet('mock_pick', {}); lsSet('mock_newp', []); UI.mkmsg = ''; break;
    case 'mkswap': { const mk = UI.mk; Object.keys(mk.pick).forEach(n => mk.pick[n] = other(mk.pick[n])); lsSet('mock_pick', mk.pick); UI.mkmsg = ''; break; }
    case 'mkeven': { const mk = UI.mk, names = Object.keys(mk.pick); const e = evenTeams(playerRatings(), names, mk.pick);
      if (!e) { UI.mkmsg = 'Pick between 2 and 22 players first.'; break; }
      const moved = names.filter(n => mk.pick[n] !== (e.G.includes(n) ? 'Green' : 'Blue')).length;
      mk.pick = {}; e.G.forEach(n => mk.pick[n] = 'Green'); e.B.forEach(n => mk.pick[n] = 'Blue'); lsSet('mock_pick', mk.pick);
      UI.mkmsg = moved ? `Shuffled the ${names.length} picked players into the closest split (${moved} moved).` : 'These sides are already as even as they can be.'; break; }
    case 'mkaddp': { const el = document.getElementById('mk-new'), mk = UI.mk, n = (el.value||'').trim().replace(/\s+/g,' ');
      if (!n) { UI.mkmsg = 'Type the newcomer’s name first.'; break; }
      if (players.some(p=>p.name.toLowerCase()===n.toLowerCase()) || mk.newp.some(p=>p.toLowerCase()===n.toLowerCase())) { UI.mkmsg = `${n} is already on the list.`; break; }
      mk.newp.push(n); lsSet('mock_newp', mk.newp); UI.mkmsg = ''; UI.focus = 'mk-new'; break; }
    case 'htab': UI.htab = t.dataset.k; UI.hsub = null; break;
    case 'hsub': UI.hsub = t.dataset.k; break;
    case 'openaward': case 'openmatch': { const fromPlayer = V === 'player' ? {V, M, UI} : null; const ht = UI.htab, hs = UI.hsub, dp = UI.dplayer; openMatch(t.dataset.id); if (fromPlayer) { UI.fromPlayer = fromPlayer; if (t.dataset.inn) { const [tm, no] = t.dataset.inn.split('|'); const k = M.innings.findIndex(i => i.team === tm && String(i.no) === no); if (k >= 0) UI.tab = k; } break; } UI.fromHon = ht || 'heritage'; UI.fromSub = hs; UI.fromDp = dp; if (a === 'openaward') V = 'awards'; if (t.dataset.inn) { const [tm, no] = t.dataset.inn.split('|'); const k = M.innings.findIndex(i => i.team === tm && String(i.no) === no); if (k >= 0) UI.tab = k; } break; }
    case 'backhon': { const ht = UI.fromHon, hs = UI.fromSub, dp = UI.fromDp; M = null; D = null; UI = {htab: ht, hsub: hs, dplayer: dp}; V = 'honours'; break; }
    case 'export': exportXlsx(); return;
    case 'exportall': exportAll(); return;
    case 'openvote': M.voting = 'open'; M.playersPlayer = null; save(); refreshListEntry(); UI.qr = true; break;
    case 'closevote': { M.voting = 'closed'; const rows = tally(M.id); if (rows.length && (rows.length === 1 || rows[0][1] > rows[1][1])) M.playersPlayer = rows[0][0]; save(); refreshListEntry(); break; }
    case 'setpp': M.playersPlayer = t.dataset.n; save(); refreshListEntry(); break;
    case 'vpick': UI.vpick = t.dataset.n; UI.verr = ''; break;
    case 'vcancel': UI.vpick = null; break;
    case 'castvote': return castVote(t.dataset.id);
  }
  render();
});
function copyText(txt, ta){
  const msg = document.getElementById('copymsg');
  navigator.clipboard.writeText(txt).then(()=>{ if (msg) msg.textContent = 'Copied.'; }).catch(()=>{ if (ta) { ta.select(); } if (msg) msg.textContent = 'Select the text and copy it.'; });
}
async function castVote(id){
  if (!UI.vpick) return;
  try { await db.ref('votes/'+id+'/'+deviceId()).set({name: UI.vpick, at: Date.now()}); UI.vpick = null; UI.verr = ''; VOTES[id] = VOTES[id] || {}; VOTES[id][deviceId()] = {name: '…'}; }
  catch(e) { UI.verr = 'Your vote didn’t go through. Voting may have closed, or this phone has already voted.'; }
  render();
}
async function doLogin(){
  const email = document.getElementById('l-email').value.trim(), pass = document.getElementById('l-pass').value;
  UI.lemail = email;
  if (!email || !pass) { UI.lerr = 'Enter your email and password.'; return render(); }
  try { await auth.signInWithEmailAndPassword(email, pass); UI.lerr = ''; V = 'home'; render(); }
  catch(e) { UI.lerr = /network/i.test(e.code||'') ? 'No internet connection. Try again when you’re back online.' : 'That email and password don’t match the scorer login.'; render(); }
}
function confirmWicket(){
  const w = UI.w, inn = curInn(), team = inn.team, target = M.wicketsToEnd[team];
  const howEl = document.getElementById('w-how'); if (howEl) w.how = howEl.value;
  const fEl = document.getElementById('w-f'); w.fielder = fEl ? fEl.value : '';
  const nEl = document.getElementById('w-next'); w.next = nEl ? nEl.value : '';
  const ends = wktsSoFar() + 1 >= target;
  if (w.b == null) { w.err = 'Choose who’s out.'; return render(); }
  if (NEEDS_FIELDER[w.how] && !w.fielder) { w.err = 'Choose the fielder.'; return render(); }
  if (!ends && !w.next) { w.err = 'Choose the next batter.'; return render(); }
  const rec = {b:w.b, how:w.how, fielder:w.how==='Caught & bowled'?D.bowler:w.fielder, bowler:D.bowler, prevCrease:[...D.crease], newIdx:null};
  if (!ends) { const idx = inn.batters.length + D.newBatters.length; D.newBatters.push(w.next); D.lines.push({b:idx, runs:0, balls:null}); D.crease = D.crease.map(x=>x===w.b?idx:x); rec.newIdx = idx; }
  else D.crease = D.crease.filter(x=>x!==w.b);
  D.wkts.push(rec); UI.w = null; persistLocal(); render();
}
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 's-date') { UI.s.date = t.value; render(); }
  else if (t.id === 's-practice') { UI.s.practice = t.checked; render(); }
  else if (t.id === 'd-player') { UI.dplayer = t.value; render(); }
  else if (t.id === 'w-how') { UI.w.how = t.value; const f = document.getElementById('w-f'); UI.w.fielder = f?f.value:''; const n = document.getElementById('w-next'); UI.w.next = n?n.value:''; render(); }
  else if (t.id === 'w-f' && UI.w) UI.w.fielder = t.value;
  else if (t.id === 'w-next' && UI.w) UI.w.next = t.value;
  else if (t.id === 'd-bowler') { D.bowler = t.value; UI.err=''; persistLocal(); render(); }
  else if (t.id && t.id.startsWith('o-')) { UI.o = UI.o||{}; UI.o[t.id.slice(2)] = t.value; UI.o.err=''; }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'mk-q') { UI.mk.q = t.value; render(); const el = document.getElementById('mk-q'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  else if (t.id === 's-q') { UI.s.q = t.value; render(); const el = document.getElementById('s-q'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  else if (t.dataset && t.dataset.li != null && D) { const l = D.lines[+t.dataset.li]; const v = t.value; l[t.dataset.k] = v === '' ? (t.dataset.k==='balls'?null:0) : Math.max(0, parseInt(v,10)||0); persistLocal(); paintStrip(); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 's-new') { e.preventDefault(); document.querySelector('[data-act="addp"]').click(); }
  if (e.key === 'Enter' && (e.target.id === 'l-pass' || e.target.id === 'l-email')) { e.preventDefault(); doLogin(); }
});
function route(){ if (location.hash === '#vote') { V = 'vote'; M = null; } else if (V === 'vote') V = 'home'; render(); }
window.addEventListener('hashchange', route);

function subscribe(){
  ['players','matches','votes'].forEach(k => db.ref(k).off());
  UI.readDenied = false;
  const denied = () => { loaded.players = loaded.matches = true; UI.readDenied = true; render(); };
  db.ref('players').on('value', s => { players = arr(s.val()); lsSet('cache_players', players); loaded.players = true; if (['home','admin','honours','player'].includes(V)) render(); }, denied);
  db.ref('matches').on('value', s => {
    const all = s.val() || {};
    if (canWrite) { // anything saved on this device that the server hasn't got (e.g. scored offline then reloaded) goes back up
      (lsGet('localIds')||[]).forEach(id => { const local = lsGet('match_'+id); if (!local) return; const srv = all[id];
        if (!srv || (local.updatedAt||0) > (srv.updatedAt||0)) { all[id] = local; db.ref('matches/'+id).set(clone(local)).catch(()=>{}); } });
    }
    lsSet('cache_matches', all);
    const keepId = (M && canWrite && ['setup','openers','score'].includes(V)) ? M.id : null;
    const next = [];
    Object.values(all).forEach(m => { if (!m || !m.id) return; normalize(m);
      if (m.id === keepId) { next.push({id:M.id, date:M.date, status:M.status, summary:summaryOf(M), full:M}); return; }
      next.push({id:m.id, date:m.date, status:m.status, summary:summaryOf(m), full:m}); });
    if (keepId && !next.some(x=>x.id===keepId)) next.push({id:M.id, date:M.date, status:M.status, summary:summaryOf(M), full:M});
    matches = next; loaded.matches = true;
    if (M && M.id !== keepId) { const fresh = matches.find(x=>x.id===M.id); if (fresh) { M = clone(fresh.full); normalize(M); } }
    if (['home','card','vote','awards','admin','honours'].includes(V)) render();
  }, denied);
  db.ref('votes').on('value', s => { VOTES = s.val() || {}; if (['awards','vote'].includes(V)) render(); }, () => {});
  db.ref('.info/connected').off(); db.ref('.info/connected').on('value', s => { clearTimeout(window.__offT); const set = v => { const was = online; online = v; if (was !== online) render(); else paintSave(); }; if (s.val()) set(true); else window.__offT = setTimeout(() => set(false), 4000); });
}
function loadCache(){
  const ps = lsGet('cache_players'); if (Array.isArray(ps) && ps.length) { players = ps; loaded.players = true; }
  const ms = lsGet('cache_matches');
  if (ms && typeof ms === 'object') {
    (lsGet('localIds')||[]).forEach(id => { const l = lsGet('match_'+id); if (l && (!ms[id] || (l.updatedAt||0) > (ms[id].updatedAt||0))) ms[id] = l; });
    matches = Object.values(ms).filter(m => m && m.id).map(m => { normalize(m); return {id:m.id, date:m.date, status:m.status, summary:summaryOf(m), full:m}; });
    loaded.matches = true;
  }
}

/* ---------------- boot ---------------- */
(function boot(){
  if (location.hash === '#vote') V = 'vote';
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
  loadCache();
  render();
  if (typeof firebase === 'undefined') { online = false; $app.insertAdjacentHTML('afterbegin', '<div class="notice warn">Offline: showing the scores saved on this device.</div>'); return; }
  firebase.initializeApp(firebaseConfig);
  db = firebase.database(); auth = firebase.auth();
  auth.onAuthStateChanged(u => {
    me = u; canWrite = !!u; if (db) subscribe();
    if (!u && ['setup','openers','score','admin'].includes(V)) { V = M ? 'card' : 'home'; }
    render();
  });
  subscribe();
})();

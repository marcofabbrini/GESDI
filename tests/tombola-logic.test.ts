// Test della logica della Tombola di Natale (cartelle e vincite). Uso: npx tsx tests/tombola-logic.test.ts
import assert from 'node:assert/strict';
import { generateSerie, generateSingle, computeResults, normalizeConfig, ticketGrid } from '../utils/tombola';
const colOf = (n:number)=> n===90?8:Math.floor(n/10);
function checkTicket(rows:number[][]){
  assert.equal(rows.length,3);
  const cols=Array(9).fill(0);
  rows.forEach(r=>{ assert.equal(r.length,5); const cs=r.map(colOf); assert.equal(new Set(cs).size,5); r.forEach(n=>cols[colOf(n)]++); });
  cols.forEach(c=>assert.ok(c>=1&&c<=3,'col count '+c));
  // column ascending top to bottom
  const g=ticketGrid(rows); for(let c=0;c<9;c++){ const v=g.map(r=>r[c]).filter(x=>x!==null) as number[]; assert.deepEqual(v,[...v].sort((a,b)=>a-b)); }
}
let t0=Date.now();
for(let i=0;i<2000;i++){ const s=generateSerie(); s.forEach(checkTicket); const all=s.flat(2).sort((a,b)=>a-b); assert.deepEqual(all, Array.from({length:90},(_,i)=>i+1)); }
console.log('2000 serie ok in', Date.now()-t0,'ms');
for(let i=0;i<500;i++) checkTicket(generateSingle());
// results
const rows=[[1,12,23,34,45],[2,13,24,35,46],[3,14,25,36,47]];
const rows2=[[5,16,27,38,49],[6,17,28,39,50],[7,18,29,40,51]];
const tickets:any=[{id:'a',playerId:'p1',playerName:'Mario',rows,numbers:rows.flat(),purchaseTime:'',pricePaid:1},{id:'b',playerId:'p2',playerName:'Luigi',rows:rows2,numbers:rows2.flat(),purchaseTime:'',pricePaid:1}];
const cfg=normalizeConfig({ extractedNumbers:[1,2,12,5,16,23,34,45], prizes:[{id:'tombolino',enabled:true,mode:'item',value:0,item:'Panettone'} as any]});
const r=computeResults(cfg,tickets);
const by=Object.fromEntries(r.map(x=>[x.prize.id,x]));
assert.equal(by.ambo.winners.map((w:any)=>w.playerName).join(),'Mario'); assert.equal(by.ambo.atNumber,12); assert.equal(by.ambo.winners[0].row,0);
assert.equal(by.terno.atNumber,23); assert.equal(by.cinquina.atNumber,45);
assert.equal(by.quaterna.atNumber,34);
// pari merito: second ticket ambo would be at 16 but ambo already won
const cfg2=normalizeConfig({ extractedNumbers:[1,5,12,16] });
const r2=computeResults(cfg2,tickets); const a2=r2.find(x=>x.prize.id==='ambo')!;
assert.equal(a2.winners.length,1);
const cfg3=normalizeConfig({ extractedNumbers:[1,5,13,16,12] }); // 1,12 row0 a ; 5,16 row0 b at 16
const r3=computeResults(cfg3,tickets); const a3=r3.find(x=>x.prize.id==='ambo')!; assert.equal(a3.atNumber,16); assert.equal(a3.winners.length,1);
// tie
const cfg4=normalizeConfig({ extractedNumbers:[1,5,12,16].concat([]) });
// tombola & tombolino
const cfg5=normalizeConfig({ extractedNumbers:[...rows.flat(),...rows2.flat()], prizes:[{id:'tombolino',enabled:true,mode:'item',value:0,item:'Panettone'} as any]});
const r5=computeResults(cfg5,tickets); const t5=Object.fromEntries(r5.map(x=>[x.prize.id,x]));
assert.equal(t5.tombola.winners[0].playerName,'Mario'); assert.equal(t5.tombolino.winners[0].playerName,'Luigi');
// amounts: jackpot = 2*0.8=1.6; tombola 40% = 0.64
assert.equal(t5.tombola.amount,0.64);
console.log('results ok');

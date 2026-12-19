'use strict';
const crypto = require('crypto');
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOK = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const HOST = process.env.HOST_TOKEN || '';
const ID_RE = /^[a-z0-9]{8,32}$/;

const LINES = [];
for (let i = 0; i < 5; i++) { LINES.push([0,1,2,3,4].map(c => i*5+c)); LINES.push([0,1,2,3,4].map(r => r*5+i)); }
LINES.push([0,6,12,18,24], [4,8,12,16,20]);
const hasLine = (card, set) => LINES.some(l => l.every(i => card[i] === 0 || set.has(card[i])));
const needed = (card, set) => Math.min(...LINES.map(l => l.filter(i => card[i] !== 0 && !set.has(card[i])).length));
const pick = a => a.splice(crypto.randomInt(a.length), 1)[0];
function newCard() {
  const card = new Array(25).fill(0);
  for (let c = 0; c < 5; c++) {
    const pool = Array.from({length: 15}, (_, i) => c*15+i+1);
    for (let r = 0; r < 5; r++) card[r*5+c] = pick(pool);
  }
  card[12] = 0;
  return card;
}

async function redis(cmds) {
  if (!URL_ || !TOK) throw new Error('Database is nog niet gekoppeld');
  const r = await fetch(URL_ + '/pipeline', {method: 'POST', headers: {Authorization: 'Bearer ' + TOK}, body: JSON.stringify(cmds)});
  if (!r.ok) throw new Error('Database niet bereikbaar');
  return (await r.json()).map(x => x.result);
}
async function load() {
  const [g, h] = await redis([['GET', 'bingo:game'], ['HGETALL', 'bingo:players']]);
  const game = g ? JSON.parse(g) : {round: 1, drawn: [], last: 0};
  const players = {};
  for (let i = 0; i < (h || []).length; i += 2) players[h[i]] = JSON.parse(h[i+1]);
  return {game, players};
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const q = req.method === 'POST' ? (req.body || {}) : req.query;
    const id = String(q.id || ''), isHost = !!HOST && q.token === HOST;
    if (!ID_RE.test(id)) throw new Error('Ongeldige id');

    if (req.method === 'POST') {
      const act = String(q.act || '');
      const hostOnly = () => { if (!isHost) throw new Error('Alleen de host kan dit'); };
      if (act === 'join') {
        const name = String(q.name || '').trim().slice(0, 24);
        if (!name) throw new Error('Vul een naam in');
        const [cur] = await redis([['HGET', 'bingo:players', id]]);
        const p = cur ? JSON.parse(cur) : {card: newCard(), marks: [], claimed: 0};
        p.name = name;
        await redis([['HSET', 'bingo:players', id, JSON.stringify(p)]]);
      } else if (act === 'mark' || act === 'claim') {
        const [g, cur] = await redis([['GET', 'bingo:game'], ['HGET', 'bingo:players', id]]);
        if (!cur) throw new Error('Niet aangemeld');
        const drawn = g ? JSON.parse(g).drawn : [], p = JSON.parse(cur), ms = new Set(p.marks);
        if (act === 'mark') {
          const n = Number(q.n);
          if (!p.card.includes(n)) throw new Error('Dat getal staat niet op je kaart');
          if (!drawn.includes(n)) throw new Error('Dat getal is nog niet getrokken');
          if (ms.has(n)) ms.delete(n); else ms.add(n);
          p.marks = [...ms];
          if (p.claimed && !hasLine(p.card, ms)) p.claimed = 0;
        } else if (q.on === false) p.claimed = 0;
        else {
          if (!hasLine(p.card, ms)) throw new Error('Je hebt nog geen volle rij, kolom of diagonaal gemarkeerd');
          p.claimed = p.claimed || Date.now();
        }
        await redis([['HSET', 'bingo:players', id, JSON.stringify(p)]]);
      } else if (act === 'draw') {
        hostOnly();
        const {game} = await load();
        const rem = []; for (let i = 1; i <= 75; i++) if (!game.drawn.includes(i)) rem.push(i);
        if (!rem.length) throw new Error('Alle getallen zijn getrokken');
        game.last = rem[crypto.randomInt(rem.length)];   // altijd willekeurig, ook de host kan dit niet sturen
        game.drawn.push(game.last);
        await redis([['SET', 'bingo:game', JSON.stringify(game)]]);
      } else if (act === 'new') {
        hostOnly();
        const {game} = await load();
        await redis([['SET', 'bingo:game', JSON.stringify({round: game.round + 1, drawn: [], last: 0})], ['DEL', 'bingo:players']]);
      } else throw new Error('Onbekend');
      return res.status(200).json({ok: true});
    }

    const {game, players} = await load(), ds = new Set(game.drawn), me = players[id];
    res.status(200).json({
      round: game.round, drawn: game.drawn, last: game.last, isHost,
      me: me ? {name: me.name, card: me.card, marks: me.marks, claimed: me.claimed} : null,
      players: Object.values(players).map(p => ({name: p.name, claimed: p.claimed, need: needed(p.card, ds)}))
    });
  } catch (e) { res.status(400).json({error: e.message}); }
};

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Game, botBid, botPlay, DEALINGS, REMOVALS, MIN_PLAYERS, MAX_PLAYERS, MAX_GAMES, clampInt, maxHand } = require('./game');

// Keep in sync with AVATARS in public/app.js
const AVATARS = ['🦊', '🐼', '🐯', '🦁', '🐸', '🐙', '🦄', '🐧', '🐨', '🐵', '🦉', '🐢', '🐳', '🦋', '🐝', '🐺', '🦖', '🐰', '🐮', '🐷', '🐔', '🦈', '🦜', '🐲'];

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const BOT_DELAY = +process.env.BOT_DELAY || 900;
// How long a finished hand stays on the table. The browser spends the second half sliding it to the winner.
const TRICK_PAUSE = +process.env.TRICK_PAUSE || 2400;
const ROUND_PAUSE = 14000;
const AWAY_DELAY = +process.env.AWAY_DELAY || 4000;
const ROOM_IDLE_MS = 10 * 60 * 1000;
const BOT_NAMES = ['Ada', 'Bram', 'Cleo', 'Dev', 'Elio', 'Faye', 'Gus', 'Hana', 'Ivo', 'Juno'];

/* ------------------------------ HTTP ------------------------------ */

// shown on the home screen and in "How to play" so everyone can see which build they are running
const VERSION = (() => { try { return require('./package.json').version.replace(/\.0$/, ''); } catch { return 'dev'; } })();

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(PUBLIC, urlPath));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    if (path.basename(file) === 'index.html') data = Buffer.from(String(data).replace(/%VERSION%/g, VERSION));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

/* ------------------------------ Rooms ------------------------------ */

const rooms = new Map();
const rid = (n = 6) => crypto.randomBytes(n).toString('hex');

function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += letters[crypto.randomInt(letters.length)];
    if (!rooms.has(c)) return c;
  }
}

function cleanName(raw) {
  return String(raw || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14);
}

function uniqueName(room, name) {
  let base = name || 'Player';
  let out = base;
  let k = 2;
  while (room.members.some((m) => m.name.toLowerCase() === out.toLowerCase())) out = `${base} ${k++}`;
  return out;
}

/** The wanted avatar if it is valid and free, otherwise a free one (random for bots, first free for people). */
function pickAvatar(room, wanted, random = false) {
  const taken = new Set(room.members.map((m) => m.avatar));
  if (AVATARS.includes(wanted) && !taken.has(wanted)) return wanted;
  const free = AVATARS.filter((a) => !taken.has(a));
  if (!free.length) return AVATARS[0];
  return random ? free[crypto.randomInt(free.length)] : free[0];
}

function cleanSettings(s, old) {
  const out = { ...old };
  if ('hook' in s) out.hook = !!s.hook;
  if ('games' in s) out.games = clampInt(s.games, 1, MAX_GAMES, old.games);
  if ('dealing' in s && DEALINGS.includes(s.dealing)) out.dealing = s.dealing;
  if ('removal' in s && REMOVALS.includes(s.removal)) out.removal = s.removal;
  return out;
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function hostMember(room) {
  return room.members.find((m) => m.id === room.hostId);
}

function ensureHost(room) {
  const h = hostMember(room);
  if (h && !h.bot && (h.ws || room.game)) return;
  const next = room.members.find((m) => !m.bot && m.ws) || room.members.find((m) => !m.bot);
  if (next) room.hostId = next.id;
}

function broadcast(room) {
  room.lastActive = Date.now();
  const members = room.members.map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, bot: m.bot, connected: m.bot || !!m.ws }));
  room.members.forEach((m, seat) => {
    if (!m.ws) return;
    const msg = {
      type: 'room',
      code: room.code,
      you: m.id,
      hostId: room.hostId,
      members,
      settings: room.settings,
      started: !!room.game,
      autoAt: room.autoAt || null,
    };
    if (room.game) {
      msg.game = room.game.view(seat);
      msg.game.players.forEach((p, i) => (p.connected = members[i].connected));
    }
    send(m.ws, msg);
  });
}

function tick(room) {
  clearTimeout(room.timer);
  room.timer = null;
  room.autoAt = null;
  const g = room.game;
  if (!g) return broadcast(room);

  if (g.phase === 'bidding' || g.phase === 'playing') {
    if (g.resolving) {
      room.timer = setTimeout(() => {
        g.finishTrick();
        tick(room);
      }, TRICK_PAUSE);
    } else {
      const seat = g.turn;
      const m = room.members[seat];
      if (m.bot || !m.ws) {
        room.timer = setTimeout(() => {
          try {
            if (g.phase === 'bidding') g.bid(seat, botBid(g, seat));
            else g.play(seat, botPlay(g, seat));
          } catch (e) {
            console.error('auto-play failed', e.message);
          }
          tick(room);
        }, m.bot ? BOT_DELAY : AWAY_DELAY);
      }
    }
  } else if (g.phase === 'roundEnd') {
    room.autoAt = Date.now() + ROUND_PAUSE;
    room.timer = setTimeout(() => {
      g.nextRound();
      tick(room);
    }, ROUND_PAUSE);
  }
  broadcast(room);
}

function addMember(room, name, ws, avatar) {
  const m = { id: rid(4), token: rid(12), name: uniqueName(room, cleanName(name)), avatar: pickAvatar(room, avatar), bot: false, ws };
  room.members.push(m);
  return m;
}

function seatOf(room, ws) {
  return room.members.findIndex((m) => m.ws === ws);
}

/* ------------------------------ WebSocket ------------------------------ */

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('error', () => {}); // listen errors are reported by server.on('error') below

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  ws.room = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    try {
      handle(ws, msg);
    } catch (e) {
      send(ws, { type: 'error', message: e.message });
    }
  });

  ws.on('close', () => {
    const room = ws.room;
    if (!room) return;
    const idx = seatOf(room, ws);
    if (idx < 0) return;
    if (!room.game) {
      room.members.splice(idx, 1);
      ensureHost(room);
      if (!room.members.some((m) => !m.bot)) return rooms.delete(room.code);
      broadcast(room);
    } else {
      room.members[idx].ws = null;
      ensureHost(room);
      tick(room);
    }
  });
});

function handle(ws, msg) {
  switch (msg.type) {
    case 'create': {
      const name = cleanName(msg.name);
      if (!name) throw new Error('Please enter a name');
      const room = { code: newCode(), members: [], hostId: null, settings: { hook: false, games: 10, dealing: 'up', removal: 'lowest' }, game: null, timer: null, autoAt: null, lastActive: Date.now() };
      const m = addMember(room, name, ws, msg.avatar);
      room.hostId = m.id;
      rooms.set(room.code, room);
      ws.room = room;
      send(ws, { type: 'joined', code: room.code, token: m.token });
      return broadcast(room);
    }
    case 'join': {
      const name = cleanName(msg.name);
      if (!name) throw new Error('Please enter a name');
      const room = rooms.get(String(msg.code || '').toUpperCase().trim());
      if (!room) throw new Error('Room not found');
      if (room.game) throw new Error('That game has already started');
      if (room.members.length >= MAX_PLAYERS) throw new Error(`Room is full (${MAX_PLAYERS} players max)`);
      const m = addMember(room, name, ws, msg.avatar);
      ws.room = room;
      send(ws, { type: 'joined', code: room.code, token: m.token });
      return broadcast(room);
    }
    case 'rejoin': {
      const room = rooms.get(String(msg.code || '').toUpperCase());
      const m = room && room.members.find((x) => !x.bot && x.token === msg.token);
      if (!m) return send(ws, { type: 'rejoinFailed' });
      if (m.ws && m.ws !== ws) {
        m.ws.room = null;
        try { m.ws.close(); } catch {}
      }
      m.ws = ws;
      ws.room = room;
      ensureHost(room);
      send(ws, { type: 'joined', code: room.code, token: m.token });
      return room.game ? tick(room) : broadcast(room);
    }
  }

  const room = ws.room;
  if (!room) throw new Error('Not in a room');
  const seat = seatOf(room, ws);
  if (seat < 0) throw new Error('Not in a room');
  const me = room.members[seat];
  const isHost = me.id === room.hostId;
  const g = room.game;

  switch (msg.type) {
    case 'addBot': {
      if (!isHost || g) throw new Error('Only the host can do that in the lobby');
      if (room.members.length >= MAX_PLAYERS) throw new Error('Room is full');
      const used = new Set(room.members.map((m) => m.name));
      const name = BOT_NAMES.find((n) => !used.has(n + ' (bot)')) || 'Bot';
      room.members.push({ id: rid(4), token: null, name: `${name} (bot)`, avatar: pickAvatar(room, null, true), bot: true, ws: null });
      return broadcast(room);
    }
    case 'kick': {
      if (!isHost || g) throw new Error('Only the host can do that in the lobby');
      const idx = room.members.findIndex((m) => m.id === msg.id);
      if (idx < 0 || room.members[idx].id === me.id) return;
      const gone = room.members.splice(idx, 1)[0];
      if (gone.ws) {
        send(gone.ws, { type: 'kicked' });
        gone.ws.room = null;
      }
      return broadcast(room);
    }
    case 'settings': {
      if (!isHost || g) throw new Error('Only the host can change settings');
      room.settings = cleanSettings(msg, room.settings);
      return broadcast(room);
    }
    case 'setAvatar': {
      if (g) throw new Error('Avatars can be changed in the lobby');
      if (!AVATARS.includes(msg.avatar)) throw new Error('Unknown avatar');
      if (room.members.some((m) => m !== me && m.avatar === msg.avatar)) throw new Error('Someone else already has that avatar');
      me.avatar = msg.avatar;
      return broadcast(room);
    }
    case 'start': {
      if (!isHost) throw new Error('Only the host can start');
      if (g) return;
      if (room.members.length < MIN_PLAYERS) throw new Error(`Judgement needs at least ${MIN_PLAYERS} players`);
      room.game = new Game(room.members.map((m) => ({ name: m.name, bot: m.bot, avatar: m.avatar })), room.settings);
      return tick(room);
    }
    case 'bid': {
      if (!g) throw new Error('No game running');
      g.bid(seat, msg.n);
      return tick(room);
    }
    case 'play': {
      if (!g) throw new Error('No game running');
      g.play(seat, String(msg.card));
      return tick(room);
    }
    case 'continue': {
      if (!g || g.phase !== 'roundEnd') return;
      if (!isHost) throw new Error('Only the host can skip ahead');
      g.nextRound();
      return tick(room);
    }
    case 'again': {
      if (!g || g.phase !== 'gameEnd') return;
      if (!isHost) throw new Error('Only the host can do that');
      room.game = null;
      room.members = room.members.filter((m) => m.bot || m.ws);
      return tick(room);
    }
    case 'leave': {
      const idx = seatOf(room, ws);
      ws.room = null;
      if (!g) {
        room.members.splice(idx, 1);
        ensureHost(room);
        if (!room.members.some((m) => !m.bot)) rooms.delete(room.code);
        else broadcast(room);
      } else {
        room.members[idx].ws = null;
        ensureHost(room);
        tick(room);
      }
      return send(ws, { type: 'left' });
    }
  }
}

/* ------------------------------ Housekeeping ------------------------------ */

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyone = room.members.some((m) => m.ws);
    if (!anyone && now - room.lastActive > ROOM_IDLE_MS) {
      clearTimeout(room.timer);
      rooms.delete(code);
    }
  }
}, 20000);

if (require.main === module) {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Close the other program, or start on another port, e.g.  set PORT=3001 && npm start  (Windows)  or  PORT=3001 npm start  (Mac/Linux)`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(PORT, () => console.log(`Judgement running. Open http://localhost:${PORT} in your browser (Ctrl+C to stop).`));
}

module.exports = { server, rooms };

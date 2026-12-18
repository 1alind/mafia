const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const http = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const COOKIE = 'mafia_id';
const COOKIE_SECONDS = 5 * 60 * 60;
const ROLE_WINDOW_MS = 5000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'room.sqlite');

const DEFAULT_ROLES = [
  'سەرۆکێ مافیا',
  'دکتۆرێ مافیا',
  'فێڵبازێ مافیا',
  'بێدەنگکەرێ مافیا',
  'مافیایێ سادە ١',
  'مافیایێ سادە ٢',
  'مافیایێ سادە ٣',
  'پولیس',
  'نوژدارێ هاولاتی',
  'ڤەکولەر',
  'گورکول',
  'دادوەر',
  'مێرخاس',
  'بومبە',
  'هاولاتیێ سادە 1',
  'هاولاتیێ سادە 2',
  'هاولاتیێ سادە 3',
  'هاولاتیێ سادە 4'
];

function emptyRoom() {
  return {
    manager: null,
    managerExpiresAt: null,
    players: [],
    roles: [...DEFAULT_ROLES],
    roleGroups: {},
    assignments: {},
    phase: 'waiting-manager',
    sharedAt: null,
    visibleUntil: null,
    round: 1
  };
}

fs.mkdirSync(DATA_DIR, { recursive: true });

// Built-in SQLite: no external database and no native npm dependency.
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(DATA_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS room_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL
  );
`);

const readRoom = db.prepare('SELECT data FROM room_state WHERE id = 1');
const writeRoom = db.prepare(`
  INSERT INTO room_state (id, data) VALUES (1, ?)
  ON CONFLICT(id) DO UPDATE SET data = excluded.data
`);

let room;
const saved = readRoom.get();
if (saved) {
  room = JSON.parse(saved.data);
} else {
  // Automatically import existing data from the old JSON file once.
  const legacyFile = path.join(DATA_DIR, 'room.json');
  try {
    room = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
  } catch {
    room = emptyRoom();
  }
  writeRoom.run(JSON.stringify(room));
}

// Update untouched default role lists from earlier versions without overwriting manager edits.
const PREVIOUS_DEFAULT_ROLES = [
  'سەرۆکێ مافیا', 'دکتۆرێ مافیا', 'فێڵبازێ مافیا', 'بێدەنگکەرێ مافیا',
  'مافیایێ سادە ١', 'مافیایێ سادە ٢', 'مافیایێ سادە ٣',
  'پۆلیس', 'لێکۆلەر', 'دکتۆرێ هاوڵاتیان', 'پارێزەر', 'سزادەر',
  'هاوڵاتیێ سادە ١', 'هاوڵاتیێ سادە ٢', 'هاوڵاتیێ سادە ٣'
];
if (JSON.stringify(room.roles) === JSON.stringify(PREVIOUS_DEFAULT_ROLES)) {
  room.roles = [...DEFAULT_ROLES];
  persist();
}

// Add role group metadata for rooms saved by older versions.
if (!room.roleGroups || typeof room.roleGroups !== 'object' || Array.isArray(room.roleGroups)) {
  room.roleGroups = {};
  persist();
}

// Add expiry timestamps to sessions created by older versions.
let migratedSessions = false;
const sessionExpiry = Date.now() + COOKIE_SECONDS * 1000;
if (room.manager && !room.managerExpiresAt) {
  room.managerExpiresAt = sessionExpiry;
  migratedSessions = true;
}
for (const player of room.players) {
  if (!player.expiresAt) {
    player.expiresAt = sessionExpiry;
    migratedSessions = true;
  }
}
if (migratedSessions) persist();

// Populate the standard Badini role list in an unused room created by an older version.
if (Array.isArray(room.roles) && room.roles.length === 0 &&
    room.players.length === 0 && room.phase !== 'shared') {
  room.roles = [...DEFAULT_ROLES];
  persist();
}

function persist() {
  writeRoom.run(JSON.stringify(room));
}

function cleanupExpiredSessions() {
  const now = Date.now();
  const oldPlayerCount = room.players.length;
  room.players = room.players.filter(player => Number(player.expiresAt || 0) > now);

  let changed = room.players.length !== oldPlayerCount;
  if (room.manager && Number(room.managerExpiresAt || 0) <= now) {
    room.manager = null;
    room.managerExpiresAt = null;
    changed = true;
  }

  const activeIds = new Set(room.players.map(player => player.id));
  for (const id of Object.keys(room.assignments || {})) {
    if (!activeIds.has(id)) {
      delete room.assignments[id];
      changed = true;
    }
  }

  if (changed) persist();
}

function cookies(req) {
  const result = {};
  for (const item of (req.headers.cookie || '').split(';')) {
    const index = item.indexOf('=');
    if (index > -1) {
      const key = item.slice(0, index).trim();
      try {
        result[key] = decodeURIComponent(item.slice(index + 1).trim());
      } catch {
        result[key] = '';
      }
    }
  }
  return result;
}
function identity(req) {
  return cookies(req)[COOKIE] || '';
}
function managerRequest(req) {
  return Boolean(room.manager && identity(req) === room.manager);
}
function currentPlayer(req) {
  return room.players.find(p => p.token === identity(req)) || null;
}
function setIdentity(res, value) {
  res.setHeader('Set-Cookie', COOKIE + '=' + encodeURIComponent(value) + '; Max-Age=' + COOKIE_SECONDS + '; Path=/; HttpOnly; SameSite=Lax');
}
function clearIdentity(res) {
  res.setHeader('Set-Cookie', COOKIE + '=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax');
}
function broadcastState() {
  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    try {
      client.send(JSON.stringify(publicRoom(client.request)));
    } catch (error) {
      console.error('[ws] Broadcast failed:', error.message);
    }
  }
}

function getLocalJoinUrl() {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        return 'http://' + entry.address + ':' + PORT;
      }
    }
  }
  return null;
}

function publicRoom(req) {
  const isManager = managerRequest(req);
  const me = currentPlayer(req);
  const roleIsVisible = room.phase === 'shared' && Date.now() < Number(room.visibleUntil || 0);
  const result = {
    phase: room.phase,
    count: room.players.length,
    isManager,
    canBecomeManager: !room.manager && !me,
    isPlayer: Boolean(me),
    myName: me ? me.name : null,
    myRole: me && roleIsVisible ? (room.assignments[me.id] || null) : null,
    visibleUntil: roleIsVisible ? room.visibleUntil : null,
    round: room.round
  };
  if (isManager) {
    result.joinUrl = getLocalJoinUrl();
    result.players = room.players.map(p => ({
      id: p.id,
      name: p.name,
      role: room.assignments[p.id] || null
    }));
    result.roles = room.roles;
    result.roleGroups = room.roleGroups || {};
    result.assignments = room.assignments;
  }
  return result;
}
function onlyManager(req, res, next) {
  if (!managerRequest(req)) return res.status(403).json({ error: 'ئەڤ کار تەنێ بۆ ڕێڤەبەرییە.' });
  next();
}

server.on('upgrade', (req, socket, head) => {
  if (!req.url || req.url.split('?')[0] !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => {
    ws.request = req;
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', ws => {
  ws.send(JSON.stringify(publicRoom(ws.request)));
});

app.disable('x-powered-by');
app.use((req, res, next) => {
  cleanupExpiredSessions();
  next();
});
app.use(express.json({ limit: '24kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.get('/api/qr', onlyManager, async (req, res) => {
  const joinUrl = getLocalJoinUrl();
  if (!joinUrl) return res.status(503).json({ error: 'نەشیا ناڤەندی Wi-Fi بدۆزیتەوە. دڵنیابە کو Wi-Fi چالاکە.' });
  try {
    const QRCode = require('qrcode');
    const png = await QRCode.toBuffer(joinUrl, {
      type: 'png',
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 320,
      color: { dark: '#111318', light: '#ffffff' }
    });
    res.set('Cache-Control', 'no-store');
    res.type('png').send(png);
  } catch (error) {
    console.error('[qr] Generation failed:', error.message);
    res.status(500).json({ error: 'دروستکرنا QR کۆدێ سەرنەکەفت.' });
  }
});

app.get('/api/state', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(publicRoom(req));
});

app.post('/api/manager', (req, res) => {
  if (room.manager) return res.status(409).json({ error: 'ڕێڤەبەر ژ پێشدا هاتییە هەلبژارتن.' });
  const token = crypto.randomBytes(32).toString('hex');
  room.manager = token;
  room.managerExpiresAt = Date.now() + COOKIE_SECONDS * 1000;
  if (room.phase === 'waiting-manager') room.phase = 'lobby';
  persist();
  setIdentity(res, token);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/join', (req, res) => {
  if (!room.manager) return res.status(409).json({ error: 'ڕێڤەبەر هێشتا ژوور نەڤەکرییە.' });
  if (room.phase !== 'lobby') return res.status(409).json({ error: 'تۆمارکرن بۆ ڤێ گەڕێ گرتییە.' });
  if (currentPlayer(req)) return res.status(409).json({ error: 'ئەڤ وێبگەڕە ژ پێشدا هاتییە تۆمارکرن.' });

  const name = String(req.body.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 32) return res.status(400).json({ error: 'ناڤ پێدڤییە، زێدەتر ژ ٣٢ پیتان نابیت.' });
  const normalizedName = name.toLocaleLowerCase();
  if (room.players.some(player => player.name.toLocaleLowerCase() === normalizedName)) {
    return res.status(409).json({ error: 'ئەڤ ناڤ ژ پێشدا د ڤێ ژوورێ دا هاتییە بەکارهینان.' });
  }
  const player = {
    id: crypto.randomUUID(),
    token: crypto.randomBytes(32).toString('hex'),
    name,
    expiresAt: Date.now() + COOKIE_SECONDS * 1000
  };
  room.players.push(player);
  persist();
  setIdentity(res, player.token);
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/roles', onlyManager, (req, res) => {
  if (room.phase !== 'lobby') return res.status(409).json({ error: 'پشتی دەستپێکرنا دابەشکرنێ، نوو گوهۆڕینا رولان نابیت.' });
  const incoming = Array.isArray(req.body.roles) ? req.body.roles : [];
  const roles = [...new Set(incoming.map(role => String(role).trim()).filter(role => role.length > 0 && role.length <= 40))].slice(0, 60);
  const requestedGroups = req.body.roleGroups && typeof req.body.roleGroups === 'object' ? req.body.roleGroups : {};
  const roleGroups = {};
  for (const role of roles) {
    const group = requestedGroups[role] || (room.roleGroups || {})[role];
    if (group === 'mafia' || group === 'citizen') roleGroups[role] = group;
  }
  room.roles = roles;
  room.roleGroups = roleGroups;
  persist();
  broadcastState();
  res.json({ ok: true, roles: room.roles });
});

app.post('/api/share', onlyManager, (req, res) => {
  if (room.phase !== 'lobby') return res.status(409).json({ error: 'رول بۆ ڤێ گەڕێ ژ پێشدا هاتینە دابەشکرن.' });
  if (room.players.length === 0) return res.status(400).json({ error: 'چ لایز د ژوورێ دا نینن.' });
  if (room.roles.length === 0) return res.status(400).json({ error: 'پێشتر رولان زێدە بکە.' });

  const bag = [];
  while (bag.length < room.players.length) bag.push(...room.roles);
  for (let i = bag.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }

  room.assignments = {};
  room.players.forEach((player, index) => {
    room.assignments[player.id] = bag[index];
  });
  room.phase = 'shared';
  room.sharedAt = Date.now();
  room.visibleUntil = room.sharedAt + ROLE_WINDOW_MS;
  persist();
  broadcastState();
  setTimeout(broadcastState, ROLE_WINDOW_MS + 50).unref();
  res.json({ ok: true, visibleUntil: room.visibleUntil });
});

app.post('/api/player/remove', onlyManager, (req, res) => {
  const id = String(req.body.id || '');
  const found = room.players.some(player => player.id === id);
  if (!found) return res.status(404).json({ error: 'ئەو لایز نینە.' });
  room.players = room.players.filter(player => player.id !== id);
  delete room.assignments[id];
  persist();
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/round/new', onlyManager, (req, res) => {
  // Keep the current players and configured role list for the next round.
  // Clear only the previous assignments so everyone waits for a new role.
  room.assignments = {};
  room.phase = 'lobby';
  room.sharedAt = null;
  room.visibleUntil = null;
  room.round += 1;
  persist();
  broadcastState();
  res.json({ ok: true });
});

app.post('/api/manager/release', onlyManager, (req, res) => {
  room = emptyRoom();
  persist();
  clearIdentity(res);
  broadcastState();
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'ئەڤ ڕێگا نینە.' }));

server.listen(PORT, HOST, () => {
  console.log('Mafia server is running.');
  console.log('Local access: http://localhost:' + PORT);

  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        addresses.push(entry.address);
      }
    }
  }

  if (addresses.length) {
    console.log('Open this address on devices connected to the same Wi-Fi:');
    for (const address of [...new Set(addresses)]) {
      console.log('  http://' + address + ':' + PORT);
    }
  } else {
    console.log('No local Wi-Fi IPv4 address found. Check that Wi-Fi is connected.');
  }
});

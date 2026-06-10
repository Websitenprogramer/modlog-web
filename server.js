/**
 * ModLog Web — Railway
 * npm start → PORT aus Umgebung
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const CONFIG = {
  port: parseInt(process.env.PORT || '3000', 10),
  dataFile: process.env.MODLOG_FILE || './modlog-data.json',
  modSecret: process.env.MOD_SECRET || 'change-me',
  webPassword: process.env.WEB_PASSWORD || 'change-me',
};

let STORE = emptyStore();
loadStore();

function emptyStore() {
  return { staff: {}, events: [], rankRequirements: {}, currentWeek: '', lastSync: null };
}

function loadStore() {
  try {
    if (fs.existsSync(CONFIG.dataFile)) {
      STORE = { ...emptyStore(), ...JSON.parse(fs.readFileSync(CONFIG.dataFile, 'utf8')) };
      console.log('[ModLog] Daten geladen:', CONFIG.dataFile);
    }
  } catch (e) {
    console.error('[ModLog] Laden fehlgeschlagen:', e.message);
  }
}

function saveStore() {
  try {
    const dir = path.dirname(CONFIG.dataFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CONFIG.dataFile, JSON.stringify(STORE, null, 2));
  } catch (e) {
    console.error('[ModLog] Speichern fehlgeschlagen:', e.message);
  }
}

function staffKey(entry) {
  return entry.uuid || entry.name || 'unknown';
}

function applySync(body) {
  if (body.rankRequirements) STORE.rankRequirements = body.rankRequirements;
  if (body.currentWeek) STORE.currentWeek = body.currentWeek;
  STORE.lastSync = body.timestamp || new Date().toISOString();
  for (const s of Array.isArray(body.staff) ? body.staff : []) {
    const key = staffKey(s);
    STORE.staff[key] = { ...STORE.staff[key], ...s, updatedAt: STORE.lastSync };
  }
}

function applyEvent(event) {
  if (!event) return;
  const kind = (event.kind || event.type || '').toUpperCase();
  const staffName = event.staff?.name || event.moderator || '?';
  const targetName = event.target?.name || event.target || '?';
  STORE.events.unshift({
    id: Date.now(),
    kind,
    type: kind,
    staff: { name: staffName },
    target: { name: targetName },
    moderator: staffName,
    reason: event.reason || '',
    at: new Date().toISOString(),
    timestamp: new Date().toLocaleString('de-DE'),
  });
  if (STORE.events.length > 300) STORE.events.length = 300;
}

function isoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const year = d.getUTCFullYear();
  const week = Math.ceil((((d - new Date(Date.UTC(year, 0, 1))) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function buildStats() {
  const week = STORE.currentWeek || isoWeekKey();
  const staffList = Object.values(STORE.staff || {});
  let weekOnline = 0, weekBans = 0, weekKicks = 0;
  const staff = staffList.map(s => {
    const ws = (s.weeks && s.weeks[week]) || { onlineMinutes: 0, bans: 0, kicks: 0 };
    weekOnline += ws.onlineMinutes || 0;
    weekBans += ws.bans || 0;
    weekKicks += ws.kicks || 0;
    const totals = s.totals || {};
    const hours = (totals.onlineMinutes || 0) / 60;
    const bans = totals.bans || 0;
    const rankProgress = Object.entries(STORE.rankRequirements || {}).map(([name, req]) => {
      const needH = req.hours || 0;
      const needB = req.bans || 0;
      const done = hours >= needH && bans >= needB;
      const pct = Math.min(100, Math.round((((needH ? hours / needH : 1) + (needB ? bans / needB : 1)) / 2) * 100));
      return { name, hours: Math.floor(hours * 10) / 10, needH, bans, needB, done, pct };
    });
    return { ...s, weekStats: ws, rankProgress };
  }).sort((a, b) => (b.weekStats?.onlineMinutes || 0) - (a.weekStats?.onlineMinutes || 0));

  const logs = (STORE.events || []).map(e => ({
    type: e.type || e.kind || '?',
    target: e.target?.name || e.targetName || '?',
    moderator: e.moderator || e.staff?.name || '?',
    reason: e.reason || '',
    timestamp: e.timestamp || e.at || '',
  }));

  return {
    currentWeek: week,
    lastSync: STORE.lastSync,
    summary: { weekOnline, weekBans, weekKicks, staffCount: staff.length },
    staff,
    events: STORE.events.slice(0, 50),
    logs,
    rankRequirements: STORE.rankRequirements,
  };
}

function parseBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      try { resolve(JSON.parse(b)); } catch { resolve({}); }
    });
  });
}

function json(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(data));
}

function handleModlog(req, res, body, auth) {
  if (req.method === 'POST') {
    if (body.secret !== CONFIG.modSecret) return json(res, { ok: false, error: 'Unauthorized' }, 403);
    if (body.type === 'sync') applySync(body);
    else if (body.type === 'event') applyEvent(body.event);
    else if (body.type && body.target) {
      applyEvent({
        type: body.type,
        moderator: body.moderator,
        target: body.target,
        reason: body.reason,
      });
    }
    saveStore();
    return json(res, { ok: true });
  }
  if (req.method === 'GET') {
    if (auth !== 'Bearer ' + CONFIG.webPassword) return json(res, { error: 'Unauthorized' }, 401);
    return json(res, buildStats());
  }
  return json(res, { error: 'Method not allowed' }, 405);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    const file = path.join(__dirname, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(file));
  }

  if (url.pathname === '/api/modlog' || url.pathname === '/api/log') {
    const body = req.method === 'POST' ? await parseBody(req) : {};
    return handleModlog(req, res, body, req.headers.authorization || '');
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(CONFIG.port, () => {
  console.log(`[ModLog] Online auf Port ${CONFIG.port}`);
  console.log(`[ModLog] Daten: ${path.resolve(CONFIG.dataFile)}`);
});

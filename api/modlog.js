import { Redis } from '@upstash/redis';

const redis = process.env.UPSTASH_REDIS_REST_URL ? Redis.fromEnv() : null;
const KEY = 'modlog:v2';

const empty = () => ({ staff: {}, events: [], rankRequirements: {}, currentWeek: '', lastSync: null });

async function load() {
  if (!redis) return empty();
  const d = await redis.get(KEY);
  return d ? { ...empty(), ...d } : empty();
}

async function save(store) {
  if (!redis) return false;
  await redis.set(KEY, store);
  return true;
}

function staffKey(s) { return s.uuid || s.name || 'unknown'; }

function isoWeek() {
  const d = new Date();
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  x.setUTCDate(x.getUTCDate() + 4 - (x.getUTCDay() || 7));
  const y = x.getUTCFullYear();
  const w = Math.ceil((((x - new Date(Date.UTC(y, 0, 1))) / 86400000) + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

function applySync(store, body) {
  if (body.rankRequirements) store.rankRequirements = body.rankRequirements;
  if (body.currentWeek) store.currentWeek = body.currentWeek;
  store.lastSync = body.timestamp || new Date().toISOString();
  for (const s of body.staff || []) {
    store.staff[staffKey(s)] = { ...store.staff[staffKey(s)], ...s };
  }
  return store;
}

function applyEvent(store, ev) {
  if (!ev) return store;
  const kind = (ev.kind || ev.type || '').toUpperCase();
  store.events.unshift({
    id: Date.now(), kind, type: kind,
    staff: { name: ev.staff?.name || ev.moderator || '?' },
    target: { name: ev.target?.name || ev.target || '?' },
    moderator: ev.staff?.name || ev.moderator || '?',
    reason: ev.reason || '',
    at: new Date().toISOString(),
    timestamp: new Date().toLocaleString('de-DE'),
  });
  if (store.events.length > 300) store.events.length = 300;
  return store;
}

function stats(store) {
  const week = store.currentWeek || isoWeek();
  let wo = 0, wb = 0, wk = 0;
  const staff = Object.values(store.staff).map(s => {
    const ws = s.weeks?.[week] || { onlineMinutes: 0, bans: 0, kicks: 0 };
    wo += ws.onlineMinutes || 0; wb += ws.bans || 0; wk += ws.kicks || 0;
    const t = s.totals || {};
    const h = (t.onlineMinutes || 0) / 60, b = t.bans || 0;
    const rankProgress = Object.entries(store.rankRequirements || {}).map(([name, req]) => ({
      name, hours: Math.floor(h * 10) / 10, needH: req.hours || 0, bans: b, needB: req.bans || 0,
      done: h >= (req.hours || 0) && b >= (req.bans || 0),
      pct: Math.min(100, Math.round((((req.hours ? h / req.hours : 1) + (req.bans ? b / req.bans : 1)) / 2) * 100)),
    }));
    return { ...s, weekStats: ws, rankProgress };
  }).sort((a, b) => (b.weekStats?.onlineMinutes || 0) - (a.weekStats?.onlineMinutes || 0));

  const logs = store.events.map(e => ({
    type: e.type || e.kind, target: e.target?.name || '?',
    moderator: e.moderator || e.staff?.name || '?', reason: e.reason || '',
    timestamp: e.timestamp || e.at || '',
  }));
  return { currentWeek: week, lastSync: store.lastSync, summary: { weekOnline: wo, weekBans: wb, weekKicks: wk, staffCount: staff.length }, staff, events: store.events.slice(0, 50), logs, rankRequirements: store.rankRequirements };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'POST') {
    const body = req.body || {};
    if (body.secret !== process.env.MOD_SECRET) return res.status(403).json({ ok: false });
    if (!redis) return res.status(503).json({ ok: false, error: 'Redis fehlt' });
    let store = await load();
    if (body.type === 'sync') store = applySync(store, body);
    else if (body.type === 'event') store = applyEvent(store, body.event);
    else if (body.type && body.target) store = applyEvent(store, body);
    await save(store);
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'GET') {
    if (req.headers.authorization !== 'Bearer ' + process.env.WEB_PASSWORD) return res.status(401).json({ error: 'Unauthorized' });
    return res.status(200).json(stats(await load()));
  }
  return res.status(405).json({ error: 'Method not allowed' });
}

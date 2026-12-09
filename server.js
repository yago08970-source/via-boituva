// Via — servidor próprio (standalone)
// App de corrida regional em Boituva. Sem dependências externas:
// só Node.js 22+ (usa node:sqlite embutido). Banco: via.db (SQLite).
// Rode com:  node server.js   (porta 3000 por padrão, ou PORT=8080 node server.js)
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const UPLOADS = path.join(ROOT, 'uploads');

// Banco: via.db (SQLite). No Railway, use o volume persistente quando existir:
// VIA_DB_PATH aponta o arquivo, ou RAILWAY_VOLUME_MOUNT_PATH (definido pelo
// Railway ao anexar um volume, ex.: /data) + '/via.db'. Sem volume, usa ./via.db
// — mas aí cada redeploy apaga o banco, porque o disco do Railway é efêmero.
const DB_PATH = process.env.VIA_DB_PATH
  || (process.env.RAILWAY_VOLUME_MOUNT_PATH ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'via.db') : null)
  || path.join(ROOT, 'via.db');
if (process.env.RAILWAY_VOLUME_MOUNT_PATH) fs.mkdirSync(process.env.RAILWAY_VOLUME_MOUNT_PATH, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id=1), baseCents INTEGER NOT NULL DEFAULT 500, perKmCents INTEGER NOT NULL DEFAULT 200);
INSERT OR IGNORE INTO settings (id, baseCents, perKmCents) VALUES (1, 500, 200);
CREATE TABLE IF NOT EXISTS drivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL,
  carModel TEXT NOT NULL, plate TEXT NOT NULL, cpf TEXT NOT NULL, cnh TEXT NOT NULL,
  email TEXT, passwordHash TEXT,
  photoUrl TEXT, crlvUrl TEXT, carPhotoUrl TEXT,
  status TEXT NOT NULL DEFAULT 'pending', creditCents INTEGER NOT NULL DEFAULT 0,
  online INTEGER NOT NULL DEFAULT 0, lat REAL, lng REAL, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS passengers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, cpf TEXT NOT NULL,
  phone TEXT NOT NULL, photoUrl TEXT, blocked INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rides (
  id INTEGER PRIMARY KEY AUTOINCREMENT, passengerId INTEGER NOT NULL, driverId INTEGER,
  fromLat REAL NOT NULL, fromLng REAL NOT NULL, toLat REAL NOT NULL, toLng REAL NOT NULL,
  fromLabel TEXT, toLabel TEXT, distanceKm REAL NOT NULL, fareCents INTEGER NOT NULL,
  payment TEXT NOT NULL DEFAULT 'pix', status TEXT NOT NULL DEFAULT 'searching',
  stars INTEGER, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, driverId INTEGER NOT NULL, kind TEXT NOT NULL,
  amountCents INTEGER NOT NULL, label TEXT, createdAt TEXT NOT NULL
);
`);
// Migração para bancos criados antes do login: adiciona email/passwordHash se faltarem.
for (const col of ['email TEXT', 'passwordHash TEXT']) {
  try { db.exec(`ALTER TABLE drivers ADD COLUMN ${col}`); } catch { /* coluna já existe */ }
}

const now = () => new Date().toISOString();
const toInt = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

// ---- login do motorista: senha com scrypt + salt, formato "salt:hash" (hex) ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  try {
    const check = crypto.scryptSync(String(pw), salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return check.length === expected.length && crypto.timingSafeEqual(check, expected);
  } catch { return false; }
}
// Nunca devolver passwordHash na API.
function publicDriver(d) {
  if (!d) return d;
  const { passwordHash, ...rest } = d;
  return rest;
}

function saveUpload(file) {
  if (!file || !file.dataBase64) return null;
  const mime = String(file.mimeType || 'image/jpeg');
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(UPLOADS, name), Buffer.from(file.dataBase64, 'base64'));
  return '/uploads/' + name;
}
function fareFor(distanceKm) {
  const s = db.prepare('SELECT baseCents, perKmCents FROM settings WHERE id=1').get();
  return Math.round(s.baseCents + s.perKmCents * distanceKm);
}
function haversineKm(aLat, aLng, bLat, bLng) {
  const R = 6371, dLa = (bLat - aLat) * Math.PI / 180, dLo = (bLng - aLng) * Math.PI / 180;
  const la1 = aLat * Math.PI / 180, la2 = bLat * Math.PI / 180;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Rota de rua real via OSRM (OpenStreetMap, gratuito). Fallback: linha reta * 1,3.
async function streetRoute(fromLat, fromLng, toLat, toLng) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('OSRM ' + res.status);
    const j = await res.json();
    const r = j.routes && j.routes[0];
    if (!r) throw new Error('sem rota');
    return {
      source: 'osrm', distanceKm: r.distance / 1000, durationMin: Math.max(1, Math.round(r.duration / 60)),
      geometry: r.geometry, // GeoJSON LineString com as ruas
    };
  } catch (e) {
    const km = haversineKm(fromLat, fromLng, toLat, toLng) * 1.3;
    return {
      source: 'estimativa',
      distanceKm: km, durationMin: Math.max(1, Math.round(km / 28 * 60)),
      geometry: { type: 'LineString', coordinates: [[fromLng, fromLat], [toLng, toLat]] },
    };
  }
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 12 * 1024 * 1024) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };

async function handleApi(req, res, pathname) {
  const m = req.method;
  // ---- overview (tudo que os 3 apps precisam) ----
  if (m === 'GET' && pathname === '/api/overview') {
    const settings = db.prepare('SELECT baseCents, perKmCents FROM settings WHERE id=1').get();
    const drivers = db.prepare('SELECT * FROM drivers ORDER BY id DESC').all().map(publicDriver);
    const passengers = db.prepare('SELECT * FROM passengers ORDER BY id DESC').all();
    const rides = db.prepare('SELECT * FROM rides ORDER BY id DESC LIMIT 100').all();
    const transactions = db.prepare('SELECT * FROM transactions ORDER BY id DESC LIMIT 100').all();
    const stats = {
      totalRides: rides.length,
      completedRides: rides.filter(r => r.status === 'completed').length,
      activeRides: rides.filter(r => ['searching', 'accepted', 'started'].includes(r.status)).length,
      driversOnline: drivers.filter(d => d.online && d.status === 'approved').length,
      driversPending: drivers.filter(d => d.status === 'pending').length,
      totalFaresCents: rides.filter(r => r.status === 'completed').reduce((s, r) => s + r.fareCents, 0),
      totalRechargedCents: transactions.filter(t => t.kind === 'recharge').reduce((s, t) => s + t.amountCents, 0),
      totalDebitedCents: transactions.filter(t => t.kind === 'debit').reduce((s, t) => s + t.amountCents, 0),
    };
    return sendJson(res, 200, { settings, drivers, passengers, rides, transactions, stats });
  }
  // ---- rota de rua (OSRM) ----
  if (m === 'GET' && pathname === '/api/route') {
    const u = new URL(req.url, 'http://x');
    const r = await streetRoute(+u.searchParams.get('fromLat'), +u.searchParams.get('fromLng'), +u.searchParams.get('toLat'), +u.searchParams.get('toLng'));
    return sendJson(res, 200, { ...r, fareCents: fareFor(r.distanceKm) });
  }
  // ---- passageiros ----
  if (m === 'POST' && pathname === '/api/passengers') {
    const b = await readBody(req);
    if (!b.name || String(b.name).length < 2 || !b.cpf || String(b.cpf).replace(/\D/g, '').length < 11 || !b.phone)
      return sendJson(res, 400, { error: 'Nome, CPF (11 dígitos) e telefone são obrigatórios.' });
    const photoUrl = saveUpload(b.photo);
    const r = db.prepare('INSERT INTO passengers (name, cpf, phone, photoUrl, createdAt) VALUES (?,?,?,?,?)')
      .run(b.name, b.cpf, b.phone, photoUrl, now());
    return sendJson(res, 201, db.prepare('SELECT * FROM passengers WHERE id=?').get(r.lastInsertRowid));
  }
  if (m === 'POST' && /^\/api\/passengers\/\d+\/block$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    db.prepare('UPDATE passengers SET blocked=? WHERE id=?').run(b.blocked ? 1 : 0, id);
    return sendJson(res, 200, db.prepare('SELECT * FROM passengers WHERE id=?').get(id));
  }
  // ---- motoristas ----
  if (m === 'POST' && pathname === '/api/drivers') {
    const b = await readBody(req);
    const cpf = String(b.cpf || '').replace(/\D/g, '');
    if (!b.name || String(b.name).length < 2 || !b.phone || !b.carModel || !b.plate || cpf.length < 11)
      return sendJson(res, 400, { error: 'Nome, telefone, modelo do carro, placa e CPF (11 dígitos) são obrigatórios. CNH é opcional.' });
    const email = String(b.email || '').trim().toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return sendJson(res, 400, { error: 'E-mail inválido.' });
    if (b.password !== undefined && b.password !== null && String(b.password).length < 6)
      return sendJson(res, 400, { error: 'A senha precisa ter pelo menos 6 caracteres.' });
    const phone = String(b.phone).trim();
    if (db.prepare('SELECT id FROM drivers WHERE phone=?').get(phone))
      return sendJson(res, 400, { error: 'Já existe um motorista com este telefone.' });
    if (email && db.prepare('SELECT id FROM drivers WHERE email=?').get(email))
      return sendJson(res, 400, { error: 'Já existe um motorista com este e-mail.' });
    const passwordHash = b.password ? hashPassword(b.password) : null;
    const r = db.prepare(`INSERT INTO drivers (name, phone, carModel, plate, cpf, cnh, email, passwordHash, photoUrl, crlvUrl, carPhotoUrl, createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(b.name, phone, b.carModel, b.plate, b.cpf, String(b.cnh || ''), email, passwordHash,
      saveUpload(b.photo), saveUpload(b.crlv), saveUpload(b.carPhoto), now());
    return sendJson(res, 201, publicDriver(db.prepare('SELECT * FROM drivers WHERE id=?').get(r.lastInsertRowid)));
  }
  // ---- login do motorista (e-mail OU telefone + senha) ----
  if (m === 'POST' && pathname === '/api/drivers/login') {
    const b = await readBody(req);
    const login = String(b.login || '').trim();
    if (!login || !b.password) return sendJson(res, 400, { error: 'Informe e-mail ou telefone e senha.' });
    const d = db.prepare('SELECT * FROM drivers WHERE email=? OR phone=?').get(login.toLowerCase(), login)
      || db.prepare('SELECT * FROM drivers WHERE phone=?').get(login);
    if (!d || !verifyPassword(b.password, d.passwordHash))
      return sendJson(res, 401, { error: 'E-mail/telefone ou senha incorretos.' });
    return sendJson(res, 200, publicDriver(d));
  }
  // ---- criar senha para motorista cadastrado antes do login ----
  if (m === 'POST' && pathname === '/api/drivers/setup-login') {
    const b = await readBody(req);
    const phone = String(b.phone || '').trim();
    const cpf = String(b.cpf || '').replace(/\D/g, '');
    const email = String(b.email || '').trim().toLowerCase();
    if (!phone || cpf.length < 11 || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !b.password || String(b.password).length < 6)
      return sendJson(res, 400, { error: 'Informe telefone, CPF, e-mail válido e senha com pelo menos 6 caracteres.' });
    const d = db.prepare('SELECT * FROM drivers WHERE phone=? AND cpf=?').get(phone, b.cpf)
      || db.prepare('SELECT * FROM drivers WHERE phone=?').get(phone);
    if (!d || String(d.cpf).replace(/\D/g, '') !== cpf)
      return sendJson(res, 404, { error: 'Motorista não encontrado com esse telefone e CPF.' });
    if (d.passwordHash)
      return sendJson(res, 400, { error: 'Este motorista já tem senha. Use a tela de entrar.' });
    const other = db.prepare('SELECT id FROM drivers WHERE email=? AND id<>?').get(email, d.id);
    if (other) return sendJson(res, 400, { error: 'Este e-mail já está em uso por outro motorista.' });
    db.prepare('UPDATE drivers SET email=?, passwordHash=? WHERE id=?').run(email, hashPassword(b.password), d.id);
    return sendJson(res, 200, publicDriver(db.prepare('SELECT * FROM drivers WHERE id=?').get(d.id)));
  }
  if (m === 'POST' && /^\/api\/drivers\/\d+\/status$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    if (!['approved', 'blocked', 'pending'].includes(b.status)) return sendJson(res, 400, { error: 'status inválido' });
    db.prepare('UPDATE drivers SET status=? WHERE id=?').run(b.status, id);
    return sendJson(res, 200, publicDriver(db.prepare('SELECT * FROM drivers WHERE id=?').get(id)));
  }
  if (m === 'POST' && /^\/api\/drivers\/\d+\/online$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    const d = db.prepare('SELECT * FROM drivers WHERE id=?').get(id);
    if (!d) return sendJson(res, 404, { error: 'Motorista não encontrado' });
    if (b.online && d.status !== 'approved') return sendJson(res, 403, { error: 'Motorista precisa ser aprovado pelo admin para ficar online.' });
    db.prepare('UPDATE drivers SET online=? WHERE id=?').run(b.online ? 1 : 0, id);
    return sendJson(res, 200, publicDriver(db.prepare('SELECT * FROM drivers WHERE id=?').get(id)));
  }
  if (m === 'POST' && /^\/api\/drivers\/\d+\/location$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    if (!Number.isFinite(+b.lat) || !Number.isFinite(+b.lng)) return sendJson(res, 400, { error: 'lat/lng inválidos' });
    db.prepare('UPDATE drivers SET lat=?, lng=? WHERE id=?').run(+b.lat, +b.lng, id);
    return sendJson(res, 200, { ok: true });
  }
  if (m === 'POST' && /^\/api\/drivers\/\d+\/credit$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    const amount = toInt(b.amountCents);
    if (amount <= 0) return sendJson(res, 400, { error: 'Valor da recarga deve ser maior que zero.' });
    db.prepare('UPDATE drivers SET creditCents = creditCents + ? WHERE id=?').run(amount, id);
    db.prepare('INSERT INTO transactions (driverId, kind, amountCents, label, createdAt) VALUES (?,?,?,?,?)')
      .run(id, 'recharge', amount, 'Recarga via Pix', now());
    return sendJson(res, 200, publicDriver(db.prepare('SELECT * FROM drivers WHERE id=?').get(id)));
  }
  // ---- corridas ----
  if (m === 'POST' && pathname === '/api/rides') {
    const b = await readBody(req);
    const p = db.prepare('SELECT * FROM passengers WHERE id=?').get(+b.passengerId);
    if (!p) return sendJson(res, 404, { error: 'Passageiro não encontrado' });
    if (p.blocked) return sendJson(res, 403, { error: 'Sua conta está bloqueada. Fale com o admin do Via.' });
    const route = await streetRoute(+b.fromLat, +b.fromLng, +b.toLat, +b.toLng);
    const distanceKm = b.distanceKm ? +b.distanceKm : route.distanceKm;
    const fare = fareFor(distanceKm);
    const r = db.prepare(`INSERT INTO rides (passengerId, fromLat, fromLng, toLat, toLng, fromLabel, toLabel, distanceKm, fareCents, payment, status, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.id, +b.fromLat, +b.fromLng, +b.toLat, +b.toLng,
      b.fromLabel || '', b.toLabel || '', distanceKm, fare, b.payment || 'pix', 'searching', now(), now());
    const ride = db.prepare('SELECT * FROM rides WHERE id=?').get(r.lastInsertRowid);
    return sendJson(res, 201, { ...ride, route });
  }
  if (m === 'POST' && /^\/api\/rides\/\d+\/accept$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    const d = db.prepare('SELECT * FROM drivers WHERE id=?').get(+b.driverId);
    const ride = db.prepare('SELECT * FROM rides WHERE id=?').get(id);
    if (!d || !ride) return sendJson(res, 404, { error: 'Motorista ou corrida não encontrada' });
    if (d.status !== 'approved' || !d.online) return sendJson(res, 403, { error: 'Motorista precisa estar aprovado e online.' });
    if (ride.status !== 'searching') return sendJson(res, 409, { error: 'Corrida já foi aceita ou encerrada.' });
    if (d.creditCents < ride.fareCents) return sendJson(res, 402, { error: `Crédito insuficiente. Saldo: R$ ${(d.creditCents / 100).toFixed(2).replace('.', ',')}. Recarregue via Pix.` });
    db.prepare('UPDATE rides SET driverId=?, status=?, updatedAt=? WHERE id=?').run(d.id, 'accepted', now(), id);
    return sendJson(res, 200, db.prepare('SELECT * FROM rides WHERE id=?').get(id));
  }
  if (m === 'POST' && /^\/api\/rides\/\d+\/advance$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    const ride = db.prepare('SELECT * FROM rides WHERE id=?').get(id);
    if (!ride) return sendJson(res, 404, { error: 'Corrida não encontrada' });
    if (b.action === 'start' && ride.status === 'accepted') {
      db.prepare('UPDATE rides SET status=?, updatedAt=? WHERE id=?').run('started', now(), id);
    } else if (b.action === 'complete' && (ride.status === 'started' || ride.status === 'accepted')) {
      const d = db.prepare('SELECT * FROM drivers WHERE id=?').get(ride.driverId);
      db.prepare('UPDATE drivers SET creditCents = creditCents - ? WHERE id=?').run(ride.fareCents, ride.driverId);
      db.prepare('INSERT INTO transactions (driverId, kind, amountCents, label, createdAt) VALUES (?,?,?,?,?)')
        .run(ride.driverId, 'debit', ride.fareCents, `Corrida #${ride.id} — passageiro pagou direto ao motorista`, now());
      db.prepare('UPDATE rides SET status=?, updatedAt=? WHERE id=?').run('completed', now(), id);
    } else return sendJson(res, 409, { error: 'Ação inválida para o estado atual da corrida.' });
    return sendJson(res, 200, db.prepare('SELECT * FROM rides WHERE id=?').get(id));
  }
  if (m === 'POST' && /^\/api\/rides\/\d+\/cancel$/.test(pathname)) {
    const id = +pathname.split('/')[3];
    db.prepare("UPDATE rides SET status='cancelled', updatedAt=? WHERE id=? AND status IN ('searching','accepted')").run(now(), id);
    return sendJson(res, 200, db.prepare('SELECT * FROM rides WHERE id=?').get(id));
  }
  if (m === 'POST' && /^\/api\/rides\/\d+\/rate$/.test(pathname)) {
    const id = +pathname.split('/')[3]; const b = await readBody(req);
    const stars = Math.min(5, Math.max(1, toInt(b.stars, 5)));
    db.prepare('UPDATE rides SET stars=? WHERE id=?').run(stars, id);
    return sendJson(res, 200, db.prepare('SELECT * FROM rides WHERE id=?').get(id));
  }
  if (m === 'POST' && pathname === '/api/settings/tariff') {
    const b = await readBody(req);
    const base = toInt(b.baseCents, 500), perKm = toInt(b.perKmCents, 200);
    if (base < 0 || perKm < 0) return sendJson(res, 400, { error: 'Valores inválidos' });
    db.prepare('UPDATE settings SET baseCents=?, perKmCents=? WHERE id=1').run(base, perKm);
    return sendJson(res, 200, { baseCents: base, perKmCents: perKm });
  }
  return sendJson(res, 404, { error: 'Rota não encontrada' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) return handleApi(req, res, pathname);
    if (pathname.startsWith('/uploads/')) {
      const f = path.join(UPLOADS, path.basename(pathname));
      if (fs.existsSync(f)) { res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); return fs.createReadStream(f).pipe(res); }
      res.writeHead(404); return res.end('não encontrado');
    }
    if (pathname === '/') pathname = '/index.html';
    const file = path.join(PUBLIC, pathname);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) { console.error(e); sendJson(res, 500, { error: 'Erro interno: ' + e.message }); }
});

server.listen(PORT, HOST, () => console.log(`Via rodando em http://${HOST}:${PORT} — Boituva/SP`));

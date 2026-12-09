// Via — frontend PWA (3 lados ligados ao mesmo servidor)
const BOITUVA = [-23.2831, -47.6717];
const BRL = c => 'R$ ' + (c / 100).toFixed(2).replace('.', ',');
const $ = id => document.getElementById(id);
const toast = m => { const t = $('toast'); t.textContent = m; t.style.display = 'block'; setTimeout(() => t.style.display = 'none', 3500); };
const api = async (path, method = 'GET', body) => {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('Erro ' + r.status));
  return j;
};
const fileToB64 = f => new Promise(res => {
  if (!f) return res(null);
  const rd = new FileReader();
  rd.onload = () => res({ dataBase64: String(rd.result).split(',')[1], mimeType: f.type || 'image/jpeg' });
  rd.readAsDataURL(f);
});

let map, tileLayer, originMarker, destMarker, routeLayer, driverMarker, myRideRoute;
let myPosMarker = null, myPosCircle = null, followMe = true, centeredOnce = false, lastPos = null, rideRouteKey = null;
let seenOffers = new Set(), lastWaitingKey = '';
let overview = null, role = 'passenger';
let origin = null, dest = null, myRoute = null, activeRideId = null, watchId = null;

// ---- sessão do motorista (login salvo no aparelho) ----
let driverSession = null; // { id, name }
function loadDriverSession() {
  try {
    const raw = localStorage.getItem('via_driver_id');
    if (!raw) return;
    driverSession = { id: +raw, name: localStorage.getItem('via_driver_name') || 'Motorista' };
  } catch { driverSession = null; }
}
function saveDriverSession(d) {
  driverSession = { id: d.id, name: d.name };
  try {
    localStorage.setItem('via_driver_id', String(d.id));
    localStorage.setItem('via_driver_name', d.name);
  } catch {}
}
function clearDriverSession() {
  driverSession = null;
  try { localStorage.removeItem('via_driver_id'); localStorage.removeItem('via_driver_name'); } catch {}
}
function sessionDriver() { return overview && driverSession ? overview.drivers.find(d => d.id === driverSession.id) || null : null; }

const DARK_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'; // mapa escuro sem chave de API (o CARTO passou a exigir API key e quebrou)
const LIGHT_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
function setMapTiles(dark) {
  if (!map) return;
  if (tileLayer) map.removeLayer(tileLayer);
  tileLayer = L.tileLayer(dark ? DARK_TILES : LIGHT_TILES, { maxZoom: 19, attribution: dark ? '© Esri, © OpenStreetMap' : '© OpenStreetMap' }).addTo(map);
}

function initMap() {
  map = L.map('map').setView(BOITUVA, 14);
  tileLayer = L.tileLayer(LIGHT_TILES, { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  map.on('dragstart', () => { followMe = false; }); // arrastou o mapa: para de acompanhar o GPS
  map.on('click', async e => {
    if (role !== 'passenger') return;
    if (!origin || (origin && dest)) { origin = { lat: e.latlng.lat, lng: e.latlng.lng, label: 'Origem no mapa' }; dest = null; myRoute = null; labelPoint('origin'); }
    else { dest = { lat: e.latlng.lat, lng: e.latlng.lng, label: 'Destino no mapa' }; labelPoint('dest'); }
    drawPoints(); $('dest-suggest').classList.add('hidden');
    if (origin && dest) await calcRoute();
  });
}
function drawPoints() {
  [originMarker, destMarker].forEach(m => m && map.removeLayer(m));
  if (origin) originMarker = L.marker([origin.lat, origin.lng]).addTo(map).bindPopup('Origem').openPopup();
  if (dest) destMarker = L.marker([dest.lat, dest.lng]).addTo(map).bindPopup('Destino').openPopup();
  const fl = $('route-from-label'), di = $('dest-input');
  if (fl) { fl.textContent = origin ? (origin.label || 'Origem marcada') : 'Minha localização'; fl.classList.toggle('dim', !origin); }
  if (di) { if (dest) di.value = dest.label || ''; else if (document.activeElement !== di) di.value = ''; }
  const dp = $('dest-pill');
  if (dp) { if (dest) { dp.classList.remove('hidden'); $('dest-pill-text').textContent = dest.label || 'Destino'; } else dp.classList.add('hidden'); }
}
// ---- endereços (busca e endereço real do ponto, via OpenStreetMap/Nominatim) ----
const NOM = 'https://nominatim.openstreetmap.org';
const shortAddr = d => { const a = d.address || {}; const road = [a.road, a.house_number].filter(Boolean).join(', '); const area = a.suburb || a.neighbourhood || a.city_district || ''; const city = a.city || a.town || a.municipality || ''; return [road || (d.display_name || '').split(',')[0], area, city].filter(Boolean).join(', ') || (d.display_name || '').split(',').slice(0, 3).join(','); };
async function geocode(q) { const r = await fetch(`${NOM}/search?format=jsonv2&limit=5&countrycodes=br&viewbox=-47.95,-23.15,-47.45,-23.45&bounded=1&accept-language=pt-BR&q=${encodeURIComponent(q)}`); return r.json(); }
async function reverseGeocode(lat, lng) { const r = await fetch(`${NOM}/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&accept-language=pt-BR`); return r.json(); }
async function labelPoint(which) {
  const pt = which === 'dest' ? dest : origin; if (!pt) return;
  try { const d = await reverseGeocode(pt.lat, pt.lng); const s = shortAddr(d); if (s) { pt.label = s; drawPoints(); } } catch (e) {}
}
async function calcRoute() {
  try {
    const r = await api(`/api/route?fromLat=${origin.lat}&fromLng=${origin.lng}&toLat=${dest.lat}&toLng=${dest.lng}`);
    myRoute = r;
    if (routeLayer) map.removeLayer(routeLayer);
    routeLayer = L.geoJSON(r.geometry, { style: { color: '#16a34a', weight: 5, dashArray: '10 8' } }).addTo(map);
    map.fitBounds(routeLayer.getBounds().pad(0.2));
    $('fare-box').classList.remove('hidden');
    $('fare-value').textContent = BRL(r.fareCents);
    $('fare-detail').textContent = `${r.distanceKm.toFixed(1)} km • cerca de ${r.durationMin} min • Pix ou dinheiro`;
    $('route-source').textContent = r.source === 'osrm' ? 'Rota de rua real (OpenStreetMap)' : 'Rota estimada (sem conexão com o roteador no momento)';
    const arrival = new Date(Date.now() + r.durationMin * 60000);
    $('fare-arrival').textContent = 'Chegada: ' + arrival.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
    const online = overview.drivers.filter(x => x.online && x.status === 'approved').length;
    $('fare-avail').textContent = online === 0 ? 'Nenhum motorista online agora' : (online <= 2 ? 'Disponibilidade limitada' : online + ' motoristas online');
    $('btn-request').disabled = false;
  } catch (e) { toast('Não consegui calcular a rota: ' + e.message); }
}
function etaText(fromLat, fromLng, toLat, toLng) {
  const R = 6371, dLa = (toLat - fromLat) * Math.PI / 180, dLo = (toLng - fromLng) * Math.PI / 180;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(fromLat * Math.PI / 180) * Math.cos(toLat * Math.PI / 180) * Math.sin(dLo / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(h));
  return Math.max(1, Math.round(km / 28 * 60));
}

async function refresh() {
  try { overview = await api('/api/overview'); } catch (e) { return; }
  // selects (passageiro continua escolhendo; o motorista logado não usa dropdown)
  const ps = $('passenger-select'), curP = ps.value;
  ps.innerHTML = '<option value="">— cadastre-se abaixo ou escolha —</option>' +
    overview.passengers.map(p => `<option value="${p.id}" ${p.blocked ? 'disabled' : ''}>${p.name} ${p.blocked ? '(bloqueado)' : ''}</option>`).join('');
  ps.value = curP;
  $('tariff-base').value = (overview.settings.baseCents / 100).toFixed(2);
  $('tariff-km').value = (overview.settings.perKmCents / 100).toFixed(2);
  // se a sessão do motorista sumiu do servidor, volta para a tela de login
  if (role === 'driver' && driverSession && !sessionDriver()) { clearDriverSession(); applyDriverAuth(); }
  renderDriverPanel(); renderAdmin(); renderRideStatus();
  // marcador do motorista no mapa (ao vivo)
  const myRide = overview.rides.find(r => r.id === activeRideId) || overview.rides.find(r => ['accepted', 'started'].includes(r.status) && r.passengerId === +$('passenger-select').value);
  const drv = myRide && overview.drivers.find(d => d.id === myRide.driverId);
  if (drv && drv.lat && drv.lng) {
    if (!driverMarker) driverMarker = L.marker([drv.lat, drv.lng], { icon: L.divIcon({ html: '🚗', className: '', iconSize: [30, 30] }) }).addTo(map);
    else driverMarker.setLatLng([drv.lat, drv.lng]);
    if (myRide) {
      const target = myRide.status === 'accepted' ? [myRide.fromLat, myRide.fromLng] : [myRide.toLat, myRide.toLng];
      $('ride-status').innerHTML = rideStatusHtml(myRide, drv, etaText(drv.lat, drv.lng, target[0], target[1]));
    }
  }
}
function rideStatusHtml(r, drv, etaMin) {
  const fase = r.status === 'searching' ? 'Procurando motorista…' : r.status === 'accepted' ? `Motorista a caminho — chega em ~${etaMin} min` : r.status === 'started' ? 'Viagem em andamento' : r.status === 'completed' ? 'Corrida concluída' : 'Corrida cancelada';
  return `<div class="card"><b>Corrida #${r.id} — ${fase}</b><br>${BRL(r.fareCents)} • ${(r.payment === 'pix' ? 'Pix' : 'Dinheiro')}<br>
  ${drv ? `Motorista: ${drv.name} — ${drv.carModel} — placa ${drv.plate}<br>` : ''}
  <button class="btn ghost" onclick="shareTrip(${r.id})">Compartilhar viagem</button>
  <p class="mut" style="margin-top:8px">Emergência: <a class="tel" href="tel:190">190 Polícia</a> • <a class="tel" href="tel:192">192 SAMU</a></p></div>`;
}
window.shareTrip = id => {
  const r = overview.rides.find(x => x.id === id);
  const d = r && overview.drivers.find(x => x.id === r.driverId);
  const txt = `Estou numa corrida Via #${id} em Boituva. ${d ? `Motorista ${d.name}, ${d.carModel}, placa ${d.plate}.` : ''} Valor ${BRL(r.fareCents)}.`;
  if (navigator.share) navigator.share({ title: 'Viagem Via', text: txt }).catch(() => {});
  else { navigator.clipboard.writeText(txt).then(() => toast('Dados da viagem copiados. Cole no WhatsApp.')); }
};
function renderRideStatus() {
  const pid = +$('passenger-select').value;
  const mine = overview.rides.filter(r => r.passengerId === pid).sort((a, b) => b.id - a.id)[0];
  if (mine && ['searching', 'accepted', 'started'].includes(mine.status)) {
    activeRideId = mine.id;
    const drv = overview.drivers.find(d => d.id === mine.driverId);
    if (!drv) $('ride-status').innerHTML = `<div class="card"><b>Corrida #${mine.id} — Procurando motorista…</b><br>${BRL(mine.fareCents)}</div>`;
  } else if (mine && mine.status === 'completed' && !mine.stars) {
    activeRideId = null;
    $('ride-status').innerHTML = `<div class="card"><b>Corrida #${mine.id} concluída — ${BRL(mine.fareCents)}</b></div>`;
    $('rate-box').classList.remove('hidden');
    $('stars').innerHTML = [1, 2, 3, 4, 5].map(s => `<button class="btn ghost" onclick="rateRide(${mine.id},${s})">${'⭐'.repeat(s)}</button>`).join('');
  }
}
window.rateRide = async (id, s) => { await api(`/api/rides/${id}/rate`, 'POST', { stars: s }); toast('Obrigado pela avaliação!'); $('rate-box').classList.add('hidden'); refresh(); };

function driverRating(d) {
  const rated = overview.rides.filter(r => r.driverId === d.id && r.status === 'completed' && r.stars);
  if (!rated.length) return 'Novo';
  return '★ ' + (rated.reduce((s, r) => s + r.stars, 0) / rated.length).toFixed(2).replace('.', ',');
}
function applyDriverAuth() {
  const logged = !!driverSession;
  $('driver-auth').classList.toggle('hidden', logged);
  $('driver-home').classList.toggle('hidden', !logged);
  document.body.classList.toggle('driver-mode', logged && role === 'driver');
  setMapTiles(logged && role === 'driver');
  if (logged) {
    const d = sessionDriver();
    $('menu-name').textContent = d ? d.name : driverSession.name;
    $('menu-avatar').textContent = (d ? d.name : driverSession.name).trim().charAt(0).toUpperCase() || 'V';
    $('menu-rating').textContent = d ? driverRating(d) : 'Novo';
    showDriverView('home');
  }
}
function showDriverView(v) {
  ['home', 'discover', 'earnings', 'inbox', 'wallet', 'account', 'referrals', 'help'].forEach(x => $('view-' + x).classList.toggle('hidden', x !== v));
  document.querySelectorAll('.driver-nav button').forEach(b => b.classList.toggle('on', b.dataset.nav === v || (v === 'home' && b.dataset.nav === 'home')));
  $('driver-menu').classList.add('hidden');
}

function renderDriverPanel() {
  const d = sessionDriver();
  if (!d) {
    lastWaitingKey = ''; seenOffers.clear();
    ['driver-card', 'driver-earnings', 'driver-wallet', 'driver-account', 'driver-inbox'].forEach(id => { const el = $(id); if (el) el.innerHTML = ''; });
    const w = $('waiting-rides'); if (w) w.innerHTML = '<p class="mut">Nenhuma corrida esperando no momento.</p>';
    const r = $('driver-ride'); if (r) r.innerHTML = '<p class="mut">Nenhuma corrida em andamento.</p>';
    return;
  }
  const el = $('driver-card'); el.classList.remove('hidden');
  const ganho = overview.rides.filter(r => r.driverId === d.id && r.status === 'completed').reduce((s, r) => s + r.fareCents, 0);
  el.innerHTML = `<b>${d.name}</b> <span class="pill ${d.status === 'approved' ? 'ok' : d.status === 'pending' ? 'pend' : 'bad'}">${d.status === 'approved' ? 'aprovado' : d.status === 'pending' ? 'aguardando aprovação' : 'bloqueado'}</span> <span class="mut">${driverRating(d)}</span><br>
  ${d.carModel} — placa ${d.plate} • ${d.online ? '🟢 online' : '⚪ offline'}<br>Crédito: <b>${BRL(d.creditCents)}</b>`;
  $('driver-online-label').textContent = d.online ? 'Você está online' : 'Você está offline';
  $('driver-online-toggle').classList.toggle('off', !d.online);
  $('driver-online-toggle').classList.toggle('on', !!d.online);
  $('menu-rating').textContent = driverRating(d);
  $('driver-earnings').innerHTML = `<div class="card">Ganho em corridas concluídas: <b>${BRL(ganho)}</b><br>` +
    overview.transactions.filter(t => t.driverId === d.id).slice(0, 10).map(t => `${t.kind === 'recharge' ? '➕ Recarga' : '➖ Abatimento'} ${BRL(t.amountCents)} — ${t.label}`).join('<br>') + '</div>';
  $('driver-wallet').innerHTML = `<div class="card">Saldo de crédito: <b>${BRL(d.creditCents)}</b><br><span class="mut">Cada corrida concluída abate o valor do seu crédito.</span></div>`;
  $('driver-account').innerHTML = `<div class="card"><b>${d.name}</b><br>Telefone: ${d.phone}<br>E-mail: ${d.email || '—'}<br>Carro: ${d.carModel}<br>Placa: ${d.plate}<br>CPF: ${d.cpf}<br>CNH: ${d.cnh || 'não informada'}</div>`;
  const inbox = overview.rides.filter(r => r.driverId === d.id || r.status === 'searching').slice(0, 10);
  $('driver-inbox').innerHTML = inbox.length ? inbox.map(r => `<div class="card">#${r.id} — ${r.status} • ${BRL(r.fareCents)} • ${r.distanceKm.toFixed(1)} km</div>`).join('') : '<p class="mut">Nenhuma mensagem por aqui.</p>';
  // Ofertas de corrida (cartão escuro estilo Uber Driver)
  const waiting = overview.rides.filter(r => r.status === 'searching');
  const wk = waiting.map(r => r.id).join(',');
  const fresh = waiting.filter(r => !seenOffers.has(r.id));
  waiting.forEach(r => seenOffers.add(r.id));
  [...seenOffers].forEach(id => { if (!waiting.some(r => r.id === id)) seenOffers.delete(id); });
  if (fresh.length && d.online) ringOffer();
  if (wk !== lastWaitingKey) {
    lastWaitingKey = wk;
    $('waiting-rides').innerHTML = waiting.length ? waiting.map(r => {
    const p = overview.passengers.find(x => x.id === r.passengerId);
    const perKm = r.distanceKm > 0 ? r.fareCents / 100 / r.distanceKm : 0;
    const leg2Min = Math.max(1, Math.round(r.distanceKm / 28 * 60));
    const done = overview.rides.filter(x => x.passengerId === r.passengerId && x.status === 'completed').length;
    let leg1 = '';
    if (d.lat && d.lng) {
      const km1 = haversineKm(d.lat, d.lng, r.fromLat, r.fromLng);
      leg1 = `<div class="leg">⏱ ${Math.max(1, Math.round(km1 / 28 * 60))} min (${km1.toFixed(1)} km)<br><b>${r.fromLabel || 'Origem'}</b></div>`;
    } else {
      leg1 = `<div class="leg">📍 <b>${r.fromLabel || 'Origem'}</b></div>`;
    }
    return `<div class="offer-card"><div class="offer-head"><span class="offer-cat">👤 Via</span><button class="offer-close" onclick="this.closest('.offer-card').remove()">✕</button></div>
    <div class="offer-timer"><div class="offer-timer-fill"></div></div>
    <div class="offer-price">${BRL(r.fareCents)}</div>
    <div class="offer-perkm">Est. de R$ ${perKm.toFixed(2).replace('.', ',')}/km</div>
    <div class="offer-legs">${leg1}<div class="leg">⏱ ${leg2Min} min (${r.distanceKm.toFixed(1)} km)<br><b>${r.toLabel || 'Destino'}</b></div></div>
    <div class="mut" style="color:#aaa">${p ? p.name : 'Passageiro'} • ${done ? '⭐ ' + done + ' corrida(s) concluída(s)' : '⭐ Novo passageiro'} • Corrida #${r.id} • ${(r.payment === 'pix' ? 'Pix' : 'Dinheiro')}</div>
    <button class="btn offer-btn" onclick="acceptRide(${r.id})">Tenho interesse</button></div>`;
  }).join('') : '<p class="mut">Nenhuma corrida esperando no momento.</p>';
  }
  const mine = overview.rides.filter(r => r.driverId === d.id && ['accepted', 'started'].includes(r.status)).sort((a, b) => b.id - a.id)[0];
  if (mine) drawRideRoute(mine); else clearRideRoute();
  $('driver-ride').innerHTML = mine ? `<div class="card"><b>Corrida #${mine.id} — ${mine.status === 'accepted' ? 'a caminho do passageiro' : 'em andamento'}</b><br>${BRL(mine.fareCents)} • ${(mine.payment === 'pix' ? 'Pix' : 'Dinheiro')}<br>
    <button class="btn green" onclick="advanceRide(${mine.id},'${mine.status === 'accepted' ? 'start' : 'complete'}')">${mine.status === 'accepted' ? 'Iniciar viagem' : 'Concluir — abater do crédito'}</button>
    <button class="btn ghost" onclick="cancelRide(${mine.id})">Cancelar</button></div>` : '<p class="mut">Nenhuma corrida em andamento.</p>';
}
function haversineKm(aLat, aLng, bLat, bLng) {
  const R = 6371, dLa = (bLat - aLat) * Math.PI / 180, dLo = (bLng - aLng) * Math.PI / 180;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(aLat * Math.PI / 180) * Math.cos(bLat * Math.PI / 180) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
window.acceptRide = async id => { if (!driverSession) return toast('Entre com sua conta de motorista.'); try { await api(`/api/rides/${id}/accept`, 'POST', { driverId: driverSession.id }); toast('Corrida aceita! Siga a rota no mapa.'); refresh(); } catch (e) { toast(e.message); } };
window.advanceRide = async (id, a) => { try { await api(`/api/rides/${id}/advance`, 'POST', { action: a }); toast(a === 'complete' ? 'Corrida concluída. Valor abatido do crédito.' : 'Viagem iniciada.'); refresh(); } catch (e) { toast(e.message); } };
window.cancelRide = async id => { await api(`/api/rides/${id}/cancel`, 'POST', {}); toast('Corrida cancelada.'); refresh(); };

function renderAdmin() {
  const s = overview.stats;
  $('admin-stats').innerHTML = `Corridas: <b>${s.totalRides}</b> (${s.completedRides} concluídas) • Motoristas online: <b>${s.driversOnline}</b> • Aguardando aprovação: <b>${s.driversPending}</b><br>Total em corridas: <b>${BRL(s.totalFaresCents)}</b> • Recargas: <b>${BRL(s.totalRechargedCents)}</b> • Abatido do crédito: <b>${BRL(s.totalDebitedCents)}</b>`;
  $('admin-drivers').innerHTML = overview.drivers.map(d => `<div class="card"><b>${d.name}</b> <span class="pill ${d.status === 'approved' ? 'ok' : d.status === 'pending' ? 'pend' : 'bad'}">${d.status}</span><br>
    ${d.carModel} — ${d.plate} • ${d.phone}<br>CPF ${d.cpf} • CNH ${d.cnh}<br>Crédito ${BRL(d.creditCents)} • ${d.online ? 'online' : 'offline'}<br>
    ${d.photoUrl ? `<img class="doc" src="${d.photoUrl}" onclick="window.open(this.src)">` : ''}${d.crlvUrl ? `<img class="doc" src="${d.crlvUrl}" onclick="window.open(this.src)">` : ''}${d.carPhotoUrl ? `<img class="doc" src="${d.carPhotoUrl}" onclick="window.open(this.src)">` : ''}<small> (toque na foto para ampliar)</small><br>
    <div class="row"><button class="btn green" onclick="setDriverStatus(${d.id},'approved')">Aprovar</button><button class="btn ghost" onclick="setDriverStatus(${d.id},'pending')">Pendente</button><button class="btn red" onclick="setDriverStatus(${d.id},'blocked')">Bloquear</button></div></div>`).join('') || '<p class="mut">Nenhum motorista cadastrado.</p>';
  $('admin-passengers').innerHTML = overview.passengers.map(p => `<div class="card"><b>${p.name}</b> ${p.blocked ? '<span class="pill bad">bloqueado</span>' : '<span class="pill ok">ativo</span>'}<br>${p.phone} • CPF ${p.cpf}<br><button class="btn ${p.blocked ? 'green' : 'red'}" onclick="setPassengerBlocked(${p.id},${!p.blocked})">${p.blocked ? 'Desbloquear' : 'Bloquear'}</button></div>`).join('') || '<p class="mut">Nenhum passageiro cadastrado.</p>';
  $('admin-rides').innerHTML = overview.rides.slice(0, 10).map(r => { const p = overview.passengers.find(x => x.id === r.passengerId); const d = overview.drivers.find(x => x.id === r.driverId); return `<div class="card">#${r.id} — ${r.status} • ${BRL(r.fareCents)} • ${r.distanceKm.toFixed(1)} km<br>${p ? p.name : '?'} → ${d ? d.name : 'aguardando motorista'}</div>`; }).join('') || '<p class="mut">Nenhuma corrida ainda.</p>';
  $('admin-transactions').innerHTML = overview.transactions.slice(0, 10).map(t => { const d = overview.drivers.find(x => x.id === t.driverId); return `<div class="card">${t.kind === 'recharge' ? '➕' : '➖'} ${BRL(t.amountCents)} — ${d ? d.name : ''} — ${t.label}</div>`; }).join('') || '<p class="mut">Sem movimentações.</p>';
}
window.setDriverStatus = async (id, st) => { await api(`/api/drivers/${id}/status`, 'POST', { status: st }); toast('Motorista ' + st + '.'); refresh(); };
window.setPassengerBlocked = async (id, b) => { await api(`/api/passengers/${id}/block`, 'POST', { blocked: b }); toast(b ? 'Passageiro bloqueado.' : 'Passageiro desbloqueado.'); refresh(); };

// eventos
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
  role = b.dataset.role;
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  ['passenger', 'driver', 'admin'].forEach(r => $('panel-' + r).classList.toggle('hidden', r !== role));
  document.body.classList.toggle('driver-mode', role === 'driver' && !!driverSession);
  setMapTiles(role === 'driver' && !!driverSession);
  if (role === 'driver') { applyDriverAuth(); if (driverSession) startGps(); }
  refresh();
}));
$('handle').addEventListener('click', () => $('sheet').classList.toggle('open'));
$('btn-gps').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS não disponível neste aparelho.');
  navigator.geolocation.getCurrentPosition(p => {
    origin = { lat: p.coords.latitude, lng: p.coords.longitude, label: 'Minha localização' };
    map.setView([origin.lat, origin.lng], 15); drawPoints(); labelPoint('origin'); toast('Origem definida na sua localização.');
  }, () => toast('Permita o GPS para usar sua localização. Toque no mapa para marcar a origem.'));
});
$('btn-clear').addEventListener('click', () => { origin = dest = null; myRoute = null; if (routeLayer) map.removeLayer(routeLayer); drawPoints(); $('fare-box').classList.add('hidden'); $('btn-request').disabled = true; $('dest-input').value = ''; $('dest-suggest').classList.add('hidden'); });
// ---- busca de endereço no destino (digita, escolhe, vira o destino) ----
let destTimer = null;
$('dest-input').addEventListener('input', () => {
  const q = $('dest-input').value.trim();
  clearTimeout(destTimer);
  if (q.length < 3) { $('dest-suggest').classList.add('hidden'); return; }
  destTimer = setTimeout(async () => {
    try {
      const list = await geocode(q);
      const box = $('dest-suggest');
      if (!list.length) { box.innerHTML = '<div class="suggest-item">Nenhum endereço encontrado. Toque no mapa para marcar.</div>'; box.classList.remove('hidden'); return; }
      box.innerHTML = list.map((d, i) => `<div class="suggest-item" data-i="${i}">📍 ${shortAddr(d)}</div>`).join('');
      box.classList.remove('hidden');
      box.querySelectorAll('.suggest-item[data-i]').forEach(el => el.addEventListener('click', () => {
        const d = list[+el.dataset.i];
        dest = { lat: +d.lat, lng: +d.lon, label: shortAddr(d) };
        box.classList.add('hidden'); drawPoints();
        if (!origin) toast('Agora marque a origem: toque no mapa ou use o GPS.');
        else calcRoute();
      }));
    } catch (e) { /* sem internet: marca o destino tocando no mapa */ }
  }, 400);
});
$('dest-input').addEventListener('keydown', e => { if (e.key === 'Enter') { const first = $('dest-suggest').querySelector('.suggest-item[data-i]'); if (first) first.click(); } });
$('btn-request').addEventListener('click', async () => {
  const pid = +$('passenger-select').value;
  if (!pid) return toast('Escolha ou cadastre o passageiro.');
  if (!origin || !dest) return toast('Marque origem e destino no mapa.');
  try {
    const r = await api('/api/rides', 'POST', { passengerId: pid, fromLat: origin.lat, fromLng: origin.lng, toLat: dest.lat, toLng: dest.lng, fromLabel: origin.label, toLabel: dest.label, distanceKm: myRoute ? myRoute.distanceKm : undefined, payment: $('pay-method').value });
    activeRideId = r.id; toast(`Corrida #${r.id} pedida! ${BRL(r.fareCents)} — procurando motorista…`); refresh();
  } catch (e) { toast(e.message); }
});
$('btn-register-passenger').addEventListener('click', async () => {
  try {
    const p = await api('/api/passengers', 'POST', { name: $('p-name').value.trim(), cpf: $('p-cpf').value.trim(), phone: $('p-phone').value.trim(), photo: await fileToB64($('p-photo').files[0]) });
    toast('Passageiro ' + p.name + ' cadastrado!'); $('passenger-select').value = p.id; refresh();
  } catch (e) { toast(e.message); }
});
$('btn-show-register').addEventListener('click', () => {
  const box = $('register-passenger'); box.classList.toggle('hidden');
  $('btn-show-register').textContent = box.classList.contains('hidden') ? 'Ainda não tem conta? Cadastre-se' : 'Fechar cadastro';
});
// ---- login / cadastro do motorista ----
document.querySelectorAll('.auth-tab').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.auth-tab').forEach(x => x.classList.toggle('on', x === b));
  $('auth-login').classList.toggle('hidden', b.dataset.auth !== 'login');
  $('auth-register').classList.toggle('hidden', b.dataset.auth !== 'register');
  $('auth-setup').classList.add('hidden');
}));
$('link-setup-login').addEventListener('click', e => { e.preventDefault(); $('auth-login').classList.add('hidden'); $('auth-register').classList.add('hidden'); $('auth-setup').classList.remove('hidden'); });
$('link-back-login').addEventListener('click', e => { e.preventDefault(); $('auth-setup').classList.add('hidden'); $('auth-login').classList.remove('hidden'); });
$('btn-driver-login').addEventListener('click', async () => {
  unlockAudio();
  try {
    const d = await api('/api/drivers/login', 'POST', { login: $('a-login').value.trim(), password: $('a-pass').value });
    saveDriverSession(d); toast('Bem-vindo, ' + d.name + '!'); applyDriverAuth(); startGps(); refresh();
  } catch (e) { toast(e.message); }
});
$('btn-setup-login').addEventListener('click', async () => {
  unlockAudio();
  try {
    const d = await api('/api/drivers/setup-login', 'POST', { phone: $('s-phone').value.trim(), cpf: $('s-cpf').value.trim(), email: $('s-email').value.trim(), password: $('s-pass').value });
    saveDriverSession(d); toast('Senha criada! Bem-vindo, ' + d.name + '!'); applyDriverAuth(); startGps(); refresh();
  } catch (e) { toast(e.message); }
});
$('btn-register-driver').addEventListener('click', async () => {
  unlockAudio();
  try {
    const d = await api('/api/drivers', 'POST', { name: $('d-name').value.trim(), email: $('d-email').value.trim(), password: $('d-password').value, phone: $('d-phone').value.trim(), carModel: $('d-car').value.trim(), plate: $('d-plate').value.trim().toUpperCase(), cpf: $('d-cpf').value.trim(), cnh: $('d-cnh').value.trim(), photo: await fileToB64($('d-photo').files[0]), crlv: await fileToB64($('d-crlv').files[0]), carPhoto: await fileToB64($('d-carphoto').files[0]) });
    saveDriverSession(d); toast('Motorista cadastrado! Aguardando aprovação do admin.'); applyDriverAuth(); refresh();
  } catch (e) { toast(e.message); }
});
// ---- motorista logado: online/offline, recarga, navegação, menu ----
$('driver-online-toggle').addEventListener('click', async () => {
  unlockAudio();
  if (!driverSession) return;
  const d = sessionDriver(); if (!d) return;
  const online = !d.online;
  try {
    await api(`/api/drivers/${d.id}/online`, 'POST', { online });
    toast(online ? 'Você está online!' : 'Você está offline.'); if (online) startGps(); else stopGps(); refresh();
  } catch (e) { toast(e.message); }
});
$('btn-recharge').addEventListener('click', async () => {
  if (!driverSession) return toast('Entre com sua conta de motorista.');
  const v = parseFloat($('credit-amount').value);
  if (!v || v <= 0) return toast('Informe o valor da recarga.');
  try { await api(`/api/drivers/${driverSession.id}/credit`, 'POST', { amountCents: Math.round(v * 100) }); toast(`Recarga de ${BRL(Math.round(v * 100))} registrada via Pix.`); refresh(); } catch (e) { toast(e.message); }
});
document.querySelectorAll('.driver-nav button').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.nav === 'menu') { $('driver-menu').classList.remove('hidden'); return; }
  showDriverView(b.dataset.nav);
}));
document.querySelectorAll('#driver-menu .menu-item[data-view]').forEach(b => b.addEventListener('click', () => showDriverView(b.dataset.view)));
$('btn-menu-close').addEventListener('click', () => $('driver-menu').classList.add('hidden'));
$('btn-driver-home-icon').addEventListener('click', () => showDriverView('home'));
$('btn-recenter').addEventListener('click', () => {
  followMe = true;
  if (lastPos) { map.setView([lastPos.lat, lastPos.lng], 16); centeredOnce = true; }
  else if (driverSession) { startGps(); toast('Buscando sua localização…'); }
});
$('btn-driver-search').addEventListener('click', () => { toast('Busca: digite um endereço na aba Passageiro para ver a rota.'); });
$('btn-driver-logout').addEventListener('click', () => { stopGps(); clearDriverSession(); applyDriverAuth(); toast('Você saiu da conta de motorista.'); });
$('btn-share-invite').addEventListener('click', () => {
  const txt = $('invite-text').textContent;
  if (navigator.share) navigator.share({ title: 'Dirija com o Via', text: txt }).catch(() => {});
  else navigator.clipboard.writeText(txt).then(() => toast('Convite copiado.'));
});
$('btn-tariff').addEventListener('click', async () => {
  const b = parseFloat($('tariff-base').value), k = parseFloat($('tariff-km').value);
  await api('/api/settings/tariff', 'POST', { baseCents: Math.round(b * 100), perKmCents: Math.round(k * 100) });
  toast('Tarifa atualizada.'); refresh();
});
// ---- GPS do motorista no mapa (estilo Uber Driver): ponto azul, centraliza e acompanha ----
function showMyPosition(lat, lng, acc) {
  lastPos = { lat, lng };
  const icon = L.divIcon({ html: '<div class="gps-dot"></div>', className: '', iconSize: [20, 20], iconAnchor: [10, 10] });
  if (!myPosMarker) {
    myPosMarker = L.marker([lat, lng], { icon }).addTo(map).bindPopup('Você está aqui');
    if (acc) myPosCircle = L.circle([lat, lng], { radius: acc, color: '#2563eb', weight: 1, fillColor: '#2563eb', fillOpacity: 0.12 }).addTo(map);
  } else {
    myPosMarker.setLatLng([lat, lng]);
    if (myPosCircle) myPosCircle.setLatLng([lat, lng]).setRadius(acc || 50);
  }
  if (!centeredOnce) { map.setView([lat, lng], 16); centeredOnce = true; }
  else if (followMe) { map.panTo([lat, lng]); }
}
function clearRideRoute() { if (myRideRoute) { map.removeLayer(myRideRoute); myRideRoute = null; } rideRouteKey = null; }
// Linha TRACEJADA do embarque até o desembarque na corrida ativa do motorista.
async function drawRideRoute(ride) {
  const key = ride.id + ':' + ride.status;
  if (key === rideRouteKey) return;
  rideRouteKey = key;
  clearRideRoute(); rideRouteKey = key;
  try {
    const r = await api(`/api/route?fromLat=${ride.fromLat}&fromLng=${ride.fromLng}&toLat=${ride.toLat}&toLng=${ride.toLng}`);
    myRideRoute = L.geoJSON(r.geometry, { style: { color: '#16a34a', weight: 5, dashArray: '10 8' } }).addTo(map);
    map.fitBounds(myRideRoute.getBounds().pad(0.2));
  } catch (e) { /* sem conexão com o roteador: mantém só os marcadores */ }
}
// ---- toque de oferta estilo Uber Driver: som + vibração quando chega corrida ----
let audioCtx = null;
function unlockAudio() { try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) {} }
function beep(freq, t0, dur) { if (!audioCtx) return; const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.type = 'sine'; o.frequency.value = freq; g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur); o.connect(g).connect(audioCtx.destination); o.start(t0); o.stop(t0 + dur + 0.05); }
function ringOffer() {
  unlockAudio();
  if (navigator.vibrate) navigator.vibrate([350, 150, 350, 150, 500]);
  if (!audioCtx) return;
  const play = t0 => [0, 0.35, 0.7].forEach((dd, i) => beep(i === 2 ? 880 : 660, t0 + dd, 0.28));
  play(audioCtx.currentTime + 0.05);
  setTimeout(() => { if (audioCtx) play(audioCtx.currentTime + 0.05); }, 1300);
}
function startGps() {
  const id = driverSession ? driverSession.id : null; if (!id || !navigator.geolocation || watchId !== null) return;
  const send = p => { showMyPosition(p.coords.latitude, p.coords.longitude, p.coords.accuracy); api(`/api/drivers/${id}/location`, 'POST', { lat: p.coords.latitude, lng: p.coords.longitude }).catch(() => {}); };
  watchId = navigator.geolocation.watchPosition(send, () => toast('GPS negado: permita a localização para ver você no mapa.'), { enableHighAccuracy: true });
  navigator.geolocation.getCurrentPosition(send, () => {});
}
function stopGps() { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
loadDriverSession();
initMap();
if (role === 'driver') applyDriverAuth();
refresh();
setInterval(() => { const sd = driverSession ? sessionDriver() : null; if (activeRideId || role === 'passenger' || (sd && sd.online)) refresh(); }, 4000);
setInterval(refresh, 15000);

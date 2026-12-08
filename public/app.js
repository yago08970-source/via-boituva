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

let map, originMarker, destMarker, routeLayer, driverMarker, myRideRoute;
let overview = null, role = 'passenger';
let origin = null, dest = null, myRoute = null, activeRideId = null, watchId = null;

function initMap() {
  map = L.map('map').setView(BOITUVA, 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  map.on('click', async e => {
    if (role !== 'passenger') return;
    if (!origin || (origin && dest)) { origin = { lat: e.latlng.lat, lng: e.latlng.lng, label: 'Origem no mapa' }; dest = null; myRoute = null; }
    else dest = { lat: e.latlng.lat, lng: e.latlng.lng, label: 'Destino no mapa' };
    drawPoints();
    if (origin && dest) await calcRoute();
  });
}
function drawPoints() {
  [originMarker, destMarker].forEach(m => m && map.removeLayer(m));
  if (origin) originMarker = L.marker([origin.lat, origin.lng]).addTo(map).bindPopup('Origem').openPopup();
  if (dest) destMarker = L.marker([dest.lat, dest.lng]).addTo(map).bindPopup('Destino').openPopup();
}
async function calcRoute() {
  try {
    const r = await api(`/api/route?fromLat=${origin.lat}&fromLng=${origin.lng}&toLat=${dest.lat}&toLng=${dest.lng}`);
    myRoute = r;
    if (routeLayer) map.removeLayer(routeLayer);
    routeLayer = L.geoJSON(r.geometry, { style: { color: '#16a34a', weight: 5 } }).addTo(map);
    map.fitBounds(routeLayer.getBounds().pad(0.2));
    $('fare-box').classList.remove('hidden');
    $('fare-value').textContent = BRL(r.fareCents);
    $('fare-detail').textContent = `${r.distanceKm.toFixed(1)} km • cerca de ${r.durationMin} min • Pix ou dinheiro`;
    $('route-source').textContent = r.source === 'osrm' ? 'Rota de rua real (OpenStreetMap)' : 'Rota estimada (sem conexão com o roteador no momento)';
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
  // selects
  const ps = $('passenger-select'), curP = ps.value;
  ps.innerHTML = '<option value="">— cadastre-se abaixo ou escolha —</option>' +
    overview.passengers.map(p => `<option value="${p.id}" ${p.blocked ? 'disabled' : ''}>${p.name} ${p.blocked ? '(bloqueado)' : ''}</option>`).join('');
  ps.value = curP;
  const ds = $('driver-select'), curD = ds.value;
  ds.innerHTML = '<option value="">— cadastre-se abaixo ou escolha —</option>' +
    overview.drivers.map(d => `<option value="${d.id}">${d.name} — ${d.carModel} (${d.status})</option>`).join('');
  ds.value = curD;
  $('tariff-base').value = (overview.settings.baseCents / 100).toFixed(2);
  $('tariff-km').value = (overview.settings.perKmCents / 100).toFixed(2);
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

function renderDriverPanel() {
  const d = overview.drivers.find(x => x.id === +$('driver-select').value);
  if (!d) { $('driver-card').classList.add('hidden'); $('driver-earnings').innerHTML = ''; $('waiting-rides').innerHTML = '<p class="mut">Nenhuma corrida esperando no momento.</p>'; $('driver-ride').innerHTML = '<p class="mut">Nenhuma corrida em andamento.</p>'; return; }
  const el = $('driver-card'); el.classList.remove('hidden');
  const ganho = overview.rides.filter(r => r.driverId === d.id && r.status === 'completed').reduce((s, r) => s + r.fareCents, 0);
  el.innerHTML = `<b>${d.name}</b> <span class="pill ${d.status === 'approved' ? 'ok' : d.status === 'pending' ? 'pend' : 'bad'}">${d.status === 'approved' ? 'aprovado' : d.status === 'pending' ? 'aguardando aprovação' : 'bloqueado'}</span><br>
  ${d.carModel} — placa ${d.plate} • ${d.online ? '🟢 online' : '⚪ offline'}<br>Crédito: <b>${BRL(d.creditCents)}</b>`;
  $('driver-earnings').innerHTML = `<div class="card">Ganho em corridas concluídas: <b>${BRL(ganho)}</b><br>` +
    overview.transactions.filter(t => t.driverId === d.id).slice(0, 10).map(t => `${t.kind === 'recharge' ? '➕ Recarga' : '➖ Abatimento'} ${BRL(t.amountCents)} — ${t.label}`).join('<br>') + '</div>';
  const waiting = overview.rides.filter(r => r.status === 'searching');
  $('waiting-rides').innerHTML = waiting.length ? waiting.map(r => {
    const p = overview.passengers.find(x => x.id === r.passengerId);
    return `<div class="card"><b>Corrida #${r.id}</b> — ${p ? p.name : 'Passageiro'} • ${r.distanceKm.toFixed(1)} km • <b>${BRL(r.fareCents)}</b><br>${r.fromLabel || 'Origem'} → ${r.toLabel || 'Destino'}<br><button class="btn green" onclick="acceptRide(${r.id})">Aceitar corrida</button></div>`;
  }).join('') : '<p class="mut">Nenhuma corrida esperando no momento.</p>';
  const mine = overview.rides.filter(r => r.driverId === d.id && ['accepted', 'started'].includes(r.status)).sort((a, b) => b.id - a.id)[0];
  $('driver-ride').innerHTML = mine ? `<div class="card"><b>Corrida #${mine.id} — ${mine.status === 'accepted' ? 'a caminho do passageiro' : 'em andamento'}</b><br>${BRL(mine.fareCents)} • ${(mine.payment === 'pix' ? 'Pix' : 'Dinheiro')}<br>
    <button class="btn green" onclick="advanceRide(${mine.id},'${mine.status === 'accepted' ? 'start' : 'complete'}')">${mine.status === 'accepted' ? 'Iniciar viagem' : 'Concluir — abater do crédito'}</button>
    <button class="btn ghost" onclick="cancelRide(${mine.id})">Cancelar</button></div>` : '<p class="mut">Nenhuma corrida em andamento.</p>';
}
window.acceptRide = async id => { try { await api(`/api/rides/${id}/accept`, 'POST', { driverId: +$('driver-select').value }); toast('Corrida aceita! Siga a rota no mapa.'); refresh(); } catch (e) { toast(e.message); } };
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
  if (role === 'driver' && $('driver-select').value) startGps();
  refresh();
}));
$('handle').addEventListener('click', () => $('sheet').classList.toggle('open'));
$('btn-gps').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS não disponível neste aparelho.');
  navigator.geolocation.getCurrentPosition(p => {
    origin = { lat: p.coords.latitude, lng: p.coords.longitude, label: 'Minha localização' };
    map.setView([origin.lat, origin.lng], 15); drawPoints(); toast('Origem definida na sua localização.');
  }, () => toast('Permita o GPS para usar sua localização. Toque no mapa para marcar a origem.'));
});
$('btn-clear').addEventListener('click', () => { origin = dest = null; myRoute = null; if (routeLayer) map.removeLayer(routeLayer); drawPoints(); $('fare-box').classList.add('hidden'); $('btn-request').disabled = true; });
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
$('btn-register-driver').addEventListener('click', async () => {
  try {
    const d = await api('/api/drivers', 'POST', { name: $('d-name').value.trim(), phone: $('d-phone').value.trim(), carModel: $('d-car').value.trim(), plate: $('d-plate').value.trim().toUpperCase(), cpf: $('d-cpf').value.trim(), cnh: $('d-cnh').value.trim(), photo: await fileToB64($('d-photo').files[0]), crlv: await fileToB64($('d-crlv').files[0]), carPhoto: await fileToB64($('d-carphoto').files[0]) });
    toast('Motorista cadastrado! Aguardando aprovação do admin.'); $('driver-select').value = d.id; refresh();
  } catch (e) { toast(e.message); }
});
$('btn-online').addEventListener('click', async () => { const id = +$('driver-select').value; if (!id) return toast('Escolha o motorista.'); try { await api(`/api/drivers/${id}/online`, 'POST', { online: true }); toast('Você está online!'); startGps(); refresh(); } catch (e) { toast(e.message); } });
$('btn-offline').addEventListener('click', async () => { const id = +$('driver-select').value; if (!id) return; stopGps(); await api(`/api/drivers/${id}/online`, 'POST', { online: false }); toast('Offline.'); refresh(); });
$('btn-recharge').addEventListener('click', async () => {
  const id = +$('driver-select').value; const v = parseFloat($('credit-amount').value);
  if (!id) return toast('Escolha o motorista.'); if (!v || v <= 0) return toast('Informe o valor da recarga.');
  try { await api(`/api/drivers/${id}/credit`, 'POST', { amountCents: Math.round(v * 100) }); toast(`Recarga de ${BRL(Math.round(v * 100))} registrada via Pix.`); refresh(); } catch (e) { toast(e.message); }
});
$('btn-tariff').addEventListener('click', async () => {
  const b = parseFloat($('tariff-base').value), k = parseFloat($('tariff-km').value);
  await api('/api/settings/tariff', 'POST', { baseCents: Math.round(b * 100), perKmCents: Math.round(k * 100) });
  toast('Tarifa atualizada.'); refresh();
});
function startGps() {
  const id = +$('driver-select').value; if (!id || !navigator.geolocation || watchId !== null) return;
  const send = p => api(`/api/drivers/${id}/location`, 'POST', { lat: p.coords.latitude, lng: p.coords.longitude }).catch(() => {});
  watchId = navigator.geolocation.watchPosition(send, () => toast('GPS negado: use o seletor de posição no mapa (teste).'), { enableHighAccuracy: true });
  navigator.geolocation.getCurrentPosition(send, () => {});
}
function stopGps() { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
initMap();
refresh();
setInterval(() => { if (activeRideId || role === 'passenger') refresh(); }, 4000);
setInterval(refresh, 15000);

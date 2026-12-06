{
'use strict';

/* ---------- pomocníci ---------- */
const cfg = window.SPICY_CONFIG || {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDate = s => { if (!s) return ''; const [y, m, d] = s.slice(0, 10).split('-'); return `${+d}. ${+m}. ${y}`; };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function setSync(state) { $('#sync').className = 'sync ' + (state || ''); }

/* Dialog místo alert/confirm/prompt */
function ask({ title, text = '', input = null, ok = 'OK', danger = false }) {
  return new Promise(resolve => {
    const d = $('#dialog'), inp = $('#dlgInput'), okBtn = $('#dlgOk');
    $('#dlgTitle').textContent = title;
    $('#dlgText').textContent = text;
    $('#dlgText').hidden = !text;
    inp.hidden = input === null;
    inp.value = input ?? '';
    okBtn.textContent = ok;
    okBtn.className = 'btn ' + (danger ? 'danger' : 'primary');
    d.hidden = false;
    if (input !== null) setTimeout(() => inp.focus(), 50);
    const done = val => { d.hidden = true; okBtn.onclick = null; $('#dlgCancel').onclick = null; inp.onkeydown = null; resolve(val); };
    okBtn.onclick = () => done(input !== null ? inp.value.trim() : true);
    $('#dlgCancel').onclick = () => done(input !== null ? null : false);
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); } };
  });
}

/* ---------- konfigurace ---------- */
if (!window.supabase || !cfg.supabaseUrl || /TVOJE|TVUJ/.test(cfg.supabaseUrl + cfg.supabaseAnonKey)) {
  $('#setup').hidden = false;
  throw new Error('spicybckt: chybí config.js');
}
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

/* ---------- stav ---------- */
const S = {
  me: null, started: false,
  places: [], ratings: [], comments: [], photos: [], profiles: {}, bucket: [],
  bFilter: 'all', sortRev: false, placeCtx: null,
  urls: new Map(),
  mapFilter: 'all', listFilter: 'all', sort: 'new', q: '',
  openId: null, placing: false, pendingFiles: [], lbPhoto: null, fitted: false, urlsAt: 0
};
let map, markerLayer, channel;

/* ---------- přihlášení ---------- */
const authMsg = m => { $('#authMsg').textContent = m; };
const czAuthError = e => {
  const m = (e && e.message) || '';
  if (/Invalid login/i.test(m)) return 'Špatný e-mail nebo heslo.';
  if (/not confirmed/i.test(m)) return 'Nejdřív potvrď e-mail přes odkaz, který ti přišel.';
  if (/Signups not allowed|signup.*disabled/i.test(m)) return 'Registrace nových účtů je vypnutá.';
  if (/already registered/i.test(m)) return 'Tenhle e-mail už účet má, zkus se přihlásit.';
  if (/at least 6/i.test(m)) return 'Heslo musí mít aspoň 6 znaků.';
  return m || 'Něco se pokazilo, zkus to znovu.';
};

$('#authForm').addEventListener('submit', async e => {
  e.preventDefault();
  authMsg('Přihlašuji…');
  const { error } = await sb.auth.signInWithPassword({ email: $('#authEmail').value.trim(), password: $('#authPass').value });
  authMsg(error ? czAuthError(error) : '');
});

$('#authSignup').addEventListener('click', async () => {
  const email = $('#authEmail').value.trim(), password = $('#authPass').value;
  if (!email || password.length < 6) { authMsg('Vyplň e-mail a heslo (aspoň 6 znaků).'); return; }
  authMsg('Vytvářím účet…');
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) { authMsg(czAuthError(error)); return; }
  if (!data.session) authMsg('Hotovo. Potvrď e-mail přes odkaz ve schránce a pak se tu přihlas.');
});

sb.auth.onAuthStateChange((event, session) => {
  if (session && session.user) {
    S.me = session.user;
    if (!S.started) start();
  } else {
    S.me = null; S.started = false;
    $('#app').hidden = true; $('#denied').hidden = true; $('#lock').hidden = true;
    $('#auth').hidden = false;
  }
});

/* ---------- start ---------- */

async function start() {
  S.started = true;
  $('#auth').hidden = true;
  $('#app').hidden = false;
  const mem = await sb.from('members').select('user_id').eq('user_id', S.me.id);
  if (!mem.error && (!mem.data || !mem.data.length)) {
    $('#app').hidden = true;
    $('#denied').hidden = false;
    return;
  }
  if (hasPin()) lock();
  if (!map) initMap();
  setTimeout(() => map.invalidateSize(), 50);
  await loadAll();
  await ensureProfile();
  if (!channel) {
    channel = sb.channel('spicy-sync')
      .on('postgres_changes', { event: '*', schema: 'public' }, debounce(loadAll, 400))
      .subscribe(st => setSync(st === 'SUBSCRIBED' ? 'ok' : ''));
  }
}

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!S.me || !S.started) return;
  if (hasPin() && Date.now() - hiddenAt > 60 * 1000) lock();
  loadAll();
});

/* ---------- PIN ---------- */
const pinKey = () => 'spicy-pin-' + (S.me ? S.me.id : '');
const hasPin = () => { try { return !!localStorage.getItem(pinKey()); } catch { return false; } };
async function hashPin(pin) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('spicybckt:' + S.me.id + ':' + pin));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
let pinEntry = '', pinMode = 'unlock', pinFirst = '';
function drawDots() { $$('#pinDots i').forEach((d, i) => d.classList.toggle('on', i < pinEntry.length)); }
function lock(mode = 'unlock') {
  pinMode = mode; pinEntry = ''; pinFirst = '';
  $('#lockMsg').textContent = mode === 'set' ? 'Zvol nový PIN (4 číslice)' : 'Zadej PIN';
  $('#lockForgot').hidden = mode === 'set';
  drawDots();
  $('#lock').hidden = false;
}
function badPin(msg) {
  const d = $('#pinDots');
  d.classList.remove('bad'); void d.offsetWidth; d.classList.add('bad');
  $('#lockMsg').textContent = msg;
  pinEntry = ''; drawDots();
}
async function pinComplete() {
  if (pinMode === 'unlock') {
    let stored = null;
    try { stored = localStorage.getItem(pinKey()); } catch {}
    if (stored === await hashPin(pinEntry)) { $('#lock').hidden = true; pinEntry = ''; drawDots(); }
    else badPin('Špatný PIN, zkus to znovu');
  } else if (!pinFirst) {
    pinFirst = pinEntry; pinEntry = ''; drawDots();
    $('#lockMsg').textContent = 'Zadej PIN ještě jednou';
  } else if (pinFirst === pinEntry) {
    try { localStorage.setItem(pinKey(), await hashPin(pinEntry)); } catch {}
    $('#lock').hidden = true; pinEntry = ''; drawDots();
    renderMe();
    toast('PIN nastaven');
  } else { pinFirst = ''; badPin('PINy se neshodují, zvol nový'); }
}
let pinBusy = false;
$('#keypad').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || pinBusy) return;
  if (b.dataset.k === 'del') pinEntry = pinEntry.slice(0, -1);
  else if (pinEntry.length < 4) pinEntry += b.textContent;
  drawDots();
  if (pinEntry.length === 4) { pinBusy = true; try { await pinComplete(); } finally { pinBusy = false; } }
});
$('#lockForgot').addEventListener('click', async () => {
  try { localStorage.removeItem(pinKey()); } catch {}
  $('#lock').hidden = true;
  await sb.auth.signOut();
  toast('Přihlas se heslem, PIN je zrušený');
});
$('#deniedLogout').addEventListener('click', () => sb.auth.signOut());

async function loadAll() {
  setSync('busy');
  const q = t => sb.from(t).select('*');
  const [pl, ra, co, ph, pr, bu] = await Promise.all([
    q('places').order('created_at', { ascending: false }), q('ratings'),
    q('comments').order('created_at'), q('photos').order('created_at'), q('profiles'),
    q('bucket_items').order('created_at', { ascending: false })
  ]);
  const err = [pl, ra, co, ph, pr, bu].find(r => r.error);
  if (err) { setSync(''); toast('Nepodařilo se načíst data: ' + err.error.message); return; }
  S.places = pl.data; S.ratings = ra.data; S.comments = co.data; S.photos = ph.data;
  S.profiles = Object.fromEntries(pr.data.map(p => [p.id, p]));
  S.bucket = bu.data;
  await refreshUrls();
  setSync('ok');
  render();
}

async function refreshUrls() {
  if (Date.now() - S.urlsAt > 1000 * 60 * 10) { S.urls.clear(); S.urlsAt = Date.now(); }
  const missing = S.photos.map(p => p.path).filter(p => !S.urls.has(p));
  if (!missing.length) return;
  const { data, error } = await sb.storage.from('photos').createSignedUrls(missing, 60 * 15);
  if (error || !data) return;
  data.forEach(d => { if (d.signedUrl) S.urls.set(d.path, d.signedUrl); });
}

async function ensureProfile() {
  if (S.profiles[S.me.id] && S.profiles[S.me.id].display_name) return;
  // ověř přímo v databázi, ať se neptáme znovu kvůli nenačteným datům
  const { data, error } = await sb.from('profiles').select('id, display_name').eq('id', S.me.id).maybeSingle();
  if (error) return;
  if (data && data.display_name) { S.profiles[S.me.id] = data; renderMe(); return; }
  const name = await ask({ title: 'Jak ti máme říkat?', text: 'Jméno se ukáže u tvých hodnocení a komentářů.', input: '', ok: 'Uložit' });
  await saveName(name || S.me.email.split('@')[0]);
}

async function saveName(name) {
  const { error } = await sb.from('profiles').upsert({ id: S.me.id, display_name: name.slice(0, 40) });
  if (error) toast('Jméno se neuložilo: ' + error.message);
  await loadAll();
}

/* ---------- výpočty ---------- */
const nameOf = id => (S.profiles[id] && S.profiles[id].display_name) || 'Někdo';
const people = () => {
  const ids = new Set(Object.keys(S.profiles));
  ids.add(S.me.id);
  return [S.me.id, ...[...ids].filter(i => i !== S.me.id)];
};
const ratingsOf = pid => S.ratings.filter(r => r.place_id === pid);
const avgOf = pid => {
  const r = ratingsOf(pid);
  return r.length ? Math.round(r.reduce((a, b) => a + b.score, 0) / r.length * 10) / 10 : null;
};
const photosOf = pid => S.photos.filter(p => p.place_id === pid);
const placeById = id => S.places.find(p => p.id === id);
const TAG_ORDER = ['memory', 'date', 'restaurant', 'spicy', 'wish'];
const TAG_COLOR = { memory: '#d81b4a', date: '#22a35f', restaurant: '#2a7de1', spicy: '#ff5e1a' };
const tagsOf = p => (p.tags && p.tags.length) ? TAG_ORDER.filter(t => p.tags.includes(t)) : [p.kind];
const hasTag = (p, t) => tagsOf(p).includes(t);
const primaryOf = tags => tags.includes('wish') ? 'wish' : (TAG_ORDER.find(t => tags.includes(t)) || 'memory');
const matches = (p, f) => f === 'all' || hasTag(p, f);
const KIND_LABEL = { memory: 'Vzpomínka', date: 'Date', restaurant: 'Restaurace', spicy: 'Spicy time', wish: 'Chceme jet' };
const kindLabel = k => KIND_LABEL[k] || 'Vzpomínka';
const kindClass = k => ['wish', 'date', 'restaurant', 'spicy'].includes(k) ? k : '';
const canHaveRestaurant = p => !hasTag(p, 'restaurant') && ['memory', 'date', 'spicy'].some(t => hasTag(p, t));
const badgesOf = p => tagsOf(p).map(t => `<span class="badge ${kindClass(t)}">${kindLabel(t)}</span>`).join(' ');
const labelsOf = p => tagsOf(p).map(kindLabel).join(' + ');
// po návštěvě: z „Chceme jet“ se stane vzpomínka (ostatní označení zůstanou)
const visitedTags = p => { const t = tagsOf(p).filter(x => x !== 'wish'); return t.length ? t : ['memory']; };

/* ---------- mapa ---------- */
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([50.0755, 14.4378], 12);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  map.on('click', e => { if (S.placing) newPlace(e.latlng); });
}

function pinHtml(p, avg) {
  const tags = tagsOf(p);
  const cols = tags.filter(t => t !== 'wish').map(t => TAG_COLOR[t]);
  const num = avg !== null ? esc(Math.round(avg)) : '';
  // víc označení = špendlík rozdělený na barevné pruhy
  const stripes = cols.length > 1
    ? 'linear-gradient(135deg,' + cols.map((c, i) => `${c} ${Math.round(i / cols.length * 100)}% ${Math.round((i + 1) / cols.length * 100)}%`).join(',') + ')'
    : '';
  if (tags.includes('wish')) {
    const dot = cols.length ? (stripes || cols[0]) : '';
    return `<div class="pin wish"><span ${dot ? `style="--dot:${dot}"` : ''} class="${dot ? 'dotc' : ''}">${num}</span></div>`;
  }
  if (cols.length > 1) return `<div class="pin multi" style="background:${stripes}"><span>${num}</span></div>`;
  return `<div class="pin ${kindClass(tags[0])}"><span>${num}</span></div>`;
}

function pinIcon(p) {
  const avg = avgOf(p.id);
  return L.divIcon({
    className: 'pin-wrap',
    html: pinHtml(p, avg),
    iconSize: [32, 40], iconAnchor: [16, 38]
  });
}

function renderMarkers() {
  markerLayer.clearLayers();
  const shown = S.places.filter(p => matches(p, S.mapFilter));
  shown.forEach(p => {
    L.marker([p.lat, p.lng], { icon: pinIcon(p), title: p.title }).on('click', () => openDetail(p.id)).addTo(markerLayer);
  });
  if (!S.fitted && S.places.length) {
    S.fitted = true;
    const b = L.latLngBounds(S.places.map(p => [p.lat, p.lng]));
    map.fitBounds(b.pad(0.2), { maxZoom: 14 });
  }
}

function setPlacing(on, ctx = null) {
  S.placing = on;
  if (on) S.placeCtx = ctx;
  $('#placeBar p').innerHTML = ctx && ctx.title
    ? '<b>Klepni do mapy</b>, kde je „' + esc(ctx.title) + '“, nebo:'
    : '<b>Klepni do mapy</b>, kam dát špendlík, nebo:';
  $('#placeBar').hidden = !on;
  $('#fab').hidden = on;
  $('#view-map').classList.toggle('map-placing', on);
  if (!on) { $('#searchResults').innerHTML = ''; $('#searchInput').value = ''; S.pendingFiles = []; S.placeCtx = null; }
}

$('#fab').addEventListener('click', () => setPlacing(true));

$('#searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  if (!q) return;
  const ul = $('#searchResults');
  ul.innerHTML = '<li class="muted" style="padding:8px 4px">Hledám…</li>';
  try {
    const c = map.getCenter();
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=cs&q=${encodeURIComponent(q)}&viewbox=${c.lng - 3},${c.lat + 2},${c.lng + 3},${c.lat - 2}`;
    const res = await (await fetch(url)).json();
    if (!res.length) { ul.innerHTML = '<li class="muted" style="padding:8px 4px">Nic jsem nenašel.</li>'; return; }
    ul.innerHTML = res.map((r, i) => `<li><button data-i="${i}">${esc(r.display_name)}</button></li>`).join('');
    $$('button', ul).forEach(b => b.addEventListener('click', () => {
      const r = res[+b.dataset.i];
      const ll = L.latLng(+r.lat, +r.lon);
      map.setView(ll, 16);
      newPlace(ll, r.name || r.display_name.split(',')[0]);
    }));
  } catch (err) {
    ul.innerHTML = '<li class="muted" style="padding:8px 4px">Hledání teď nefunguje.</li>';
  }
});

async function reverseName(ll) {
  try {
    const r = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=cs&lat=${ll.lat}&lon=${ll.lng}`)).json();
    if (!r || !r.address) return '';
    const a = r.address;
    return r.name || [a.road, a.house_number].filter(Boolean).join(' ') || a.suburb || a.village || a.town || a.city || '';
  } catch { return ''; }
}

/* ---------- výsuvný panel ---------- */
function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
}
function closeSheet() {
  $('#sheet').hidden = true;
  S.openId = null;
  S.pendingFiles = [];
  S.placeCtx = null;
}

/* Nové / upravit místo */
function placeForm(p, suggested = '', kindDefault = 'memory') {
  const sel = p ? tagsOf(p) : [kindDefault];
  const kind = sel.includes('wish') ? 'wish' : sel[0];
  return `
  <div class="sh-head"><h2>${p ? 'Upravit místo' : 'Nový špendlík'}</h2><button class="close" data-act="closeSheet" aria-label="Zavřít">×</button></div>
  <form class="form" id="placeForm">
    <p class="muted" style="margin:0;font-size:14px">Můžeš vybrat i víc označení najednou.</p>
    <div class="seg" role="group">
      <button type="button" class="${sel.includes('memory') ? 'on' : ''}" data-kind="memory">Byli jsme tu</button>
      <button type="button" class="${sel.includes('date') ? 'on' : ''}" data-kind="date">Date</button>
      <button type="button" class="${sel.includes('restaurant') ? 'on' : ''}" data-kind="restaurant">Restaurace</button>
      <button type="button" class="${sel.includes('spicy') ? 'on' : ''}" data-kind="spicy">Spicy time</button>
      <button type="button" class="${sel.includes('wish') ? 'on' : ''}" data-kind="wish">Chceme jet</button>
    </div>
    <label>Název<input id="fTitle" required maxlength="80" value="${esc(p ? p.title : suggested)}" placeholder="Např. Vyhlídka nad Vltavou"></label>
    <label id="fDateWrap" ${kind === 'wish' ? 'hidden' : ''}>Kdy<input id="fDate" type="date" value="${esc(p ? (p.visited_on || '') : todayStr())}"></label>
    ${!p && S.pendingFiles.length ? `<p class="muted">Přidá se ${S.pendingFiles.length} fotka.</p>` : ''}
    <button class="btn primary" type="submit">${p ? 'Uložit' : 'Přidat špendlík'}</button>
  </form>`;
}

function bindPlaceForm(onSave) {
  const form = $('#placeForm');
  const picked = () => $$('.seg .on', form).map(b => b.dataset.kind);
  $$('.seg button', form).forEach(b => b.addEventListener('click', () => {
    b.classList.toggle('on');
    if (!picked().length) b.classList.add('on'); // aspoň jedno označení
    $('#fDateWrap').hidden = picked().includes('wish');
  }));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const title = $('#fTitle').value.trim();
    if (!title) return;
    const btn = $('button[type=submit]', form);
    btn.disabled = true; btn.textContent = 'Ukládám…';
    const tags = TAG_ORDER.filter(t => picked().includes(t));
    const kind = primaryOf(tags);
    await onSave({ title, kind, tags, visited_on: kind === 'wish' ? null : ($('#fDate').value || null) });
    btn.disabled = false;
  });
}

async function newPlace(ll, suggested = '') {
  const files = S.pendingFiles.slice();
  const ctx = S.placeCtx || {};
  if (ctx.title && !suggested) suggested = ctx.title;
  S.placing = false;
  $('#placeBar').hidden = true; $('#fab').hidden = false;
  $('#view-map').classList.remove('map-placing');
  openSheet(placeForm(null, suggested, ctx.kind || 'memory'));
  if (!suggested) reverseName(ll).then(n => { const t = $('#fTitle'); if (t && !t.value && n) t.value = n; });
  bindPlaceForm(async vals => {
    const { data, error } = await sb.from('places').insert({ ...vals, lat: ll.lat, lng: ll.lng }).select().single();
    if (error) { toast('Neuložilo se: ' + error.message); return; }
    S.pendingFiles = [];
    S.placeCtx = null;
    S.places.unshift(data);
    renderMarkers();
    if (ctx.linkBucketId) await sb.from('bucket_items').update({ place_id: data.id }).eq('id', ctx.linkBucketId);
    if (ctx.linkRestaurantFor) await sb.from('places').update({ restaurant_id: data.id }).eq('id', ctx.linkRestaurantFor);
    if (files.length) await uploadPhotos(data.id, files);
    await loadAll();
    openDetail(ctx.linkRestaurantFor || data.id);
    toast('Špendlík přidán');
  });
}

/* Detail */
function openDetail(id) {
  S.openId = id;
  renderDetail();
}

function renderDetail() {
  const p = placeById(S.openId);
  if (!p) { closeSheet(); return; }
  const scrollTop = $('#sheet').hidden ? 0 : $('.sheet-panel').scrollTop;
  const phs = photosOf(p.id);
  const avg = avgOf(p.id);
  const rates = people().map(pid => {
    const r = S.ratings.find(x => x.place_id === p.id && x.user_id === pid);
    const mine = pid === S.me.id;
    return `<div class="rate-row">
      <div class="rate-top"><span>${esc(nameOf(pid))}${mine ? ' (ty)' : ''}</span><b>${r ? esc(r.score) : '–'}</b></div>
      ${mine ? `<div class="dots">${Array.from({ length: 10 }, (_, i) => `<button class="dot ${r && r.score === i + 1 ? 'on' : ''}" data-act="rate" data-v="${i + 1}">${i + 1}</button>`).join('')}</div>` : ''}
    </div>`;
  }).join('');
  const comments = S.comments.filter(c => c.place_id === p.id).map(c => `
    <div class="comment"><div class="who"><span>${esc(nameOf(c.user_id))} · ${esc(fmtDate(c.created_at))}</span>
    ${c.user_id === S.me.id ? `<button data-act="delComment" data-id="${esc(c.id)}" aria-label="Smazat komentář">×</button>` : ''}</div>
    <p>${esc(c.body)}</p></div>`).join('');
  const navUrl = `https://maps.apple.com/?ll=${p.lat},${p.lng}&q=${encodeURIComponent(p.title)}`;

  openSheet(`
    <div class="sh-head">
      <div class="badges">${badgesOf(p)}</div>
      <h2>${esc(p.title)}</h2>
      <p class="muted" style="margin:0">${p.visited_on ? esc(fmtDate(p.visited_on)) + ' · ' : ''}přidal(a) ${esc(nameOf(p.created_by))}${avg !== null ? ' · průměr ' + esc(avg) : ''}</p>
      <button class="close" data-act="closeSheet" aria-label="Zavřít">×</button>
    </div>

    ${restaurantSection(p)}

    <div class="sec">Fotky</div>
    <div class="gallery">
      ${phs.map(ph => S.urls.get(ph.path) ? `<img src="${esc(S.urls.get(ph.path))}" data-act="photo" data-id="${esc(ph.id)}" alt="" loading="lazy">` : '').join('')}
      <button class="add-photo" data-act="addPhoto">+ Přidat fotky</button>
    </div>

    <div class="sec">Hodnocení</div>
    ${rates}

    <div class="sec">Komentáře</div>
    ${comments || '<p class="muted" style="margin:0 0 8px">Zatím bez komentáře.</p>'}
    <form class="cform" id="cForm">
      <textarea id="cBody" placeholder="${hasTag(p, 'wish') ? 'Proč tam chceme…' : 'Co si z toho chceš pamatovat…'}" maxlength="2000"></textarea>
      <button class="btn" type="submit">Přidat komentář</button>
    </form>

    <div class="actions">
      ${hasTag(p, 'wish') ? '<button class="btn primary wide" data-act="visited">Už jsme tu byli ❤</button>' : ''}
      <button class="btn ghost" data-act="showOnMap">Ukázat na mapě</button>
      <a class="btn ghost" href="${esc(navUrl)}" target="_blank" rel="noopener">Navigovat</a>
      <button class="btn ghost" data-act="edit">Upravit</button>
      <button class="btn danger" data-act="delPlace">Smazat</button>
    </div>`);
  $('.sheet-panel').scrollTop = scrollTop;

  $('#cForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = $('#cBody').value.trim();
    if (!body) return;
    const { error } = await sb.from('comments').insert({ place_id: p.id, body });
    if (error) { toast('Komentář se neuložil'); return; }
    await loadAll();
  });
}


/* Restaurace u vzpomínky / date, a opačně */
function restaurantSection(p) {
  if (canHaveRestaurant(p)) {
    const r = p.restaurant_id && placeById(p.restaurant_id);
    return `<div class="sec">Restaurace</div>
      ${r ? `<div class="row"><button class="rest-link" data-act="openRest">${esc(r.title)}${avgOf(r.id) !== null ? ' · ' + esc(avgOf(r.id)) : ''}</button>
        <button class="btn small ghost" data-act="pickRest">Změnit</button>
        <button class="btn small ghost" data-act="unlinkRest">Odebrat</button></div>`
      : `<button class="btn small ghost" data-act="pickRest">+ Přidat restauraci</button>`}`;
  }
  if (hasTag(p, 'restaurant')) {
    const visits = S.places.filter(x => x.restaurant_id === p.id)
      .sort((a, b) => (b.visited_on || '').localeCompare(a.visited_on || ''));
    if (!visits.length) return '';
    return `<div class="sec">Byli jsme tu při</div>
      <div class="row">${visits.map(v => `<button class="rest-link ${kindClass(primaryOf(tagsOf(v)))}" data-act="openPlaceId" data-id="${esc(v.id)}">${esc(v.title)}${v.visited_on ? ' · ' + esc(fmtDate(v.visited_on)) : ''}</button>`).join('')}</div>`;
  }
  return '';
}

function openRestaurantPicker(p) {
  const rests = S.places.filter(x => hasTag(x, 'restaurant') && x.id !== p.id).sort((a, b) => a.title.localeCompare(b.title, 'cs'));
  const backId = p.id;
  openSheet(`
    <div class="sh-head"><h2>Vybrat restauraci</h2><p class="muted" style="margin:0">k „${esc(p.title)}“</p>
      <button class="close" data-act="closeSheet" aria-label="Zavřít">×</button></div>
    <button class="btn primary" style="width:100%" data-ract="new">Nová restaurace na mapě</button>
    ${rests.length ? `<div class="sec">Vaše restaurace</div>
      <ul class="pick">${rests.map(r => `<li><button data-ract="pick" data-rid="${esc(r.id)}">${esc(r.title)}${avgOf(r.id) !== null ? `<span class="muted" style="font-size:13px"> · ${esc(avgOf(r.id))}</span>` : ''}</button></li>`).join('')}</ul>`
      : '<p class="muted">Zatím nemáte žádnou restauraci. Přidej ji na mapu.</p>'}`);
  S.openId = null;
  $('#sheetBody').onclick = async e => {
    const el = e.target.closest('[data-ract]');
    if (!el) return;
    $('#sheetBody').onclick = null;
    if (el.dataset.ract === 'new') {
      closeSheet();
      showView('map');
      setPlacing(true, { kind: 'restaurant', linkRestaurantFor: backId });
      toast('Najdi restauraci na mapě a klepni na ni');
      return;
    }
    await sb.from('places').update({ restaurant_id: el.dataset.rid }).eq('id', backId);
    await loadAll();
    openDetail(backId);
  };
}

/* Akce v panelu (delegace) */
$('#sheet').addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const p = placeById(S.openId);

  if (act === 'closeSheet') { closeSheet(); return; }
  if (!p) return;

  if (act === 'rate') {
    const v = +el.dataset.v;
    const cur = S.ratings.find(r => r.place_id === p.id && r.user_id === S.me.id);
    const res = cur && cur.score === v
      ? await sb.from('ratings').delete().match({ place_id: p.id, user_id: S.me.id })
      : await sb.from('ratings').upsert({ place_id: p.id, user_id: S.me.id, score: v, updated_at: new Date().toISOString() });
    if (res.error) toast('Hodnocení se neuložilo');
    await loadAll();
  }
  if (act === 'addPhoto') $('#photoInput').click();
  if (act === 'openRest' && p.restaurant_id) openDetail(p.restaurant_id);
  if (act === 'openPlaceId') openDetail(el.dataset.id);
  if (act === 'pickRest') openRestaurantPicker(p);
  if (act === 'unlinkRest') {
    await sb.from('places').update({ restaurant_id: null }).eq('id', p.id);
    await loadAll();
  }
  if (act === 'photo') openLightbox(el.dataset.id);
  if (act === 'delComment') {
    if (await ask({ title: 'Smazat komentář?', ok: 'Smazat', danger: true })) {
      await sb.from('comments').delete().eq('id', el.dataset.id);
      await loadAll();
    }
  }
  if (act === 'showOnMap') {
    closeSheet(); showView('map');
    setTimeout(() => { map.invalidateSize(); map.setView([p.lat, p.lng], 16); }, 60);
  }
  if (act === 'visited') {
    const t = visitedTags(p);
    await sb.from('places').update({ kind: primaryOf(t), tags: t, visited_on: todayStr() }).eq('id', p.id);
    await loadAll();
    toast('Přesunuto do vzpomínek ❤');
  }
  if (act === 'edit') {
    openSheet(placeForm(p));
    bindPlaceForm(async vals => {
      const { error } = await sb.from('places').update(vals).eq('id', p.id);
      if (error) { toast('Neuložilo se'); return; }
      await loadAll();
      openDetail(p.id);
    });
  }
  if (act === 'delPlace') {
    const ok = await ask({ title: 'Smazat „' + p.title + '“?', text: 'Smaže se i se všemi fotkami, hodnoceními a komentáři. Nejde to vrátit.', ok: 'Smazat', danger: true });
    if (!ok) return;
    const paths = photosOf(p.id).map(x => x.path);
    if (paths.length) await sb.storage.from('photos').remove(paths);
    const { error } = await sb.from('places').delete().eq('id', p.id);
    if (error) { toast('Nepodařilo se smazat'); return; }
    closeSheet();
    await loadAll();
    toast('Smazáno');
  }
});

/* ---------- fotky ---------- */
function loadImage(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Obrázek nejde otevřít')); };
    img.src = url;
  });
}

async function compress(file, max = 2000) {
  const img = await loadImage(file);
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
}

async function takenAt(file) {
  try {
    const x = await exifr.parse(file, ['DateTimeOriginal']);
    return x && x.DateTimeOriginal ? new Date(x.DateTimeOriginal).toISOString() : null;
  } catch { return null; }
}

async function uploadPhotos(placeId, files) {
  setSync('busy');
  let n = 0;
  for (const f of files) {
    toast(`Nahrávám fotku ${++n} z ${files.length}…`);
    try {
      const [blob, when] = await Promise.all([compress(f), takenAt(f)]);
      const path = `${placeId}/${uid()}.jpg`;
      const up = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      const ins = await sb.from('photos').insert({ place_id: placeId, path, taken_at: when });
      if (ins.error) throw ins.error;
    } catch (err) {
      toast('Fotka se nenahrála: ' + (err.message || err));
    }
  }
  toast('Fotky nahrané');
}

$('#photoInput').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length || !S.openId) return;
  await uploadPhotos(S.openId, files);
  await loadAll();
});

/* Špendlík podle GPS z fotky */
$('#gpsInput').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let gps = null;
  try { gps = await exifr.gps(f); } catch { gps = null; }
  if (!gps || typeof gps.latitude !== 'number') {
    toast('Fotka nemá uloženou polohu. Klepni do mapy ručně.');
    S.pendingFiles = [f];
    return;
  }
  S.pendingFiles = [f];
  const ll = L.latLng(gps.latitude, gps.longitude);
  map.setView(ll, 16);
  newPlace(ll);
});

/* Lightbox */
function openLightbox(id) {
  const ph = S.photos.find(x => x.id === id);
  if (!ph) return;
  S.lbPhoto = ph;
  $('#lbImg').src = S.urls.get(ph.path) || '';
  $('#lightbox').hidden = false;
}
$('#lightbox').addEventListener('click', async e => {
  const act = e.target.closest('[data-act]') && e.target.closest('[data-act]').dataset.act;
  if (act === 'lbClose') { $('#lightbox').hidden = true; return; }
  if (act === 'lbDelete' && S.lbPhoto) {
    if (!(await ask({ title: 'Smazat tuhle fotku?', ok: 'Smazat', danger: true }))) return;
    await sb.storage.from('photos').remove([S.lbPhoto.path]);
    await sb.from('photos').delete().eq('id', S.lbPhoto.id);
    $('#lightbox').hidden = true;
    await loadAll();
  }
});

/* ---------- lišta s umisťováním ---------- */
$('#placeBar').addEventListener('click', e => {
  const act = e.target.closest('[data-act]') && e.target.closest('[data-act]').dataset.act;
  if (act === 'cancelPlace') setPlacing(false);
  if (act === 'fromPhoto') $('#gpsInput').click();
  if (act === 'locate') {
    if (!navigator.geolocation) { toast('Poloha není dostupná'); return; }
    toast('Zjišťuji polohu…');
    navigator.geolocation.getCurrentPosition(
      pos => { const ll = L.latLng(pos.coords.latitude, pos.coords.longitude); map.setView(ll, 17); newPlace(ll); },
      () => toast('Polohu se nepodařilo zjistit. Povol ji v Nastavení → Soukromí → Polohové služby.'),
      { enableHighAccuracy: true, timeout: 12000 }
    );
  }
});

/* ---------- seznam ---------- */
function renderList() {
  const q = S.q.toLowerCase();
  let arr = S.places.filter(p => matches(p, S.listFilter) && (!q || p.title.toLowerCase().includes(q) ||
    S.comments.some(c => c.place_id === p.id && c.body.toLowerCase().includes(q))));
  const dateOf = p => p.visited_on || p.created_at.slice(0, 10);
  const byNew = (a, b) => b.created_at.localeCompare(a.created_at);
  const cmp = {
    new: byNew,
    date: (a, b) => dateOf(b).localeCompare(dateOf(a)) || byNew(a, b),
    top: (a, b) => ((avgOf(b.id) ?? -1) - (avgOf(a.id) ?? -1)) || byNew(a, b),
    az: (a, b) => a.title.localeCompare(b.title, 'cs', { sensitivity: 'base' }) || byNew(a, b)
  }[S.sort];
  arr = arr.sort(cmp);
  if (S.sortRev) arr.reverse();
  $('#sortDir').textContent = S.sortRev ? '↑' : '↓';
  $('#listEmpty').hidden = arr.length > 0;
  $('#listEmpty').textContent = S.places.length ? 'Nic neodpovídá hledání.' : 'Zatím tu nic není. Přidej první špendlík na mapě.';
  $('#list').innerHTML = arr.map(p => {
    const ph = photosOf(p.id)[0];
    const url = ph && S.urls.get(ph.path);
    const sc = people().map(pid => {
      const r = S.ratings.find(x => x.place_id === p.id && x.user_id === pid);
      return r ? `<span class="score">${esc(nameOf(pid))} <b>${esc(r.score)}</b></span>` : '';
    }).join('');
    return `<li><button class="card" data-open="${esc(p.id)}">
      <span class="thumb" ${url ? `style="background-image:url('${esc(url)}')"` : ''}>${url ? '' : '♥'}</span>
      <span><h3>${esc(p.title)}</h3>
      <span class="meta">${badgesOf(p)}
      ${p.visited_on ? ' ' + esc(fmtDate(p.visited_on)) : ''}</span>
      <span class="scores">${sc}</span></span>
    </button></li>`;
  }).join('');
}

$('#list').addEventListener('click', e => {
  const b = e.target.closest('[data-open]');
  if (b) openDetail(b.dataset.open);
});
$('#listSearch').addEventListener('input', e => { S.q = e.target.value.trim(); renderList(); });
$('#listSort').addEventListener('change', e => { S.sort = e.target.value; S.sortRev = false; renderList(); });
$('#sortDir').addEventListener('click', () => { S.sortRev = !S.sortRev; renderList(); });

function bindChips(sel, key, after) {
  $(sel).addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    S[key] = c.dataset.f;
    $$('.chip', $(sel)).forEach(x => x.classList.toggle('on', x === c));
    after();
  });
}
bindChips('#mapChips', 'mapFilter', renderMarkers);
bindChips('#listChips', 'listFilter', renderList);


/* ---------- bucket list ---------- */
const CATS = { zazitek: 'Zážitek', misto: 'Místo', jidlo: 'Jídlo a pití', adrenalin: 'Adrenalin', jine: 'Jiné' };

function renderBucket() {
  const all = S.bucket;
  const arr = all.filter(b => S.bFilter === 'all' || b.category === S.bFilter).slice().sort((a, b) => {
    if (!!a.done_at !== !!b.done_at) return a.done_at ? 1 : -1;
    if (a.done_at) return b.done_at.localeCompare(a.done_at);
    return b.created_at.localeCompare(a.created_at);
  });
  const done = all.filter(b => b.done_at).length;
  $('#bCount').textContent = all.length ? `Splněno ${done} z ${all.length}` : '';
  $('#bEmpty').hidden = arr.length > 0;
  $('#bEmpty').textContent = all.length ? 'V téhle kategorii zatím nic není.' : 'Zatím žádné nápady. Napiš první nahoru.';
  $('#bList').innerHTML = arr.map(b => {
    const place = b.place_id && placeById(b.place_id);
    const isDone = !!b.done_at;
    let extra = '';
    if (place) extra = `<button class="blink linked" data-bact="openPlace" data-id="${esc(b.id)}">${b.category === 'misto' ? 'Ukázat na mapě' : 'Špendlík: ' + esc(place.title)}</button>`;
    else if (isDone) extra = `<button class="blink" data-bact="link" data-id="${esc(b.id)}">+ Přidat ke špendlíku</button>`;
    return `<li class="bitem ${isDone ? 'done' : ''}">
      <button class="check" data-bact="toggle" data-id="${esc(b.id)}" aria-label="${isDone ? 'Zrušit splnění' : 'Označit jako splněné'}"><span>${isDone ? '✓' : ''}</span></button>
      <div class="btext">
        <button class="btitle" data-bact="edit" data-id="${esc(b.id)}">${esc(b.title)}</button>
        <div class="bmeta">
          <span class="badge ${b.category === 'misto' ? 'wish' : ''}">${esc(CATS[b.category] || 'Jiné')}</span>
          ${isDone ? `<span class="bdone">Splněno ${esc(fmtDate(b.done_at))}</span>` : ''}
          ${extra}
        </div>
      </div>
    </li>`;
  }).join('');
}

$('#bForm').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#bTitle').value.trim();
  const category = $('#bCat').value;
  if (!title) return;
  if (category === 'misto') {
    // Místo = špendlík „Chceme jet“; položka v bucket listu vznikne sama
    $('#bTitle').value = '';
    showView('map');
    setPlacing(true, { title, kind: 'wish' });
    toast('Najdi místo na mapě a klepni na něj');
    return;
  }
  const { error } = await sb.from('bucket_items').insert({ title, category });
  if (error) { toast('Neuložilo se: ' + error.message); return; }
  $('#bTitle').value = '';
  await loadAll();
});

bindChips('#bChips', 'bFilter', renderBucket);

$('#bList').addEventListener('click', async e => {
  const el = e.target.closest('[data-bact]');
  if (!el) return;
  const b = S.bucket.find(x => x.id === el.dataset.id);
  if (!b) return;
  const act = el.dataset.bact;

  if (act === 'toggle') {
    const nowDone = !b.done_at;
    const place = b.place_id && placeById(b.place_id);
    if (b.category === 'misto' && place) {
      // stav drží špendlík: splněno = „Byli jsme tu“
      const t = nowDone ? visitedTags(place) : TAG_ORDER.filter(x => x === 'wish' || tagsOf(place).includes(x));
      await sb.from('places').update(nowDone
        ? { kind: primaryOf(t), tags: t, visited_on: todayStr() }
        : { kind: 'wish', tags: t, visited_on: null }).eq('id', place.id);
    } else {
      await sb.from('bucket_items').update({ done_at: nowDone ? new Date().toISOString() : null }).eq('id', b.id);
    }
    if (nowDone) toast('Splněno ❤');
    await loadAll();
  }
  if (act === 'openPlace') openDetail(b.place_id);
  if (act === 'link') openLinkSheet(b);
  if (act === 'edit') openBucketEdit(b);
});

function openLinkSheet(b) {
  const places = S.places.slice().sort((x, y) => y.created_at.localeCompare(x.created_at));
  S.openId = null;
  openSheet(`
    <div class="sh-head"><h2>Přidat ke špendlíku</h2><p class="muted" style="margin:0">${esc(b.title)}</p>
      <button class="close" data-act="closeSheet" aria-label="Zavřít">×</button></div>
    <button class="btn primary" style="width:100%" data-lact="new">Nový špendlík na mapě</button>
    ${places.length ? `<div class="sec">Nebo vyber existující místo</div>
    <ul class="pick">${places.map(p => `<li><button data-lact="pick" data-pid="${esc(p.id)}">${esc(p.title)}
      <span class="muted" style="font-size:13px"> · ${labelsOf(p)}</span></button></li>`).join('')}</ul>` : ''}`);
  $('#sheetBody').onclick = async e => {
    const el = e.target.closest('[data-lact]');
    if (!el) return;
    $('#sheetBody').onclick = null;
    if (el.dataset.lact === 'new') {
      closeSheet();
      showView('map');
      setPlacing(true, { title: b.title, kind: 'memory', linkBucketId: b.id });
      return;
    }
    await sb.from('bucket_items').update({ place_id: el.dataset.pid }).eq('id', b.id);
    closeSheet();
    await loadAll();
    toast('Propojeno se špendlíkem');
  };
}

function openBucketEdit(b) {
  S.openId = null;
  const isPlace = b.category === 'misto';
  const opts = Object.entries(CATS).filter(([k]) => isPlace ? k === 'misto' : k !== 'misto')
    .map(([k, v]) => `<option value="${k}" ${k === b.category ? 'selected' : ''}>${v}</option>`).join('');
  openSheet(`
    <div class="sh-head"><h2>Upravit nápad</h2><button class="close" data-act="closeSheet" aria-label="Zavřít">×</button></div>
    <form class="form" id="beForm">
      <label>Název<input id="beTitle" maxlength="120" required value="${esc(b.title)}"></label>
      <label>Kategorie<select id="beCat" ${isPlace ? 'disabled' : ''}>${opts}</select></label>
      ${isPlace ? '<p class="muted" style="margin:0">Tohle je špendlík „Chceme jet“. Název se změní i na mapě.</p>' : ''}
      <button class="btn primary" type="submit">Uložit</button>
      ${b.place_id && !isPlace ? '<button class="btn ghost" type="button" id="beUnlink">Odpojit od špendlíku</button>' : ''}
      <button class="btn danger" type="button" id="beDelete">Smazat nápad</button>
    </form>`);
  $('#beForm').addEventListener('submit', async e => {
    e.preventDefault();
    const title = $('#beTitle').value.trim();
    if (!title) return;
    if (isPlace && b.place_id) await sb.from('places').update({ title }).eq('id', b.place_id);
    else await sb.from('bucket_items').update({ title, category: $('#beCat').value }).eq('id', b.id);
    closeSheet();
    await loadAll();
  });
  const un = $('#beUnlink');
  if (un) un.addEventListener('click', async () => {
    await sb.from('bucket_items').update({ place_id: null }).eq('id', b.id);
    closeSheet(); await loadAll();
  });
  $('#beDelete').addEventListener('click', async () => {
    const ok = await ask({ title: 'Smazat „' + b.title + '“?', text: isPlace ? 'Špendlík na mapě zůstane, smaže se jen položka z bucket listu.' : 'Nejde to vrátit.', ok: 'Smazat', danger: true });
    if (!ok) return;
    await sb.from('bucket_items').delete().eq('id', b.id);
    closeSheet(); await loadAll();
  });
}

/* ---------- My dva ---------- */
function renderMe() {
  const others = people().filter(i => i !== S.me.id);
  $('#meName').textContent = nameOf(S.me.id);
  $('#pinBtn').textContent = hasPin() ? 'Zrušit PIN' : 'Nastavit PIN';
  $('#mePartner').textContent = others.length ? 'Společně s ' + others.map(nameOf).join(', ') : 'Partner(ka) se zatím nepřihlásil(a). Pošli jí odkaz na aplikaci.';
  const cnt = t => S.places.filter(p => hasTag(p, t)).length;
  const mem = cnt('memory'), dates = cnt('date'), wish = cnt('wish'), rests = cnt('restaurant'), spicy = cnt('spicy');
  const top = S.places.filter(p => avgOf(p.id) !== null).sort((a, b) => avgOf(b.id) - avgOf(a.id))[0];
  $('#stats').innerHTML = `
    <div class="stat"><b>${mem}</b><span>vzpomínek</span></div>
    <div class="stat"><b>${dates}</b><span>dates</span></div>
    <div class="stat"><b>${rests}</b><span>restaurací</span></div>
    <div class="stat"><b>${spicy}</b><span>spicy time</span></div>
    <div class="stat"><b>${wish}</b><span>přání</span></div>
    <div class="stat"><b>${S.photos.length}</b><span>fotek</span></div>
    ${top ? `<p class="top-place muted" style="grid-column:1/-1;margin:4px 0 0">Nejvýš hodnocené: <b style="color:var(--ink)">${esc(top.title)}</b> (${esc(avgOf(top.id))})</p>` : ''}`;
}

/* Záloha */
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

function backupData() {
  return {
    app: 'spicybckt', version: 1, exportedAt: new Date().toISOString(),
    profiles: Object.values(S.profiles), places: S.places, ratings: S.ratings, comments: S.comments, photos: S.photos, bucket_items: S.bucket
  };
}

async function backup(withPhotos) {
  const msg = t => { $('#backupMsg').textContent = t; };
  await loadAll();
  const stamp = todayStr();
  if (!withPhotos) {
    saveBlob(new Blob([JSON.stringify(backupData(), null, 2)], { type: 'application/json' }), `spicybckt-data-${stamp}.json`);
    msg('Hotovo.');
    return;
  }
  const zip = new JSZip();
  zip.file('data.json', JSON.stringify(backupData(), null, 2));
  let i = 0, failed = 0;
  for (const ph of S.photos) {
    msg(`Stahuji fotky ${++i} / ${S.photos.length}…`);
    try {
      const { data, error } = await sb.storage.from('photos').download(ph.path);
      if (error) throw error;
      zip.file('photos/' + ph.path, data);
    } catch { failed++; }
  }
  msg('Balím ZIP…');
  const blob = await zip.generateAsync({ type: 'blob' }, m => msg(`Balím ZIP… ${Math.round(m.percent)} %`));
  saveBlob(blob, `spicybckt-zaloha-${stamp}.zip`);
  msg(failed ? `Hotovo, ale ${failed} fotek se nepodařilo stáhnout.` : `Hotovo: ${S.places.length} míst, ${S.photos.length} fotek.`);
}

$('#view-me').addEventListener('click', async e => {
  const act = e.target.closest('[data-act]') && e.target.closest('[data-act]').dataset.act;
  if (act === 'backup') backup(true);
  if (act === 'backupLite') backup(false);
  if (act === 'rename') {
    const n = await ask({ title: 'Tvoje jméno', input: nameOf(S.me.id), ok: 'Uložit' });
    if (n) saveName(n);
  }
  if (act === 'pin') {
    if (hasPin()) {
      if (await ask({ title: 'Zrušit PIN?', text: 'Aplikace se pak na tomhle telefonu otevře bez kódu.', ok: 'Zrušit PIN', danger: true })) {
        try { localStorage.removeItem(pinKey()); } catch {}
        renderMe();
      }
    } else lock('set');
  }
  if (act === 'logout') {
    if (await ask({ title: 'Odhlásit se?', ok: 'Odhlásit' })) await sb.auth.signOut();
  }
});

/* ---------- záložky ---------- */
function showView(v) {
  ['map', 'list', 'bckt', 'me'].forEach(x => { $('#view-' + x).hidden = x !== v; });
  $$('.tab').forEach(t => t.classList.toggle('on', t.dataset.view === v));
  if (v === 'map' && map) setTimeout(() => map.invalidateSize(), 30);
}
$$('.tab').forEach(t => t.addEventListener('click', () => showView(t.dataset.view)));

function render() {
  renderMarkers();
  renderList();
  renderBucket();
  renderMe();
  if (S.openId && !$('#sheet').hidden && $('#cForm')) {
    const draft = $('#cBody').value;
    renderDetail();
    $('#cBody').value = draft;
  }
}

}

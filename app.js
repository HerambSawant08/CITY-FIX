/* CityFix prototype. Data layer = localStorage (demo mode).
   To go live, replace the DB.* calls with Firebase Auth / Firestore / Storage (see README). */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DEPTS = ['Road Maintenance', 'Ward Office A', 'Ward Office B', 'Emergency Repair'];
const STATUS = ['Pending', 'In Progress', 'Resolved'];
const COLORS = { Pending: '#e0911a', 'In Progress': '#2f7fd1', Resolved: '#2e8b57' };
/* AI photo check (Teachable Machine model in /model). Set STRICT_AI = true once model/ is uploaded. */
const STRICT_AI = true, AI_MIN = 0.85, MODEL_DIRS = ['mode1/', 'model/']; // folders tried in order
const DUP_RADIUS_M = 50, AUTHORITY_CODE = 'PCMC-2026', DEFAULT_POS = [18.6298, 73.7997];

const DB = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('cf_' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cf_' + k, JSON.stringify(v)); } catch { toast('Storage is full. Clear site data and retry.'); } }
};

let me = DB.get('session', null), map, markers, camStream;
let draft = { photo: null, lat: null, lng: null };

/* ---------- seed demo data ---------- */
(function seed() {
  if (DB.get('seeded')) return;
  DB.set('users', [
    { name: 'Demo Citizen', email: 'citizen@demo.com', pw: 'demo123', role: 'citizen' },
    { name: 'Ward Officer', email: 'officer@demo.com', pw: 'demo123', role: 'authority' }]);
  const d = 864e5, now = Date.now();
  DB.set('reports', [
    { id: 'CF-1021', by: 'citizen@demo.com', desc: 'Deep pothole next to the bus stop', lat: 18.6298, lng: 73.7997, status: 'In Progress', dept: 'Road Maintenance', dup: null, t: now - 4 * d },
    { id: 'CF-1022', by: 'citizen@demo.com', desc: 'Water-filled pothole, two-wheelers skid here', lat: 18.6341, lng: 73.8052, status: 'Pending', dept: '', dup: null, t: now - 2 * d },
    { id: 'CF-1023', by: 'someone@demo.com', desc: 'Large crater on the service road', lat: 18.6262, lng: 73.7951, status: 'Resolved', dept: 'Ward Office A', dup: null, t: now - 9 * d },
    { id: 'CF-1024', by: 'someone@demo.com', desc: 'Same pothole near bus stop', lat: 18.62985, lng: 73.79975, status: 'In Progress', dept: 'Road Maintenance', dup: 'CF-1021', t: now - 3 * d }]);
  DB.set('seeded', 1);
})();

/* ---------- helpers ---------- */
function haversine(a, b, c, d) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.id); toast.id = setTimeout(() => t.classList.remove('show'), 3200);
}
const reports = () => DB.get('reports', []);
const fmt = t => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
function nextId() { return 'CF-' + (Math.max(1000, ...reports().map(r => +r.id.slice(3))) + 1); }

/* ---------- routing / nav ---------- */
function show(view) {
  if ((view === 'citizen' || view === 'authority') && (!me || me.role !== view)) {
    if (me) { toast(`Your account is a ${me.role} account.`); view = me.role; }
    else { authMode('login'); $('#authTitle').textContent = view === 'authority' ? 'Authority login' : 'Citizen login'; $('#authForm').dataset.next = view; view = 'auth'; }
  }
  if (view !== 'citizen') stopCam();
  $$('.view').forEach(v => v.hidden = v.id !== view);
  renderNav();
  if (view === 'citizen') openCitizen();
  if (view === 'authority') openAuthority();
  window.scrollTo(0, 0);
}
function renderNav() {
  $('#nav').innerHTML = me
    ? `<span class="who">${esc(me.name)} (${me.role})</span><button class="btn yellow" id="out">Log out</button>`
    : `<button class="btn ghost" data-go="auth">Log in</button>`;
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) { show(g.dataset.go); return; }
  if (e.target.id === 'out') { me = null; DB.set('session', null); show('home'); toast('Logged out.'); }
  if (e.target.closest('#brand')) { e.preventDefault(); show(me ? me.role : 'home'); }
});

/* ---------- auth ---------- */
function authMode(m) {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  $$('.su').forEach(el => el.hidden = m === 'login');
  $('#aSubmit').textContent = m === 'login' ? 'Log in' : 'Create account';
  $('#authForm').dataset.mode = m; $('#aErr').textContent = '';
  $('#codeRow').hidden = m === 'login' || $('input[name=role]:checked').value !== 'authority';
}
$$('.tabs button').forEach(b => b.onclick = () => authMode(b.dataset.mode));
$$('input[name=role]').forEach(r => r.onchange = () => authMode('signup'));
$('#authForm').addEventListener('submit', e => {
  e.preventDefault();
  const mode = e.target.dataset.mode || 'login', err = m => $('#aErr').textContent = m;
  const email = $('#aEmail').value.trim().toLowerCase(), pw = $('#aPw').value, users = DB.get('users', []);
  let user = users.find(u => u.email === email);
  if (mode === 'login') {
    if (!user || user.pw !== pw) return err('Email or password is incorrect.');
  } else {
    const role = $('input[name=role]:checked').value, name = $('#aName').value.trim();
    if (!name) return err('Enter your full name.');
    if (user) return err('An account with this email already exists. Log in instead.');
    if (role === 'authority' && $('#aCode').value.trim() !== AUTHORITY_CODE) return err('Authority access code is invalid. Demo code: ' + AUTHORITY_CODE);
    user = { name, email, pw, role }; users.push(user); DB.set('users', users);
  }
  me = { name: user.name, email: user.email, role: user.role }; DB.set('session', me);
  e.target.reset(); toast(`Welcome, ${me.name.split(' ')[0]}.`); show(me.role);
});

/* ---------- citizen: camera, GPS, submit ---------- */
async function startCam() {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    const v = $('#vid'); v.srcObject = camStream; await v.play();
    v.hidden = false; $('#shot').hidden = true; $('#camMsg').hidden = true;
    $('#snapBtn').hidden = false; $('#camBtn').textContent = 'Retake'; setupTorch();
  } catch { $('#camMsg').textContent = 'Camera blocked or unavailable. Allow camera access, or use a sample photo for the demo.'; $('#camMsg').hidden = false; }
}
function stopCam() { camStream?.getTracks().forEach(t => t.stop()); camStream = null; $('#flashBtn').hidden = true; }
let torchOn = false; // camera flash (torch) for night photos; only shown where the browser supports it
function setupTorch() {
  const caps = camStream?.getVideoTracks()[0]?.getCapabilities?.() || {};
  torchOn = false; $('#flashBtn').textContent = 'Flash: off'; $('#flashBtn').hidden = !caps.torch;
}
$('#flashBtn').onclick = async () => {
  try {
    torchOn = !torchOn;
    await camStream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: torchOn }] });
    $('#flashBtn').textContent = 'Flash: ' + (torchOn ? 'on' : 'off');
  } catch { torchOn = false; $('#flashBtn').textContent = 'Flash: off'; toast('Flash is not supported on this device.'); }
};
let aiModel = null, aiErr = '';
(async () => {
  for (const dir of MODEL_DIRS) {
    try { aiModel = await tmImage.load(dir + 'model.json', dir + 'metadata.json'); aiErr = ''; return; }
    catch (e) { aiErr += `[${dir}: ${e && e.message || e}] `; }
  }
})();
async function checkPothole(canvas) {
  if (!aiModel) return { ok: !STRICT_AI, score: null, missing: true };
  const preds = await aiModel.predict(canvas);
  const hit = preds.find(p => p.className.trim().toLowerCase() === 'pothole');
  const score = hit ? hit.probability : 0;
  const top = [...preds].sort((x, y) => y.probability - x.probability)[0].className;
  return { ok: score >= AI_MIN, score, top };
}
function aHash(c) { // 64-bit average hash: near-identical images give near-identical hashes
  const s = document.createElement('canvas'); s.width = s.height = 8; const x = s.getContext('2d'); x.drawImage(c, 0, 0, 8, 8);
  const d = x.getImageData(0, 0, 8, 8).data, g = []; for (let i = 0; i < 64; i++) g.push((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3);
  const m = g.reduce((p, q) => p + q) / 64; return g.map(v => v > m ? 1 : 0).join('');
}
const hamming = (p, q) => [...p].filter((ch, i) => ch !== q[i]).length;
async function setPhoto(canvas) {
  const m = $('#aiMsg'); m.className = 'gps'; m.textContent = 'Checking that this is a pothole…';
  const r = await checkPothole(canvas), pct = Math.round((r.score || 0) * 100);
  stopCam(); $('#vid').hidden = true; $('#snapBtn').hidden = true; $('#camBtn').textContent = 'Retake';
  if (!r.ok) {
    draft.photo = null; $('#shot').hidden = true; $('#camMsg').hidden = false; $('#camMsg').textContent = 'Photo rejected.';
    m.className = 'err';
    m.textContent = r.missing ? 'The AI model could not be loaded, so photos cannot be verified. Details: ' + (aiErr || 'model still loading, wait a few seconds and retake.') : /screen/i.test(r.top || '') ? 'Invalid image: this looks like a photo of another screen. Photograph the real pothole on the road.' : `Invalid image: this does not look like a pothole (${pct}% match). Photograph the pothole on the road and try again.`;
    return;
  }
  const h = aHash(canvas);
  if (!r.missing && reports().some(x => x.h && hamming(x.h, h) <= 4)) {
    draft.photo = null; $('#shot').hidden = true; $('#camMsg').hidden = false; $('#camMsg').textContent = 'Photo rejected.';
    m.className = 'err'; m.textContent = 'Invalid image: this photo has already been submitted. Take a fresh photo of the pothole.'; return;
  }
  draft.h = h;
  draft.photo = canvas.toDataURL('image/jpeg', 0.6); draft.ai = r.score;
  $('#shot').src = draft.photo; $('#shot').hidden = false; $('#camMsg').hidden = true;
  m.className = 'gps ok'; m.textContent = r.missing ? 'AI check is off (model not found). Photo accepted for demo only.' : `Pothole verified (${pct}% match).`;
}
$('#camBtn').onclick = () => { draft.photo = null; startCam(); };
$('#snapBtn').onclick = () => {
  const v = $('#vid'), c = document.createElement('canvas'), k = Math.min(1, 640 / v.videoWidth);
  c.width = v.videoWidth * k; c.height = v.videoHeight * k; c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); setPhoto(c);
};
$('#demoBtn').onclick = () => {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d');
  x.fillStyle = '#6b7077'; x.fillRect(0, 0, 640, 480); x.fillStyle = '#ffc928'; x.fillRect(0, 60, 640, 8);
  x.fillStyle = '#16181b'; x.beginPath(); x.ellipse(320, 300, 150, 55, 0, 0, 7); x.fill();
  x.fillStyle = '#fff'; x.font = '16px sans-serif'; x.fillText('Sample photo (demo)', 12, 466); setPhoto(c);
};
function locate() {
  const g = $('#gps'); g.className = 'gps'; g.textContent = 'Finding your location…';
  const fallback = why => { [draft.lat, draft.lng] = [DEFAULT_POS[0] + (Math.random() - .5) * .01, DEFAULT_POS[1] + (Math.random() - .5) * .01]; g.textContent = `${why} Using a demo location in Pimpri Chinchwad.`; };
  if (!navigator.geolocation) return fallback('Location is not supported.');
  navigator.geolocation.getCurrentPosition(p => {
    draft.lat = p.coords.latitude; draft.lng = p.coords.longitude;
    g.className = 'gps ok'; g.textContent = `Location attached: ${draft.lat.toFixed(5)}° N, ${draft.lng.toFixed(5)}° E (±${Math.round(p.coords.accuracy)} m)`;
  }, () => fallback('Location permission denied.'), { enableHighAccuracy: true, timeout: 8000 });
}
$('#submitBtn').onclick = () => {
  if (!draft.photo) return toast('Capture a live photo of the pothole first.');
  if (draft.lat == null) return toast('Waiting for your location. Try again in a moment.');
  const desc = $('#desc').value.trim();
  if (desc.length < 5) return toast('Add a short description (at least 5 characters).');
  const all = reports();
  const open = all.filter(r => r.status !== 'Resolved' && !r.dup && !r.fake);
  let best = null, bestD = Infinity;
  open.forEach(r => { const d = haversine(draft.lat, draft.lng, r.lat, r.lng); if (d < bestD) { best = r; bestD = d; } });
  const dup = best && bestD <= DUP_RADIUS_M ? best.id : null;
  const rep = { id: nextId(), by: me.email, desc, photo: draft.photo, ai: draft.ai ?? null, h: draft.h ?? null, lat: draft.lat, lng: draft.lng, status: 'Pending', dept: '', dup, t: Date.now() };
  all.push(rep); DB.set('reports', all);
  draft = { photo: null, lat: draft.lat, lng: draft.lng }; $('#aiMsg').textContent = ''; $('#desc').value = ''; $('#shot').hidden = true; $('#camMsg').textContent = 'Camera is off.'; $('#camMsg').hidden = false; $('#camBtn').textContent = 'Open camera';
  toast(dup ? `Submitted as ${rep.id}. Linked to ${dup}, reported ${Math.round(bestD)} m away.` : `Submitted. Your complaint ID is ${rep.id}.`);
  renderMine();
};
function openCitizen() { draft = { photo: null, lat: null, lng: null }; $('#aiMsg').textContent = ''; $('#camMsg').hidden = false; $('#vid').hidden = true; $('#shot').hidden = true; $('#snapBtn').hidden = true; $('#camBtn').textContent = 'Open camera'; locate(); renderMine(); }
function stepper(status) {
  const i = STATUS.indexOf(status);
  return `<div class="steps">${STATUS.map((s, n) => `<span class="${n <= i ? 'done' : ''}">${s}</span>`).join('')}</div>`;
}
function renderMine() {
  const all = reports(), mine = all.filter(r => r.by === me.email).sort((a, b) => b.t - a.t);
  $('#mine').innerHTML = mine.length ? mine.map(r => {
    if (r.fake) return `<article class="rep"><header><span>${r.id}</span><span class="s-Rejected" style="color:var(--bad)">Rejected</span></header><p>${esc(r.desc)}</p><p><span class="chip">Flagged as fake</span> The authority could not verify this photo.</p></article>`;
    const root = r.dup ? all.find(x => x.id === r.dup) || r : r;
    return `<article class="rep"><header><span>${r.id}</span><span class="s-${root.status}">${root.status}</span></header>
      <p>${esc(r.desc)}</p>
      ${r.dup ? `<p><span class="chip">Linked to ${r.dup}</span> Already reported nearby, crews fix it once.</p>` : ''}
      ${root.dept ? `<p>Assigned to ${esc(root.dept)}</p>` : ''}${stepper(root.status)}</article>`;
  }).join('') : '<p class="empty">No complaints yet. Capture a photo and submit your first report.</p>';
}

/* ---------- authority dashboard ---------- */
function openAuthority() {
  if (!map) {
    map = L.map('map').setView(DEFAULT_POS, 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
    markers = L.layerGroup().addTo(map);
  }
  setTimeout(() => map.invalidateSize(), 50); renderDash();
}
function renderDash(sel) {
  const all = reports(), uniq = all.filter(r => !r.dup && !r.fake), f = $('#filter').value;
  const rows = uniq.filter(r => !f || r.status === f).sort((a, b) => b.t - a.t);
  const n = s => uniq.filter(r => r.status === s).length;
  $('#stats').innerHTML = [[n('Pending'), 'Pending'], [n('In Progress'), 'In Progress'], [n('Resolved'), 'Resolved'], [all.filter(r => r.dup && !r.fake).length, 'Duplicates merged']]
    .map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  markers.clearLayers();
  rows.forEach(r => L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: COLORS[r.status], fillOpacity: 1 })
    .addTo(markers).bindPopup(`<b>${r.id}</b><br>${esc(r.desc)}<br>${r.status}`).on('click', () => renderDash(r.id)));
  $('#list').innerHTML = rows.length ? rows.map(r => {
    const dups = all.filter(x => x.dup === r.id).length;
    return `<article class="rep ${r.id === sel ? 'sel' : ''}" data-id="${r.id}">
      <header><span>${r.id} <span class="chip">${fmt(r.t)}</span>${r.ai != null ? ` <span class="chip">AI ${Math.round(r.ai * 100)}%</span>` : ''}${dups ? ` <span class="chip">+${dups} duplicate${dups > 1 ? 's' : ''}</span>` : ''}</span><span class="s-${r.status}">${r.status}</span></header>
      ${r.photo ? `<img src="${r.photo}" alt="Pothole ${r.id}" width="120" style="border-radius:6px;margin-top:.4rem">` : ''}
      <p>${esc(r.desc)}</p>
      <div class="ctl">
        <label>Department<select data-k="dept"><option value="">Unassigned</option>${DEPTS.map(d => `<option ${d === r.dept ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
        <label>Status<select data-k="status">${STATUS.map(s => `<option ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <button class="btn flag" data-flag type="button">Flag as fake</button>
      </div></article>`;
  }).join('') : '<p class="empty">No reports match this filter.</p>';
}
$('#filter').onchange = () => renderDash();
$('#list').addEventListener('change', e => {
  const k = e.target.dataset.k, id = e.target.closest('.rep')?.dataset.id; if (!k) return;
  const all = reports(), r = all.find(x => x.id === id), v = e.target.value;
  if (k === 'status' && v !== 'Pending' && !(r.dept || v === 'Resolved')) { toast('Assign a department before starting work.'); return renderDash(id); }
  r[k] = v;
  if (k === 'status') all.filter(x => x.dup === id).forEach(x => x.status = v); // duplicates follow the original
  DB.set('reports', all); toast(`${id}: ${k === 'dept' ? 'assigned to ' + (v || 'nobody') : 'marked ' + v}.`); renderDash(id);
});
function flagFake(id) {
  if (!confirm(`Flag ${id} as a fake report? The citizen will see it as rejected.`)) return;
  const all = reports(), r = all.find(x => x.id === id); r.fake = true;
  const kids = all.filter(x => x.dup === id && !x.fake).sort((p, q) => p.t - q.t);
  if (kids.length) { kids[0].dup = null; kids.slice(1).forEach(k => k.dup = kids[0].id); } // oldest genuine duplicate becomes the original
  DB.set('reports', all); toast(`${id} flagged as fake.`); renderDash();
}
$('#list').addEventListener('click', e => {
  if (e.target.dataset.flag !== undefined) return flagFake(e.target.closest('.rep').dataset.id);
  const c = e.target.closest('.rep'); if (!c || e.target.closest('select')) return;
  const r = reports().find(x => x.id === c.dataset.id); map.flyTo([r.lat, r.lng], 17); renderDash(r.id);
});

/* ---------- boot ---------- */
if (STRICT_AI) $('#demoBtn').hidden = true;
renderNav();
show(me ? me.role : 'home');

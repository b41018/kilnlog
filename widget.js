// 窯燒紀錄 桌面小工具（在 Scriptable 裡執行，CFG 由手機上的啟動程式帶入）
const HOUR = 36e5, NAMES = ['小美', '大美'];
const C = h => new Color(h), T = {
  小美: { bg: '#FFD23F', ink: '#14284F', soft: '#E3BB3F', main: '#24468F', on: '#FFFFFF', door: '#24468F' },
  大美: { bg: '#24468F', ink: '#FFFFFF', soft: '#4562A3', main: '#FFD23F', on: '#14284F', door: '#7F9FE0' },
};
// 升溫曲線（兩台一樣）：[燒到幾度, 花幾小時]。溫度是照這張表推算，不是窯裡實測；改這裡時 app.js 也要一起改
const CURVE = [[80, 1], [150, 1], [300, 2], [600, 2.5], [900, 2], [1100, 1.5], [1200, 1], [1200, .5]], ROOM = 26;
function heat(ms) { // 開始後過了多久 → 第幾階段、大約幾度；燒完後 s 是 0、cool 是 true
  let h = Math.max(0, ms / HOUR), from = ROOM;
  for (let i = 0; i < CURVE.length; i++) {
    const [to, t] = CURVE[i];
    if (h < t) { const c = from + (to - from) * h / t, u = c < 100 ? 1 : 10; return { s: i + 1, to, hold: to === from, c: Math.round(c / u) * u }; }
    h -= t; from = to;
  }
  // 降溫：h 是燒完後幾小時。開排氣孔前照「開始後 30 小時約 400°」的速度；燒完 15 小時（約 490°）開排氣孔後變快
  // 2026-12-25 小美實測：開始後 26.5 小時 492°（開排氣孔）、41.72 小時 34°。假設每窯都在差不多時間開排氣孔
  const slow = x => ROOM + (from - ROOM) * Math.pow((400 - ROOM) / (from - ROOM), x / 18.5), v = slow(15), vent = h >= 15;
  const c = vent ? ROOM + (v - ROOM) * Math.pow((34 - ROOM) / (v - ROOM), (h - 15) / 15.22) : slow(h), u = c < 100 ? 1 : 10;
  return { s: 0, cool: true, vent, c: Math.round(c / u) * u };
}
const store = {
  get(k, d) { try { return Keychain.contains('kiln_' + k) ? JSON.parse(Keychain.get('kiln_' + k)) : d; } catch (e) { return d; } },
  set(k, v) { try { Keychain.set('kiln_' + k, JSON.stringify(v)); } catch (e) {} },
};
let S = store.get('state', null), ui = store.get('ui', {}), note = '';
const now = Date.now();
if (now - (ui.t || 0) > 5 * 6e4) ui = {};

const HOME = store.get('home', {}); // 後台搬家後記住新網址
async function api(action, data) {
  try {
    const r = new Request(HOME.from === CFG.u ? HOME.u : CFG.u);
    r.method = 'POST'; r.timeoutInterval = 20;
    r.headers = { 'Content-Type': 'text/plain;charset=utf-8' };
    r.body = JSON.stringify(Object.assign({ key: CFG.k, action: action }, data || {}));
    const o = await r.loadJSON();
    if (/^https:\/\/kilnlog\.[a-z0-9-]+\.workers\.dev\/$/.test(o.moved || '')) store.set('home', { from: CFG.u, u: o.moved });
    if (o.runs) {
      const live = o.runs.filter(x => x.status === 'firing'), done = o.runs.filter(x => x.status === 'done').slice(0, 5);
      const ids = live.concat(done).map(x => x.id);
      S = { runs: live.concat(done), bills: o.bills.filter(b => b.ids.some(i => ids.includes(i))), month: o.month, price: o.price, at: Date.now() };
      store.set('state', S);
    }
    return o;
  } catch (e) { return { ok: false, net: true, msg: '連不上網路，請再試一次' }; }
}
const firing = k => S && S.runs.find(r => r.kiln === k && r.status === 'firing');
const say = o => { if (o.msg) note = o.msg.split('\n')[0]; };

/* ---------- 按鈕 ---------- */
async function act(id) {
  const [a, k, v] = id.split(':'), r = firing(k);
  if (a === 'open') {
    if (ui.open === k) { ui = {}; return; }
    ui = { open: k, t: now, at: now, id: r ? r.id : '', c: r ? Math.round((r.closeAt - r.startAt) / HOUR * 100) / 100 : 4.5, o: r ? Math.round((r.openAt - r.startAt) / HOUR * 100) / 100 : 30 };
    return;
  }
  if (a === 'close') { ui = {}; return; }
  if (a === 'now') { // 一按就開始，要改時間再點那一塊
    const o = await api('start', { kiln: k, closeH: 4.5, openH: 30, at: now, cid: 'n' + now });
    ui = {}; say(o); return;
  }
  if (ui.open !== k && a !== 'finish') { ui = {}; note = '等太久了，請再按一次' + k; return api('state'); }
  if (a === 'c' || a === 'o') {
    if (a === 'c') ui.c = Math.min(Math.max(0.5, Math.round(ui.c * 2 + Number(v)) / 2), 72, ui.o - 0.5); // 關窯門一次半小時
    else ui.o = Math.min(Math.max(Math.floor(ui.c) + 1, Math.floor(ui.o) + Number(v)), 168);
    ui.sure = false; return;
  }
  let o;
  if (a === 'go') o = await api('start', { kiln: k, closeH: ui.c, openH: ui.o, at: ui.at, cid: 'w' + ui.at });
  if (a === 'save' && ui.id) o = await api('times', { id: ui.id, closeH: ui.c, openH: ui.o });
  if (a === 'cancel') { if (!ui.sure) { ui.sure = true; return; } if (ui.id) o = await api('cancel', { id: ui.id, only: 'firing' }); }
  if (a === 'finish' && v) o = await api('finish', { id: v });
  if (!o) { ui = {}; return api('state'); }
  say(o); if (o.ok) ui = {};
}

/* ---------- 時間 ---------- */
const tw = ms => { const d = new Date(ms + 8 * HOUR); return { m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), i: String(d.getUTCMinutes()).padStart(2, '0'), n: Math.floor((ms + 8 * HOUR) / 864e5) }; };
const clock = ms => { const t = tw(ms); return (t.h < 12 ? '上午 ' : '下午 ') + (t.h % 12 || 12) + ':' + t.i; };
const when = ms => { const t = tw(ms), k = t.n - tw(now).n; return ({ '-1': '昨天', 0: '今天', 1: '明天', 2: '後天' }[k] || t.m + '/' + t.d) + clock(ms); };
const money = v => String(Math.round(v)).replace(/\B(?=(\d{3})+$)/g, ',');

/* ---------- 畫面 ---------- */
function kilnImage(k, mode) {
  const d = new DrawContext(), box = (c, x, y, w, h, r) => { const p = new Path(); p.addRoundedRect(new Rect(x, y, w, h), r, r); d.addPath(p); d.setFillColor(C(c)); d.fillPath(); };
  d.size = new Size(100, 112); d.opaque = false; d.respectScreenScale = true;
  box('#14233B', 17, 92, 8, 20, 3); box('#14233B', 75, 92, 8, 20, 3); box('#F4F8F7', 4, 6, 92, 94, 12);
  box(mode === 'fire' ? '#FF7A1A' : T[k].door, 16, 18, 68, 70, 6);
  if (mode === 'fire') box(T[k].door, 16, 18, 50, 70, 5);
  d.setFillColor(C(mode === 'fire' ? '#FFC27A' : mode === 'hot' ? '#FF7A1A' : '#14233B'));
  d.fillEllipse(mode === 'fire' ? new Rect(34, 39, 14, 14) : new Rect(43, 39, 14, 14));
  box('#F4F8F7', mode === 'fire' ? 55 : 73, 58, 5, 18, 2);
  return d.getImage();
}
const row = (p, h) => { const s = p.addStack(); s.layoutHorizontally(); s.centerAlignContent(); if (h) s.size = new Size(0, h); return s; };
const col = p => { const s = p.addStack(); s.layoutVertically(); return s; };
function text(p, s, size, color, weight) {
  const t = p.addText(s); t.textColor = C(color); t.lineLimit = 1; t.minimumScaleFactor = 0.6;
  t.font = weight === 'b' ? Font.boldSystemFont(size) : weight === 'n' ? Font.semiboldRoundedSystemFont(size) : weight === 'x' ? Font.blackSystemFont(size) : Font.systemFont(size);
  return t;
}
function button(p, label, id, bg, ink, w, h, size) {
  const s = p.addStack(); s.layoutHorizontally(); s.centerAlignContent(); s.size = new Size(w, h); s.backgroundColor = C(bg); s.cornerRadius = h / 2;
  if (!w) s.addSpacer(); text(s, label, size || 15, ink, 'b'); if (!w) s.addSpacer();
  if (/^https:/.test(id)) s.url = id; else s.setAction(label, { id: id });
  return s;
}
function panel(w, k, h) { const p = w.addStack(); p.layoutHorizontally(); p.centerAlignContent(); p.backgroundColor = C(T[k].bg); p.size = new Size(0, h); p.setPadding(0, 18, 0, 18); return p; }

function expanded(w, k) {
  const c = T[k], r = S.runs.find(x => x.id === ui.id), base = r ? r.startAt : ui.at, p = panel(w, k, 176), v = col(p);
  const top = row(v, 34); text(top, k, 24, c.ink, 'x'); top.addSpacer(8); text(top, r ? '調整時間' : '要開始燒嗎？', 15, c.ink, 'b'); top.addSpacer(); button(top, '關閉', 'close:' + k, c.soft, c.ink, 58, 30, 14);
  for (const [f, name] of [['c', '關窯門'], ['o', '開窯門']]) {
    const l = row(v, 44), t = col(l); text(t, name, 16, c.ink, 'b'); text(t, when(base + ui[f] * HOUR), 13, c.ink);
    l.addSpacer(); button(l, '−', f + ':' + k + ':-1', c.soft, c.ink, 38, 38, 22);
    const n = row(l, 38); n.size = new Size(54, 38); text(n, String(ui[f]), 27, c.ink, 'n'); button(l, '＋', f + ':' + k + ':1', c.soft, c.ink, 38, 38, 20);
  }
  v.addSpacer(6); const b = row(v, 40);
  if (r) { button(b, ui.sure ? '確定取消' : '取消這次', 'cancel:' + k, ui.sure ? '#FFD9C2' : c.soft, ui.sure ? '#7A2600' : c.ink, 0, 40); b.addSpacer(10); button(b, '存新時間', 'save:' + k, c.main, c.on, 0, 40); }
  else button(b, '開始計時', 'go:' + k, c.main, c.on, 0, 40, 17);
}
const label = q => q.cool ? '降溫 約' + q.c + '°' : 'S' + q.s + '　約 ' + q.c + '°';
function busy(w, k, small) {
  const c = T[k], r = firing(k), closing = now < r.closeAt, over = now >= r.openAt, q = heat(now - r.startAt), p = panel(w, k, small ? 64 : 120), v = col(p);
  const card = label(q); // 現在溫度小字卡（推算）
  if (small) { text(v, k, 18, c.ink, 'x'); const l = row(v); text(l, over ? '可以開窯門了' : closing ? when(r.closeAt) + ' 關窯門' : when(r.openAt) + ' 開窯門', 15, c.ink, 'b'); }
  else {
    const t = row(v); text(t, k, 22, c.ink, 'x'); t.addSpacer(8); text(t, over ? '開之前先確認窯溫' : closing ? '後關窯門' : '後開窯門', 15, c.ink, 'b');
    if (over) { v.addSpacer(4); text(v, '可以開窯門了', 26, c.ink, 'x'); v.addSpacer(6); button(v, '這次燒完了', 'finish:' + k + ':' + r.id, c.main, c.on, 120, 32); }
    else { timer(v, closing ? r.closeAt : r.openAt, 42, c); text(v, when(r.closeAt) + ' 關', 13, c.ink, closing ? 'b' : ''); text(v, when(r.openAt) + ' 開', 13, c.ink, closing ? '' : 'b'); }
  }
  p.addSpacer();
  const tag = (to, W) => { const s = to.addStack(); s.layoutHorizontally(); s.centerAlignContent(); s.size = new Size(W, 26); s.backgroundColor = C(c.main); s.cornerRadius = 13; text(s, card, 14, c.on, 'b'); };
  if (small) { tag(p, 92); p.addSpacer(8); picture(p, k, closing ? 'fire' : 'hot', 48); }
  else { const z = col(p), i = row(z, 72); i.size = new Size(96, 72); picture(i, k, closing ? 'fire' : 'hot', 72); z.addSpacer(6); tag(z, 96); }
  p.setAction(k + '調整時間', { id: 'open:' + k });
}
function timer(p, at, size, c) { if (!at) return; const d = p.addDate(new Date(at)); d.applyTimerStyle(); d.font = Font.semiboldRoundedSystemFont(size); d.textColor = C(c.ink); d.lineLimit = 1; d.minimumScaleFactor = 0.5; }
function picture(p, k, mode, h) { const i = p.addImage(kilnImage(k, mode)); i.imageSize = new Size(h * 100 / 112, h); }
function idle(w, k, small, h) {
  const c = T[k], p = panel(w, k, h || (small ? 54 : 80)); picture(p, k, 'idle', small ? 40 : h > 80 ? 74 : 58); p.addSpacer(14); text(p, k, small ? 20 : 26, c.ink, 'x'); p.addSpacer();
  const b = row(p, small ? 32 : 40); b.size = new Size(82, small ? 32 : 40); b.backgroundColor = C(c.main); b.cornerRadius = 20; text(b, '開始燒', 16, c.on, 'b'); b.setAction(k + '開始燒，關窯門 4.5 小時、開窯門 30 小時', { id: 'now:' + k });
  p.setAction(k + '先調整時間', { id: 'open:' + k });
}
function log(w, room) {
  const p = w.addStack(); p.layoutHorizontally(); p.setPadding(10, 18, 0, 18); const v = col(p), t = tw(now);
  if (note) { const n = row(v, 22); text(n, note, 14, '#B23B00', 'b'); n.addSpacer(); room -= 22; }
  const h = row(v, 34); text(h, t.m + ' 月電費 ', 15, '#14233B', 'b'); text(h, money(S.month.cost), 24, '#14233B', 'n'); text(h, ' 元', 15, '#14233B', 'b'); h.addSpacer();
  button(h, '記電表', APP + '&meter=1', '#14233B', '#FFFFFF', 70, 30, 14); room -= 44;
  for (const r of S.runs.filter(x => x.status === 'done').slice(0, Math.max(0, Math.floor(room / 25)))) {
    const l = row(v, 25), b = S.bills.find(x => x.ids.includes(r.id)), d = tw(r.startAt);
    text(l, r.kiln, 14, '#14233B', 'b'); l.addSpacer(10); text(l, d.m + '/' + d.d, 14, '#46566C'); l.addSpacer();
    text(l, b ? (b.ids.length > 1 ? '合併 ' : '') + b.kwh + ' 度' : '還沒填電表', 14, '#46566C');
    if (b) { l.addSpacer(10); text(l, money(b.cost) + ' 元', 15, '#14233B', 'n'); }
  }
}
const APP = CFG.app;
function draw(family) {
  const w = new ListWidget(); w.setPadding(0, 0, 0, 0); w.spacing = 0; w.backgroundColor = C('#F2F5FB');
  if (!S) { w.setPadding(20, 20, 20, 20); text(w, '窯燒紀錄', 22, '#14233B', 'x'); w.addSpacer(8); text(w, note || '讀不到紀錄，按一下重試', 15, '#46566C'); w.addSpacer(10); w.addRefreshButton('重新讀取'); return w; }
  if (family === 'small') { const k = NAMES.find(firing) || '小美'; w.backgroundColor = C(T[k].bg); w.setPadding(14, 14, 14, 14); const r = firing(k), c = T[k];
    text(w, k, 22, c.ink, 'x'); if (r) { timer(w, now < r.closeAt ? r.closeAt : r.openAt, 30, c); text(w, now < r.closeAt ? '後關窯門' : now < r.openAt ? '後開窯門' : '可以開窯門了', 14, c.ink, 'b'); w.addSpacer(6); text(w, label(heat(now - r.startAt)), 16, c.ink, 'b'); } else text(w, '沒有在燒', 15, c.ink); w.addSpacer(); w.url = APP; return w; }
  if (ui.open && (firing(ui.open) ? firing(ui.open).id : '') !== ui.id) { ui = {}; note = note || '紀錄剛剛有變動，請再看一次'; }
  const tall = family !== 'medium';
  if (!tall) { // 中型放不下全部：展開時只顯示那一台
    if (ui.open) expanded(w, ui.open); else for (const k of NAMES) firing(k) ? busy(w, k, true) : idle(w, k, false);
    w.addSpacer(); w.backgroundColor = C(T[ui.open || '大美'].bg); return w;
  }
  let used = 0;
  const calm = !ui.open && !NAMES.some(firing) ? 100 : 0; // 都沒在燒：色塊加高
  for (const k of NAMES) {
    const f = firing(k), other = ui.open && ui.open !== k;
    if (ui.open === k) { expanded(w, k); used += 176; } else if (f) { busy(w, k, !!other); used += other ? 64 : 120; } else { idle(w, k, !!other, calm); used += calm || (other ? 54 : 80); }
  }
  log(w, 345 - used); w.addSpacer();
  return w;
}

const id = config.runsInWidget && args.widgetAction && args.widgetAction.id;
// 按一下會執行兩次：先處理動作，再重畫一次。重畫那次直接用剛存好的資料，不再連網路
const last = store.get('last', {}), fresh = !id && config.runsInWidget && S && now - (last.t || 0) < 20000;
if (id) { await act(String(id)); if (!S) await api('state'); store.set('last', { t: Date.now(), note: note }); }
else if (fresh) note = last.note || '';
else { const o = await api('state'); if (!o.ok) note = o.msg || ''; }
store.set('ui', ui);
const w = draw(config.widgetFamily || 'large');
const due = S ? S.runs.filter(r => r.status === 'firing').reduce((a, r) => a.concat(r.closeAt, r.openAt), []).filter(x => x > now) : [];
w.refreshAfterDate = new Date(Math.min(now + 15 * 6e4, ...due.map(x => x + 2000)));
Script.setWidget(w);
if (config.runsInApp) await w.presentLarge();
Script.complete();

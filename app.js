'use strict';
const HOUR = 36e5, KILNS = ['小美', '大美'], $ = s => document.querySelector(s), LS = localStorage;
const get = (k, d) => { try { const v = JSON.parse(LS.getItem('kiln_' + k)); return v ?? d; } catch { return d; } };
const put = (k, v) => { try { LS.setItem('kiln_' + k, JSON.stringify(v)); } catch {} };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/* 安裝連結：#setup=base64url({u,k}) */
const okUrl = u => /^https:\/\/(script\.google\.com\/macros\/s\/[\w-]+\/exec|kilnlog\.[a-z0-9-]+\.workers\.dev\/)$/.test(u) || (location.hostname === 'localhost' && u === location.origin + '/api');
(() => {
  const m = location.hash.match(/setup=([\w-]+)/);
  if (m) try { const c = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))); if (okUrl(c.u) && c.k) {
    const old = get('cfg');
    if (old && old.from === c.u) put('cfg', { ...old, k: c.k }); // 舊連結，後台已經搬到新的
    else if (!old || old.u === c.u || confirm('這個連結會換到另一個後台，之後的紀錄和照片會傳到那裡。確定是你自己的連結嗎？')) put('cfg', { u: c.u, k: c.k });
  } } catch {}
})();
const cfg = get('cfg'), link = k => location.origin + location.pathname + '#setup=' + btoa(JSON.stringify({ u: cfg.u, k })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

let S = get('state'), skew = 0, busy = false, offline = false;
let ui = {};               // {start:'大美'} {times:id} {rec:id} {meter:{id,which}} {price:true}
let draft = {};            // 輸入中的值
let queue = get('queue', []), syncing = false, ep = '';
const now = () => Date.now() + skew;

/* ---------- 時間（台灣、12 小時制） ---------- */
const tw = ms => { const d = new Date(ms + 8 * HOUR); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), i: String(d.getUTCMinutes()).padStart(2, '0'), n: Math.floor((ms + 8 * HOUR) / 864e5) }; };
const clock = ms => { const t = tw(ms); return `${t.h < 12 ? '上午' : '下午'} ${t.h % 12 || 12}:${t.i}`; };
const when = ms => { const t = tw(ms), k = t.n - tw(now()).n; return ({ '-1': '昨天', 0: '今天', 1: '明天', 2: '後天' }[k] || `${t.m}/${t.d}`) + clock(ms); };
const span = ms => { const m = Math.max(1, Math.ceil(ms / 6e4)), h = Math.floor(m / 60); return (h ? `<span class="n">${h}</span><small>小時</small>` : '') + (m % 60 || !h ? `<span class="n">${m % 60}</span><small>分</small>` : ''); };
const fmt = v => Number(v).toFixed(2), kwh = v => String(Math.round(v * 100) / 100), money = v => Number(v).toLocaleString('en-US');

// 升溫曲線（兩台一樣）：[燒到幾度, 花幾小時]。溫度是照這張表推算，不是窯裡實測；改這裡時 widget.js 也要一起改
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
function curve(r, t) {
  const el = t - r.startAt, n = heat(el);
  if (n.cool) return `<div class="heat"><div class="row"><span>現在約 <span class="n">${n.c}°</span></span><span>${n.vent ? '以已開排氣孔推算' : '降溫中'}</span></div></div>`;
  const W = 320, H = 92, all = CURVE.reduce((a, c) => a + c[1], 0), x = h => h / all * W, y = c => H - 4 - c / 1200 * (H - 12);
  let h = 0; const p = [[0, y(ROOM)]], tag = CURVE.map(([c, d], i) => { const a = h; h += d; p.push([x(h), y(c)]); return `<text x="${x(a + d / 2).toFixed(1)}" y="${H + 14}" class="${i + 1 === n.s ? 'now' : ''}">S${i + 1}</text>${i ? `<path class="tick" d="M${x(a).toFixed(1)} ${H - 4}v6"/>` : ''}`; }).join('');
  const nx = x(Math.max(0, el) / HOUR), k = n.s, a = p[k - 1], b = p[k], ny = a[1] + (b[1] - a[1]) * (nx - a[0]) / (b[0] - a[0]), d = q => 'M' + q.map(v => v.map(z => z.toFixed(1)).join(' ')).join('L');
  return `<div class="heat"><div class="row"><span>現在約 <span class="n">${n.c}°</span></span><span>S${n.s} ${n.hold ? `持溫 ${n.to}°` : `燒到 ${n.to}°`}</span></div>
    <svg viewBox="-6 0 ${W + 12} ${H + 18}" role="img" aria-label="升溫曲線，現在在 S${n.s}，大約 ${n.c} 度"><path class="all" d="${d(p)}"/><path class="done" d="${d([...p.slice(0, k), [nx, ny]])}"/>${tag}<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="6"/></svg></div>`;
}

/* ---------- 後台 ---------- */
async function api(action, data = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), action === 'read' ? 60000 : 30000);
  try {
    // text/plain 才不會被瀏覽器先送一次預檢（Apps Script 不支援）
    const r = await fetch(cfg.u, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: cfg.k, action, ep, ...data }), signal: c.signal });
    if (!r.ok) throw new Error('http');
    const o = await r.json();
    if (o.moved && o.moved !== cfg.u && okUrl(o.moved)) { cfg.from = cfg.u; cfg.u = o.moved; put('cfg', cfg); } // 後台搬家：下次直接連新的
    if (o.runs) { S = o; skew = o.now - Date.now(); put('state', S); }
    offline = false;
    return o;
  } catch (e) { offline = true; return { ok: false, net: true, msg: '連不上網路，請再試一次' }; }
  finally { clearTimeout(t); }
}
// guess：先把畫面改好再存檔，按了立刻有反應；存檔失敗就還原
let chain = Promise.resolve(), saving = 0;
function act(action, data, after, guess) {
  if (!guess) return slow(action, data, after);
  const before = JSON.stringify(S); saving++;
  guess(); after?.(); render();
  const job = chain.then(() => api(action, data)); chain = job.catch(() => {});
  return job.then(o => { saving--; if (!o.ok) S = JSON.parse(before); render(); if (o.msg) toast(o.msg); return o; });
}
async function slow(action, data, after) {
  if (busy) return; busy = true; render();
  const o = await api(action, data); busy = false;
  if (o.ok && after) after(o);
  render(); if (o.msg) toast(o.msg);
  return o;
}
async function sync() {
  if (!cfg || busy || saving || syncing) return;
  syncing = true;
  try {
    for (const q of [...queue]) {
      if (!queue.some(x => x.cid === q.cid)) continue;
      const o = await api('start', q);
      if (o.net || o.retry || o.auth === false) break; // 留著下次再傳
      const dropped = !queue.some(x => x.cid === q.cid);
      queue = queue.filter(x => x.cid !== q.cid); put('queue', queue);
      if (dropped) { if (o.ok) await api('cancel', { cid: q.cid }); }
      else if (o.msg) toast(o.msg);
    }
    if ('serviceWorker' in navigator) try { const g = await navigator.serviceWorker.getRegistration(); ep = (await g?.pushManager?.getSubscription())?.endpoint || ''; } catch { ep = ''; }
    const o = await api('state');
    if (o.auth === false) { S = null; toast(o.msg); }
  } catch {} finally { syncing = false; }
  softRender();
}
let tt; const toast = m => { const e = $('#toast'); e.textContent = m; e.className = 'on'; clearTimeout(tt); tt = setTimeout(() => e.className = '', 5000); };

/* ---------- 畫面 ---------- */
const icon = (n, c = '') => `<svg class="k ${c}" aria-hidden="true"><use href="#k-${n}"/></svg>`;
const btn = (a, label, cls = 'btn', arg = '') => `<button class="${cls}" data-a="${a}" data-v="${esc(arg)}" ${busy ? 'disabled' : ''}>${label}</button>`;

function stepper(base) {
  const c = Number(draft.closeH), o = Number(draft.openH), at = h => h > 0 ? when(base + h * HOUR) : '請填時間';
  const r = (k, name, h, u = k === 'closeH' ? '半' : '一') => `<div class="row"><div><h4>${name}</h4><small id="at-${k}">${at(h)}</small></div><div class="step">
    <button data-a="step" data-v="${k}:-1" aria-label="${name}少${u}小時">−</button><input class="n" inputmode="decimal" data-d="${k}" value="${esc(draft[k])}" aria-label="${name}小時數"><button data-a="step" data-v="${k}:1" aria-label="${name}多${u}小時">＋</button></div></div>`;
  return r('closeH', '關窯門', c) + r('openH', '開窯門', o);
}
function meterEdit() {
  const m = ui.meter;
  return `${draft.photo ? `<div class="shot"><img src="${draft.photo}" alt="剛拍的電表"></div>` : ''}
  <div class="hint" style="font-weight:700">${m.which === 'before' ? '燒前' : '燒後'}電表</div>
  <div class="val"><input class="n" inputmode="decimal" data-d="meter" value="${esc(draft.meter)}" placeholder="${draft.reading ? '判讀中' : '輸入度數'}" aria-label="電表度數"><span>度</span></div>
  <p class="hint">${draft.reading ? '正在讀照片上的數字' : esc(draft.hint || '連小數點一起輸入，例如 1685.30')}</p>
  <div class="row" style="margin-top:12px">${btn('shoot', '照相', 'btn s q')}${btn('pick', '匯入照片', 'btn s q')}${btn('meter-x', '取消', 'link')}</div>${btn('meter-ok', '數字正確，存起來', 'btn go')}`;
}
function meters(r) {
  if (ui.meter?.id === r.id) return meterEdit();
  const one = (w, name) => r[w] != null // 有數字就顯示，沒有就給三種記法
    ? `<div class="row"><span>${name}電表 <span class="n">${fmt(r[w])}</span></span>${btn('type', '修改', 'link', r.id + ':' + w)}</div>`
    : `<div class="ask" data-need="1"><span>${name}電表</span><div class="acts">${btn('type', '手動輸入', 'btn s q', r.id + ':' + w)}${btn('photo', '照相', 'btn s q', r.id + ':' + w)}${btn('album', '匯入照片', 'btn s q', r.id + ':' + w)}</div></div>`;
  if (r.id === 'next') return `<div class="meters">${one('before', '下一窯燒前')}</div>`;
  return `<div class="meters">${one('before', '燒前')}${one('after', '燒後')}${bill(r)}</div>`;
}
const billOf = r => S.bills.find(b => b.ids.includes(r.id));
function bill(r) { const b = billOf(r); return b ? `<div class="row"><span>${b.ids.length > 1 ? '合併' : ''}用電 <span class="n">${kwh(b.kwh)}</span> 度</span><span>電費 <span class="n">${money(b.cost)}</span> 元</span></div>${r.status === 'firing' && b.maybe ? '<p class="hint" style="margin:0">另一台也在燒，可能含它的用電</p>' : ''}` : ''; }

function kiln(name) {
  const cls = name === '小美' ? 'small' : 'big', wip = S.runs.some(x => x.kiln === name && x.id === 'new'), r = S.runs.find(x => x.kiln === name && x.status === 'firing');
  const wait = queue.find(q => q.kiln === name);
  if (wait) return `<section class="kiln ${cls}"><div class="top"><div class="id">${icon('hot')}<h2>${name}</h2></div></div><p class="hint">${when(wait.at)} 開始。還沒傳出去，連上網路會自動補傳，傳出去之前不會有提醒。</p>${btn('drop', '取消這次', 'link', name)}</section>`;
  if (!r) {
    if (ui.start !== name) return `<section class="kiln ${cls}"><div class="top"><div class="id">${icon('idle')}<h2>${name}</h2></div>${btn('start', '開始燒', 'btn', name)}</div></section>`;
    return `<section class="kiln ${cls}"><div class="top"><h2>${name}</h2>${icon('idle')}</div><div class="lines">${stepper(draft.at || now())}
      <div class="row"><h4>開始時間</h4>${draft.at ? `<input class="when" type="datetime-local" data-d="when" value="${esc(draft.when)}" aria-label="開始時間">` : btn('past', '現在', 'link')}</div></div>
      ${btn('go', '開始計時', 'btn go', name)}<div style="text-align:center;margin-top:6px">${btn('close', '先不要', 'link')}</div></section>`;
  }
  const t = now(), closing = t < r.closeAt, over = t >= r.openAt, total = r.openAt - r.startAt, pc = x => Math.min(100, Math.max(0, (x - r.startAt) / total * 100));
  return `<section class="kiln ${cls}"><div class="top"><div><h2>${name}</h2>
    ${over ? '<div class="next" style="font-size:26px;margin-top:12px">可以開窯門了</div><p class="hint">開之前先確認窯溫</p>' : `<div class="left">${span((closing ? r.closeAt : r.openAt) - t)}</div><div class="next">後${closing ? '關' : '開'}窯門</div>`}</div>${icon(closing ? 'fire' : 'hot', 'l')}</div>
    <div class="track"><i style="width:${pc(t)}%"></i><b style="left:${pc(r.closeAt)}%"></b><b style="left:99.4%"></b></div>
    <div class="ends"><span>${when(r.closeAt)} 關</span><span>${when(r.openAt)} 開</span></div>
    ${curve(r, t)}
    ${ui.times === r.id ? `<div class="lines" style="margin-top:8px">${stepper(r.startAt)}</div><div class="row" style="margin-top:14px">${btn('close', '不改了', 'btn s q')}${btn('times-ok', '存新時間', 'btn s', r.id)}</div>` : ''}
    ${wip ? '<p class="hint" style="min-height:166px;padding-top:12px">正在存檔和設定提醒</p></section>' : `${meters(r)}
    ${over ? btn('finish', '這次燒完了', 'btn go', r.id) : ''}
    ${ui.times === r.id ? '' : `<div class="row" style="margin-top:8px">${btn('times', '調整時間', 'link', r.id)}${btn('cancel', '取消這次', 'link', r.id)}</div>`}</section>`}`;
}
function record(r) {
  const b = billOf(r), t = tw(r.startAt), first = b && b.ids.length > 1;
  const right = b ? (first && S.runs.find(x => b.ids.includes(x.id)).id !== r.id ? '<span>合併計算</span>' : `<span>${kwh(b.kwh)} 度</span>&ensp;<span class="n">${money(b.cost)} 元</span>`) : '<span>還沒填電表</span>';
  const note = first ? '兩台同時燒，電費合併算' : b?.maybe ? '這段時間另一台也在燒，可能含它的用電' : '';
  return `<div class="rec"><button data-a="rec" data-v="${r.id}" aria-expanded="${ui.rec === r.id}"><b>${r.kiln}</b><span>${t.m}/${t.d} ${clock(r.startAt)}</span><span class="c">${right}</span></button>
    ${note ? `<p class="note">${note}</p>` : ''}${ui.rec === r.id ? `<div class="open"><p class="hint">關窯門 ${when(r.closeAt)}<br>開窯門 ${when(r.openAt)}</p>${meters(r)}${btn('cancel', '刪除這筆紀錄', 'link', r.id)}</div>` : ''}</div>`;
}
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
function foot() {
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, on = can && Notification.permission === 'granted' && ep && S.subOk;
  return `<div class="foot">${on ? `<div class="row"><b>這支手機的提醒已開</b>${btn('test', '試一次', 'link')}</div>`
    : can ? btn('push', '開啟這支手機的提醒') : `<p class="hint">要收到提醒：在 Safari 按「分享」，選「加入主畫面」，再從主畫面打開。</p>`}
    ${S.owner ? btn('share', '分享給家人', 'btn q') : ''}
    ${btn('wide', ui.wide ? '收起桌面小工具設定' : '把窯燒紀錄放到桌面', 'btn q')}${ui.wide ? wide() : ''}
    ${btn('help', ui.help ? '收起捷徑設定' : '設定捷徑按鈕', 'btn q')}${ui.help ? help() : ''}</div>`;
}
// 貼進 Scriptable 的啟動程式：畫面程式從這個網站更新，鑰匙只留在手機
const loader = () => `// 窯燒紀錄
const CFG = ${JSON.stringify({ u: cfg.u, k: cfg.k, app: link(cfg.k) })};
const fm = FileManager.local(), file = fm.joinPath(fm.documentsDirectory(), 'kiln-widget.js');
let code = fm.fileExists(file) ? fm.readString(file) : '';
if (!code || !config.runsInWidget || Date.now() - fm.modificationDate(file).getTime() > 216e5) {
  try {
    const r = new Request('${location.origin + location.pathname}widget.js?t=' + Date.now());
    r.timeoutInterval = 8;
    const s = await r.loadString();
    if (r.response.statusCode === 200 && s.startsWith('// 窯燒紀錄 桌面小工具')) { code = s; fm.writeString(file, s); }
  } catch (e) {}
}
if (!code) throw new Error('第一次請先連上網路，在 Scriptable 裡按執行');
await new Function('CFG', 'return (async () => {' + code + '\\n})()')(CFG);
`;
const wide = () => `<ol class="how"><li>到 App Store 安裝免費的 <b>Scriptable</b></li>
  <li>按這裡 ${copyBtn('widget', '複製小工具程式')}</li>
  <li>打開 Scriptable，按右上角「＋」，在空白處長按貼上</li>
  <li>點上面的名稱，改成 <b>窯燒紀錄</b>，再按右下角的執行鍵，會看到預覽</li>
  <li>回桌面長按空白處，按「編輯」，加入小工具，選 Scriptable 的<b>大型</b></li>
  <li>長按剛放上的小工具，選「編輯小工具」，Script 選<b>窯燒紀錄</b></li></ol>
  <p class="hint">程式裡有你的鑰匙，不要傳給別人。家人要從自己手機的窯燒紀錄複製。</p>`;
const copyBtn = (v, l = '複製') => btn('copy', l, 'btn s q', v);
const help = () => `<ol class="how"><li>打開「捷徑」App，按右上角「＋」，名稱改成 <b>小美</b></li>
  <li>加入「<b>日期</b>」，保持「目前的日期」</li>
  <li>加入「<b>要求輸入</b>」：類型選「數字」，問題打「幾小時後關窯門？」，預設答案 4.5</li>
  <li>再加一個「<b>要求輸入</b>」：類型選「數字」，問題打「幾小時後開窯門？」，預設答案 30</li>
  <li>加入「<b>取得 URL 內容</b>」，貼上網址 ${copyBtn('url', '複製網址')}</li>
  <li>展開它：方法選 <b>POST</b>，要求內文選 <b>JSON</b>，新增 6 個「文字」欄位：
    <dl><dt>key</dt><dd>${copyBtn('key', '複製鑰匙')}</dd><dt>action</dt><dd>start</dd><dt>kiln</dt><dd>小美</dd><dt>closeH</dt><dd>選第 1 個「要求輸入」</dd><dt>openH</dt><dd>選第 2 個「要求輸入」</dd><dt>at</dt><dd>選「日期」，格式改 ISO 8601 並包含時間</dd></dl></li>
  <li>加入「<b>取得辭典值</b>」，鍵打 <b>msg</b></li>
  <li>加入「<b>顯示通知</b>」，內容選「辭典值」，按完成</li>
  <li>長按這個捷徑選「複製」，把名稱和 kiln 都改成 <b>大美</b></li>
  <li>回到桌面長按空白處，按「編輯」，加入「捷徑」的中型小工具，放上小美和大美</li></ol>
  <p class="hint">捷徑裡有你的鑰匙，只能傳給家人。</p>`;
function render() {
  const app = $('#app');
  if (!cfg) { app.innerHTML = '<div class="msg"><h1>窯燒紀錄</h1>請用安裝連結打開這一頁。</div>'; return; }
  if (!S) { app.innerHTML = `<div class="msg"><h1>窯燒紀錄</h1>${offline ? '連不上網路，連上後會自動打開。' : '正在讀取紀錄'}</div>`; return; }
  const f = document.activeElement?.dataset?.d, pos = f && document.activeElement.type === 'text' ? document.activeElement.selectionStart : null;
  const done = S.runs.filter(r => r.status === 'done'), show = done.slice(0, ui.all ? 300 : 20);
  app.innerHTML = KILNS.map(kiln).join('') + (offline ? '<div class="bar">目前沒有網路，畫面是上次的資料</div>' : '') +
    `<section class="log"><div class="sum"><p>${tw(now()).m} 月電費 <span class="n">${money(S.month.cost)}</span> 元</p>${btn('price', `每度 ${S.price} 元`, 'link')}</div>
    ${ui.price ? `<div class="row" style="margin-bottom:14px"><label>每度 <input class="n" style="width:76px;font-size:28px;border-bottom:3px solid" inputmode="decimal" data-d="price" value="${esc(draft.price)}" aria-label="每度電單價"> 元</label>${btn('price-ok', '存起來', 'btn s')}</div>` : ''}
    ${S.runs.some(r => r.status === 'firing') ? '' : meters(run('next'))}
    ${show.map(record).join('') || '<div class="rec"><p class="hint" style="padding:14px 0">燒完第一窯，紀錄會出現在這裡。</p></div>'}
    ${done.length > show.length ? btn('all', '看更早的紀錄', 'link') : ''}${foot()}</section>`;
  if (f) { const e = app.querySelector(`[data-d="${f}"]`); if (e) { e.focus({ preventScroll: true }); if (pos != null) try { e.setSelectionRange(pos, pos); } catch {} } }
}
// 正在打字時不要重畫，避免鍵盤收起來
const softRender = () => { if (!document.activeElement?.dataset?.d) render(); };

/* ---------- 操作 ---------- */
const reset = () => { ui = { all: ui.all, help: ui.help, wide: ui.wide }; draft = {}; };
// 'next'：還沒開始燒，先記下一窯的燒前電表
const run = id => id === 'next' ? { id, before: S.next ?? null, after: null, status: 'next' } : S.runs.find(r => r.id === id);
const local = ms => { const t = new Date(ms + 8 * HOUR); return t.toISOString().slice(0, 16); };
const hrs = ms => String(Math.round(ms / HOUR * 100) / 100);
const checkHours = () => { const c = Number(draft.closeH), o = Number(draft.openH); if (!(c > 0 && c <= 72 && o <= 168)) return '時間超出範圍，請重新填'; if (!(o > c)) return '開窯門要比關窯門晚'; };
const A = {
  start(v) { reset(); ui.start = v; draft = { closeH: '4.5', openH: '30' }; },
  close() { reset(); },
  step(v) { const [k, d] = v.split(':'); const u = k === 'closeH' ? .5 : 1; draft[k] = String(Math.max(u, Math.round((Number(draft[k]) || 0) / u + Number(d)) * u)); }, // 關窯門一次半小時,
  past() { draft.at = now(); draft.when = local(draft.at); },
  async go(name) {
    const bad = checkHours(); if (bad) return toast(bad);
    const q = { kiln: name, closeH: draft.closeH, openH: draft.openH, at: draft.at || now(), cid: crypto.randomUUID() };
    const o = await act('start', q, reset, () => {
      const old = S.runs.find(r => r.kiln === name && r.status === 'firing'); if (old) old.status = 'done';
      S.runs.unshift({ id: 'new', kiln: name, startAt: q.at, closeAt: q.at + q.closeH * HOUR, openAt: q.at + q.openH * HOUR, before: q.at > now() - 6e5 ? S.next ?? null : null, after: null, status: 'firing' }); if (q.at > now() - 6e5) S.next = null;
    });
    if (o?.net || o?.retry) { queue.push(q); put('queue', queue); reset(); render(); toast('先記在手機裡，連上網路會自動補傳'); }
  },
  drop(name) { if (confirm(`取消${name}這次？`)) { queue = queue.filter(q => q.kiln !== name); put('queue', queue); } },
  times(id) { const r = run(id); reset(); ui.times = id; draft = { closeH: hrs(r.closeAt - r.startAt), openH: hrs(r.openAt - r.startAt) }; },
  async 'times-ok'(id) { const bad = checkHours(); if (bad) return toast(bad); const d = { id, closeH: draft.closeH, openH: draft.openH }; await act('times', d, reset, () => { const r = run(id); r.closeAt = r.startAt + d.closeH * HOUR; r.openAt = r.startAt + d.openH * HOUR; }); },
  async cancel(id) { const r = run(id); if (confirm(r.status === 'firing' ? `取消${r.kiln}這次？提醒和紀錄都會刪除。` : `刪除${r.kiln}這筆紀錄？`)) await act('cancel', { id }, reset, () => { S.runs = S.runs.filter(x => x.id !== id); S.bills = S.bills.filter(b => !b.ids.includes(id)); }); },
  async finish(id) { const r = run(id); if ((r.before == null || r.after == null) && !confirm('電表還沒填完，之後可以在紀錄裡補。先結束這次？')) return; await act('finish', { id }, reset, () => { r.status = 'done'; }); },
  rec(id) { const same = ui.rec === id; reset(); if (!same) ui.rec = id; },
  all() { ui.all = true; },
  type(v) { const [id, which] = v.split(':'), r = run(id); const rec = ui.rec; reset(); ui.rec = rec; ui.meter = { id, which }; draft = { meter: r[which] == null ? '' : fmt(r[which]) }; setTimeout(() => $('[data-d="meter"]')?.focus(), 0); },
  photo(v, from = '#cam') { const [id, which] = v.split(':'); const rec = ui.rec; reset(); ui.rec = rec; ui.meter = { id, which }; draft = { meter: '' }; $(from).click(); },
  album(v) { A.photo(v, '#pic'); },
  pick() { $('#pic').click(); },
  shoot() { $('#cam').click(); },
  'meter-x'() { const rec = ui.rec; reset(); ui.rec = rec; },
  async 'meter-ok'() {
    const v = String(draft.meter || '').trim(), rec = ui.rec;
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(v)) return toast('電表數字不對，請再看一次');
    const { id, which } = ui.meter, r = run(id), b = which === 'before' ? Number(v) : r.before, a = which === 'after' ? Number(v) : r.after;
    if (b != null && a != null && a - b > 500 && !confirm(`這樣算起來用了 ${kwh(a - b)} 度，數字正確嗎？`)) return;
    await act('meter', { id, which, value: v }, () => { reset(); ui.rec = rec; }, () => { if (id === 'next') S.next = Number(v); else run(id)[which] = Number(v); });
  },
  help() { ui.help = !ui.help; },
  wide() { ui.wide = !ui.wide; },
  async copy(v) { const t = v === 'url' ? cfg.u : v === 'widget' ? loader() : cfg.k; try { await navigator.clipboard.writeText(t); toast('複製好了'); } catch { prompt('長按複製', t); } },
  price() { const on = ui.price; reset(); if (!on) { ui.price = true; draft.price = String(S.price); } },
  async 'price-ok'() { await act('price', { price: draft.price }, reset); },
  async push() {
    try {
      if (await Notification.requestPermission() !== 'granted') return toast('提醒沒有打開。到「設定」的「通知」裡，找到窯燒紀錄再打開');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(S.pub.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) });
      ep = sub.endpoint; await act('subscribe', { sub: sub.toJSON() });
    } catch { toast('提醒開不起來，請從主畫面打開再試一次'); }
  },
  async test() { await act('testpush'); },
  async share() {
    const o = await act('invite'); if (!o?.ok) return;
    const url = link(o.key);
    try { if (navigator.share) await navigator.share({ title: '窯燒紀錄', url }); else { await navigator.clipboard.writeText(url); toast('連結複製好了'); } }
    catch (e) { if (e.name !== 'AbortError') { ui.shareUrl = url; prompt('複製這個連結傳給家人', url); } }
  },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b || busy || !A[b.dataset.a]) return;
  const p = A[b.dataset.a](b.dataset.v); render(); await p; render();
});
document.addEventListener('input', e => {
  const k = e.target.dataset?.d; if (!k) return;
  draft[k] = e.target.value;
  if (k === 'when') { const t = Date.parse(e.target.value + ':00+08:00'); if (!isNaN(t)) draft.at = Math.min(t, now()); }
  if (k !== 'meter' && k !== 'price') for (const h of ['closeH', 'openH']) { const el = $('#at-' + h), base = ui.times ? run(ui.times).startAt : draft.at || now(); if (el) el.textContent = Number(draft[h]) > 0 ? when(base + draft[h] * HOUR) : '請填時間'; }
});
for (const s of ['#cam', '#pic']) $(s).addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || !ui.meter) return;
  const mine = ui.meter; let d;
  try {
    const url = URL.createObjectURL(f), img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    d = c.toDataURL('image/jpeg', .86);
  } catch { return toast('這張照片打不開，請重拍或手動輸入'); }
  draft = { meter: '', photo: d, reading: S.canRead, hint: '照片判讀還沒設定，請看著照片輸入' }; render();
  if (!S.canRead) return;
  const o = await api('read', { image: d.split(',')[1] });
  if (ui.meter !== mine || draft.photo !== d) return;
  draft.reading = false;
  if (o.ok) { if (!draft.meter) draft.meter = o.value; draft.hint = o.clear ? '跟照片對一下，不一樣就點數字改' : '照片不太清楚，請仔細對一下數字'; } else draft.hint = o.msg;
  render();
});
addEventListener('online', sync); document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
setInterval(() => { if (!document.hidden) softRender(); }, 15000); setInterval(() => { if (!document.hidden) sync(); }, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
// 從桌面小工具的「記電表」進來：直接捲到要填的那一格
sync().then(() => {
  if (!/meter=1/.test(location.hash) || !S) return;
  const e = document.querySelector('.kiln [data-need]') || document.querySelector('.log [data-need]');
  if (e) e.scrollIntoView({ block: 'center' }); else toast(S.runs.length ? '點下面的紀錄就能補電表' : '先按「開始燒」，就能記電表');
});

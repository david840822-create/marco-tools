/* 馬可小幫手：會計月結帳單（GitHub 上的 bill.js）
 * 流程（2026-12-24 會計會議定）：
 *   1. 選帳款月份 → 用「到貨日」抓所有「未出帳」的訂單（後台「手動生成帳單」只能選下單日，容易漏或跨月算錯）。
 *   2. 帳務系統「客戶資料」：結帳週期、結帳日（下個月幾號付）、要哪些文件（價格網路程式 ?action=billing，要價格密碼）。
 *   3. 檢查：運費（規則跟會計早上核對同一套）、金額 0、還沒送達。有問題的客戶不預先勾選。
 *   4. 以前月份漏結的單另外列出來，會計勾了才會一起出帳。
 *   5. 會計看過總表、按兩次才生成。帳單一生成，後台就會寄到客戶信箱，收不回來。這台電腦第一次正式生成成功以前，打開時預設是「演練」。
 *   ※ 2026-12-31 起跟「月結文件」合成一個「會計月結」：上面三步「1 檢查開帳／2 列印／3 檢查送出」，後兩步是 bill-docs.js。畫面只列要看的，沒問題的收起來、自動勾好。
 *   6. 每家跑完都到「一般帳單」核對真的有那一張；沒做完的留在總表，可以接著做，不用重讀訂單。
 *   7. 讀過的訂單存在這台電腦的瀏覽器（IndexedDB「mk-bill」），下次先開上次的結果；更新只重讀最近一週和張數有變的段落。
 *      用存的資料正式生成時，每一家生成前都會先重讀那一家，跟畫面不一樣就不生成。
 *   8. 「帶我練習一次」：一步一步帶第一次用的人做，整段都是演練。
 * 只透過後台自己的頁面操作（隱藏 iframe）。這個專案是公開的：不寫客戶名稱、信箱、帳號。
 * 測試：注入前設 window.__MK_BILL_DRYRUN = true → 走到預覽就停，不生成。
 */
(async function () {
  var PRICE_API = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  var KEY_STORE = 'mk-price-key', LS_FILTER = 'defaultOrderFilterData';
  if (!/super-marco\.com$/.test(location.hostname)) { alert('請在馬可供應商後台的頁面上使用。'); return; }
  var cs = document.currentScript && document.currentScript.src;
  var BASE = window.__MK_BASE || (cs ? cs.replace(/[^\/]*(\?.*)?$/, '') : 'https://david840822-create.github.io/marco-tools/');
  if (window.__MK_BILL_BUSY) { alert('會計月結帳單還在跑，請等它做完（或按「做完這一家就停」）。'); return; }
  var LOCK = !!window.__MK_BILL_DRYRUN, DRY = true, LS_LIVE = 'mk-bill-live'; // LOCK＝測試用，不能切成正式。預設演練；這台電腦正式生成成功過一次以後，打開就是正式（一樣要按兩次）
  try { if (!LOCK && localStorage.getItem(LS_LIVE)) DRY = false; } catch (e) {}
  var old = document.getElementById('mk-bill'); if (old) old.remove();

  /* ---------- 小工具 ---------- */
  /* 分頁切到背後時 Chrome 會把 setTimeout 放慢（最慢一分鐘一次），所以計時交給 Worker，它不會被放慢。Worker 不能用就退回一般的計時 */
  var TW = null, TWN = 0, TWC = {};
  function tick(k) { var f = TWC[k]; delete TWC[k]; if (f) f(); }
  try {
    TW = new Worker(URL.createObjectURL(new Blob(['onmessage=function(e){setTimeout(function(){postMessage(e.data[0])},e.data[1])}'])));
    TW.onmessage = function (e) { tick(e.data); }; TW.onerror = function () { TW = null; Object.keys(TWC).forEach(tick); };
  } catch (e) { TW = null; }
  function sleep(ms) { return new Promise(function (r) { if (!TW) { setTimeout(r, ms); return; } var k = ++TWN; TWC[k] = r; TW.postMessage([k, ms]); setTimeout(function () { tick(k); }, ms + 3000); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function txt(el) { return (el && el.innerText || '').replace(/\s+/g, ' ').trim(); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function hms(d) { return ymd(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); }
  function day(s) { return new Date(s + 'T00:00:00'); }
  function addDays(s, n) { var d = day(s); d.setDate(d.getDate() + n); return ymd(d); }
  function r1(n) { return Math.round(n * 10) / 10; }
  function money(n) { return isFinite(n) ? 'NT$ ' + r1(n).toLocaleString() : '?'; }
  function num(v) { var n = Number(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : NaN; }
  /* 分頁切到背後時 Chrome 會把計時器放慢到一秒、甚至一分鐘一次，所以逾時用「有在跑的時間」算，不然會誤判讀不到 */
  async function waitFor(fn, timeout, step) {
    step = step || 250; timeout = timeout || 15000;
    for (var used = 0, last = Date.now(); used < timeout;) {
      var r = null; try { r = fn(); } catch (e) { r = null; }
      if (r) return r;
      await sleep(step);
      var n = Date.now(); used += Math.min(n - last, Math.max(step * 4, 1000)); last = n;
    }
    return null;
  }
  // 連續幾次讀到一樣才算載入完成
  function steady(read, times) {
    var last = null, same = 0;
    return function () {
      var v = read();
      if (v && v === last) same++; else same = 0;
      last = v;
      return v && same >= (times || 3) ? v : null;
    };
  }
  function openFrame(url) {
    var f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1400px;height:1000px;visibility:hidden;';
    f.src = url;
    document.body.appendChild(f);
    return f;
  }
  function btn(root, t) { return [].find.call(root.querySelectorAll('button'), function (b) { return b.innerText.replace(/\s+/g, '') === t; }); }
  function mouse(el, type) { el.dispatchEvent(new (el.ownerDocument.defaultView.MouseEvent)(type, { bubbles: true, cancelable: true, view: el.ownerDocument.defaultView, button: 0 })); }

  /* 客戶名稱比對：全形半形、空白、括號不同都算一樣；其他不同就要會計在「馬可客戶名稱」欄填對照 */
  function norm(s) { return String(s || '').normalize('NFKC').replace(/[\s⭐★☆]/g, '').toLowerCase(); }

  /* 帳款期間：沒寫週期＝整個月；「26-25」＝上個月 26 日～這個月 25 日。看不懂的不要猜，bad＝不能出帳 */
  function periodOf(month, cycle) {
    var y = +month.slice(0, 4), m = +month.slice(5, 7), t = String(cycle || '').normalize('NFKC').replace(/[~～－–—−]/g, '-').replace(/\s/g, '');
    if (!t) return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)) };
    var c = /^(\d{1,2})-(\d{1,2})$/.exec(t);
    if (!c || +c[1] !== +c[2] + 1 || +c[1] > 28) return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)), bad: true };
    return { from: ymd(new Date(y, m - 2, +c[1])), to: ymd(new Date(y, m - 1, +c[2])) };
  }
  /* 付款期限＝期間結束的下個月幾號，幾號看「客戶資料」的「結帳日」欄；30、31＝月底。跟會計手動開帳單選的一樣
   * （2026 年 9～12 月的帳單比過）。2026-12-26 起這一欄統一寫幾號，不再是「加幾天」。後台不能選過去的日期，已經過了就用今天。 */
  function payNo(v) { var n = num(v); return n >= 1 && n <= 31 && n === Math.floor(n) ? (n >= 30 ? 31 : n) : 0; } // 0＝沒寫或看不懂（例如 60）
  function dueRaw(period, pay) {
    var n = payNo(pay); if (!n) return '';
    var y = +period.to.slice(0, 4), m = +period.to.slice(5, 7); // m 剛好是下個月（月份從 0 算）
    return ymd(new Date(y, m, Math.min(n, new Date(y, m + 1, 0).getDate())));
  }
  function dueOf(period, pay) { var d = dueRaw(period, pay), t = ymd(new Date()); return d && d < t ? t : d; }

  /* ---------- 畫面 ---------- */
  var box = document.createElement('div');
  box.id = 'mk-bill';
  box.style.cssText = 'position:fixed;inset:3vh 3vw;z-index:2147483647;background:#fff;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 40px rgba(0,0,0,.3);font:14px/1.5 "Microsoft JhengHei",sans-serif;color:#222;display:flex;flex-direction:column;';
  var TB = 'font:700 15px Microsoft JhengHei;padding:7px 16px;border:0;border-radius:8px 8px 0 0;cursor:pointer;background:';
  box.innerHTML = '<div style="display:flex;align-items:flex-end;gap:6px;background:#2e7d4f;color:#fff;padding:8px 14px 0;border-radius:8px 8px 0 0">' +
    '<b style="font-size:17px;padding:0 8px 7px 0">🧾 會計月結</b><button style="' + TB + '#fff">1 檢查開帳</button><button id="mk-b-t2" style="' + TB + '#a9c9b5">2 列印</button><button id="mk-b-t3" style="' + TB + '#a9c9b5">3 檢查送出</button>' +
    '<label id="mk-b-dl" style="background:' + (DRY ? '#ffeb3b' : '#ffcdd2') + ';color:#000;padding:1px 10px;border-radius:4px;font-weight:700;cursor:pointer;margin:0 0 7px 10px"><input id="mk-b-dry" type="checkbox"' + (DRY ? ' checked' : '') + (LOCK ? ' disabled' : '') + '> 演練（不寄給客戶）</label>' +
    '<button id="mk-b-stop" style="display:none;font:inherit;font-weight:700;padding:1px 12px;margin-bottom:7px;background:#c62828;color:#fff;border:0;border-radius:4px;cursor:pointer">做完這一家就停</button>' +
    '<span style="flex:1"></span><span style="padding-bottom:7px"><input id="mk-b-m" type="month" title="帳款月份" style="font:inherit;color:#222;background:#fff;border:0;border-radius:4px;padding:1px 4px"> <button id="mk-b-home" style="font:inherit;padding:1px 12px;cursor:pointer">回首頁</button></span>' +
    '<details style="position:relative;padding-bottom:7px"><summary style="cursor:pointer;list-style:none;font-size:18px" title="不常用的">⚙️</summary><div style="position:absolute;right:0;top:30px;width:270px;background:#fff;color:#222;border:1px solid #2e7d4f;border-radius:6px;padding:10px 12px;z-index:5;box-shadow:0 4px 16px rgba(0,0,0,.25)">只查這幾家（用、隔開）<br><input id="mk-b-who" placeholder="例：甲店、乙店" style="font:inherit;width:100%;box-sizing:border-box;margin:4px 0"><button id="mk-b-run" style="font:inherit;padding:3px 14px;cursor:pointer">開始檢查</button></div></details>' +
    '<button id="mk-b-x" style="background:none;border:0;color:#fff;font-size:20px;cursor:pointer;padding-bottom:7px">✕</button></div>' +
    '<div id="mk-b-co" style="display:none;background:#fff8e1;border-bottom:3px solid #f9a825;padding:10px 14px;font-size:16px"></div>' +
    '<div id="mk-b-st" style="padding:8px 14px;color:#555;white-space:pre-line;border-bottom:1px solid #eee">檢查只會看，不會改資料。</div>' +
    '<div id="mk-b-pg" style="display:none;padding:6px 14px;border-bottom:1px solid #eee"></div>' +
    '<div id="mk-b-body" style="flex:1;overflow:auto;padding:6px 14px 14px"></div>';
  document.body.appendChild(box);
  var $ = function (id) { return box.querySelector('#' + id); };
  function status(s) { $('mk-b-st').textContent = s; }
  var BUSY = false, G = [], STOP = false, RAW = null, COUNTS = [], ZERO = [], RESULTS = [], LASTERR = {}, HOLD = {}, WAKE = null, MISS = [], COACH = null;
  /* 進度條：讀訂單要等後台（每 100 張十幾秒），中間畫面不動，所以每秒更新「已經跑多久、多久前有動」，讓人看得出是正常還是卡住 */
  var P = null, TICK = 0;
  function mmss(ms) { var x = Math.max(0, Math.round(ms / 1000)); return x < 60 ? x + ' 秒' : Math.floor(x / 60) + ' 分 ' + x % 60 + ' 秒'; }
  function progStart() { P = { t0: Date.now(), last: Date.now(), done: 0, base: 0, total: 0, r0: 0 }; clearInterval(TICK); TICK = setInterval(progDraw, 1000); progDraw(); }
  function progBeat(done) { if (!P) return; if (done != null) { if (!P.r0) P.r0 = P.last; P.done = done; } P.last = Date.now(); progDraw(); }
  function progEnd() { clearInterval(TICK); P = null; var e = $('mk-b-pg'); if (e) e.style.display = 'none'; }
  function progText(p, now) { // now 另外傳，方便測試
    var quiet = now - p.last, pct = p.total ? Math.min(99, Math.floor(p.done / p.total * 100)) : 0, left = '';
    if (p.total && p.done < p.total) { // 剛開始還不準，先用平常的速度（一張約 0.15 秒）
      var fresh = p.done - (p.base || 0), per = fresh >= 200 ? (p.last - p.r0) / fresh : 150, ms = per * (p.total - p.done) - Math.min(quiet, per * 100);
      left = '，大約還要 ' + (ms < 60000 ? '不到 1' : Math.ceil(ms / 60000)) + ' 分鐘';
    }
    return { pct: pct, a: (p.total ? '已讀 ' + p.done.toLocaleString() + '／' + p.total.toLocaleString() + ' 張（' + pct + '%）　' : '') + '已經跑 ' + mmss(now - p.t0) + left,
      b: quiet < 45000 ? '🟢 正常在跑（後台每 100 張要等十幾秒，數字停一下是正常的）' : '🟡 後台比較慢，已經等了 ' + mmss(quiet) + '。會自己重試，不用重按；真的讀不到會寫出來' };
  }
  function progDraw() {
    var e = $('mk-b-pg'); if (!e || !P) return; var t = progText(P, Date.now());
    e.style.display = ''; e.innerHTML = (P.total ? '<div style="height:12px;background:#e3e9e5;border-radius:6px;overflow:hidden"><div style="height:100%;width:' + t.pct + '%;background:#2e7d4f"></div></div>' : '') + '<b>' + esc(t.a) + '</b>　<span style="color:#555">' + esc(t.b) + '</span>';
  }
  /* 執行中：鎖住不能再開第二份、關分頁會提醒、螢幕不休眠 */
  function leave(e) { e.preventDefault(); e.returnValue = ''; }
  async function wake() { try { if (BUSY && navigator.wakeLock && document.visibilityState === 'visible') WAKE = await navigator.wakeLock.request('screen'); } catch (e) {} }
  function busy(on) {
    BUSY = on; window.__MK_BILL_BUSY = on;
    if (on) { window.addEventListener('beforeunload', leave); wake(); } else { window.removeEventListener('beforeunload', leave); try { if (WAKE) WAKE.release(); } catch (e) {} WAKE = null; document.title = document.hidden ? '✓ 月結帳單跑完了' : TITLE; }
    ['mk-b-run', 'mk-b-m', 'mk-b-who', 'mk-b-home'].forEach(function (k) { $(k).disabled = on || !!COACH; }); if (!on) progEnd(); $('mk-b-dry').disabled = on || LOCK || !!COACH; $('mk-b-stop').style.display = on ? '' : 'none';
  }
  function docs(v) { // 第 2、3 步是 bill-docs.js；這個視窗先藏著，切回來還在
    if (BUSY) { alert('還在跑，做完再切換。'); return; }
    window.__MK_BILL_MONTH = $('mk-b-m').value; window.__MK_BD_VIEW = v; box.style.display = 'none';
    var s = document.createElement('script'); s.src = BASE + 'bill-docs.js?t=' + Date.now(); s.onerror = function () { box.style.display = 'flex'; alert('打不開，請檢查網路再按一次。'); }; document.body.appendChild(s);
  }
  $('mk-b-t2').onclick = function () { docs('print'); }; $('mk-b-t3').onclick = function () { docs('sent'); };
  $('mk-b-stop').onclick = function () { STOP = true; this.textContent = '收到，停下來中…'; };
  $('mk-b-x').onclick = function () {
    if (!BUSY) { box.remove(); if (TW) { TW.terminate(); TW = null; } return; }
    if (confirm('還在跑。要做完手上這一步就停嗎？（停下來以後再關）')) { STOP = true; $('mk-b-stop').textContent = '收到，停下來中…'; }
  };
  $('mk-b-dry').onchange = function () { DRY = LOCK || !!COACH || this.checked; $('mk-b-dl').style.background = DRY ? '#ffeb3b' : '#ffcdd2'; if (RAW) build(); };
  (function () { // 每月 15 日以前預設做上個月的帳
    var d = new Date(); if (d.getDate() <= 15) d.setDate(0);
    $('mk-b-m').value = window.__MK_BILL_MONTH || d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  })();

  /* ---------- 存在這台電腦的訂單（一段一段存，中途關掉也不會白讀） ---------- */
  function idb(mode, fn) { // 存不了（隱私模式、空間不夠）就當沒有，照樣每次重讀
    return new Promise(function (ok) {
      setTimeout(function () { ok(null); }, mode === 'readonly' ? 3000 : 10000); // 瀏覽器沒回應就當沒有，不要一直等
      try {
        var q = indexedDB.open('mk-bill', 1);
        q.onupgradeneeded = function () { q.result.createObjectStore('kv'); };
        q.onerror = q.onblocked = function () { ok(null); };
        q.onsuccess = function () {
          try {
            var db = q.result, tx = db.transaction('kv', mode), out = fn(tx.objectStore('kv'));
            tx.oncomplete = function () { db.close(); ok(out && 'result' in out ? out.result : true); }; tx.onerror = tx.onabort = function () { db.close(); ok(null); };
          } catch (e) { ok(null); }
        };
      } catch (e) { ok(null); }
    });
  }
  /* 一個月份一份：{ parts: { '起|迄': { at, n, list } }, done: 上次整個跑完的時間, start: 那次開始的時間, fr: 運費群組 } */
  async function loadSaved(month) { var c = await idb('readonly', function (o) { return o.get('m' + month); }); return c && c.v === 1 && c.parts ? c : null; }
  async function saveSaved(month, c) {
    c.v = 1; c.month = month;
    var r = await idb('readwrite', function (o) { return o.put(c, 'm' + month); });
    var ks = await idb('readonly', function (o) { return o.getAllKeys(); }); // 只留最近兩個月份
    var old = (ks || []).filter(function (k) { return k !== 'm' + month && k[0] === 'm'; }).sort().slice(0, -1);
    if (old.length) await idb('readwrite', function (o) { old.forEach(function (k) { o.delete(k); }); });
    return r;
  }
  function savedOrders(c) { // 同一張單在兩段都有（改過到貨日）：用後來讀的
    var m = {}; Object.keys(c.parts).map(function (k) { return c.parts[k]; }).sort(function (a, b) { return a.at - b.at; }).forEach(function (p) { p.list.forEach(function (o) { m[o.id] = Object.assign({}, o, { at: o.at || p.at }); }); });
    return Object.keys(m).map(function (k) { return m[k]; });
  }
  /* 這家重讀過、或出過帳：存的那一份也要跟著改，不然下次張數對不起來 */
  async function patchSaved(month, fix) {
    var c = await loadSaved(month); if (!c) return;
    Object.keys(c.parts).forEach(function (k) { var p = c.parts[k], z = k.split('|'); p.list = fix(p.list, z[0], z[1]); p.n = p.list.length; });
    await saveSaved(month, c);
  }
  /* 分段：前兩個月一個月一段，這個月五天一段；今天以後的合成最後一段 */
  function partsOf(from, to, month) {
    var out = [], today = ymd(new Date()), a = from;
    while (a <= to) {
      var d = day(a), n = d.getDate(), last = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0));
      var z = a < month + '-01' || n > 25 ? last : ymd(new Date(d.getFullYear(), d.getMonth(), Math.ceil(n / 5) * 5));
      if (a >= month + '-01' && z >= today || z > to) z = to;
      out.push([a, z]); a = addDays(z, 1);
    }
    return out;
  }

  /* ---------- 1. 未出帳的訂單（用到貨日） ---------- */
  function listRaw(doc) { // 列表頁的 React 資料，跟 morning.js 同一招；同一列有新舊兩份，都收
    var map = {}, tr = [].find.call(doc.querySelectorAll('table tbody tr'), function (t) { return /NT\$/.test(t.innerText); });
    var k = tr && Object.keys(tr).find(function (x) { return x.indexOf('__reactFiber') === 0; });
    for (var i = 0, f = k && tr[k], hit = false; i < 45 && f && !hit; i++, f = f.return) {
      [f.alternate, f].forEach(function (n) {
        var td = n && n.memoizedProps && n.memoizedProps.tableData;
        if (td && Array.isArray(td.list) && td.list.length) { hit = true; td.list.forEach(function (x) { map[String(x.id)] = x; }); }
      });
    }
    return map;
  }
  /* 一個月一個月依序讀。後台回一頁（100 張）要十幾秒，同時開幾個視窗只會互相拖慢、逾時（2026-12-24 試過），不要改成同時讀。
   * 後台把篩選條件存在 localStorage，打開列表時照它篩選；讀完還原。 */
  async function readUnbilled(from, to, only, save) { // only＝只查這幾家（名稱的一部分）：用後台的關鍵字找，一家一次讀完整個範圍
    // save＝{ month, c: 存的那一份, again: 接著上次沒跑完的 }：讀完一段存一段；不用重讀的段落直接用存的
    var prev = null; try { prev = localStorage.getItem(LS_FILTER); } catch (e) {}
    try { var pc = JSON.parse(prev).condition; if (String(pc.billedStatus) === '1' && pc.deliverDate && pc.deliverDate.from) prev = null; } catch (e) {} // 上次跑到一半被關掉留下來的，不要當成使用者自己的篩選
    function restore() { try { if (prev == null) localStorage.removeItem(LS_FILTER); else localStorage.setItem(LS_FILTER, prev); } catch (e) {} }
    window.addEventListener('pagehide', restore);
    var parts = [], frames = []; COUNTS = []; ZERO = [];
    MISS = [];
    if (only) only.forEach(function (w) { parts.push([from, to, w]); });
    else parts = partsOf(from, to, save.month);
    var by = {}, hot = addDays(ymd(new Date()), -7), use = save ? save.c : null; // 最近一週的單天天在改（早上核對），一定重讀
    var tot = 0; if (use) use.reused = false; // reused＝有用到存的
    try {
      if (!only) { // 先問總共幾張（約 4 秒），才算得出還要多久；問不到就不顯示，不影響檢查
        status('先看總共有幾張…');
        try { var all0 = await openUnbilled(from, to, frames, '', 20); all0.f.remove(); tot = all0.n; if (P) P.total = tot; } catch (e) { if (STOP) throw e; }
        progBeat();
      }
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i], pk = p[0] + '|' + p[1], tag = p[2] ? '「' + p[2] + '」' : p[0].slice(5).replace('-', '/') + '～' + p[1].slice(5).replace('-', '/') + ' 到貨', m = null, zero = 0, some = false;
        var c0 = use && use.parts[pk];
        if (c0) {
          var keepIt = save.again && c0.n && c0.at >= use.run; // 這一輪剛讀過、中途被關掉的，接著用
          if (!keepIt && !use.all && c0.n && p[1] < hot) { // 早就到貨的：只問張數，沒變就用存的
            status('看 ' + tag + ' 的單有沒有變…');
            try { var ck = await openUnbilled(p[0], p[1], frames, '', 20); ck.f.remove(); keepIt = ck.n === c0.n; } catch (e) { if (STOP) throw e; }
          }
          if (keepIt) { c0.list.forEach(function (o) { var t = o.at || c0.at; if (!by[o.id] || by[o.id].at <= t) by[o.id] = Object.assign({}, o, { at: t }); }); use.reused = true; if (P) P.base += c0.list.length; progBeat(Object.keys(by).length); continue; }
        }
        status('讀取 ' + tag + '、未出帳的訂單…');
        for (var t = 0; t < 3 && !m; t++) {
          var o = null, at1 = Date.now();
          try {
            o = await openUnbilled(p[0], p[1], frames, p[2]);
            if (!o.n) { if (some || ++zero < 2) continue; m = {}; if (!p[2] && p[0] <= ymd(new Date())) ZERO.push(p); break; } // 後台慢的時候也會顯示 0，要兩次都是 0、而且沒看過有單才算
            some = true;
            m = await pageUnbilled(o, function (c) { status('讀取 ' + tag + '、未出帳的訂單…（' + c + '/' + o.n + '）　第 ' + (i + 1) + '/' + parts.length + (only ? ' 家' : ' 段') + '\n' + (only ? '請等一下，這個分頁不要關。' : '可以切去做別的事（會慢一點），這個分頁不要關。讀過的會存起來，中途關掉，下次會接著讀。')); progBeat(Object.keys(by).length + c); });
          } catch (e) { if (STOP || t === 2 || (t && !o)) throw e; } finally { if (o) o.f.remove(); }
        }
        if (!m) throw new Error('讀不到 ' + tag + ' 的訂單，請再按一次「開始檢查」');
        if (p[2]) { // 關鍵字也會找到備註、品項有這個字的別家，只留名稱有這個字的
          Object.keys(m).forEach(function (k) { if (norm(m[k].buyerAbbrName || m[k].buyerName).indexOf(norm(p[2])) < 0) delete m[k]; });
          if (!Object.keys(m).length) MISS.push(p[2]);
          COUNTS.push(p[2] + ' ' + Object.keys(m).length + ' 張');
        }
        var raws = Object.keys(m).map(function (k) { return m[k]; });
        if (raws.some(function (x) { return !('billed' in x) || !('freightAmount' in x) || !('buyerId' in x) || !('purchasingDepartmentId' in x) || !x.createAt; })) throw new Error('後台改版，讀不到訂單的出帳資料，請找維護的人');
        raws = raws.map(toOrder); raws.forEach(function (o) { o.at = at1; });
        if (use) { use.parts[pk] = { at: at1, n: raws.length, list: raws.map(function (o) { return Object.assign({}, o); }) }; await saveSaved(save.month, use); }
        raws.forEach(function (o) { if (!by[o.id] || by[o.id].at <= o.at) by[o.id] = o; });
        progBeat(Object.keys(by).length);
      }
      if (ZERO.length && tot) { // 有幾天讀到 0 張：再問一次總張數，剛好等於讀到的，才是真的沒單。問不到就留著警告
        status('核對總張數…');
        try { var all1 = await openUnbilled(from, to, frames, '', 20); all1.f.remove(); if (all1.n === Object.keys(by).length) ZERO = []; } catch (e) { if (STOP) throw e; }
      }
      return Object.keys(by).map(function (k) { return by[k]; });
    } finally {
      frames.forEach(function (f) { f.remove(); });
      window.removeEventListener('pagehide', restore); restore();
    }
  }
  /* 按了生成但不確定的，後台可能還在處理。以前重讀要十分鐘，現在一家十秒，所以另外記時間，15 分鐘內重讀也不解鎖 */
  var UNSURE = 'mk-bill-unsure';
  function unsure() { var j = {}, out = {}; try { j = JSON.parse(localStorage.getItem(UNSURE)) || {}; } catch (e) {} Object.keys(j).forEach(function (k) { if (Date.now() - j[k] < 900000) out[k] = j[k]; }); return out; }
  function markUnsure(list) { var j = unsure(), n = 0; list.forEach(function (g) { if (HOLD[g.key]) { j[g.key] = Date.now(); n++; } }); if (n) try { localStorage.setItem(UNSURE, JSON.stringify(j)); } catch (e) {} }
  function noteUnsure(k, on) { var j = unsure(); if (on) j[k] = Date.now(); else delete j[k]; try { localStorage.setItem(UNSURE, JSON.stringify(j)); } catch (e) {} } // 按生成的前一刻就記，分頁被關掉、當掉再重開也擋得住
  function halt() { if (STOP || !box.isConnected) throw new Error('已經停下來'); }
  async function openUnbilled(from, to, frames, kw, size) {
    var F = from.replace(/-/g, '/'), Z = to.replace(/-/g, '/');
    localStorage.setItem(LS_FILTER, JSON.stringify({ condition: { page: 1, size: size || 100, keywords: kw || '', buyerIds: [], districtIds: [], deliverDate: { from: F, to: Z }, orderDate: {}, deliverTime: [], billedStatus: ['1'] }, status: 'total', orderBy: 'orderDate', selectedIds: [] }));
    var f = openFrame('/order/own'), ran = 0, last = Date.now(); frames.push(f);
    function total() {
      var t = [].find.call(f.contentDocument.querySelectorAll('button,[role=tab]'), function (b) { return /^全部\(\d+\)$/.test(b.innerText.replace(/\s+/g, '')); });
      return t ? parseInt(t.innerText.replace(/\D/g, ''), 10) : -1;
    }
    function inRange() { // 畫面上的單都在到貨日範圍、都是未出帳，才算篩選成功
      var m = listRaw(f.contentDocument), ks = Object.keys(m);
      return ks.length && ks.every(function (k) { var d = ymd(new Date(m[k].deliverDate)); return d >= from && d <= to && !m[k].billed; });
    }
    function answered() { // 後台已經回過訂單列表 5 秒以上（只查幾家時用：打錯名稱不用等滿 60 秒）
      var w = f.contentWindow.performance; return w.getEntriesByType('resource').some(function (e) { return /\/order(\?|$)/.test(e.name) && /fetch|xmlhttp/.test(e.initiatorType) && !(e.responseStatus >= 400) && e.responseEnd > 0 && w.now() - e.responseEnd > 5000; });
    }
    // 一開始會先顯示「全部(0)」約 10 秒，忙的時候更久；用「有在跑的時間」算，滿 60 秒還是 0 才當成沒有
    var n = await waitFor(steady(function () {
      var now = Date.now(); ran += Math.min(now - last, 1000); last = now;
      var t = total(); return t > 0 && inRange() ? t : t === 0 && (ran > 60000 || kw && ran > 8000 && answered()) ? 'none' : null;
    }, 4), size ? 30000 : 150000);
    halt();
    if (!n) { f.remove(); throw new Error('訂單列表篩選沒成功，請重新整理後台頁面再試一次'); }
    // 別的分頁（例如會計早上核對）同時改了篩選，這一頁讀到的就不是整個月
    var mine = null; try { mine = JSON.parse(localStorage.getItem(LS_FILTER)).condition; } catch (e) {}
    if (!mine || !mine.deliverDate || mine.deliverDate.from !== F || mine.deliverDate.to !== Z || String(mine.billedStatus) !== '1' || (mine.keywords || '') !== (kw || '')) { f.remove(); throw new Error('別的分頁也在用訂單列表，請先關掉其他馬可分頁再試一次'); }
    return { f: f, n: n === 'none' ? 0 : n };
  }
  async function pageUnbilled(o, tell) {
    var doc = o.f.contentDocument, n = o.n, out = {};
    var lab = [].find.call(doc.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); });
    var ps = lab && lab.parentElement.querySelector('[role=button]');
    if (ps && ps.innerText.trim() !== '100') await pickSize(doc, ps, n);
    for (var page = 1; page <= 80; page++) {
      await waitFor(steady(function () { // 換頁後要等到真的換成新的一頁
        var m = listRaw(doc), ks = Object.keys(m);
        return ks.length && (page === 1 || ks.some(function (k) { return !out[k]; })) ? ks.sort().join() : null;
      }, 2), 90000);
      halt();
      var had = Object.keys(out).length, m = listRaw(doc);
      Object.keys(m).forEach(function (k) { out[k] = m[k]; });
      var c = Object.keys(out).length; tell(c);
      if (c >= n || (page > 1 && c === had)) break;
      var next = [].find.call(doc.querySelectorAll('button'), function (b) { return /下一頁|next page/i.test(b.getAttribute('aria-label') || '') && !b.disabled; });
      if (!next) break;
      next.click(); await sleep(400);
    }
    if (Object.keys(out).length < n) throw new Error('只讀到 ' + Object.keys(out).length + '/' + n + ' 張訂單，怕漏帳，請再按一次「開始檢查」');
    return out;
  }
  async function pickSize(doc, ps, n, wait) {
    mouse(ps, 'mousedown');
    var opt = await waitFor(function () { return [].find.call(doc.querySelectorAll('li,[role=option]'), function (o) { return o.textContent.trim() === '100'; }); }, 5000);
    if (!opt) return;
    opt.click();
    await waitFor(function () { return doc.querySelectorAll('table tbody tr').length >= Math.min(n, 100); }, wait || 15000);
  }
  function toOrder(x) {
    var o = {
      id: String(x.id), no: String(x.orderNumAlias || ''), customer: String(x.buyerAbbrName || x.buyerName || '').trim(), buyerId: String(x.buyerId || ''),
      dept: String(x.purchasingDepartmentId || ''), date: ymd(new Date(x.deliverDate)), created: hms(new Date(x.createAt)), status: x.orderStatus,
      amount: num(x.amount) / 100, freightAmt: (Number(x.freightAmount) || 0) / 100, derate: (Number(x.derateAmount) || 0) / 100,
      comment: String(x.comment || '').trim(), raw: true, gx: {}, zero: []
    };
    o.noPrice = (x.goods || []).filter(function (g) { return !(Number(g.price) > 0) && Number(g.quantity) > 0 && !/補送|贈送|招待|免費|不收|取消|缺貨|下錯/.test(String(g.remark || '')); }).length; // 跟 morning.js 的 FREE_NOTE 同一組字，也一樣只看品項自己的備註（整張單的備註常寫「如有缺貨請通知」）
    (x.goods || []).forEach(function (g) { o.gx[String(g.itemId)] = { note: String(g.remark || '').trim() }; });
    o.goods = r1(o.amount - o.freightAmt + o.derate);
    return o;
  }

  /* ---------- 2. 帳務系統「客戶資料」 ---------- */
  async function readCustomers() {
    if (window.__MK_BILL_CUSTOMERS) return window.__MK_BILL_CUSTOMERS; // 測試用
    var key = ''; try { key = localStorage.getItem(KEY_STORE) || ''; } catch (e) {}
    if (!key) {
      key = (prompt('這台電腦還沒有價格密碼（跟「更新批次價格」同一個），請輸入：') || '').trim();
      if (!key) throw new Error('沒有密碼，讀不到帳務系統的客戶資料');
    }
    var j = await (await fetch(PRICE_API + '?action=billing&key=' + encodeURIComponent(key) + '&t=' + Date.now(), { redirect: 'follow' })).json();
    if (!j || !j.ok) {
      if (j && j.badKey) { try { localStorage.removeItem(KEY_STORE); } catch (e) {} }
      throw new Error((j && j.error) || '讀不到帳務系統的客戶資料');
    }
    if (!Array.isArray(j.customers)) throw new Error('價格網路程式還是舊版，沒有客戶資料功能（要部署新版本）');
    try { localStorage.setItem(KEY_STORE, key); } catch (e) {}
    return j.customers;
  }

  /* ---------- 3. 運費規則：共用 morning.js ---------- */
  async function freightTools() {
    var src = window.__MK_MORNING_SRC || await (await fetch(BASE + 'morning.js?t=' + Date.now())).text(), T = null;
    var prev = window.__MK_MC_TEST, mc = document.getElementById('mk-mc'); if (mc) mc.id = 'mk-mc-keep'; // 不要把開著的「會計早上核對」關掉
    window.__MK_MC_TEST = function (t) { T = t; };
    try { (0, eval)(src); await waitFor(function () { return T; }, 5000, 50); } finally { if (prev) window.__MK_MC_TEST = prev; else delete window.__MK_MC_TEST; if (mc) mc.id = 'mk-mc'; }
    if (!T || !T.readFreight) throw new Error('運費規則載入失敗（morning.js 版本不對）');
    return T;
  }

  /* 預算制客戶的名單只放在 print.js 一個地方（NO_PRICE）。馬可的訂單金額不是跟他們收的金額 */
  async function budgetNames() {
    var s = window.__MK_PRINT_SRC || await (await fetch(BASE + 'print.js?t=' + Date.now())).text(), m = /var NO_PRICE = \[([^\]]*)\]/.exec(s);
    if (!m) throw new Error('讀不到預算制客戶名單（print.js 版本不對）');
    return m[1].split(',').map(function (x) { return norm(x.replace(/^\s*'|'\s*$/g, '')); }).filter(Boolean);
  }

  /* ---------- 檢查 ---------- */
  function customerMap(cust) {
    var by = {}, twice = {};
    cust.forEach(function (c) { var k = norm(c.name), p = by[k]; if (p && (payNo(p.payDay) !== payNo(c.payDay) || p.cycle !== c.cycle)) twice[k] = 1; by[k] = c; });
    var mp = {}; // 有填對照的優先
    cust.forEach(function (c) { if (!c.marcoName) return; var k = norm(c.marcoName), p = mp[k]; if (p && (payNo(p.payDay) !== payNo(c.payDay) || p.cycle !== c.cycle)) twice[k] = 1; by[k] = mp[k] = c; });
    Object.keys(twice).forEach(function (k) { by[k] = Object.assign({}, by[k], { twice: true }); });
    return by;
  }
  async function readFreightSafe(T) { // 運費群組沒讀完整，門檻會用錯，不能往下算。後台慢時常常漏掉一兩個群組，所以重讀幾次、把讀到的合起來
    var res = null, got = {}, need = [];
    for (var i = 0; i < 5; i++) {
      var fr = await T.readFreight(); halt();
      if ((fr.groups || []).length) {
        if (res) Object.assign(fr.byCustomer, Object.assign({}, res.byCustomer, fr.byCustomer));
        res = fr; need = [];
        fr.groups.forEach(function (g) { if (g.skipped || !g.cnt) return; if (g.n) got[g.name] = 1; if (!got[g.name]) need.push(g.name); });
        if (!need.length) return res;
      }
      status('讀運費群組：後台比較慢，重讀第 ' + (i + 2) + ' 次…');
    }
    throw new Error('後台太慢，運費群組沒有讀完整' + (need.length ? '（' + need.join('、') + '）' : '') + '。請過幾分鐘再按一次「開始檢查」');
  }
  function countMonths(orders) { var c = {}; orders.forEach(function (o) { var k = o.date.slice(0, 7); c[k] = (c[k] || 0) + 1; }); COUNTS = Object.keys(c).sort().map(function (k) { return +k.slice(5) + ' 月 ' + c[k] + ' 張'; }); }
  /* mode：不給＝重讀（存過的段落只補有變的）；'all'＝每一段都重讀；'saved'＝直接開上次存的，不讀訂單 */
  async function run(mode) {
    if (BUSY) return; mode = typeof mode === 'string' ? mode : '';
    var month = $('mk-b-m').value; if (!/^\d{4}-\d{2}$/.test(month)) { alert('請選月份'); return; }
    var c = null, only = $('mk-b-who').value.split(/[、，,;；\n]+/).map(function (x) { return x.trim(); }).filter(Boolean); only = only.filter(function (x, i) { return only.indexOf(x) === i; });
    if (only.some(function (x) { return norm(x).length < 2; })) { alert('「只查這幾家」每一家至少打兩個字，用、隔開'); return; }
    if (only.length > 15) { alert('「只查這幾家」一次最多 15 家；再多就清空，直接查全部'); return; }
    if (mode) only = [];
    STOP = false; busy(true); progStart(); $('mk-b-stop').textContent = '停止'; G = []; RAW = null; HOLD = {}; LASTERR = {}; Object.keys(unsure()).forEach(function (k) { HOLD[k] = '剛剛按過生成但不確定有沒有成功。先到「一般帳單」看，沒有的話，15 分鐘後再按「開始檢查」'; }); $('mk-b-body').innerHTML = '';
    try {
      status('讀帳務系統的客戶資料…');
      var by = customerMap(await readCustomers());
      var T = await freightTools(), budget = await budgetNames();
      progBeat();
      if (!only.length) c = await loadSaved(month) || { parts: {} };
      if (mode === 'saved' && !(c.done && c.fr)) throw new Error('這台電腦還沒有這個月份存好的結果，請按「整個月全部檢查」');
      var fr = mode === 'saved' ? c.fr : null;
      if (!fr && mode !== 'all') { var f0 = await idb('readonly', function (o) { return o.get('fr'); }); if (f0 && f0.fr && Date.now() - f0.at < 43200000) fr = f0.fr; } // 運費群組很少改，半天內用讀過的；「整個月重讀」一定重讀
      if (!fr) { status('讀運費群組…（後台慢的時候要兩三分鐘，半天內只讀一次）'); fr = await readFreightSafe(T); halt(); progBeat(); await idb('readwrite', function (o) { return o.put({ at: Date.now(), fr: fr }, 'fr'); }); }
      var y = +month.slice(0, 4), m = +month.slice(5, 7), at = new Date(mode === 'saved' ? c.start : Date.now()), t1 = +at;
      var from = ymd(new Date(y, m - 3, 1)), to = ymd(new Date(y, m, 0)); // 往前多抓兩個月，找漏結的
      var read, seen = {};
      if (mode === 'saved') { read = savedOrders(c); ZERO = c.zero || []; MISS = []; countMonths(read); }
      else {
        // run＝這一輪從幾點開始（跑完就清掉）。中途失敗或關掉，一小時內再按會接著讀；上次完整的結果留著，還是打得開
        var again = !!(c && c.run && t1 - c.run < 3600000 && mode !== 'all');
        if (c) { if (!again) { c.run = t1; c.all = mode === 'all'; } await saveSaved(month, c); }
        read = await readUnbilled(from, to, only.length ? only : null, c && { month: month, c: c, again: again });
        if (c) {
          countMonths(read); at = new Date(c.run); var keys = partsOf(from, to, month).map(function (p) { return p.join('|'); });
          Object.keys(c.parts).forEach(function (k) { if (keys.indexOf(k) < 0) delete c.parts[k]; });
          c.start = c.run; c.done = Date.now(); c.run = 0; c.fr = fr; c.zero = ZERO; await saveSaved(month, c);
        }
      }
      read.forEach(function (o) { seen[o.buyerId + '|' + o.created] = 1; });
      var orders = read.filter(function (o) { return !/cancel/i.test(o.status); });
      if (window.__MK_BILL_ONLY) orders = orders.filter(function (o) { return window.__MK_BILL_ONLY(o); });
      orders.forEach(function (o) { ready(o, T); });
      // 運費用「同一天、同客戶（或送同一個地方）」合併檢查；只在讀完時算一次，之後出過帳的單拿掉也不影響
      var byDay = {};
      orders.forEach(function (o) { (byDay[o.date] = byDay[o.date] || []).push(o); });
      Object.keys(byDay).forEach(function (d) { T.buildFreight(byDay[d], fr); });
      var many = {}; // 打的字對到好幾家：名稱完全一樣的才先勾，其他要自己勾
      only.forEach(function (w) {
        var hit = {}; orders.forEach(function (o) { if (norm(o.customer).indexOf(norm(w)) >= 0) hit[o.buyerId] = o.customer; });
        if (Object.keys(hit).length > 1) Object.keys(hit).forEach(function (id) { if (!only.some(function (x) { return norm(x) === norm(hit[id]); })) many[id] = w; });
      });
      RAW = { month: month, orders: orders, by: by, budget: budget, at: at, seen: seen, zero: ZERO, only: only.length ? only : null, many: many, lost: {}, billed: [], from: from, to: to, T: T, fr: fr, saved: mode === 'saved', reused: mode === 'saved' || !!(c && c.reused), ok: {} };
    } catch (e) { status((STOP ? '' : '發生錯誤：') + e.message); console.error(e); }
    finally { busy(false); }
    if (RAW) build();
  }
  $('mk-b-run').onclick = function () { run(); };
  $('mk-b-who').onkeydown = function (e) { if (e.key === 'Enter' && !e.isComposing) run(); };
  function ready(o, T) { o.pu = T.pickupOf(o); o.fee = T.netFee(o.freightAmt, o.derate); }
  function mates(id) { return ((RAW.T.freightJoin || []).filter(function (j) { return j.indexOf(id) >= 0; })[0] || []).filter(function (x) { return x !== id; }); } // 運費要合在一起算的別家
  function saveMine(id, mine) { var copy = mine.map(function (o) { return Object.assign({}, o); }); return patchSaved(RAW.month, function (l, a, z) { return l.filter(function (o) { return o.buyerId !== id; }).concat(copy.filter(function (o) { return o.date >= a && o.date <= z; })); }); }
  /* 正式生成前要不要再讀一次這一家：剛重查過的半小時內不用 */
  function stale(g) { return !!RAW.reused && !(Date.now() - (RAW.ok[g.buyerId] || 0) < 1800000); } // 只要這次有任何一段是存的，就每家都要再查（只看這家的單看不出「少了一張」）
  function sig(o) { return [o.id, o.dept, o.date, o.created, o.amount, o.freightAmt, o.derate, o.status, o.noPrice].join('|'); }
  /* 正式生成前再讀一次這一家，跟畫面上的一模一樣才做 */
  async function recheck(g) {
    var k1 = COUNTS, k2 = ZERO, k3 = MISS, id = g.buyerId;
    try {
      var mine = (await readUnbilled(RAW.from, RAW.to, [g.name])).filter(function (o) { return o.buyerId === id && !/cancel/i.test(o.status); });
      function map(l) { var m = {}; l.forEach(function (o) { if (o.buyerId === id && o.date <= g.per.to) m[o.id] = o; }); return m; } // 期間以後才到貨的不管，客人每天都可能再下單
      var a = map(RAW.orders), b = map(mine), diff = [];
      Object.keys(Object.assign({}, a, b)).forEach(function (k) { if (!a[k] || !b[k] || sig(a[k]) !== sig(b[k])) diff.push((b[k] || a[k]).no + (!a[k] ? ' 多出來' : !b[k] ? ' 不見了' : ' 改過')); });
      if (diff.length) throw new Error('這家的訂單跟畫面上的不一樣了（' + diff.slice(0, 3).join('、') + (diff.length > 3 ? '…' : '') + '），沒有生成。請按「改好了，只重查這家」看過再做');
      RAW.ok[id] = Date.now(); // 有兩個採購單位的不用讀兩次
    } finally { COUNTS = k1; ZERO = k2; MISS = k3; }
  }
  /* 在後台改好一家之後只重讀那一家，不用整個月重來。讀完這家的單整批換新，其他家不動、勾選不動 */
  async function reread(g) {
    if (BUSY || !RAW || HOLD[g.key]) return;
    var id = g.buyerId, top = $('mk-b-body').scrollTop, keepC = COUNTS, keepZ = ZERO, keepM = MISS, msg = '', ok = false;
    STOP = false; busy(true); progStart(); $('mk-b-stop').textContent = '停止';
    [].forEach.call(box.querySelectorAll('#mk-b-body input,#mk-b-body button'), function (i) { i.disabled = true; });
    try {
      status('重查 ' + g.name + '…');
      var was = RAW.orders.filter(function (o) { return o.buyerId === id; });
      var mine = (await readUnbilled(RAW.from, RAW.to, [g.name])).filter(function (o) { return o.buyerId === id; }); halt();
      if (mine.length) { RAW.ok[id] = Date.now(); if (!RAW.only) await saveMine(id, mine); }
      if (!mine.length) { // 讀不到不要當成沒單：可能已經出過帳，也可能後台沒回
        G.forEach(function (x) { if (x.buyerId === id) HOLD[x.key] = '重查時讀不到未出帳的單，可能已經出過帳。請先到「一般帳單」看，要做請重按「開始檢查」'; });
        msg = '⚠ ' + g.name + '：重查讀不到未出帳的單，先鎖住。';
      } else {
        // 「檢查之後又多了訂單」靠 seen 擋：只留這次真的讀到的，少讀的單在生成頁出現才擋得住
        Object.keys(RAW.seen).forEach(function (k) { if (k.indexOf(id + '|') === 0) delete RAW.seen[k]; });
        mine.forEach(function (o) { RAW.seen[id + '|' + o.created] = 1; });
        var have = {}; mine.forEach(function (o) { have[o.id] = 1; });
        RAW.lost[id] = (RAW.lost[id] || []).concat(was).filter(function (o, i, l) { return !have[o.id] && l.findIndex(function (x) { return x.id === o.id; }) === i; });
        var fresh = mine.filter(function (o) { return !/cancel/i.test(o.status); }), m = mates(id), days = {};
        if (window.__MK_BILL_ONLY) fresh = fresh.filter(function (o) { return window.__MK_BILL_ONLY(o); });
        fresh.forEach(function (o) { ready(o, RAW.T); });
        was.concat(fresh).forEach(function (o) { days[o.date] = 1; }); // 改了日期、取消的單，原本那天也要重算（合在一起算運費的另一家才會對）
        RAW.orders = RAW.orders.filter(function (o) { return o.buyerId !== id; }).concat(fresh);
        Object.keys(days).forEach(function (d) { RAW.T.buildFreight(RAW.orders.concat(RAW.billed).filter(function (o) { return o.date === d && (o.buyerId === id || m.indexOf(o.buyerId) >= 0); }), RAW.fr); });
        G.forEach(function (x, i) { // 內容換過了，原本的勾不算數，要她看過再勾
          if (x.buyerId !== id) return; delete LASTERR[x.key];
          ['.mk-b-ck', '.mk-b-old'].forEach(function (q) { [].forEach.call(box.querySelectorAll(q), function (c) { if (+c.dataset.i === i) c.checked = false; }); });
        });
        msg = g.name + ' 重查好了：原本 ' + was.length + ' 張 ' + money(sum(was)) + ' → 現在 ' + fresh.length + ' 張 ' + money(sum(fresh)) + '。'; ok = true;
      }
    } catch (e) { msg = '⚠ ' + g.name + ' 沒有重查成功，畫面還是原本的：' + e.message; }
    finally { COUNTS = keepC; ZERO = keepZ; MISS = keepM; busy(false); }
    if (COACH && COACH.quit) { home(); return; }
    [].forEach.call(box.querySelectorAll('#mk-b-body .mk-b-ck'), function (c) { c.disabled = !!G[+c.dataset.i].stop; });
    build(); $('mk-b-body').scrollTop = top;
    var now = G.filter(function (x) { return x.buyerId === id && (x.now.length || x.old.length); });
    if (ok) msg += !now.length ? '這家現在沒有要出帳的單。' : now.some(function (x) { return x.warn.length; }) ? '還有紅字的地方請再看一下。' : '✓ 沒問題，要出帳請自己打勾。';
    status(msg + '\n' + $('mk-b-st').textContent);
  }
  /* 客戶資料改好之後只重讀客戶資料，不用重抓訂單 */
  async function reloadCustomers() {
    if (BUSY || !RAW) return;
    busy(true);
    try { status('重讀帳務系統的客戶資料…'); RAW.by = customerMap(await readCustomers()); } catch (e) { alert('重讀失敗：' + e.message); }
    finally { busy(false); }
    build();
  }
  /* 後台改過運費群組（免運門檻、哪一家在哪一組）：重讀群組、全部重算，不用重抓訂單 */
  async function reloadFreight() {
    if (BUSY || !RAW) return;
    busy(true); STOP = false; progStart(); $('mk-b-stop').textContent = '停止'; var fr = null, bad = '';
    try { status('讀運費群組…'); fr = await readFreightSafe(RAW.T); halt(); await idb('readwrite', function (o) { return o.put({ at: Date.now(), fr: fr }, 'fr'); }); } catch (e) { bad = e.message; }
    finally { busy(false); }
    if (COACH && COACH.quit) { home(); return; }
    if (fr) {
      RAW.fr = fr; var ds = {}, l = RAW.orders.concat(RAW.billed); l.forEach(function (o) { (ds[o.date] = ds[o.date] || []).push(o); });
      Object.keys(ds).forEach(function (d) { RAW.T.buildFreight(ds[d], fr); });
    }
    build(); if (bad) status('⚠ 運費群組沒有重讀成功，運費還是照原本的看：' + bad + '\n' + $('mk-b-st').textContent);
  }
  function bigFee(o) { return o.fg && Math.abs(o.fg.cur - o.fg.want) > 0.5; }
  function oldBad(o) { return [o.status !== 'Sent' ? '還沒已送達' : '', !(o.amount > 0) ? '金額 0' : '', o.noPrice ? o.noPrice + ' 項沒有價格' : '', o.fg && o.fg.cur - o.fg.want > 0.5 ? '運費收 ' + o.fg.cur + '，應該是 ' + o.fg.want : ''].filter(Boolean).join('、'); }
  /* 從讀好的訂單排出總表。一張帳單＝同客戶、同採購單位（後台一個採購單位開一張） */
  function build() {
    var month = RAW.month, today = ymd(new Date()), asOf = ymd(RAW.at), gs = {}, keep = null; // asOf＝訂單是哪天讀的
    // 她自己勾、自己取消的要留著：切換演練、按「繼續」都會重畫，不可以變回預設（會寄給她刻意沒勾的客戶）
    [].forEach.call(box.querySelectorAll('.mk-b-ck'), function (c) { var g = G[+c.dataset.i]; keep = keep || { on: {}, old: {} }; if (!g.stop) keep.on[g.key] = { c: c.checked, w: g.warn.length }; });
    [].forEach.call(box.querySelectorAll('.mk-b-old'), function (c) { if (c.checked) keep.old[c.dataset.id] = 1; });
    RAW.orders.forEach(function (o) {
      var k = o.buyerId + '|' + o.dept, g = gs[k] = gs[k] || { key: k, buyerId: o.buyerId, dept: o.dept, name: o.customer, now: [], old: [], later: 0 };
      if (!g.per) { g.c = RAW.by[norm(o.customer)] || null; g.per = periodOf(month, g.c && g.c.cycle); }
      if (o.date > g.per.to) g.later++; else (o.date >= g.per.from ? g.now : g.old).push(o);
    });
    var sameName = {}; Object.keys(gs).forEach(function (k) { var n = gs[k].name; sameName[n] = (sameName[n] || 0) + 1; });
    G = Object.keys(gs).map(function (k) {
      var g = gs[k], nm = norm(g.name); g.warn = []; g.note = []; g.stop = '';
      g.due = g.c ? dueOf(g.per, g.c.payDay) : ''; g.due0 = g.c ? dueRaw(g.per, g.c.payDay) : '';
      g.budget = !/私人|另購/.test(nm) && RAW.budget.some(function (x) { return nm.indexOf(x) >= 0; });
      // stop＝不能從這裡出帳（不能勾）；warn＝先看過，不預先勾；note＝知道就好
      if (HOLD[k]) g.stop = HOLD[k];
      else if (g.budget) g.stop = '預算制客戶：馬可的金額不是要收的金額，不能從這裡出帳';
      else if (!g.c) g.stop = '帳務系統「客戶資料」找不到這個名稱。平常當場收現金的不用理；要月結的請加一列；兩邊名稱不同的，在「馬可客戶名稱」欄填對照（沒有這一欄就在最右邊加），再按「只重讀客戶資料」';
      else if (g.per.bad) g.stop = '客戶資料的「結帳週期」看不懂（' + g.c.cycle + '），請改成像 26-25';
      else if (!g.due) g.stop = num(g.c.payDay) ? '客戶資料的「結帳日」要寫幾號付款（1～31，30 就是月底），現在寫 ' + g.c.payDay + '，算不出付款期限' : '客戶資料的「結帳日」沒有寫，或寫的不是數字（下個月幾號付，只寫 5，不要寫 5號、月底；月底寫 30），算不出付款期限';
      else if (g.c.twice) g.stop = '客戶資料有兩列同名（或對到同一個馬可客戶名稱），付款日或週期不一樣，請留一列';
      if (g.stop) g.warn.push(g.stop);
      if (g.c && g.c.trip && !g.stop) g.warn.push('隔趟結的客戶：平常是下一趟收款時就開帳單，不是月底一起開，確定要現在開才勾');
      if (g.c && g.c.bill === false && !g.budget) g.warn.push('客戶資料沒有勾「帳單」');
      if (!g.budget && g.old.length >= 5) g.warn.push('前兩個月有 ' + g.old.length + ' 張都沒從馬可出帳，可能不是用馬可出帳的客戶，先確認');
      if (g.now.length && g.per.to === asOf && today > asOf) g.warn.push('訂單是 ' + asOf.slice(5) + ' 讀的，後來加的單沒有算進來，請重按「開始檢查」');
      if (g.now.length && g.per.to > asOf) g.warn.push('帳款期間到 ' + g.per.to.slice(5) + ' 才結束，現在出帳會漏掉後面的單');
      if (g.c && g.c.memo) g.note.push('備註：' + g.c.memo);
      if (g.now.length && g.per.to === asOf && today === asOf) g.note.push('今天是最後一天，之後再加的單不會算進來');
      if (sameName[g.name] > 1) g.note.push('這家有 ' + sameName[g.name] + ' 個採購單位，一個開一張');
      if (g.due && g.due !== g.due0) g.note.push('付款期限原本是 ' + g.due0.slice(5) + '，已經過了，改成今天');
      RAW.zero.forEach(function (z) { if (g.now.length && g.per.from <= z[1] && g.per.to >= z[0]) g.warn.push(+z[0].slice(5, 7) + ' 月的訂單讀到 0 張，可能沒讀到，請重按「開始檢查」'); });
      g.now.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      var un = g.now.filter(function (o) { return o.status !== 'Sent'; }), z = g.now.filter(function (o) { return !(o.amount > 0); }), np = g.now.filter(function (o) { return o.amount > 0 && o.noPrice; });
      if (un.length) g.warn.push(un.length + ' 張還沒「已送達」');
      if (z.length) g.warn.push(z.length + ' 張金額是 0');
      if (np.length) g.warn.push(np.length + ' 張裡面有品項沒有價格');
      g.fix = un.length + z.length + np.length > 0; g.stale = stale(g);
      var seen = [], lone = RAW.only && mates(g.buyerId).some(function (x) { return !RAW.orders.some(function (o) { return o.buyerId === x; }); });
      if (lone && g.now.length) g.warn.push('這家的運費要跟送同一個地方的另一家合在一起算，這次沒讀到另一家的單，運費可能看不準。兩家都有查還看到這行，就是另一家沒有單，看過可以自己勾');
      var gone = RAW.lost[g.buyerId] || []; if (gone.length) g.warn.push('重查後少了 ' + gone.length + ' 張：' + gone.slice(0, 5).map(function (o) { return o.no; }).join('、') + (gone.length > 5 ? '…' : '') + '。可能取消、改日期或已經出過帳，確認過再勾');
      if (RAW.many[g.buyerId]) g.note.push('打「' + RAW.many[g.buyerId] + '」找到好幾家，這家沒有先勾');
      g.now.forEach(function (o) {
        var f = o.fg; if (!f || seen.indexOf(f) >= 0) return; seen.push(f);
        if (Math.abs(f.cur - f.want) > 0.5) g.fix = true, g.warn.push(o.date.slice(5) + ' 運費收 ' + f.cur + '，應該是 ' + f.want + '（當天貨款 ' + money(f.sum) + '）' + (f.want > f.cur ? '。同一天如果有別張已經出過帳，合起來到免運就不用改' : ''));
      });
      return g;
    }).filter(function (g) { return g.now.length || g.old.length; });
    G.sort(function (a, b) { // 優先客戶 → 要先看的 → 張數多的；只有舊單的放最後
      var p = (b.c && b.c.first ? 1 : 0) - (a.c && a.c.first ? 1 : 0) || (b.now.length ? 1 : 0) - (a.now.length ? 1 : 0); if (p) return p;
      return (b.warn.length ? 1 : 0) - (a.warn.length ? 1 : 0) || b.now.length - a.now.length;
    });
    G.forEach(function (g) {
      var k = keep && keep.on[g.key];
      g.tick = !g.stop && !LASTERR[g.key] && (keep ? !!k && k.c && g.warn.length <= k.w : !g.warn.length && g.now.length > 0 && !RAW.many[g.buyerId]);
      g.old.forEach(function (o) { o.tick = !!(keep && keep.old[o.id] && g.tick); });
    });
    render(month);
  }
  // 切到別的分頁時，用分頁標題告訴她還在跑還是跑完了；回來就還原
  var TITLE = document.title;
  document.addEventListener('visibilitychange', function () {
    if (!box.isConnected) return;
    if (!document.hidden) wake();
    document.title = document.hidden && BUSY ? '⏳ 月結帳單還在跑' : TITLE;
  });

  function sum(l) { return r1(l.reduce(function (s, o) { return s + o.amount; }, 0)); }
  function docsOf(c) { return !c ? '' : [['bill', '帳單'], ['receipt', '農民收據'], ['detail', '明細'], ['paper', '紙本'], ['file', '電子檔'], ['invoice', '發票（人工開）'], ['a5', 'A5正本']].filter(function (x) { return c[x[0]]; }).map(function (x) { return x[1]; }).join('、'); }
  function link(o) { return '<a href="/order/detail/' + esc(o.id) + '" target="_blank" style="color:#1565c0">' + esc(o.no) + '</a>'; }
  var OPEN = {}; // 哪一段收起來的有打開過，重畫時照舊
  function CAN(g) { return !g.stop; }
  function easy(g) { return !g.stop && !g.warn.length && g.now.length > 0 && !LASTERR[g.key]; }
  function render(month) {
    var now = G.filter(function (g) { return g.now.length; }), bad = now.filter(function (g) { return g.warn.length; }), no = now.filter(function (g) { return g.stop; });
    var olds = G.filter(function (g) { return g.old.length; }), few = olds.filter(function (g) { return !g.budget && g.old.length < 5; }), gone = olds.filter(function (g) { return !g.budget && g.c && g.old.length >= 5 && !g.now.length; }), many = olds.filter(function (g) { return few.indexOf(g) < 0 && gone.indexOf(g) < 0; });
    var main = G.filter(function (g) { return g.now.length || few.indexOf(g) >= 0; });
    var nots = main.filter(function (g) { return g.stop && !HOLD[g.key] && !LASTERR[g.key] && g.budget; }), lost = main.filter(function (g) { return g.stop && !HOLD[g.key] && !LASTERR[g.key] && !g.budget && !g.c; }), fine = main.filter(function (g) { return easy(g) && g.tick; }), look = main.filter(function (g) { return nots.indexOf(g) < 0 && lost.indexOf(g) < 0 && fine.indexOf(g) < 0; });
    function n(l, k) { return l.reduce(function (s, g) { return s + g[k].length; }, 0); }
    status(month + ' 帳款：' + now.length + ' 家、' + n(now, 'now') + ' 張未出帳，共 ' + money(now.reduce(function (s, g) { return s + sum(g.now); }, 0)) + '。沒問題 ' + (now.length - bad.length) + ' 家，要先看 ' + (bad.length - no.length) + ' 家' + (no.length ? '，不從這裡開的 ' + no.length + ' 家' : '') + '。' +
      (RAW.only ? '\n只查了：' + RAW.only.join('、') + '。其他家沒有查。' + (MISS.length ? '\n⚠ 找不到 ' + MISS.map(function (x) { return '「' + x + '」'; }).join('') + ' 的未出帳訂單：可能已經出過帳，也可能名稱跟馬可不一樣。請到「一般帳單」看一下。' : '') :
        '\n讀到的未出帳訂單：' + (COUNTS || []).join('、') + '。哪個月是 0 或明顯太少，不要出帳，按「整個月重讀」。') + (RAW.reused ? '\n📂 ' + (RAW.saved ? '這是 ' + hms(RAW.at).slice(5, 16) + ' 查的結果。要看現在的，按「更新到現在」。' : '最近一週的單是 ' + hms(RAW.at).slice(5, 16) + ' 讀的；更早的張數沒變，用之前讀過的。') + '正式生成前，每一家都會自動再查一次，不一樣就不會生成。' : '') + (few.length ? '\n⚠ ' + few.length + ' 家有以前漏結的單（' + n(few, 'old') + ' 張），在最下面，要一起收的自己勾。' : ''));
    var did = RESULTS.filter(function (x) { return x.month === month; }), odd = did.filter(function (x) { return x.note; });
    var B = 'style="font:inherit;padding:2px 10px;margin-right:6px;cursor:pointer"';
    var th = '<tr style="background:#f3f6f4;text-align:left"><th></th><th>客戶</th><th>期間（到貨日）</th><th>張數</th><th>金額</th><th>付款期限</th><th>文件</th><th>要看的地方</th><th>結果</th></tr>';
    var h = '<style>#mk-bill td,#mk-bill th{padding:5px 8px;border-bottom:1px solid #eee;vertical-align:top}#mk-bill td:nth-child(n+3):nth-child(-n+6){white-space:nowrap}#mk-bill table{border-collapse:collapse;width:100%}</style>' +
      '<details style="padding:6px 0 8px"><summary style="cursor:pointer;color:#555">其他動作（重讀、下載清單、全部不勾）</summary><button id="mk-b-all" ' + B + '>勾沒問題的</button><button id="mk-b-none" ' + B + '>全部不勾</button><button id="mk-b-cust" ' + B + '>只重讀客戶資料</button><button id="mk-b-fr" ' + B + '>改過運費群組，重讀</button>' + (RAW.only || COACH ? '' : '<button id="mk-b-upd" ' + B + '>更新到現在</button><button id="mk-b-full" ' + B + '>整個月重讀</button>') + '<button id="mk-b-csv" ' + B + '>下載清單</button><span style="color:#555">第一次先「全部不勾」，只勾 1 家試，沒問題再做其他家。</span></details>' +
      (did.length ? '<div style="background:#e8f5e9;padding:6px 10px;border-radius:6px;margin-bottom:8px">✓ 這次已經出帳 ' + did.length + ' 家，共 ' + money(did.reduce(function (s, x) { return s + x.total; }, 0)) + '（不會再出現在下面）' + (odd.length ? '<div style="color:#b71c1c">請到「一般帳單」看：' + odd.map(function (x) { return esc(x.name + '（' + x.note + '）'); }).join('、') + '</div>' : '，都在「一般帳單」核對過。') + '</div>' : '') +
      part(look, '') + part(fine, '✓ 沒問題 ' + fine.length + ' 家，共 ' + money(fine.reduce(function (s, g) { return s + sum(g.now); }, 0)) + '<span id="mk-b-fn"></span>') + part(lost, '⚠ 客戶資料沒有的 ' + lost.length + ' 家：' + lost.map(function (g) { return esc(g.name) + ' ' + money(sum(g.now)); }).join('、') + '。當場收現金的不用理；要月結的、改過名字的，點開看怎麼做') + part(nots, '預算制 ' + nots.length + ' 家，不從這裡開');
    function part(l, t) { if (!l.length) return t ? '' : '<p style="font-size:17px;color:#1b5e20;margin:8px 0">✓ 沒有要看的，直接按最下面的按鈕。</p>'; var x = '<table>' + th + l.map(row).join('') + '</table>'; return t ? '<details' + (OPEN[t[0]] ? ' open' : '') + ' data-o="' + t[0] + '" style="margin:10px 0"><summary style="cursor:pointer;font-size:16px;font-weight:700;color:' + (t[0] === '✓' ? '#1b5e20' : t[0] === '⚠' ? '#8a5a00' : '#777') + '">' + t + '</summary>' + x + '</details>' : '<h3 style="margin:8px 0 4px;color:#c62828">要先看的 ' + l.length + ' 家</h3>' + x; }
    function row(g) {
      var i = G.indexOf(g), hot = g.warn.length, err = LASTERR[g.key];
      return '<tr style="' + (g.stop ? 'background:#f1f1f1;color:#777' : hot ? 'background:#fff3f0' : '') + '"><td><input type="checkbox" class="mk-b-ck" data-i="' + i + '"' + (g.tick ? ' checked' : '') + (CAN(g) ? '' : ' disabled') + '></td>' +
        '<td>' + (g.c && g.c.first ? '⭐ ' : '') + esc(g.name) + '</td><td>' + g.per.from.slice(5) + '～' + g.per.to.slice(5) + '</td><td class="mk-b-n" data-i="' + i + '"></td><td class="mk-b-sum" data-i="' + i + '"></td><td>' + esc(g.stop ? '' : g.due) + '</td><td>' + esc(docsOf(g.c)) + '</td>' +
        '<td style="color:#b71c1c">' + (g.now.length ? '' : '<span style="color:#555">這個月沒有單，只有以前漏結的</span><br>') + g.warn.map(esc).join('<br>') + (hot && !g.budget ? '<br>' + g.now.filter(function (o) { return o.status !== 'Sent' || !(o.amount > 0) || o.noPrice || bigFee(o); }).slice(0, 12).map(link).join(' ') : '') + g.note.map(function (x) { return '<div style="color:#555">' + esc(x) + '</div>'; }).join('') + (g.fix && g.now.some(function (o) { return Date.now() - o.at > 600000; }) ? '<div style="color:#555">這家的單是之前讀的，後台已經改過就按下面</div>' : '') + (!HOLD[g.key] && !g.budget && (g.fix || err) ? '<div><button class="mk-b-re" data-i="' + i + '" style="font:inherit;font-size:13px;padding:1px 10px;cursor:pointer">改好了，只重查這家</button></div>' : '') + '</td><td class="mk-b-r" data-i="' + i + '" style="color:#b71c1c">' + (err ? '上次：' + esc(err) : '') + '</td></tr>';
    }
    function oldRows(g) { return g.old.map(function (o) { var w = oldBad(o); return '<tr><td><input type="checkbox" class="mk-b-old" data-i="' + G.indexOf(g) + '" data-id="' + esc(o.id) + '"' + (o.tick ? ' checked' : '') + (CAN(g) && main.indexOf(g) >= 0 ? '' : ' disabled') + '></td><td>' + esc(g.name) + '</td><td>' + o.date + '</td><td>' + link(o) + '</td><td>' + money(o.amount) + '</td><td style="color:#b71c1c">' + w + '</td></tr>'; }).join(''); }
    var OT = '<table><tr style="background:#fff8e1;text-align:left"><th></th><th>客戶</th><th>到貨日</th><th>訂單</th><th>金額</th><th>要看的地方</th></tr>';
    if (few.length) h += '<h3 style="margin:18px 0 4px;color:#8a5a00">以前月份漏結的單（勾了才會併進這個月的帳單）</h3>' + OT + few.map(oldRows).join('') + '</table>';
    function fold(l) { return l.map(function (g) { return '<details><summary style="cursor:pointer;padding:3px 0">' + esc(g.name) + '　' + g.old.length + ' 張，' + money(sum(g.old)) + '</summary>' + OT + oldRows(g) + '</table></details>'; }).join(''); }
    if (gone.length) h += '<h3 style="margin:18px 0 4px;color:#b71c1c">前兩個月都沒出帳、這個月也沒有單的：請確認要不要補（要補就選那個月份，重按「開始檢查」）</h3>' + fold(gone);
    if (many.length) h += '<h3 style="margin:18px 0 4px;color:#777">平常不從馬可出帳的（預算制，或前兩個月 5 張以上沒出帳），通常不用理</h3>' + fold(many);
    h += '<div style="position:sticky;bottom:-14px;background:#fff;padding:10px 0;border-top:2px solid #2e7d4f"><div id="mk-b-gm" style="color:#b71c1c;white-space:pre-line;padding-bottom:6px"></div><button id="mk-b-go" style="font:inherit;font-size:16px;font-weight:700;padding:8px 18px;border:0;border-radius:8px;background:#2e7d4f;color:#fff;cursor:pointer"></button></div>';
    $('mk-b-body').innerHTML = h;
    [].forEach.call(box.querySelectorAll('[data-o]'), function (d) { d.addEventListener('toggle', function () { OPEN[d.dataset.o] = d.open; }); });
    [].forEach.call(box.querySelectorAll('.mk-b-ck'), function (c) { c.onchange = reset; });
    [].forEach.call(box.querySelectorAll('.mk-b-old'), function (c) { c.onchange = function () { // 勾了漏結單，上面那一家要一起勾，不然不會出
      if (c.checked) { var m = box.querySelector('.mk-b-ck[data-i="' + c.dataset.i + '"]'); if (m && !m.disabled) m.checked = true; }
      reset();
    }; });
    $('mk-b-all').onclick = function () { [].forEach.call(box.querySelectorAll('.mk-b-ck'), function (c) { if (easy(G[+c.dataset.i])) c.checked = true; }); reset(); };
    $('mk-b-none').onclick = function () { ['.mk-b-ck', '.mk-b-old'].forEach(function (k) { [].forEach.call(box.querySelectorAll(k), function (c) { c.checked = false; }); }); reset(); };
    [].forEach.call(box.querySelectorAll('.mk-b-re'), function (b) { b.onclick = function () { reread(G[+b.dataset.i]); }; });
    if ($('mk-b-upd')) { $('mk-b-upd').onclick = function () { $('mk-b-who').value = ''; run(); }; $('mk-b-full').onclick = function () { run('all'); }; }
    $('mk-b-fr').onclick = reloadFreight; $('mk-b-cust').onclick = reloadCustomers; $('mk-b-csv').onclick = csv;
    $('mk-b-go').onclick = go;
    reset();
  }
  /* 清單：前兩欄是「帳務系統的名稱、金額」，可以整塊複製貼到帳務系統；也是工具不能用時的手動清單 */
  function csvRows() {
    var rows = [['客戶（帳務系統名稱）', '金額', '馬可客戶名稱', '期間起', '期間迄', '張數', '付款期限', '狀態', '要看的地方']];
    RESULTS.forEach(function (x) { if (x.month === RAW.month) rows.push([x.acct, x.total, x.name, x.from, x.to, x.n, x.due, '已出帳', x.note]); });
    G.forEach(function (g) {
      var l = g.now.filter(function (o) { return RAW.orders.indexOf(o) >= 0; }); // 剛出完帳還沒重畫時，不要把已出的再列一次
      if (l.length) rows.push([g.c ? g.c.name : '', sum(l), g.name, g.per.from, g.per.to, l.length, g.stop ? '' : g.due, HOLD[g.key] ? '不確定，先到後台看' : g.stop ? '不能從這裡出帳' : '還沒出帳', g.warn.concat(g.note).join('；')]);
    });
    return rows;
  }
  function csv() {
    var t = csvRows().map(function (r) { return r.map(function (v) { v = String(v == null ? '' : v); if (/^[=+@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + t], { type: 'text/csv' })); a.download = '月結清單_' + RAW.month + '.csv'; document.body.appendChild(a); a.click(); a.remove();
  }
  var ARM = 0;
  function pickOf(g) { return g.now.concat(g.old.filter(function (o) { var e = box.querySelector('.mk-b-old[data-id="' + o.id + '"]'); return e && e.checked; })); }
  function picked() {
    return [].filter.call(box.querySelectorAll('.mk-b-ck'), function (c) { return c.checked && !c.disabled; }).map(function (c) { var g = G[+c.dataset.i]; g.pick = pickOf(g); return g; }).filter(function (g) { return g.pick.length; });
  }
  function reset() {
    ARM = 0; G.forEach(function (g, i) { var p = pickOf(g), a = box.querySelector('.mk-b-n[data-i="' + i + '"]'), b = box.querySelector('.mk-b-sum[data-i="' + i + '"]'); if (a) { a.textContent = p.length; b.textContent = money(sum(p)); } });
    var p = picked(), b = $('mk-b-go'), fe = $('mk-b-fn'); if (fe) { var fc = fe.closest('details').querySelectorAll('.mk-b-ck'), fk = [].filter.call(fc, function (c) { return c.checked; }).length; fe.textContent = fk === fc.length ? '，都勾好了' : '，只勾了 ' + fk + ' 家'; fe.style.color = fk === fc.length ? '' : '#c62828'; } b.onclick = go; b.style.background = DRY ? '#8a6d00' : '#2e7d4f'; b.disabled = !p.length || BUSY;
    b.textContent = DRY ? '演練勾選的 ' + p.length + ' 家（不會寄出）' : '正式生成勾選的 ' + p.length + ' 家帳單'; var rest = G.filter(function (g) { return easy(g) && p.indexOf(g) < 0; }).length, er = G.filter(function (g) { return LASTERR[g.key] && p.indexOf(g) < 0; });
    $('mk-b-gm').textContent = [p.length ? '大約 ' + Math.max(1, Math.ceil(p.length * SEC / 60)) + ' 分鐘。' : '', rest ? '沒問題但還沒勾的有 ' + rest + ' 家。' : '', er.length ? '上次沒做成、還沒勾的：' + er.map(function (g) { return g.name; }).join('、') + '。' : ''].join('');
  }
  var SEC = 25; // 一家大約幾秒，跑過以後用實際的

  /* ---------- 4. 生成帳單（後台「手動生成帳單」頁） ---------- */
  async function setDate(doc, ph, date) { // 日期欄不能打字，只能點月曆
    var inp = await waitFor(function () { return [].find.call(doc.querySelectorAll('input'), function (i) { return i.placeholder === ph; }); }, 20000);
    if (!inp) throw new Error('找不到「' + ph + '」欄位');
    var MON = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    var y = +date.slice(0, 4), m = +date.slice(5, 7), dd = +date.slice(8, 10);
    function head() {
      var h = doc.querySelector('.rmdp-header-values'); if (!h) return null;
      var t = h.innerText.replace(/\s/g, '').toLowerCase(), yy = /(\d{4})/.exec(t), mi = MON.findIndex(function (x) { return t.indexOf(x) === 0; });
      if (mi < 0) { var z = /(\d{1,2})月/.exec(t); mi = z ? +z[1] - 1 : -1; }
      return yy && mi >= 0 ? (+yy[1]) * 12 + mi : null;
    }
    inp.focus(); inp.click();
    if (await waitFor(head, 5000) == null) throw new Error('「' + ph + '」的月曆沒打開');
    for (var i = 0; i < 24 && head() !== y * 12 + m - 1; i++) {
      var a = doc.querySelector('.rmdp-arrow-container.' + (head() > y * 12 + m - 1 ? 'rmdp-left' : 'rmdp-right'));
      var b4 = head(); (a.querySelector('button,svg,i') || a).dispatchEvent(new doc.defaultView.MouseEvent('click', { bubbles: true }));
      await waitFor(function () { return head() !== b4; }, 2000, 60);
    }
    var cell = [].find.call(doc.querySelectorAll('.rmdp-day'), function (c) { return !/rmdp-(deactive|disabled|day-hidden)/.test(c.className) && c.innerText.trim() === String(dd); });
    if (head() !== y * 12 + m - 1 || !cell) throw new Error('月曆上點不到 ' + date);
    (cell.querySelector('span') || cell).click();
    var want = date.replace(/-/g, '/');
    if (!await waitFor(function () { return inp.value.replace(/-/g, '/') === want; }, 4000)) throw new Error('「' + ph + '」沒有填成 ' + date);
    mouse(doc.body, 'mousedown'); // 關掉月曆
    await waitFor(function () { return !doc.querySelector('.rmdp-header-values'); }, 1500);
  }
  function one(s) { return String(s).replace(/\s+/g, ' ').trim(); }
  async function makeBill(g, say) {
    g.due = dueOf(g.per, g.c.payDay); // 跑過半夜 12 點，原本的「今天」會變成過去
    var pick = g.pick, days = pick.map(function (o) { return o.created.slice(0, 10); }).sort();
    var f = openFrame('/bill/add'), doc;
    try {
      say('選期間…');
      if (!await waitFor(function () { doc = f.contentDocument; return [].some.call(doc.querySelectorAll('input'), function (i) { return i.placeholder === '下單起始日期'; }); }, 60000)) throw new Error('生成帳單的頁面打不開，可能登入過期');
      await sleep(800);
      await setDate(doc, '下單起始日期', days[0]);
      await setDate(doc, '下單結束日期', days[days.length - 1]);
      say('選客戶…');
      var sel = await waitFor(function () { var i = doc.querySelector('input[id^=react-select]'); return i && !i.disabled ? i : null; }, 15000);
      if (!sel) throw new Error('客戶選單沒有打開');
      var ctl = sel.closest('[class*=control]') || sel.parentElement;
      mouse(ctl, 'mousedown');
      var opts = await waitFor(steady(function () { return doc.querySelectorAll('[id*="-option-"]').length; }, 3), 15000);
      var hit = !opts ? [] : [].filter.call(doc.querySelectorAll('[id*="-option-"]'), function (o) { return txt(o).replace(/\s*-\s*(手動生成帳單|自動生成帳單|自動出帳|[^-]*帳單)$/, '') === one(g.name); });
      if (hit.length !== 1) throw new Error(hit.length ? '有 ' + hit.length + ' 個同名客戶，請到後台手動做' : '後台的客戶選單找不到這一家');
      hit[0].click();
      await sleep(400);
      btn(doc, '篩選').click();
      say('勾訂單…');
      function rows() { return [].filter.call(doc.querySelectorAll('table tbody tr'), function (tr) { return /NT\$/.test(tr.innerText) && tr.querySelector('input[type=checkbox]'); }); }
      if (!await waitFor(steady(function () { return rows().map(txt).join('|'); }, 3), 30000)) throw new Error('篩選後沒有訂單');
      var lab = [].find.call(doc.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); });
      var ps = lab && lab.parentElement.querySelector('[role=button]');
      if (ps && ps.innerText.trim() !== '100' && pick.length > 5) { await pickSize(doc, ps, pick.length, 60000); await waitFor(steady(function () { return rows().map(txt).join('|'); }, 4), 60000); }
      // 這一頁沒有訂單編號：用「下單時間（到秒）＋到貨日＋金額」對，對不到或對到兩筆就停
      var left = pick.slice();
      for (var page = 1; page <= 10 && left.length; page++) {
        rows().forEach(function (tr) {
          var t = txt(tr), am = num((/NT\$\s*([\d,.]+)/.exec(t) || [])[1]);
          var m = left.filter(function (o) { return t.indexOf(o.created) >= 0 && t.replace(o.created, '').indexOf(o.date) >= 0 && Math.abs(o.amount - am) < 0.06; });
          var ct = (/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.exec(t) || [])[0], dd = ct && (/\d{4}-\d\d-\d\d/.exec(t.replace(ct, '')) || [])[0];
          if (dd && dd >= g.per.from && dd <= g.per.to && !RAW.seen[g.buyerId + '|' + ct] && !/已取消/.test(t)) throw new Error('檢查之後又多了訂單（' + dd.slice(5) + ' 到貨），沒有生成。請重按「開始檢查」');
          if (m.length > 1) throw new Error('有兩張一模一樣的訂單分不出來，請到後台手動做');
          if (m.length) { left.splice(left.indexOf(m[0]), 1); var c = tr.querySelector('input[type=checkbox]'); if (!c.checked) c.click(); }
        });
        if (!left.length) break;
        var next = [].find.call(doc.querySelectorAll('button'), function (b) { return /next page|下一頁/i.test(b.getAttribute('aria-label') || '') && !b.disabled; });
        if (!next) break;
        var sig = rows().map(txt).join('|'); next.click();
        if (!await waitFor(steady(function () { var s = rows().map(txt).join('|'); return s && s !== sig ? s : null; }, 3), 90000)) throw new Error('後台太慢，換頁沒有反應，沒有生成');
      }
      if (left.length) throw new Error('有 ' + left.length + ' 張訂單在生成頁對不到（' + left.slice(0, 3).map(function (o) { return o.no; }).join('、') + '），沒有生成。檢查後改過訂單的話，請重按「開始檢查」');
      if (!await waitFor(function () { return new RegExp('已選\\s*' + pick.length + '\\s*筆').test(doc.body.innerText); }, 5000)) throw new Error('勾選的張數不對，沒有生成');
      var pv = btn(doc, '帳單預覽'); if (!pv || pv.disabled) throw new Error('「帳單預覽」不能按');
      pv.click();
      say('核對預覽…');
      var tot = await waitFor(steady(function () { var m = /帳單總金額\s*NT\$\s*([\d,.]+)/.exec(doc.body.innerText.replace(/\s+/g, ' ')); return m && num(m[1]) > 0 ? m[1] : null; }, 4), 30000);
      if (!tot) throw new Error('預覽沒有出來，沒有生成');
      if (Math.abs(num(tot) - sum(pick)) > 0.6) throw new Error('預覽金額 ' + tot + ' 跟訂單合計 ' + sum(pick) + ' 不一樣，沒有生成');
      await setDate(doc, '付款期限', g.due);
      if (DRY) return { ok: true, dry: true, total: num(tot) };
      var goB = btn(doc, '生成帳單'); if (!goB || goB.disabled) throw new Error('「生成帳單」不能按');
      if (STOP || !box.isConnected) throw new Error('停下來了，沒有生成');
      say('生成中…');
      var path0 = f.contentWindow.location.pathname;
      var AL = '[role=alert],.MuiAlert-message,.Toastify__toast', DG = '[role=dialog],[role=alertdialog]';
      var al0 = [].map.call(doc.querySelectorAll(AL), txt), dg0 = [].slice.call(doc.querySelectorAll(DG)); // 按之前就在畫面上的，不算這次的結果
      noteUnsure(g.key, true); goB.click(); f.sent = true;
      // 按下去以後不管結果如何都不能重按：等離開這一頁，或跳出確認視窗按一次確定
      var asked = false, log = [];
      var done = await waitFor(function () {
        var dg = [].find.call(doc.querySelectorAll(DG), function (x) { return dg0.indexOf(x) < 0 && txt(x); }), t = dg ? txt(dg) : '';
        if (t && log.indexOf(t) < 0) log.push(t);
        [].forEach.call(doc.querySelectorAll(AL), function (a) { var x = txt(a); if (x && al0.indexOf(x) < 0 && log.indexOf(x) < 0) log.push(x); });
        if (dg && !asked && !/作廢|取消訂單/.test(t)) { var y = btn(dg, '確定') || btn(dg, '確認') || btn(dg, '生成帳單') || btn(dg, '確認生成'); if (y && y !== goB && !y.disabled) { asked = true; y.click(); } }
        return outcome(f, path0, log);
      }, 60000, 200);
      return { ok: done === 'ok', bad: done === 'bad', total: num(tot), log: log };
    } catch (e) {
      if (f.sent) return { ok: false, bad: false, total: sum(pick), log: [e.message] }; // 已經按下生成才出錯：當成不確定，不可以當成「沒做，可以重來」
      throw e;
    } finally { setTimeout(function () { f.remove(); }, 1500); }
  }

  /* 按下生成以後：ok＝後台自己說成功或回到帳單頁；bad＝明講失敗而且還在原頁；其他等到逾時＝不確定，一律去「一般帳單」查 */
  function outcome(f, path0, log) {
    var p = f.contentWindow.location.pathname, no = log.some(function (x) { return NG.test(x); });
    if (no) return p === path0 ? 'bad' : 'other';
    if (p !== path0 && /^\/bill\//.test(p) || log.some(function (x) { return /成功/.test(x); })) return 'ok';
    return p !== path0 ? 'other' : null;
  }
  var NG = /失敗|錯誤|未成功|不成功/;
  /* 「一般帳單」裡從 since 之後生成的帳單，用來核對真的有出、沒有重複 */
  async function recentBills(since) {
    var K = 'bill-filter', prev = localStorage.getItem(K), f = null, out = {};
    try {
      localStorage.removeItem(K); f = openFrame('/bill/own');
      if (!await waitFor(steady(function () { return Object.keys(listRaw(f.contentDocument)).sort().join(); }, 4), 90000)) throw new Error('打不開「一般帳單」');
      var doc = f.contentDocument, lab = [].find.call(doc.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); }), ps = lab && lab.parentElement.querySelector('[role=button]');
      if (ps && ps.innerText.trim() !== '100') await pickSize(doc, ps, 100, 60000);
      for (var page = 1; page <= 20; page++) {
        if (!await waitFor(steady(function () { var ks = Object.keys(listRaw(doc)); return ks.length && (page === 1 || ks.some(function (k) { return !out[k]; })) ? ks.sort().join() : null; }, 3), 90000)) throw new Error('「一般帳單」沒有讀完');
        var m = listRaw(doc), ks = Object.keys(m); ks.forEach(function (k) { out[k] = m[k]; });
        if (ks.some(function (k) { return new Date(m[k].createAt).getTime() < since; })) break;
        var nx = [].find.call(doc.querySelectorAll('button'), function (b) { return /下一頁|next page/i.test(b.getAttribute('aria-label') || '') && !b.disabled; });
        if (!nx) break; nx.click(); await sleep(400);
      }
      return Object.keys(out).map(function (k) { return out[k]; }).filter(function (b) { return new Date(b.createAt).getTime() >= since && b.billStatus !== 'Invalid'; });
    } finally { if (f) f.remove(); if (prev == null) localStorage.removeItem(K); else localStorage.setItem(K, prev); }
  }
  function billsOf(list, g) { return list.filter(function (b) { return String(b.buyerId) === g.buyerId && String(b.purchasingDepartmentId || '') === g.dept && b.orderCount === g.pick.length && Math.abs((Number(b.amount) + (Number(b.roundAmount) || 0)) / 100 - sum(g.pick)) < 0.6; }); }

  async function go() {
    if (BUSY) return;
    var list = picked(); if (!list.length) return;
    var b = $('mk-b-go'), all = r1(list.reduce(function (s, g) { return s + sum(g.pick); }, 0));
    if (!DRY && ymd(RAW.at) !== ymd(new Date())) { $('mk-b-gm').textContent = '訂單是 ' + ymd(RAW.at).slice(5) + ' 讀的，中間可能又加了單。正式生成前請先按' + (RAW.only ? '最上面的「開始檢查」。' : '上面的「更新到現在」。'); return; }
    if (!ARM) {
      ARM = Date.now(); b.style.background = '#c62828'; b.textContent = DRY ? '開始演練 ' + list.length + ' 家（再按一次）' : '確定生成 ' + list.length + ' 家，共 ' + money(all) + '，寄給客戶（再按一次）';
      var w = list.filter(function (g) { return g.warn.length || g.pick.some(function (o) { return g.now.indexOf(o) < 0 && oldBad(o); }); });
      $('mk-b-gm').textContent = (DRY ? '走到預覽就停，不會寄出。' : '生成後會馬上寄到客戶信箱，收不回來。') + (w.length ? '\n其中 ' + w.length + ' 家還有問題沒處理：' + w.map(function (g) { return g.name; }).join('、') : '') +
        [['付款期限已經過了、改成今天的：', function (g) { return g.due !== g.due0; }], ['客戶資料有寫備註的：', function (g) { return g.c && g.c.memo; }]].map(function (x) { var l = list.filter(x[1]); return l.length ? '\n' + x[0] + l.map(function (g) { return g.name + (g.c.memo ? '（' + g.c.memo + '）' : ''); }).join('、') : ''; }).join('');
      return;
    }
    if (Date.now() - ARM < 1500) return; // 連點兩下不算確認
    ARM = 0; STOP = false; busy(true); $('mk-b-stop').textContent = '做完這一家就停'; b.disabled = true; b.textContent = DRY ? '演練中…' : '生成中…'; b.style.background = '#888'; $('mk-b-gm').textContent = '';
    [].forEach.call(box.querySelectorAll('#mk-b-body input,#mk-b-body button'), function (i) { i.disabled = true; });
    var names = [], okN = 0, stop = '', fails = 0, dry = DRY, t0 = Date.now(), done = [], cellOf = function (g) { return box.querySelector('.mk-b-r[data-i="' + G.indexOf(g) + '"]'); };
    function put(g, ok, t) { var c = cellOf(g); c.style.color = ok ? '#1b5e20' : '#b71c1c'; c.textContent = t; }
    try {
      for (var i = 0; i < list.length && !stop && !STOP; i++) {
        var g = list[i], left = i ? '　大約還要 ' + Math.ceil((Date.now() - t0) / i * (list.length - i) / 60000) + ' 分鐘' : '', r = null;
        var say = function (s) { var c = cellOf(g); c.style.color = '#555'; c.textContent = s; status((dry ? '演練 ' : '') + '第 ' + (i + 1) + '/' + list.length + ' 家：' + g.name + '　' + s + left + '\n這個分頁不要關。'); };
        delete LASTERR[g.key]; g.at = Date.now(); g.say = ''; names.push(g.name);
        try {
          if (!dry && stale(g)) { say('先再查一次這一家…'); await recheck(g); if (STOP || !box.isConnected) throw new Error('停下來了，沒有生成'); }
          if (!dry && unsure()[g.key]) throw new Error('另一個分頁剛剛按過這一家的生成，還不確定有沒有成功。先到「一般帳單」看'); // 每一家都重看一次，可能開了兩個分頁
          r = await makeBill(g, say); g.result = r;
          if (r.dry) { okN++; fails = 0; put(g, true, '✓ 演練通過 ' + money(r.total)); continue; }
          if (!r.ok) { // 沒看到成功（或說失敗，也可能是「出了但信沒寄成」）：去「一般帳單」查有沒有這一張
            HOLD[g.key] = '上次按了生成但不確定有沒有成功，請先到「一般帳單」看。要重做請按「開始檢查」重讀'; say('到「一般帳單」查…');
            var f = null;
            for (var q = 0; q < 2 && !(f && f.length); q++) { if (q) await sleep(30000); try { f = billsOf(await recentBills(g.at - 600000), g); } catch (e) { f = null; } } // 後台可能慢一點才出現，等一下再看一次
            if (f && f.length) { r.ok = true; delete HOLD[g.key]; g.say = r.log.filter(function (x) { return NG.test(x); }).join(' ').slice(0, 60); }
            else if (f && r.bad) delete HOLD[g.key]; // 後台說失敗、「一般帳單」也沒有：可以重試
            else r.bad = false;
          }
          if (r.ok) try { localStorage.setItem(LS_LIVE, '1'); } catch (e) {}
          if (r.bad && !r.ok) noteUnsure(g.key, false);
          if (r.ok) { okN++; fails = 0; done.push(g); put(g, !g.say, '✓ 已生成 ' + money(r.total) + (g.say ? '，但後台說：' + g.say + '，請確認信有沒有寄到' : '')); }
          else if (r.bad) throw new Error('後台說：' + r.log.join(' ').slice(0, 80));
          else { stop = g.name + ' 按了生成但沒看到結果，「一般帳單」也找不到。先停下來，過幾分鐘再到「一般帳單」看，不要直接重做。'; put(g, false, '不確定，請到後台看　' + r.log.join(' ').slice(0, 80)); }
        } catch (e) {
          g.result = { ok: false, error: e.message }; LASTERR[g.key] = e.message; put(g, false, '✗ ' + e.message);
          if (++fails >= 3) stop = '連續 3 家都沒成功：' + names.slice(-3).join('、') + '。先看每家旁邊的紅字：如果都一樣，可能是登入過期或後台有問題，請重新整理、確認有登入，再重按「開始檢查」。不是的話，這 3 家另外處理；按「繼續」會先取消勾選它們，接著做其他家。';
        }
      }
      if (!dry) markUnsure(list);
      if (i) SEC = Math.max(5, (Date.now() - t0) / i / 1000);
      if (done.length) { // 全部做完再核對一次：每家在「一般帳單」剛好一張
        status('核對「一般帳單」…');
        var bl = null, chk = {};
        for (var v = 0; v < 2 && !bl; v++) try { bl = await recentBills(t0 - 600000); } catch (e) { chk.err = e.message; }
        done.forEach(function (g) {
          var n = bl ? billsOf(bl, g).length : -1; g.note2 = n === 1 ? '' : n < 0 ? '還沒核對' : n ? '有 ' + n + ' 張一樣的，可能重複' : '找不到這一張';
          if (n > 1) put(g, false, '⚠ 「一般帳單」' + g.note2);
          if (n === 0) { g.lost = true; okN--; HOLD[g.key] = '生成後在「一般帳單」找不到，請先到後台看。要重做請按「開始檢查」重讀'; put(g, false, '⚠ 「一般帳單」找不到這一張，請去看'); }
          if (g.say) g.note2 = (g.note2 ? g.note2 + '；' : '') + '後台說：' + g.say;
          if (g.lost) markUnsure([g]);
          if (!g.lost) noteUnsure(g.key, false), RESULTS.push({ month: RAW.month, name: g.name, acct: g.c.name, total: g.result.total, n: g.pick.length, from: g.per.from, to: g.per.to, due: g.due, note: g.note2 });
        });
        var bad = done.filter(function (g) { return g.note2; });
        stop += (stop ? '\n' : '') + (!bl ? '⚠ 沒辦法核對「一般帳單」（' + chk.err + '），請自己到後台看這次出的 ' + done.length + ' 家。' : bad.length ? '⚠ 請到「一般帳單」看：' + bad.map(function (g) { return g.name + '（' + g.note2 + '）'; }).join('、') : '✓ ' + done.length + ' 家都在「一般帳單」核對過，張數和金額一樣。');
        var gone = {}; done.forEach(function (g) { if (!g.lost) g.pick.forEach(function (o) { gone[o.id] = 1; }); });
        RAW.billed = RAW.billed.concat(RAW.orders.filter(function (o) { return gone[o.id]; })); // 之後重查算運費要用
        RAW.orders = RAW.orders.filter(function (o) { return !gone[o.id]; });
        await patchSaved(RAW.month, function (l) { return l.filter(function (o) { return !gone[o.id]; }); });
      }
    } finally { busy(false); }
    window.__MK_BILL_R = list.map(function (g) { return { due: g.due, n: (g.pick || []).length, r: g.result }; });
    var rest = list.length - okN;
    status((dry ? '演練' : '生成') + '完成：成功 ' + okN + ' 家' + (rest ? '，沒完成 ' + rest + ' 家' : '') + '。' + (stop ? '\n' + stop.replace(/^\n/, '') : '') +
      (dry ? '\n演練沒有出帳、沒有寄信。' + (COACH ? '' : '要正式做：把上面黃色的「演練」取消勾選。') : '\n按下面「繼續」會把還沒出帳的重新列出來（不用重讀訂單）。全部做完再到 馬可小幫手 →「月結文件」列印。'));
    b.disabled = false; b.textContent = '繼續'; b.style.background = '#1565c0'; b.onclick = build; $('mk-b-gm').textContent = '';
    if ($('mk-b-csv')) $('mk-b-csv').disabled = false;
    if (COACH && dry) { if (COACH.quit) { home(); return; } COACH.lines = coachLines(); b.style.display = 'none'; coach(3); }
  }

  /* ---------- 首頁 ---------- */
  function due(by, budget) { // 結帳日已經到、可以從這裡出帳的客人（帳務系統的名單，還沒看有沒有單）
    var month = $('mk-b-m').value, today = ymd(new Date()), out = [], had = {}; out.skip = [];
    Object.keys(by).forEach(function (k) {
      var c = by[k], n = String(c.marcoName || c.name || '').trim(), p = periodOf(month, c.cycle);
      if (had[norm(n)]) return; had[norm(n)] = 1;
      if (norm(n).length < 2 || /[、，,;；]/.test(n)) { out.skip.push(n + '（名稱不能用這裡查）'); return; }
      if (c.bill === false || budget.some(function (x) { return norm(n).indexOf(x) >= 0; })) return; // 本來就不從這裡出帳
      var why = c.trip ? '隔趟結' : c.twice ? '客戶資料有兩列' : p.bad ? '結帳週期看不懂' : !payNo(c.payDay) ? '結帳日沒寫或不是 1～31' : '';
      if (why) { out.skip.push(n + '（' + why + '）'); return; }
      if (p.to >= today) return;
      out.push({ name: n, to: p.to });
    });
    out.sort(function (a, b) { return a.to < b.to ? -1 : a.to > b.to ? 1 : 0; }); return out;
  }
  async function home() {
    if (BUSY) return;
    coach(0); RAW = null; G = []; $('mk-b-who').value = ''; var month = $('mk-b-m').value, c = await loadSaved(month), part = c && c.run && Date.now() - c.run < 3600000; if (BUSY || RAW) return;
    status('檢查只會看，不會改資料。' + (DRY ? '上面黃色的「演練」有打勾，就不會寄信給客戶。' : ''));
    function card(id, t, d, on) { return '<button id="' + id + '" style="display:block;width:100%;max-width:760px;text-align:left;font:inherit;background:' + (on ? '#e8f5e9' : '#fff') + ';border:2px solid ' + (on ? '#2e7d4f' : '#c8d6cd') + ';border-radius:10px;padding:12px 16px;margin:10px 0;cursor:pointer"><b style="font-size:18px">' + t + '</b><br><span style="color:#555">' + d + '</span></button>'; }
    $('mk-b-body').innerHTML = '<h2 style="margin:12px 0 4px;font-size:20px">要做什麼？</h2>' +
      card('mk-h-co', '🎓 第一次用：帶我練習一次', '大約 5 分鐘。一步一步帶你做，不會寄信給客戶。', !c) +
      (c && c.done ? card('mk-h-sv', '📂 打開上次查好的結果', hms(new Date(c.start)).slice(5, 16) + ' 查的，馬上打開。打開後可以按「更新到現在」。', true) : '') +
      card('mk-h-du', '📅 做結帳日已經到的客人', '自己挑幾家，一家大約 10 秒。') +
      card('mk-h-al', part ? '📦 整個月全部檢查（接著上次的讀）' : '📦 整個月全部檢查', c && c.done ? '只補有變的，大約 3～5 分鐘。' : '第一次大約 10 分鐘，後台慢的時候要更久。可以切去做別的事，中途關掉下次會接著讀。');
    $('mk-h-co').onclick = practice; $('mk-h-du').onclick = pickDue;
    $('mk-h-al').onclick = function () { $('mk-b-who').value = ''; run(); };
    if ($('mk-h-sv')) $('mk-h-sv').onclick = function () { $('mk-b-who').value = ''; run('saved'); };
  }
  async function dueList() { var by = customerMap(await readCustomers()); return due(by, await budgetNames()); }
  async function pickDue() {
    if (BUSY) return; busy(true); status('讀客戶資料…'); var l = null;
    try { l = await dueList(); } catch (e) { status('發生錯誤：' + e.message); } finally { busy(false); }
    if (!l) return;
    status($('mk-b-m').value + ' 帳款，結帳日已經到的有 ' + l.length + ' 家。勾要做的（一次最多 15 家），按下面「查勾選的」。\n查出來寫「找不到」的：可能已經出過帳，也可能名稱跟馬可不一樣，請到「一般帳單」看一下。' + (l.skip.length ? '\n沒有列在下面的 ' + l.skip.length + ' 家：' + l.skip.join('、') : ''));
    $('mk-b-body').innerHTML = (l.length ? l.map(function (x, i) { return '<label style="display:inline-block;width:280px;padding:4px 0;font-size:16px;cursor:pointer"><input type="checkbox" class="mk-d-ck" data-i="' + i + '"> ' + esc(x.name) + ' <span style="color:#888;font-size:13px">到 ' + x.to.slice(5) + '</span></label>'; }).join('') : '<p>現在還沒有結帳日到了的客人。整個月結的，要等這個月最後一天過了才會出現。</p>') +
      '<div style="padding:12px 0"><button id="mk-d-go" style="font:inherit;font-size:16px;font-weight:700;padding:8px 18px;border:0;border-radius:8px;background:#2e7d4f;color:#fff;cursor:pointer">查勾選的</button></div>';
    $('mk-d-go').onclick = function () {
      var p = [].filter.call(box.querySelectorAll('.mk-d-ck'), function (c) { return c.checked; }).map(function (c) { return l[+c.dataset.i].name; });
      if (!p.length || p.length > 15) { alert(p.length ? '一次最多 15 家，現在勾了 ' + p.length + ' 家' : '請先勾要做的客人'); return; }
      $('mk-b-who').value = p.join('、'); run();
    };
  }

  /* ---------- 帶我練習：全程演練，不能切成正式 ---------- */
  function coach(step) {
    var e = $('mk-b-co');
    if (!step) { COACH = null; e.style.display = 'none'; busy(BUSY); return; }
    COACH.step = step; e.style.display = '';
    var S = 'style="font:inherit;font-weight:700;padding:5px 16px;margin:6px 8px 0 0;border:0;border-radius:6px;background:#2e7d4f;color:#fff;cursor:pointer"', Q = 'style="font:inherit;padding:5px 12px;margin:6px 8px 0 0;cursor:pointer"';
    var T = {
      1: '<b>第 1 步／共 4 步：系統幫你找客人</b><br>以前：自己進後台，一家一家選客人、選日期。<br>現在：系統自己找結帳日到了的客人，把單子抓出來檢查。<b>大約一到三分鐘，等就好，不用按。</b>',
      2: '<b>第 2 步／共 4 步：看表格，跟你以前的算法比</b><br>白色＝檢查過沒問題，已經先打勾。紅色＝有地方要你看，右邊會寫是什麼；點藍色的號碼可以打開那張單。<br><b>挑一家，用你以前的方法算：張數和金額一樣嗎？</b>（差 0.1 是四捨五入，算一樣）<br><button id="mk-c-y" ' + S + '>一樣</button><button id="mk-c-n" ' + Q + '>不一樣</button>',
      3: '<b>第 4 步／共 4 步：完成了，剛剛沒有寄信給客人</b><br>表格最右邊「✓ 演練通過」＝系統填的金額跟後台算的一樣。寫「✗」的，也請告訴老闆。<br>正式做的時候步驟一樣，只差最後才真的寄給客人。<br>哪裡看不懂、跟以前不一樣，寫在這裡：<br><textarea id="mk-c-t" style="font:inherit;width:100%;max-width:760px;height:56px"></textarea><br><button id="mk-c-cp" ' + S + '>複製結果，貼到 LINE 給老闆</button><button id="mk-c-x" ' + Q + '>結束練習</button>',
      4: '<b>第 3 步／共 4 步：讓系統做給你看</b><br>以前：選客人、選起迄日期、一張一張勾、對金額、填付款期限。<br>現在：<b>按最下面的黃色按鈕，再按一次確認。</b>系統會自己做這些，做到「生成」前一步就停，不會寄信。<br><span style="font-size:14px">按鈕按不下去＝沒有客人打勾，在表格左邊勾一家。紅色的也可以勾來練習。</span>',
      6: '<b>沒有讀到資料</b><br>原因寫在下面。可以再試一次，還是不行就拍照傳給老闆。<br><button id="mk-c-re" ' + S + '>再試一次</button>',
      5: '<b>找不到可以練習的客人</b><br>結帳日到了的客人現在都沒有還沒出帳的單。可以按「不練了」，再選「整個月全部檢查」看看。'
    };
    e.innerHTML = T[step] + (step === 3 ? '' : '<button id="mk-c-x" ' + Q + '>不練了</button>');
    $('mk-c-x').onclick = function () { if (BUSY) { COACH.quit = STOP = true; this.textContent = '收到，停下來中…'; return; } home(); };
    if (step === 6) $('mk-c-re').onclick = practice;
    if (step === 2) {
      $('mk-c-y').onclick = function () { COACH.same = '一樣'; coach(4); };
      $('mk-c-n').onclick = function () { var t = prompt('哪一家不一樣？你算的是幾張、多少錢？'); if (t == null) return; COACH.same = '不一樣：' + (t.trim() || '沒寫'); coach(4); };
    }
    if (step === 3) $('mk-c-cp').onclick = async function () {
      var t = coachText($('mk-c-t').value), ok = true; try { await navigator.clipboard.writeText(t); } catch (x) { ok = false; }
      if (ok) this.textContent = '✓ 已複製，去 LINE 貼上'; else prompt('按 Ctrl+C 複製：', t);
    };
  }
  function coachLines() {
    return G.filter(function (g) { return g.now.length || g.result; }).map(function (g) {
      var r = g.result, l = r && g.pick || g.now;
      return g.name + '：' + l.length + ' 張 ' + money(sum(l)) + (r ? r.ok ? '，演練通過' : '，沒通過：' + (r.error || '') : '，沒有演練') + (g.warn.length ? '（紅字：' + g.warn.join('；') + '）' : '');
    });
  }
  function coachText(say) {
    return ['【月結小幫手練習】' + $('mk-b-m').value + ' 帳款'].concat(COACH.lines || coachLines(), ['跟以前的算法比：' + COACH.same, '看不懂或不一樣的地方：' + (String(say || '').trim() || '沒有')]).join('\n');
  }
  async function practice() {
    if (BUSY) return;
    COACH = { step: 1, same: '沒回答' }; OPEN = { '✓': true }; DRY = true; $('mk-b-dry').checked = true; $('mk-b-dl').style.background = '#ffeb3b'; coach(1); $('mk-b-body').innerHTML = '';
    var l = null, me = COACH; busy(true); status('讀客戶資料…');
    try { l = await dueList(); } catch (e) { status('發生錯誤：' + e.message); } finally { busy(false); }
    if (me.quit) { home(); return; }
    if (!l) { coach(6); return; }
    for (var i = 0; i < l.length && i < 12; i += 3) { // 一次找三家，最好有一家是沒問題的；找了三輪都是紅字，就用紅字的練
      $('mk-b-who').value = l.slice(i, i + 3).map(function (x) { return x.name; }).join('、');
      await run(); if (me.quit) { home(); return; }
      if (!RAW) { coach(6); return; } // 出錯，畫面上有寫
      if (G.some(easy) || (i >= 6 || i + 3 >= l.length) && G.some(function (g) { return g.now.length && !g.stop; })) { coach(2); return; }
    }
    coach(5);
  }
  $('mk-b-home').onclick = home; $('mk-b-m').onchange = function () {
    if (RAW && !confirm('換月份會關掉現在這張表，要換嗎？')) { this.value = RAW.month; return; }
    home();
  };

  home();
  window.__MK_BILL = { payNo: payNo, dueRaw: dueRaw, home: home, practice: practice, coach: coach, coachText: coachText, due: due, partsOf: partsOf, loadSaved: loadSaved, saveSaved: saveSaved, savedOrders: savedOrders, stale: stale, recheck: recheck, run: run, reread: reread, reloadFreight: reloadFreight, progText: progText, raw: function () { return RAW; }, unsure: unsure, noteUnsure: noteUnsure, build: build, csvRows: csvRows, outcome: outcome, recentBills: recentBills, toOrder: toOrder,  go: go, groups: function () { return G; }, periodOf: periodOf, dueOf: dueOf, norm: norm };
})();

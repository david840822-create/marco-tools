/* 馬可小幫手：會計月結帳單（GitHub 上的 bill.js）
 * 流程（2026-12-24 會計會議定）：
 *   1. 選帳款月份 → 用「到貨日」抓所有「未出帳」的訂單（後台「手動生成帳單」只能選下單日，容易漏或跨月算錯）。
 *   2. 帳務系統「客戶資料」：結帳週期、付款天數、要哪些文件（價格網路程式 ?action=billing，要價格密碼）。
 *   3. 檢查：運費（規則跟會計早上核對同一套）、金額 0、還沒送達。有問題的客戶不預先勾選。
 *   4. 以前月份漏結的單另外列出來，會計勾了才會一起出帳。
 *   5. 會計看過總表、按兩次才生成。帳單一生成，後台就會寄到客戶信箱，收不回來。打開時預設是「演練」。
 *   6. 每家跑完都到「一般帳單」核對真的有那一張；沒做完的留在總表，可以接著做，不用重讀訂單。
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
  var LOCK = !!window.__MK_BILL_DRYRUN, DRY = true; // 預設演練；LOCK＝測試用，不能切成正式
  var old = document.getElementById('mk-bill'); if (old) old.remove();

  /* ---------- 小工具 ---------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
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
  /* 應付日＝期間最後一天＋「結帳日」欄的天數（跟帳務系統同一個算法，2026/11 的 142 筆全部一致）。
   * 後台不能選過去的日期，已經過了就用今天。 */
  function dueRaw(period, payDay) { return payDay > 0 ? addDays(period.to, payDay) : ''; }
  function dueOf(period, payDay) {
    if (!(payDay > 0)) return '';
    var d = addDays(period.to, payDay), t = ymd(new Date());
    return d < t ? t : d;
  }

  /* ---------- 畫面 ---------- */
  var box = document.createElement('div');
  box.id = 'mk-bill';
  box.style.cssText = 'position:fixed;inset:3vh 3vw;z-index:2147483647;background:#fff;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 40px rgba(0,0,0,.3);font:14px/1.5 "Microsoft JhengHei",sans-serif;color:#222;display:flex;flex-direction:column;';
  box.innerHTML = '<div style="display:flex;align-items:center;gap:12px;background:#2e7d4f;color:#fff;padding:8px 14px;border-radius:8px 8px 0 0">' +
    '<b style="font-size:17px">🧾 會計月結帳單</b><label>帳款月份 <input id="mk-b-m" type="month" style="font:inherit;color:#222;background:#fff;border:0;border-radius:4px;padding:1px 4px"></label>' +
    '<button id="mk-b-run" style="font:inherit;padding:1px 12px;cursor:pointer">開始檢查</button>' +
    '<label id="mk-b-dl" style="background:#ffeb3b;color:#000;padding:1px 10px;border-radius:4px;font-weight:700;cursor:pointer"><input id="mk-b-dry" type="checkbox" checked' + (LOCK ? ' disabled' : '') + '> 演練（走到預覽就停，不寄給客戶）</label>' +
    '<button id="mk-b-stop" style="display:none;font:inherit;font-weight:700;padding:1px 12px;background:#c62828;color:#fff;border:0;border-radius:4px;cursor:pointer">做完這一家就停</button>' +
    '<span style="flex:1"></span><button id="mk-b-x" style="background:none;border:0;color:#fff;font-size:20px;cursor:pointer">✕</button></div>' +
    '<div id="mk-b-st" style="padding:8px 14px;color:#555;white-space:pre-line;border-bottom:1px solid #eee">選好月份按「開始檢查」。檢查只會看，不會改資料。</div>' +
    '<div id="mk-b-body" style="flex:1;overflow:auto;padding:6px 14px 14px"></div>';
  document.body.appendChild(box);
  var $ = function (id) { return box.querySelector('#' + id); };
  function status(s) { $('mk-b-st').textContent = s; }
  var BUSY = false, G = [], STOP = false, RAW = null, COUNTS = [], ZERO = [], RESULTS = [], LASTERR = {}, HOLD = {}, WAKE = null;
  /* 執行中：鎖住不能再開第二份、關分頁會提醒、螢幕不休眠 */
  function leave(e) { e.preventDefault(); e.returnValue = ''; }
  async function wake() { try { if (BUSY && navigator.wakeLock && document.visibilityState === 'visible') WAKE = await navigator.wakeLock.request('screen'); } catch (e) {} }
  function busy(on) {
    BUSY = on; window.__MK_BILL_BUSY = on;
    if (on) { window.addEventListener('beforeunload', leave); wake(); } else { window.removeEventListener('beforeunload', leave); try { if (WAKE) WAKE.release(); } catch (e) {} WAKE = null; document.title = TITLE; }
    $('mk-b-run').disabled = on; $('mk-b-m').disabled = on; $('mk-b-dry').disabled = on || LOCK; $('mk-b-stop').style.display = on ? '' : 'none';
  }
  $('mk-b-stop').onclick = function () { STOP = true; this.textContent = '收到，停下來中…'; };
  $('mk-b-x').onclick = function () {
    if (!BUSY) { box.remove(); return; }
    if (confirm('還在跑。要做完手上這一步就停嗎？（停下來以後再關）')) { STOP = true; $('mk-b-stop').textContent = '收到，停下來中…'; }
  };
  $('mk-b-dry').onchange = function () { DRY = LOCK || this.checked; $('mk-b-dl').style.background = DRY ? '#ffeb3b' : '#ffcdd2'; if (RAW) build(); };
  (function () { // 每月 15 日以前預設做上個月的帳
    var d = new Date(); if (d.getDate() <= 15) d.setDate(0);
    $('mk-b-m').value = window.__MK_BILL_MONTH || d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  })();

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
  async function readUnbilled(from, to) {
    var prev = null; try { prev = localStorage.getItem(LS_FILTER); } catch (e) {}
    try { var pc = JSON.parse(prev).condition; if (String(pc.billedStatus) === '1' && pc.deliverDate && pc.deliverDate.from) prev = null; } catch (e) {} // 上次跑到一半被關掉留下來的，不要當成使用者自己的篩選
    function restore() { try { if (prev == null) localStorage.removeItem(LS_FILTER); else localStorage.setItem(LS_FILTER, prev); } catch (e) {} }
    window.addEventListener('pagehide', restore);
    var parts = [], frames = [], all = {}; COUNTS = []; ZERO = [];
    for (var a = from; a <= to;) {
      var d = day(a), z = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0)); if (z > to) z = to;
      parts.push([a, z]); a = addDays(z, 1);
    }
    try {
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i], tag = p[0].slice(0, 7) + ' 到貨', m = null, zero = 0, some = false;
        status('讀取 ' + tag + '、未出帳的訂單…');
        for (var t = 0; t < 3 && !m; t++) {
          var o = null;
          try {
            o = await openUnbilled(p[0], p[1], frames);
            if (!o.n) { if (some || ++zero < 2) continue; m = {}; ZERO.push(p); break; } // 後台慢的時候也會顯示 0，要兩次都是 0、而且沒看過有單才算
            some = true;
            m = await pageUnbilled(o, function (c) { status('讀取 ' + tag + '、未出帳的訂單…（' + c + '/' + o.n + '）　第 ' + (i + 1) + '/' + parts.length + ' 個月\n整個月大約要 10～20 分鐘，請放著讓它跑。這個分頁不要關、不要切走、不要最小化。'); });
          } catch (e) { if (STOP || t === 2 || (t && !o)) throw e; } finally { if (o) o.f.remove(); }
        }
        if (!m) throw new Error('讀不到 ' + tag + ' 的訂單，請再按一次「開始檢查」');
        COUNTS.push(p[0].slice(5, 7).replace(/^0/, '') + ' 月 ' + Object.keys(m).length + ' 張');
        Object.keys(m).forEach(function (k) { all[k] = m[k]; });
      }
      var list = Object.keys(all).map(function (k) { return all[k]; });
      if (list.some(function (x) { return !('billed' in x) || !('freightAmount' in x) || !('buyerId' in x) || !('purchasingDepartmentId' in x) || !x.createAt; })) throw new Error('後台改版，讀不到訂單的出帳資料，請找維護的人');
      return list;
    } finally {
      frames.forEach(function (f) { f.remove(); });
      window.removeEventListener('pagehide', restore); restore();
    }
  }
  function halt() { if (STOP || !box.isConnected) throw new Error('已經停下來'); }
  async function openUnbilled(from, to, frames) {
    var F = from.replace(/-/g, '/'), Z = to.replace(/-/g, '/');
    localStorage.setItem(LS_FILTER, JSON.stringify({ condition: { page: 1, size: 100, keywords: '', buyerIds: [], districtIds: [], deliverDate: { from: F, to: Z }, orderDate: {}, deliverTime: [], billedStatus: ['1'] }, status: 'total', orderBy: 'orderDate', selectedIds: [] }));
    var f = openFrame('/order/own'), ran = 0, last = Date.now(); frames.push(f);
    function total() {
      var t = [].find.call(f.contentDocument.querySelectorAll('button,[role=tab]'), function (b) { return /^全部\(\d+\)$/.test(b.innerText.replace(/\s+/g, '')); });
      return t ? parseInt(t.innerText.replace(/\D/g, ''), 10) : -1;
    }
    function inRange() { // 畫面上的單都在到貨日範圍、都是未出帳，才算篩選成功
      var m = listRaw(f.contentDocument), ks = Object.keys(m);
      return ks.length && ks.every(function (k) { var d = ymd(new Date(m[k].deliverDate)); return d >= from && d <= to && !m[k].billed; });
    }
    // 一開始會先顯示「全部(0)」約 10 秒，忙的時候更久；用「有在跑的時間」算，滿 60 秒還是 0 才當成沒有
    var n = await waitFor(steady(function () {
      var now = Date.now(); ran += Math.min(now - last, 1000); last = now;
      var t = total(); return t > 0 && inRange() ? t : t === 0 && ran > 60000 ? 'none' : null;
    }, 4), 150000);
    halt();
    if (!n) { f.remove(); throw new Error('訂單列表篩選沒成功，請重新整理後台頁面再試一次'); }
    // 別的分頁（例如會計早上核對）同時改了篩選，這一頁讀到的就不是整個月
    var mine = null; try { mine = JSON.parse(localStorage.getItem(LS_FILTER)).condition; } catch (e) {}
    if (!mine || !mine.deliverDate || mine.deliverDate.from !== F || mine.deliverDate.to !== Z || String(mine.billedStatus) !== '1') { f.remove(); throw new Error('別的分頁也在用訂單列表，請先關掉其他馬可分頁再試一次'); }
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
    cust.forEach(function (c) { var k = norm(c.name), p = by[k]; if (p && (p.payDay !== c.payDay || p.cycle !== c.cycle)) twice[k] = 1; by[k] = c; });
    var mp = {}; // 有填對照的優先
    cust.forEach(function (c) { if (!c.marcoName) return; var k = norm(c.marcoName), p = mp[k]; if (p && (p.payDay !== c.payDay || p.cycle !== c.cycle)) twice[k] = 1; by[k] = mp[k] = c; });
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
  async function run() {
    if (BUSY) return;
    var month = $('mk-b-m').value; if (!/^\d{4}-\d{2}$/.test(month)) { alert('請選月份'); return; }
    STOP = false; busy(true); $('mk-b-stop').textContent = '停止'; G = []; RAW = null; HOLD = {}; LASTERR = {}; $('mk-b-body').innerHTML = '';
    try {
      status('讀帳務系統的客戶資料…');
      var by = customerMap(await readCustomers());
      var T = await freightTools(), budget = await budgetNames();
      status('讀運費群組…');
      var fr = await readFreightSafe(T); halt();
      var y = +month.slice(0, 4), m = +month.slice(5, 7), at = new Date();
      var from = ymd(new Date(y, m - 3, 1)), to = ymd(new Date(y, m, 0)); // 往前多抓兩個月，找漏結的
      var read = (await readUnbilled(from, to)).map(toOrder), seen = {};
      read.forEach(function (o) { seen[o.buyerId + '|' + o.created] = 1; });
      var orders = read.filter(function (o) { return !/cancel/i.test(o.status); });
      if (window.__MK_BILL_ONLY) orders = orders.filter(function (o) { return window.__MK_BILL_ONLY(o); });
      orders.forEach(function (o) { o.pu = T.pickupOf(o); o.fee = T.netFee(o.freightAmt, o.derate); });
      // 運費用「同一天、同客戶（或送同一個地方）」合併檢查；只在讀完時算一次，之後出過帳的單拿掉也不影響
      var byDay = {};
      orders.forEach(function (o) { (byDay[o.date] = byDay[o.date] || []).push(o); });
      Object.keys(byDay).forEach(function (d) { T.buildFreight(byDay[d], fr); });
      RAW = { month: month, orders: orders, by: by, budget: budget, at: at, seen: seen, zero: ZERO };
    } catch (e) { status((STOP ? '' : '發生錯誤：') + e.message); console.error(e); }
    finally { busy(false); }
    if (RAW) build();
  }
  $('mk-b-run').onclick = run;
  /* 客戶資料改好之後只重讀客戶資料，不用重抓訂單 */
  async function reloadCustomers() {
    if (BUSY || !RAW) return;
    busy(true);
    try { status('重讀帳務系統的客戶資料…'); RAW.by = customerMap(await readCustomers()); } catch (e) { alert('重讀失敗：' + e.message); }
    finally { busy(false); }
    build();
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
      g.due = g.c ? dueOf(g.per, num(g.c.payDay)) : ''; g.due0 = g.c ? dueRaw(g.per, num(g.c.payDay)) : '';
      g.budget = !/私人|另購/.test(nm) && RAW.budget.some(function (x) { return nm.indexOf(x) >= 0; });
      // stop＝不能從這裡出帳（不能勾）；warn＝先看過，不預先勾；note＝知道就好
      if (HOLD[k]) g.stop = HOLD[k];
      else if (g.budget) g.stop = '預算制客戶：馬可的金額不是要收的金額，不能從這裡出帳';
      else if (!g.c) g.stop = '帳務系統「客戶資料」找不到這個名稱。平常當場收現金的不用理；要月結的請加一列；兩邊名稱不同的，在「馬可客戶名稱」欄填對照（沒有這一欄就在最右邊加），再按「只重讀客戶資料」';
      else if (g.per.bad) g.stop = '客戶資料的「結帳週期」看不懂（' + g.c.cycle + '），請改成像 26-25';
      else if (!g.due) g.stop = '客戶資料沒有「結帳日」天數，算不出付款期限';
      else if (g.c.twice) g.stop = '客戶資料有兩列同名（或對到同一個馬可客戶名稱），天數或週期不一樣，請留一列';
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
      var seen = [];
      g.now.forEach(function (o) {
        var f = o.fg; if (!f || seen.indexOf(f) >= 0) return; seen.push(f);
        if (Math.abs(f.cur - f.want) > 0.5) g.warn.push(o.date.slice(5) + ' 運費收 ' + f.cur + '，應該是 ' + f.want + '（當天貨款 ' + money(f.sum) + '）' + (f.want > f.cur ? '。同一天如果有別張已經出過帳，合起來到免運就不用改' : ''));
      });
      return g;
    }).filter(function (g) { return g.now.length || g.old.length; });
    G.sort(function (a, b) { // 優先客戶 → 要先看的 → 張數多的；只有舊單的放最後
      var p = (b.c && b.c.first ? 1 : 0) - (a.c && a.c.first ? 1 : 0) || (b.now.length ? 1 : 0) - (a.now.length ? 1 : 0); if (p) return p;
      return (b.warn.length ? 1 : 0) - (a.warn.length ? 1 : 0) || b.now.length - a.now.length;
    });
    G.forEach(function (g) {
      var k = keep && keep.on[g.key];
      g.tick = !g.stop && !LASTERR[g.key] && (keep ? !!k && k.c && g.warn.length <= k.w : !g.warn.length && g.now.length > 0);
      g.old.forEach(function (o) { o.tick = !!(keep && keep.old[o.id] && g.tick); });
    });
    render(month);
  }
  // 切到別的分頁會變得很慢：分頁標題提醒，回來就還原
  var TITLE = document.title;
  document.addEventListener('visibilitychange', function () {
    if (!box.isConnected) return;
    if (!document.hidden) wake();
    document.title = document.hidden && BUSY ? '⚠ 月結帳單還在跑，請切回來' : TITLE;
  });

  function sum(l) { return r1(l.reduce(function (s, o) { return s + o.amount; }, 0)); }
  function docsOf(c) { return !c ? '' : [['bill', '帳單'], ['receipt', '收據'], ['detail', '明細'], ['paper', '紙本'], ['file', '電子檔'], ['invoice', '發票（人工開）'], ['a5', 'A5正本']].filter(function (x) { return c[x[0]]; }).map(function (x) { return x[1]; }).join('、'); }
  function link(o) { return '<a href="/order/detail/' + esc(o.id) + '" target="_blank" style="color:#1565c0">' + esc(o.no) + '</a>'; }
  function CAN(g) { return !g.stop; }
  function easy(g) { return !g.stop && !g.warn.length && g.now.length > 0 && !LASTERR[g.key]; }
  function render(month) {
    var now = G.filter(function (g) { return g.now.length; }), bad = now.filter(function (g) { return g.warn.length; }), no = now.filter(function (g) { return g.stop; });
    var olds = G.filter(function (g) { return g.old.length; }), few = olds.filter(function (g) { return !g.budget && g.old.length < 5; }), gone = olds.filter(function (g) { return !g.budget && g.c && g.old.length >= 5 && !g.now.length; }), many = olds.filter(function (g) { return few.indexOf(g) < 0 && gone.indexOf(g) < 0; });
    var main = G.filter(function (g) { return g.now.length || few.indexOf(g) >= 0; });
    function n(l, k) { return l.reduce(function (s, g) { return s + g[k].length; }, 0); }
    status(month + ' 帳款：' + now.length + ' 家、' + n(now, 'now') + ' 張未出帳，共 ' + money(now.reduce(function (s, g) { return s + sum(g.now); }, 0)) + '。沒問題 ' + (now.length - bad.length) + ' 家，要先看 ' + (bad.length - no.length) + ' 家，不能從這裡出帳 ' + no.length + ' 家。' +
      '\n讀到的未出帳訂單：' + (COUNTS || []).join('、') + '。哪個月是 0 或明顯太少，不要出帳，重按「開始檢查」。' + (few.length ? '\n⚠ ' + few.length + ' 家有以前漏結的單（' + n(few, 'old') + ' 張），在最下面，要一起收的自己勾。' : ''));
    var did = RESULTS.filter(function (x) { return x.month === month; }), odd = did.filter(function (x) { return x.note; });
    var B = 'style="font:inherit;padding:2px 10px;margin-right:6px;cursor:pointer"';
    var th = '<tr style="background:#f3f6f4;text-align:left"><th></th><th>客戶</th><th>期間（到貨日）</th><th>張數</th><th>金額</th><th>付款期限</th><th>文件</th><th>要看的地方</th><th>結果</th></tr>';
    var h = '<style>#mk-bill td,#mk-bill th{padding:5px 8px;border-bottom:1px solid #eee;vertical-align:top}#mk-bill td:nth-child(n+3):nth-child(-n+6){white-space:nowrap}#mk-bill table{border-collapse:collapse;width:100%}</style>' +
      '<div style="padding:4px 0 8px"><button id="mk-b-all" ' + B + '>勾沒問題的</button><button id="mk-b-none" ' + B + '>全部不勾</button><button id="mk-b-cust" ' + B + '>只重讀客戶資料</button><button id="mk-b-csv" ' + B + '>下載清單</button><span style="color:#555">第一次先「全部不勾」，只勾 1 家試，沒問題再做其他家。</span></div>' +
      (did.length ? '<div style="background:#e8f5e9;padding:6px 10px;border-radius:6px;margin-bottom:8px">✓ 這次已經出帳 ' + did.length + ' 家，共 ' + money(did.reduce(function (s, x) { return s + x.total; }, 0)) + '（不會再出現在下面）' + (odd.length ? '<div style="color:#b71c1c">請到「一般帳單」看：' + odd.map(function (x) { return esc(x.name + '（' + x.note + '）'); }).join('、') + '</div>' : '，都在「一般帳單」核對過。') + '</div>' : '') +
      '<table>' + th + main.map(function (g) {
      var i = G.indexOf(g), hot = g.warn.length, err = LASTERR[g.key];
      return '<tr style="' + (g.stop ? 'background:#f1f1f1;color:#777' : hot ? 'background:#fff3f0' : '') + '"><td><input type="checkbox" class="mk-b-ck" data-i="' + i + '"' + (g.tick ? ' checked' : '') + (CAN(g) ? '' : ' disabled') + '></td>' +
        '<td>' + (g.c && g.c.first ? '⭐ ' : '') + esc(g.name) + '</td><td>' + g.per.from.slice(5) + '～' + g.per.to.slice(5) + '</td><td class="mk-b-n" data-i="' + i + '"></td><td class="mk-b-sum" data-i="' + i + '"></td><td>' + esc(g.stop ? '' : g.due) + '</td><td>' + esc(docsOf(g.c)) + '</td>' +
        '<td style="color:#b71c1c">' + (g.now.length ? '' : '<span style="color:#555">這個月沒有單，只有以前漏結的</span><br>') + g.warn.map(esc).join('<br>') + (hot && !g.budget ? '<br>' + g.now.filter(function (o) { return o.status !== 'Sent' || !(o.amount > 0) || o.noPrice || bigFee(o); }).slice(0, 12).map(link).join(' ') : '') + g.note.map(function (x) { return '<div style="color:#555">' + esc(x) + '</div>'; }).join('') + '</td><td class="mk-b-r" data-i="' + i + '" style="color:#b71c1c">' + (err ? '上次：' + esc(err) : '') + '</td></tr>';
    }).join('') + '</table>';
    function oldRows(g) { return g.old.map(function (o) { var w = oldBad(o); return '<tr><td><input type="checkbox" class="mk-b-old" data-i="' + G.indexOf(g) + '" data-id="' + esc(o.id) + '"' + (o.tick ? ' checked' : '') + (CAN(g) && main.indexOf(g) >= 0 ? '' : ' disabled') + '></td><td>' + esc(g.name) + '</td><td>' + o.date + '</td><td>' + link(o) + '</td><td>' + money(o.amount) + '</td><td style="color:#b71c1c">' + w + '</td></tr>'; }).join(''); }
    var OT = '<table><tr style="background:#fff8e1;text-align:left"><th></th><th>客戶</th><th>到貨日</th><th>訂單</th><th>金額</th><th>要看的地方</th></tr>';
    if (few.length) h += '<h3 style="margin:18px 0 4px;color:#8a5a00">以前月份漏結的單（勾了才會併進這個月的帳單）</h3>' + OT + few.map(oldRows).join('') + '</table>';
    function fold(l) { return l.map(function (g) { return '<details><summary style="cursor:pointer;padding:3px 0">' + esc(g.name) + '　' + g.old.length + ' 張，' + money(sum(g.old)) + '</summary>' + OT + oldRows(g) + '</table></details>'; }).join(''); }
    if (gone.length) h += '<h3 style="margin:18px 0 4px;color:#b71c1c">前兩個月都沒出帳、這個月也沒有單的：請確認要不要補（要補就選那個月份，重按「開始檢查」）</h3>' + fold(gone);
    if (many.length) h += '<h3 style="margin:18px 0 4px;color:#777">平常不從馬可出帳的（預算制，或前兩個月 5 張以上沒出帳），通常不用理</h3>' + fold(many);
    h += '<div style="position:sticky;bottom:-14px;background:#fff;padding:10px 0;border-top:2px solid #2e7d4f"><div id="mk-b-gm" style="color:#b71c1c;white-space:pre-line;padding-bottom:6px"></div><button id="mk-b-go" style="font:inherit;font-size:16px;font-weight:700;padding:8px 18px;border:0;border-radius:8px;background:#2e7d4f;color:#fff;cursor:pointer"></button></div>';
    $('mk-b-body').innerHTML = h;
    [].forEach.call(box.querySelectorAll('.mk-b-ck'), function (c) { c.onchange = reset; });
    [].forEach.call(box.querySelectorAll('.mk-b-old'), function (c) { c.onchange = function () { // 勾了漏結單，上面那一家要一起勾，不然不會出
      if (c.checked) { var m = box.querySelector('.mk-b-ck[data-i="' + c.dataset.i + '"]'); if (m && !m.disabled) m.checked = true; }
      reset();
    }; });
    $('mk-b-all').onclick = function () { [].forEach.call(box.querySelectorAll('.mk-b-ck'), function (c) { if (easy(G[+c.dataset.i])) c.checked = true; }); reset(); };
    $('mk-b-none').onclick = function () { ['.mk-b-ck', '.mk-b-old'].forEach(function (k) { [].forEach.call(box.querySelectorAll(k), function (c) { c.checked = false; }); }); reset(); };
    $('mk-b-cust').onclick = reloadCustomers; $('mk-b-csv').onclick = csv;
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
    var p = picked(), b = $('mk-b-go'); b.onclick = go; b.style.background = DRY ? '#8a6d00' : '#2e7d4f'; b.disabled = !p.length || BUSY;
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
    g.due = dueOf(g.per, num(g.c.payDay)); // 跑過半夜 12 點，原本的「今天」會變成過去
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
      goB.click(); f.sent = true;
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
    if (!DRY && ymd(RAW.at) !== ymd(new Date())) { $('mk-b-gm').textContent = '訂單是 ' + ymd(RAW.at).slice(5) + ' 讀的，中間可能又加了單。正式生成前請重按「開始檢查」。'; return; }
    if (!ARM) {
      ARM = Date.now(); b.style.background = '#c62828'; b.textContent = DRY ? '開始演練 ' + list.length + ' 家（再按一次）' : '確定生成 ' + list.length + ' 家，共 ' + money(all) + '，寄給客戶（再按一次）';
      var w = list.filter(function (g) { return g.warn.length || g.pick.some(function (o) { return g.now.indexOf(o) < 0 && oldBad(o); }); });
      $('mk-b-gm').textContent = (DRY ? '走到預覽就停，不會寄出。' : '生成後會馬上寄到客戶信箱，收不回來。') + (w.length ? '\n其中 ' + w.length + ' 家還有問題沒處理：' + w.map(function (g) { return g.name; }).join('、') : '');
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
        var say = function (s) { var c = cellOf(g); c.style.color = '#555'; c.textContent = s; status((dry ? '演練 ' : '') + '第 ' + (i + 1) + '/' + list.length + ' 家：' + g.name + '　' + s + left + '\n這個分頁不要關、不要切走、不要最小化。'); };
        delete LASTERR[g.key]; g.at = Date.now(); g.say = ''; names.push(g.name);
        try {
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
          if (r.ok) { okN++; fails = 0; done.push(g); put(g, !g.say, '✓ 已生成 ' + money(r.total) + (g.say ? '，但後台說：' + g.say + '，請確認信有沒有寄到' : '')); }
          else if (r.bad) throw new Error('後台說：' + r.log.join(' ').slice(0, 80));
          else { stop = g.name + ' 按了生成但沒看到結果，「一般帳單」也找不到。先停下來，過幾分鐘再到「一般帳單」看，不要直接重做。'; put(g, false, '不確定，請到後台看　' + r.log.join(' ').slice(0, 80)); }
        } catch (e) {
          g.result = { ok: false, error: e.message }; LASTERR[g.key] = e.message; put(g, false, '✗ ' + e.message);
          if (++fails >= 3) stop = '連續 3 家都沒成功：' + names.slice(-3).join('、') + '。先看每家旁邊的紅字：如果都一樣，可能是登入過期或後台有問題，請重新整理、確認有登入，再重按「開始檢查」。不是的話，這 3 家另外處理；按「繼續」會先取消勾選它們，接著做其他家。';
        }
      }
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
          if (!g.lost) RESULTS.push({ month: RAW.month, name: g.name, acct: g.c.name, total: g.result.total, n: g.pick.length, from: g.per.from, to: g.per.to, due: g.due, note: g.note2 });
        });
        var bad = done.filter(function (g) { return g.note2; });
        stop += (stop ? '\n' : '') + (!bl ? '⚠ 沒辦法核對「一般帳單」（' + chk.err + '），請自己到後台看這次出的 ' + done.length + ' 家。' : bad.length ? '⚠ 請到「一般帳單」看：' + bad.map(function (g) { return g.name + '（' + g.note2 + '）'; }).join('、') : '✓ ' + done.length + ' 家都在「一般帳單」核對過，張數和金額一樣。');
        var gone = {}; done.forEach(function (g) { if (!g.lost) g.pick.forEach(function (o) { gone[o.id] = 1; }); });
        RAW.orders = RAW.orders.filter(function (o) { return !gone[o.id]; });
      }
    } finally { busy(false); }
    window.__MK_BILL_R = list.map(function (g) { return { due: g.due, n: (g.pick || []).length, r: g.result }; });
    var rest = list.length - okN;
    status((dry ? '演練' : '生成') + '完成：成功 ' + okN + ' 家' + (rest ? '，沒完成 ' + rest + ' 家' : '') + '。' + (stop ? '\n' + stop.replace(/^\n/, '') : '') +
      (dry ? '\n演練沒有出帳、沒有寄信。要正式做：把上面黃色的「演練」取消勾選。' : '\n按下面「繼續」會把還沒出帳的重新列出來（不用重讀訂單）。全部做完再到 馬可小幫手 →「月結文件」列印。'));
    b.disabled = false; b.textContent = '繼續'; b.style.background = '#1565c0'; b.onclick = build; $('mk-b-gm').textContent = '';
    if ($('mk-b-csv')) $('mk-b-csv').disabled = false;
  }

  window.__MK_BILL = { run: run, build: build, csvRows: csvRows, outcome: outcome, recentBills: recentBills, toOrder: toOrder,  go: go, groups: function () { return G; }, periodOf: periodOf, dueOf: dueOf, norm: norm };
})();

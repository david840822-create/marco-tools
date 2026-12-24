/* 馬可小幫手：會計月結帳單（GitHub 上的 bill.js）
 * 流程（2026-12-24 會計會議定）：
 *   1. 選帳款月份 → 用「到貨日」抓所有「未出帳」的訂單（後台「手動生成帳單」只能選下單日，容易漏或跨月算錯）。
 *   2. 帳務系統「客戶資料」：結帳週期、付款天數、要哪些文件（價格網路程式 ?action=billing，要價格密碼）。
 *   3. 檢查：運費（規則跟會計早上核對同一套）、金額 0、還沒送達。有問題的客戶不預先勾選。
 *   4. 以前月份漏結的單另外列出來，會計勾了才會一起出帳。
 *   5. 會計看過總表、按兩次才生成。帳單一生成，後台就會寄到客戶信箱，收不回來。
 * 只透過後台自己的頁面操作（隱藏 iframe）。這個專案是公開的：不寫客戶名稱、信箱、帳號。
 * 測試：注入前設 window.__MK_BILL_DRYRUN = true → 走到預覽就停，不生成。
 */
(async function () {
  var PRICE_API = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  var KEY_STORE = 'mk-price-key', LS_FILTER = 'defaultOrderFilterData';
  if (!/super-marco\.com$/.test(location.hostname)) { alert('請在馬可供應商後台的頁面上使用。'); return; }
  var cs = document.currentScript && document.currentScript.src;
  var BASE = window.__MK_BASE || (cs ? cs.replace(/[^\/]*(\?.*)?$/, '') : 'https://david840822-create.github.io/marco-tools/');
  var DRY = !!window.__MK_BILL_DRYRUN;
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

  /* 帳款期間：沒寫週期＝整個月；「26-25」＝上個月 26 日～這個月 25 日 */
  function periodOf(month, cycle) {
    var y = +month.slice(0, 4), m = +month.slice(5, 7);
    var c = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(String(cycle || '').trim());
    if (!c) return { from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)) };
    return { from: ymd(new Date(y, m - 2, +c[1])), to: ymd(new Date(y, m - 1, +c[2])) };
  }
  /* 應付日＝期間最後一天＋「結帳日」欄的天數（跟帳務系統同一個算法，2026/11 的 142 筆全部一致）。
   * 後台不能選過去的日期，已經過了就用今天。 */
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
    (DRY ? '<b style="background:#ffeb3b;color:#000;padding:0 8px;border-radius:4px">演練，不會真的生成</b>' : '') +
    '<span style="flex:1"></span><button id="mk-b-x" style="background:none;border:0;color:#fff;font-size:20px;cursor:pointer">✕</button></div>' +
    '<div id="mk-b-st" style="padding:8px 14px;color:#555;white-space:pre-line;border-bottom:1px solid #eee">選好月份按「開始檢查」。檢查只會看，不會改資料。</div>' +
    '<div id="mk-b-body" style="flex:1;overflow:auto;padding:6px 14px 14px"></div>';
  document.body.appendChild(box);
  var $ = function (id) { return box.querySelector('#' + id); };
  function status(s) { $('mk-b-st').textContent = s; }
  var BUSY = false, G = [];
  $('mk-b-x').onclick = function () { if (BUSY && !confirm('正在處理，確定要關掉嗎？')) return; box.remove(); };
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
    var parts = [], frames = [], all = {};
    for (var a = from; a <= to;) {
      var d = day(a), z = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0)); if (z > to) z = to;
      parts.push([a, z]); a = addDays(z, 1);
    }
    try {
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i], o = null, tag = p[0].slice(0, 7) + ' 到貨';
        status('讀取 ' + tag + '、未出帳的訂單…');
        for (var t = 0; t < 2 && !o; t++) { try { o = await openUnbilled(p[0], p[1], frames); } catch (e) { if (t) throw e; } }
        if (!o.n) continue;
        var m = await pageUnbilled(o, function (c) { status('讀取 ' + tag + '、未出帳的訂單…（' + c + '/' + o.n + '）　第 ' + (i + 1) + '/' + parts.length + ' 個月\n後台一頁要十幾秒，請放著讓它跑，這個分頁不要關、不要切走。'); });
        Object.keys(m).forEach(function (k) { all[k] = m[k]; });
        o.f.remove();
      }
      var list = Object.keys(all).map(function (k) { return all[k]; });
      if (list.some(function (x) { return !('billed' in x) || !('freightAmount' in x) || !('buyerId' in x) || !x.createAt; })) throw new Error('後台改版，讀不到訂單的出帳資料，請找維護的人');
      return list;
    } finally {
      frames.forEach(function (f) { f.remove(); });
      try { if (prev == null) localStorage.removeItem(LS_FILTER); else localStorage.setItem(LS_FILTER, prev); } catch (e) {}
    }
  }
  async function openUnbilled(from, to, frames) {
    localStorage.setItem(LS_FILTER, JSON.stringify({ condition: { page: 1, size: 100, keywords: '', buyerIds: [], districtIds: [], deliverDate: { from: from.replace(/-/g, '/'), to: to.replace(/-/g, '/') }, orderDate: {}, deliverTime: [], billedStatus: ['1'] }, status: 'total', orderBy: 'orderDate', selectedIds: [] }));
    var f = openFrame('/order/own'), t0 = Date.now(); frames.push(f);
    function total() {
      var t = [].find.call(f.contentDocument.querySelectorAll('button,[role=tab]'), function (b) { return /^全部\(\d+\)$/.test(b.innerText.replace(/\s+/g, '')); });
      return t ? parseInt(t.innerText.replace(/\D/g, ''), 10) : -1;
    }
    function inRange() { // 畫面上的單都在到貨日範圍、都是未出帳，才算篩選成功
      var m = listRaw(f.contentDocument), ks = Object.keys(m);
      return ks.length && ks.every(function (k) { var d = ymd(new Date(m[k].deliverDate)); return d >= from && d <= to && !m[k].billed; });
    }
    // 一開始會先顯示「全部(0)」約 10 秒；過了 30 秒還是 0 才當成真的沒有
    var n = await waitFor(steady(function () { var t = total(); return t > 0 && inRange() ? t : t === 0 && Date.now() - t0 > 30000 ? 'none' : null; }, 4), 60000);
    if (!n) { f.remove(); throw new Error('訂單列表篩選沒成功，請重新整理後台頁面再試一次'); }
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
  async function pickSize(doc, ps, n) {
    mouse(ps, 'mousedown');
    var opt = await waitFor(function () { return [].find.call(doc.querySelectorAll('li,[role=option]'), function (o) { return o.textContent.trim() === '100'; }); }, 5000);
    if (!opt) return;
    opt.click();
    await waitFor(function () { return doc.querySelectorAll('table tbody tr').length >= Math.min(n, 100); }, 15000);
  }
  function toOrder(x) {
    var o = {
      id: String(x.id), no: String(x.orderNumAlias || ''), customer: String(x.buyerAbbrName || x.buyerName || '').trim(), buyerId: String(x.buyerId || ''),
      date: ymd(new Date(x.deliverDate)), created: hms(new Date(x.createAt)), status: x.orderStatus,
      amount: num(x.amount) / 100, freightAmt: (Number(x.freightAmount) || 0) / 100, derate: (Number(x.derateAmount) || 0) / 100,
      comment: String(x.comment || '').trim(), raw: true, gx: {}, zero: []
    };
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
    var prev = window.__MK_MC_TEST;
    window.__MK_MC_TEST = function (t) { T = t; };
    try { (0, eval)(src); await waitFor(function () { return T; }, 5000, 50); } finally { if (prev) window.__MK_MC_TEST = prev; else delete window.__MK_MC_TEST; }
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
  async function run() {
    if (BUSY) return;
    var month = $('mk-b-m').value; if (!/^\d{4}-\d{2}$/.test(month)) { alert('請選月份'); return; }
    BUSY = true; G = []; $('mk-b-body').innerHTML = ''; $('mk-b-run').disabled = true;
    try {
      status('讀帳務系統的客戶資料…');
      var cust = await readCustomers(), by = {};
      cust.forEach(function (c) { by[norm(c.name)] = c; });
      cust.forEach(function (c) { if (c.marcoName) by[norm(c.marcoName)] = c; }); // 有填對照的優先
      var T = await freightTools(), budget = await budgetNames();
      status('讀運費群組…');
      var fr = await T.readFreight();
      var y = +month.slice(0, 4), m = +month.slice(5, 7);
      var from = ymd(new Date(y, m - 3, 1)), to = ymd(new Date(y, m, 0)); // 往前多抓兩個月，找漏結的
      var orders = (await readUnbilled(from, to)).map(toOrder).filter(function (o) { return !/cancel/i.test(o.status); });
      if (window.__MK_BILL_ONLY) orders = orders.filter(function (o) { return window.__MK_BILL_ONLY(o); });
      orders.forEach(function (o) { o.pu = T.pickupOf(o); o.fee = T.netFee(o.freightAmt, o.derate); });
      // 運費用「同一天、同客戶（或送同一個地方）」合併檢查
      var byDay = {};
      orders.forEach(function (o) { (byDay[o.date] = byDay[o.date] || []).push(o); });
      Object.keys(byDay).forEach(function (d) { T.buildFreight(byDay[d], fr); });
      var gs = {};
      orders.forEach(function (o) {
        var g = gs[o.buyerId] = gs[o.buyerId] || { buyerId: o.buyerId, name: o.customer, now: [], old: [], later: 0 };
        if (!g.c && !g.per) { g.c = by[norm(o.customer)] || null; g.per = periodOf(month, g.c && g.c.cycle); }
        if (o.date > g.per.to) g.later++; else (o.date >= g.per.from ? g.now : g.old).push(o);
      });
      G = Object.keys(gs).map(function (k) {
        var g = gs[k]; g.due = g.c ? dueOf(g.per, num(g.c.payDay)) : ''; g.warn = [];
        if (!g.c) g.warn.push('帳務系統「客戶資料」找不到這個名稱，請在「馬可客戶名稱」欄填對照');
        else if (!g.due) g.warn.push('客戶資料沒有「結帳日」天數，算不出付款期限');
        else if (g.c.bill === false) g.warn.push('客戶資料沒有勾「帳單」');
        var nm = norm(g.name);
        if (!/私人/.test(nm) && budget.some(function (x) { return nm.indexOf(x) >= 0; })) g.warn.push('預算制客戶：馬可的金額不是要收的金額，不要從這裡出帳');
        else if (g.old.length >= 5) g.warn.push('前兩個月有 ' + g.old.length + ' 張都沒從馬可出帳，可能不是用馬可出帳的客戶，先確認');
        if (g.now.length && g.per.to >= ymd(new Date())) g.warn.push('帳款期間到 ' + g.per.to.slice(5) + ' 才結束，現在出帳會漏掉後面的單');
        g.now.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
        var un = g.now.filter(function (o) { return o.status !== 'Sent'; }), z = g.now.filter(function (o) { return !(o.amount > 0); });
        if (un.length) g.warn.push(un.length + ' 張還沒「已送達」');
        if (z.length) g.warn.push(z.length + ' 張金額是 0');
        var seen = [];
        g.now.forEach(function (o) {
          var f = o.fg; if (!f || seen.indexOf(f) >= 0) return; seen.push(f);
          if (Math.abs(f.cur - f.want) > 0.5) g.warn.push(o.date.slice(5) + ' 運費收 ' + f.cur + '，應該是 ' + f.want + '（當天貨款 ' + money(f.sum) + '）');
        });
        return g;
      }).filter(function (g) { return g.now.length || g.old.length; });
      G.sort(function (a, b) { // 優先客戶 → 要先看的 → 張數多的
        var p = (b.c && b.c.first ? 1 : 0) - (a.c && a.c.first ? 1 : 0); if (p) return p;
        return (b.warn.length ? 1 : 0) - (a.warn.length ? 1 : 0) || b.now.length - a.now.length;
      });
      render(month);
    } catch (e) { status('發生錯誤：' + e.message); console.error(e); }
    finally { BUSY = false; $('mk-b-run').disabled = false; }
  }
  $('mk-b-run').onclick = run;
  // 切到別的分頁會變得很慢：分頁標題提醒，回來就還原
  var TITLE = document.title;
  document.addEventListener('visibilitychange', function () {
    if (!box.isConnected) return;
    document.title = document.hidden && BUSY ? '⚠ 月結帳單還在跑，請切回來' : TITLE;
  });

  function sum(l) { return r1(l.reduce(function (s, o) { return s + o.amount; }, 0)); }
  function docsOf(c) { return !c ? '' : [['bill', '帳單'], ['receipt', '收據'], ['detail', '明細'], ['paper', '紙本'], ['file', '電子檔'], ['invoice', '發票（人工開）'], ['a5', 'A5正本']].filter(function (x) { return c[x[0]]; }).map(function (x) { return x[1]; }).join('、'); }
  function link(o) { return '<a href="/order/detail/' + esc(o.id) + '" target="_blank" style="color:#1565c0">' + esc(o.no) + '</a>'; }
  function render(month) {
    var now = G.filter(function (g) { return g.now.length; }), olds = G.filter(function (g) { return g.old.length; });
    var bad = now.filter(function (g) { return g.warn.length; });
    status(month + ' 帳款：' + now.length + ' 家、' + now.reduce(function (s, g) { return s + g.now.length; }, 0) + ' 張未出帳，共 ' + money(now.reduce(function (s, g) { return s + sum(g.now); }, 0)) +
      '。可以出帳 ' + (now.length - bad.length) + ' 家，要先看 ' + bad.length + ' 家。' + (olds.length ? '\n⚠ 有 ' + olds.length + ' 家以前月份的單還沒出帳（共 ' + olds.reduce(function (s, g) { return s + g.old.length; }, 0) + ' 張），在最下面，要一起收的自己勾。' : ''));
    var th = '<tr style="background:#f3f6f4;text-align:left"><th></th><th>客戶</th><th>期間（到貨日）</th><th>張數</th><th>金額</th><th>付款期限</th><th>文件</th><th>要看的地方</th><th>結果</th></tr>';
    var h = '<style>#mk-bill td,#mk-bill th{padding:5px 8px;border-bottom:1px solid #eee;vertical-align:top}#mk-bill table{border-collapse:collapse;width:100%}</style><table>' + th + now.map(function (g) {
      var i = G.indexOf(g), can = g.c && g.due;
      return '<tr style="' + (g.warn.length ? 'background:#fff3f0' : '') + '"><td><input type="checkbox" class="mk-b-ck" data-i="' + i + '"' + (can && !g.warn.length ? ' checked' : '') + (can ? '' : ' disabled') + '></td>' +
        '<td>' + (g.c && g.c.first ? '⭐ ' : '') + esc(g.name) + '</td><td>' + g.per.from.slice(5) + '～' + g.per.to.slice(5) + '</td><td>' + g.now.length + '</td><td class="mk-b-sum" data-i="' + i + '">' + money(sum(g.now)) + '</td><td>' + esc(g.due) + '</td><td>' + esc(docsOf(g.c)) + '</td>' +
        '<td style="color:#b71c1c">' + g.warn.map(esc).join('<br>') + (g.warn.length ? '<br>' + g.now.filter(function (o) { return o.status !== 'Sent' || !(o.amount > 0) || (o.fg && Math.abs(o.fg.cur - o.fg.want) > 0.5); }).slice(0, 12).map(link).join(' ') : '') + '</td><td class="mk-b-r" data-i="' + i + '"></td></tr>';
    }).join('') + '</table>';
    if (olds.length) h += '<h3 style="margin:18px 0 4px;color:#8a5a00">以前月份漏結的單（勾了才會併進這個月的帳單）</h3><table><tr style="background:#fff8e1;text-align:left"><th></th><th>客戶</th><th>到貨日</th><th>訂單</th><th>金額</th></tr>' +
      olds.map(function (g) { return g.old.map(function (o) { return '<tr><td><input type="checkbox" class="mk-b-old" data-i="' + G.indexOf(g) + '" data-id="' + esc(o.id) + '"></td><td>' + esc(g.name) + '</td><td>' + o.date + '</td><td>' + link(o) + '</td><td>' + money(o.amount) + '</td></tr>'; }).join(''); }).join('') + '</table>';
    h += '<div style="position:sticky;bottom:-14px;background:#fff;padding:10px 0;border-top:2px solid #2e7d4f"><button id="mk-b-go" style="font:inherit;font-size:16px;font-weight:700;padding:8px 18px;border:0;border-radius:8px;background:#2e7d4f;color:#fff;cursor:pointer"></button> <span id="mk-b-gm" style="color:#b71c1c"></span></div>';
    $('mk-b-body').innerHTML = h;
    [].forEach.call(box.querySelectorAll('.mk-b-ck,.mk-b-old'), function (c) { c.onchange = reset; });
    $('mk-b-go').onclick = go;
    reset();
  }
  var ARM = false;
  function picked() {
    return [].filter.call(box.querySelectorAll('.mk-b-ck'), function (c) { return c.checked && !c.disabled; }).map(function (c) {
      var g = G[+c.dataset.i];
      g.pick = g.now.concat(g.old.filter(function (o) { var e = box.querySelector('.mk-b-old[data-id="' + o.id + '"]'); return e && e.checked; }));
      return g;
    });
  }
  function reset() { ARM = false; var p = picked(), b = $('mk-b-go'); b.style.background = '#2e7d4f'; b.disabled = !p.length || BUSY; b.textContent = '生成勾選的 ' + p.length + ' 家帳單'; $('mk-b-gm').textContent = ''; }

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
  function cents(v) { return Math.round(v * 10); }
  async function makeBill(g, say) {
    var pick = g.pick, days = pick.map(function (o) { return o.created.slice(0, 10); }).sort();
    var f = openFrame('/bill/add'), doc;
    try {
      say('選期間…');
      await waitFor(function () { doc = f.contentDocument; return [].some.call(doc.querySelectorAll('input'), function (i) { return i.placeholder === '下單起始日期'; }); }, 40000);
      await sleep(800);
      await setDate(doc, '下單起始日期', days[0]);
      await setDate(doc, '下單結束日期', days[days.length - 1]);
      say('選客戶…');
      var sel = await waitFor(function () { var i = doc.querySelector('input[id^=react-select]'); return i && !i.disabled ? i : null; }, 15000);
      if (!sel) throw new Error('客戶選單沒有打開');
      var ctl = sel.closest('[class*=control]') || sel.parentElement;
      mouse(ctl, 'mousedown');
      var opts = await waitFor(steady(function () { return doc.querySelectorAll('[id*="-option-"]').length; }, 3), 15000);
      var hit = !opts ? [] : [].filter.call(doc.querySelectorAll('[id*="-option-"]'), function (o) { return txt(o).replace(/\s*-\s*(手動生成帳單|自動生成帳單|自動出帳|[^-]*帳單)$/, '') === g.name; });
      if (hit.length !== 1) throw new Error(hit.length ? '有 ' + hit.length + ' 個同名客戶，請到後台手動做' : '後台的客戶選單找不到這一家');
      hit[0].click();
      await sleep(400);
      btn(doc, '篩選').click();
      say('勾訂單…');
      function rows() { return [].filter.call(doc.querySelectorAll('table tbody tr'), function (tr) { return /NT\$/.test(tr.innerText) && tr.querySelector('input[type=checkbox]'); }); }
      if (!await waitFor(steady(function () { return rows().map(txt).join('|'); }, 3), 30000)) throw new Error('篩選後沒有訂單');
      var lab = [].find.call(doc.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); });
      var ps = lab && lab.parentElement.querySelector('[role=button]');
      if (ps && ps.innerText.trim() !== '100' && pick.length > 5) { await pickSize(doc, ps, 0); await waitFor(steady(function () { return rows().map(txt).join('|'); }, 4), 20000); }
      // 這一頁沒有訂單編號：用「下單時間（到秒）＋到貨日＋金額」對，對不到或對到兩筆就停
      var left = pick.slice();
      for (var page = 1; page <= 10 && left.length; page++) {
        rows().forEach(function (tr) {
          var t = txt(tr), am = num((/NT\$\s*([\d,.]+)/.exec(t) || [])[1]);
          var m = left.filter(function (o) { return t.indexOf(o.created) >= 0 && t.replace(o.created, '').indexOf(o.date) >= 0 && Math.abs(o.amount - am) < 0.06; });
          if (m.length > 1) throw new Error('有兩張一模一樣的訂單分不出來，請到後台手動做');
          if (m.length) { left.splice(left.indexOf(m[0]), 1); var c = tr.querySelector('input[type=checkbox]'); if (!c.checked) c.click(); }
        });
        if (!left.length) break;
        var next = [].find.call(doc.querySelectorAll('button'), function (b) { return /next page|下一頁/i.test(b.getAttribute('aria-label') || '') && !b.disabled; });
        if (!next) break;
        var sig = rows().map(txt).join('|'); next.click();
        await waitFor(steady(function () { var s = rows().map(txt).join('|'); return s !== sig ? s : null; }, 3), 15000);
      }
      if (left.length) throw new Error('有 ' + left.length + ' 張訂單在生成頁對不到（' + left.slice(0, 3).map(function (o) { return o.no; }).join('、') + '），沒有生成');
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
      say('生成中…');
      var path0 = f.contentWindow.location.pathname;
      goB.click();
      // 按下去以後不管結果如何都不能重按：等離開這一頁，或跳出確認視窗按一次確定
      var asked = false, log = [];
      var done = await waitFor(function () {
        var dg = doc.querySelector('[role=dialog],[role=alertdialog]'), t = txt(dg);
        if (t && log.indexOf(t) < 0) log.push(t);
        [].forEach.call(doc.querySelectorAll('[role=alert],.MuiAlert-message,.Toastify__toast'), function (a) { var x = txt(a); if (x && log.indexOf(x) < 0) log.push(x); });
        if (dg && !asked && !/作廢|取消訂單/.test(t)) { var y = btn(dg, '確定') || btn(dg, '確認') || btn(dg, '生成帳單') || btn(dg, '確認生成'); if (y && !y.disabled) { asked = true; y.click(); } }
        return f.contentWindow.location.pathname !== path0 || !/帳單預覽|手動生成帳單/.test(f.contentDocument.body.innerText) || log.some(function (x) { return /成功/.test(x); });
      }, 40000, 200);
      return { ok: !!done, unsure: !done, total: num(tot), log: log };
    } finally { setTimeout(function () { f.remove(); }, 1500); }
  }

  async function go() {
    if (BUSY) return;
    var list = picked(); if (!list.length) return;
    var b = $('mk-b-go'), all = r1(list.reduce(function (s, g) { return s + sum(g.pick); }, 0));
    if (!ARM) {
      ARM = true; b.style.background = '#c62828'; b.textContent = '確定生成 ' + list.length + ' 家，共 ' + money(all) + '（再按一次）';
      var w = list.filter(function (g) { return g.warn.length; });
      $('mk-b-gm').textContent = '生成後會馬上寄到客戶信箱，收不回來。' + (w.length ? '其中 ' + w.length + ' 家還有問題沒處理：' + w.slice(0, 5).map(function (g) { return g.name; }).join('、') : '');
      return;
    }
    ARM = false; BUSY = true; b.disabled = true;
    [].forEach.call(box.querySelectorAll('input'), function (i) { i.disabled = true; });
    var okN = 0, stop = '';
    for (var i = 0; i < list.length && !stop; i++) {
      var g = list[i], cell = box.querySelector('.mk-b-r[data-i="' + G.indexOf(g) + '"]');
      var say = function (s) { cell.style.color = '#555'; cell.textContent = s; status('第 ' + (i + 1) + '/' + list.length + ' 家：' + g.name + '　' + s + '\n這個分頁不要關、不要切走。'); };
      try {
        var r = await makeBill(g, say); g.result = r;
        if (r.unsure) { stop = g.name + ' 按了生成但沒看到結果。先停下來，請到「一般帳單」看有沒有這張，不要直接重做。'; cell.style.color = '#b71c1c'; cell.textContent = '不確定，請到後台看'; }
        else { okN++; cell.style.color = '#1b5e20'; cell.textContent = (r.dry ? '✓ 演練通過 ' : '✓ 已生成 ') + money(r.total); }
      } catch (e) { g.result = { ok: false, error: e.message }; cell.style.color = '#b71c1c'; cell.textContent = '✗ ' + e.message; }
    }
    window.__MK_BILL_R = list.map(function (g) { return { due: g.due, n: g.pick.length, r: g.result }; });
    BUSY = false; $('mk-b-m').disabled = false;
    b.textContent = '完成'; b.style.background = '#888'; $('mk-b-gm').textContent = '';
    status((stop ? '⚠ ' + stop + '\n' : '') + (DRY ? '演練' : '生成') + '完成：成功 ' + okN + ' 家，沒完成 ' + (list.length - okN) + ' 家。要繼續做別家，請再按「開始檢查」（已出帳的不會再出現）。\n要印帳單、明細、收據、信封：馬可小幫手 →「月結文件」。');
  }

  window.__MK_BILL = { run: run, go: go, groups: function () { return G; }, periodOf: periodOf, dueOf: dueOf, norm: norm };
})();

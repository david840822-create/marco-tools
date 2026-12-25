/* 馬可小幫手：會計早上核對（GitHub 上的 morning.js）
 * 到貨日的訂單（預設今天；畫面上方可以改看過去 7 天，不能選明天以後，免得還沒送的單被改成已送達。2026-12-21）：
 *   0. 整批重量沒進後台（晚班忘了「全部確認回傳」或沒匯入）：最上面紅框，那一批先扣住、不列進下面各區（2026-12-16）
 *   1. 重量／數量可疑：跟理貨表格「匯入馬可系統」回填值比對（打錯）、秤重品沒秤、重量沒補、台斤公斤搞混、差很多
 *   2. 實價／外購品（價格 0）：列出來，等會計對照採購單補重量、價格
 *   3. 運費：同客戶當天訂單合併，達門檻（後台「運費群組」）全部 0；沒達到只收一次。
 *      自取不收、送同一個地方的客戶合併算（2026-12-16）
 *   4. 沒問題的訂單
 * 紅色（重量）、藍色（運費）、綠色（沒問題）三區都能勾選後一鍵改成「已送達」。
 * 資料來源：自有訂單列表（訂單、金額、狀態、下單備註、運費）、批次「匯出訂單金額數量」（品項、目前數量、價格）、
 *           價格網路程式 ?action=picking（理貨表格回填值）、店鋪配置／運費群組（免運門檻）。
 * 批次匯出／解壓功能共用 price.js（用它的 __MK_PRICE_TEST 介面取出函式）。
 */
(async function () {
  var PRICE_API = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  var KEY_STORE = 'mk-price-key';
  var ORIGIN = location.origin;
  var STATUS_RE = /^(待審核|已接單|揀貨完成|配送中|已送達|已取消)$/;
  if (!/super-marco\.com$/.test(location.hostname)) { alert('請在馬可供應商後台的頁面上使用。'); return; }
  var cs = document.currentScript && document.currentScript.src;
  var BASE = window.__MK_BASE || (cs ? cs.replace(/[^\/]*(\?.*)?$/, '') : 'https://david840822-create.github.io/marco-tools/');
  var old = document.getElementById('mk-mc'); if (old) old.remove();
  var DRY = !!window.__MK_MC_DRYRUN; // 測試用：整個流程照走，但不改後台、不寫紀錄

  /* ---------- 小工具 ---------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function txt(el) { return (el && el.innerText || '').replace(/\s+/g, ' ').trim(); }
  function lines(s) { return String(s || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function num(v) { var n = Number(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : NaN; }
  function fmt(n) { return isFinite(n) ? String(Math.round(n * 100) / 100) : '?'; }
  function money(n) { return isFinite(n) ? 'NT$ ' + (Math.round(n * 10) / 10).toLocaleString() : '?'; }
  function getKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; } }
  async function waitFor(fn, timeout, step) {
    var t0 = Date.now();
    while (Date.now() - t0 < (timeout || 15000)) {
      var r = null; try { r = fn(); } catch (e) { r = null; }
      if (r) return r;
      await sleep(step || 250);
    }
    return null;
  }
  function openFrame(url) {
    var f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1400px;height:1000px;visibility:hidden;';
    f.src = url;
    document.body.appendChild(f);
    return f;
  }
  function fiberKey(el) {
    var k = Object.keys(el).find(function (k) { return k.indexOf('__reactFiber') === 0; });
    var f = k && el[k];
    for (var i = 0; i < 8 && f; i++) { if (f.key != null) return String(f.key); f = f.return; }
    return null;
  }
  function btn(doc, t) { return [].find.call(doc.querySelectorAll('button'), function (b) { return b.innerText.replace(/\s+/g, '') === t; }); }
  async function pool(items, n, fn) {
    var i = 0, out = new Array(items.length);
    async function worker() { while (i < items.length) { var k = i++; out[k] = await fn(items[k], k); } }
    var ws = []; for (var j = 0; j < Math.min(n, items.length); j++) ws.push(worker());
    await Promise.all(ws);
    return out;
  }

  /* ---------- 畫面 ---------- */
  var box = document.createElement('div');
  box.id = 'mk-mc';
  box.style.cssText = 'position:fixed;inset:3vh 3vw;z-index:2147483647;background:#fff;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 40px rgba(0,0,0,.3);font:14px/1.5 "Microsoft JhengHei",sans-serif;color:#222;display:flex;flex-direction:column;';
  box.innerHTML = '<div style="display:flex;align-items:center;gap:12px;background:#2e7d4f;color:#fff;padding:8px 14px;border-radius:8px 8px 0 0">' +
    '<b style="font-size:17px">☀️ 會計早上核對</b><span id="mk-mc-date" style="font-size:14px;display:inline-flex;gap:6px;align-items:center">到貨日 ' +
    '<button id="mk-mc-prev" style="font:inherit;font-size:13px;padding:1px 8px;cursor:pointer">◀ 前一天</button>' +
    '<input id="mk-mc-day" type="date" style="font:inherit;padding:1px 4px;color:#222;background:#fff;border:0;border-radius:4px">' +
    '<button id="mk-mc-today" style="font:inherit;font-size:13px;padding:1px 8px;cursor:pointer">今天</button><b id="mk-mc-wd"></b></span>' + (DRY ? '<b style="background:#ffeb3b;color:#000;padding:0 8px;border-radius:4px">演練，不會真的改</b>' : '') + '<span style="flex:1"></span>' +
    '<span style="font-size:12px;opacity:.85">只會檢查；只有勾選後按「改成已送達」才會改狀態</span>' +
    '<button id="mk-mc-x" style="background:none;border:0;color:#fff;font-size:20px;cursor:pointer">✕</button></div>' +
    '<div id="mk-mc-status" style="padding:8px 14px;color:#555;white-space:pre-line;border-bottom:1px solid #eee"></div>' +
    '<div id="mk-mc-body" style="flex:1;overflow:auto;padding:6px 14px 14px"></div>';
  document.body.appendChild(box);
  var $ = function (id) { return box.querySelector('#' + id); }; // 只找自己這個視窗：關掉重開時，舊的那次不會寫到新視窗
  $('mk-mc-x').onclick = function () { box.remove(); };
  function status(s) { $('mk-mc-status').textContent = s; }

  /* 到貨日：預設今天，可以選今天和過去 BACK_DAYS 天 */
  var BACK_DAYS = 7, RUNNING = false;
  var DATE = ymd(new Date());
  function addDays(s, n) { var d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); }
  function daysAgo() { return Math.round((new Date(ymd(new Date()) + 'T00:00:00') - new Date(DATE + 'T00:00:00')) / 86400000); }
  function dayName() { var n = daysAgo(); return (n === 0 ? '今天' : n === 1 ? '昨天' : '') + '（' + DATE.slice(5).replace('-', '/') + ' 週' + '日一二三四五六'.charAt(new Date(DATE + 'T00:00:00').getDay()) + '）'; }
  function showDate() {
    var t = ymd(new Date()), min = addDays(t, -BACK_DAYS), lock = RUNNING || BUSY;
    $('mk-mc-day').value = DATE; $('mk-mc-day').min = min; $('mk-mc-day').max = t;
    $('mk-mc-wd').textContent = dayName() + (DATE === t ? '' : ' ⚠ 不是今天');
    $('mk-mc-wd').style.color = DATE === t ? '#fff' : '#ffeb3b';
    $('mk-mc-day').disabled = lock; $('mk-mc-prev').disabled = lock || DATE <= min; $('mk-mc-today').disabled = lock || DATE === t;
  }
  function pickDate(d) {
    var t = ymd(new Date());
    if (RUNNING || BUSY || d === DATE) { showDate(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > t || d < addDays(t, -BACK_DAYS)) { alert('只能選今天和過去 ' + BACK_DAYS + ' 天。'); showDate(); return; }
    if (R && R.orders.some(function (o) { return o.working; })) { alert('有訂單正在改數量，等它改完再換日期。'); showDate(); return; }
    DATE = d;
    run();
  }
  $('mk-mc-prev').onclick = function () { pickDate(addDays(DATE, -1)); };
  $('mk-mc-today').onclick = function () { pickDate(ymd(new Date())); };
  $('mk-mc-day').onchange = function () { pickDate(this.value); };

  /* ---------- 1. 自有訂單列表：到貨日的訂單 ---------- */
  /* 後台把篩選條件存在 localStorage「defaultOrderFilterData」，打開列表時照它篩選。
   * 先暫時寫入「全部＋期望配送日期＝到貨日」，讀完再還原成原本的設定。 */
  var LS_FILTER = 'defaultOrderFilterData';
  /* 列表頁的 React 資料：畫面上看不到的客戶編號、下單備註、運費、商家優惠、每個品項的原訂數量和備註。
   * 回 {訂單 id: 訂單}。同一列的 React 節點有新舊兩份，兩份都收，才不會換頁後只讀到上一頁的。 */
  function listRaw(doc) {
    var map = {};
    var tr = [].find.call(doc.querySelectorAll('table tbody tr'), function (t) { return /NT\$/.test(t.innerText); });
    var k = tr && Object.keys(tr).find(function (x) { return x.indexOf('__reactFiber') === 0; });
    for (var i = 0, f = k && tr[k], hit = false; i < 45 && f && !hit; i++, f = f.return) {
      [f.alternate, f].forEach(function (n) {
        var td = n && n.memoizedProps && n.memoizedProps.tableData;
        if (td && Array.isArray(td.list) && td.list.length) { hit = true; td.list.forEach(function (x) { map[String(x.id)] = x; }); }
      });
    }
    return map;
  }
  function addRaw(o, x) {
    if (!x || !('buyerId' in x) || !('freightAmount' in x) || !Array.isArray(x.goods)) return; // 後台改版讀不到 → 畫面上會提醒
    o.raw = true;
    o.buyerId = String(x.buyerId || '');
    o.comment = String(x.comment || '').trim();
    o.freightAmt = (Number(x.freightAmount) || 0) / 100; // 後台用「分」存；沒有運費是 null
    o.derate = (Number(x.derateAmount) || 0) / 100;      // 商家優惠
    o.gx = {};
    x.goods.forEach(function (g) { o.gx[String(g.itemId)] = { orig: g.originalQuantity == null ? NaN : num(g.originalQuantity), note: String(g.remark || '').trim() }; });
  }
  async function readOrderList(date) {
    var prevLs = null; try { prevLs = localStorage.getItem(LS_FILTER); } catch (e) {}
    var dd = date.replace(/-/g, '/');
    localStorage.setItem(LS_FILTER, JSON.stringify({ condition: { page: 1, size: 100, keywords: '', buyerIds: [], districtIds: [], deliverDate: { from: dd, to: dd }, orderDate: {}, deliverTime: [], billedStatus: [] }, status: 'total', orderBy: 'orderDate', selectedIds: [] }));
    var f = openFrame('/order/own'), doc;
    function tabEl(re) { return [].find.call(doc.querySelectorAll('button,[role=tab]'), function (b) { return re.test(b.innerText.replace(/\s+/g, '')); }); }
    try {
      var tab = await waitFor(function () { doc = f.contentDocument; return tabEl(/^全部\(\d+\)$/); }, 30000);
      if (!tab) throw new Error('打不開「自有訂單」頁面');
      var total = -1, lastT = -2, sameT = 0;
      await waitFor(function () {
        var t = tabEl(/^全部\(\d+\)$/); if (!t) return false;
        var n = parseInt(t.innerText.replace(/\D/g, ''), 10);
        var dates = [].map.call(doc.querySelectorAll('table tbody tr'), function (tr) { return (/(\d{4}-\d{2}-\d{2})/.exec(tr.innerText) || [])[1]; }).filter(Boolean);
        var okDates = dates.length && dates.every(function (x) { return x === date; });
        // 一開始會先顯示「全部(0)」約 10 秒，要等到有數字、而且列出來的都是到貨日的單
        if (n > 0 && n === lastT && okDates) sameT++; else sameT = 0;
        lastT = n; total = n;
        return sameT >= 4;
      }, 45000, 250);
      if (!(total > 0)) return [];
      if (total > 1000) throw new Error('篩選到貨日沒成功（列出 ' + total + ' 張），請重新整理後台頁面再試一次');
      var psLab = [].find.call(doc.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); });
      var ps = psLab && psLab.parentElement.querySelector('[role=button]');
      if (ps && ps.innerText.trim() !== '100') {
        ps.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); ps.click(); ps.click();
        var opt = await waitFor(function () { return [].find.call(doc.querySelectorAll('li,[role=option]'), function (o) { return o.textContent.trim() === '100'; }); }, 4000);
        if (opt) { opt.click(); await waitFor(function () { return doc.querySelectorAll('table tbody tr').length >= Math.min(total, 100); }, 8000, 250); }
      }
      var out = {}, page = 1;
      while (true) {
        status('讀取訂單列表…（' + Object.keys(out).length + '/' + total + '）');
        var last = '', same = 0;
        await waitFor(function () {
          var rows = [].slice.call(doc.querySelectorAll('table tbody tr')).filter(function (tr) { return /NT\$/.test(tr.innerText); });
          var sig = rows.map(fiberKey).join(',');
          if (rows.length && sig === last) same++; else same = 0;
          last = sig;
          return same >= 2;
        }, 15000, 250);
        var raw = {}; try { raw = listRaw(doc); } catch (e) {}
        [].forEach.call(doc.querySelectorAll('table tbody tr'), function (tr) {
          var id = (fiberKey(tr) || '').replace(/\D/g, '');
          if (!id || !/NT\$/.test(tr.innerText)) return;
          var cell = [].find.call(tr.querySelectorAll('td'), function (td) { return /\d{8,}/.test(td.innerText); });
          var c = lines(cell && cell.innerText);
          var dm = /(\d{4}-\d{2}-\d{2})/.exec(tr.innerText);
          var am = /NT\$\s*([\d,]+(?:\.\d+)?)/.exec(tr.innerText);
          var st = lines(tr.innerText).find(function (s) { return STATUS_RE.test(s); }) || '';
          out[id] = { id: id, customer: c[0] || '', no: c[2] || '', date: dm ? dm[1] : '', amount: am ? num(am[1]) : NaN, status: st, rowPickup: /自取/.test(tr.innerText) };
          addRaw(out[id], raw[id]);
        });
        if (Object.keys(out).length >= total) break;
        var next = [].find.call(doc.querySelectorAll('button'), function (b) { return /下一頁|next page/i.test(b.getAttribute('aria-label') || '') && !b.disabled; });
        if (!next || page > 40) break;
        next.click(); page++;
        await sleep(500);
      }
      return Object.keys(out).map(function (k) { return out[k]; }).filter(function (o) { return o.date === date; });
    } finally {
      f.remove();
      try { if (prevLs == null) localStorage.removeItem(LS_FILTER); else localStorage.setItem(LS_FILTER, prevLs); } catch (e) {}
    }
  }

  /* ---------- 2. 批次匯出：品項、目前數量、價格（共用 price.js 的函式） ---------- */
  async function priceTools() {
    var src = await (await fetch(BASE + 'price.js?t=' + Date.now())).text();
    var T = null;
    window.__MK_PRICE_TEST = function (t) { T = t; };
    try { (0, eval)(src); } finally { delete window.__MK_PRICE_TEST; }
    await waitFor(function () { return T; }, 5000, 50);
    if (!T) throw new Error('載入 price.js 失敗');
    return T;
  }
  async function readBatchItems(T, date, orderIds) {
    var g = null;
    var d0 = new Date(date + 'T00:00:00'), from = new Date(d0.getTime() - 2 * 86400000), to = new Date(d0.getTime() + 12 * 3600000);
    function made(b) { return new Date(b.date.replace(/\//g, '-') + 'T' + (b.time || '00:00') + ':00'); }
    var past = daysAgo() > 0, list = past ? [] : T.readBatchList(document);
    if (!list.length) {
      var f = openFrame('/delivery-batch/list');
      var lastN = -1, sameN = 0;
      await waitFor(function () { var n = T.readBatchList(f.contentDocument).length; if (n && n === lastN) sameN++; else sameN = 0; lastN = n; return sameN >= 3; }, 30000, 300);
      list = T.readBatchList(f.contentDocument);
      // 看前幾天的單：列表一頁只有 10 批，往後翻到比需要的更早為止
      for (var pg = 0; past && pg < 12 && list.length && made(list[list.length - 1]) >= from; pg++) {
        status('找' + dayName() + '的出貨批次…（已看 ' + list.length + ' 批）');
        var nx = [].find.call(f.contentDocument.querySelectorAll('button'), function (b) { return /下一頁|next page/i.test(b.getAttribute('aria-label') || '') && !b.disabled; });
        if (!nx) break;
        var had = {}; list.forEach(function (b) { had[b.id] = 1; });
        nx.click();
        var more = null, sig = '', same = 0;
        await waitFor(function () {
          var l = T.readBatchList(f.contentDocument), k = l.map(function (b) { return b.id; }).join();
          if (l.length && k === sig && !had[l[l.length - 1].id]) same++; else same = 0;
          sig = k; if (same >= 3) more = l;
          return more;
        }, 15000, 300);
        if (!more) break;
        list = list.concat(more.filter(function (b) { return !had[b.id]; }));
      }
      f.remove();
    }
    // 到貨日前 2 天～到貨日中午建立的批次
    var cand = list.filter(function (b) {
      if (/已停止|已中斷/.test(b.status)) return false;
      var t = made(b);
      return t >= from && t <= to;
    });
    var want = {}; orderIds.forEach(function (id) { want[id] = 1; });
    var items = {}, batchOf = {}, found = {};
    for (var i = 0; i < cand.length; i++) {
      if (Object.keys(want).every(function (id) { return found[id]; })) break;
      var b = cand[i];
      status('匯出批次 ' + b.no + '（' + (i + 1) + '/' + cand.length + '）讀品項…');
      try {
        var o = T.readOrders(T.openBook(await T.unzip(await T.exportBatch(b))));
        o.rows.forEach(function (r) {
          var oid = String(r.A || '').trim(); if (!oid || !want[oid]) return;
          found[oid] = 1; batchOf[oid] = b.no;
          (items[oid] = items[oid] || []).push({ itemId: String(r.B), name: r.H || '', unit: String(r.I || ''), excl: String(r.J || ''), note: r.K || '', qty: num(r.L), price: num(r.M) });
        });
      } catch (e) { console.warn('批次 ' + b.no + ' 匯出失敗', e); }
    }
    return { items: items, batchOf: batchOf };
  }
  /* 後台手動建立、沒有放進出貨批次的單：改從訂單詳情頁讀品項（goods[].itemId 跟批次匯出 B 欄同一個號碼） */
  async function readDetailItems(id) {
    var f = openFrame('/order/detail/' + id);
    try {
      var gs = await waitFor(function () { return /實際應付/.test(f.contentDocument.body.innerText) && orderGoods(f.contentDocument); }, 30000, 300);
      if (!gs) return null;
      return gs.map(function (g) {
        return { itemId: String(g.itemId), name: String(g.goodsName || g.name || '').trim(), unit: String(g.unitName || ''), excl: '', note: g.remark || '', qty: num(g.quantity), price: num(g.price) / 100, orig: g.originalQuantity == null ? NaN : num(g.originalQuantity) };
      });
    } finally { f.remove(); }
  }

  /* ---------- 3. 理貨表格回填值 ---------- */
  async function readPicking() {
    var key = getKey();
    if (!key) return { needKey: true, error: '這台電腦還沒輸入「價格密碼」，讀不到理貨表格' };
    try {
      // 網路程式找「最近 N 天改過」的理貨表格（最多 10 天）：看前幾天的單要跟著往前多找
      var days = Math.min(10, 3 + Math.max(0, daysAgo()));
      var r = await (await fetch(PRICE_API + '?key=' + encodeURIComponent(key) + '&action=picking&days=' + days, { redirect: 'follow' })).json();
      if (!r.ok) return r.badKey ? { needKey: true, error: '價格密碼不對，讀不到理貨表格' } : { error: r.error || '讀不到理貨表格' };
      var map = {}, box = {};
      r.rows.forEach(function (x) { map[x[0]] = { customer: x[1], name: x[2], qty: num(x[3]), unit: x[4], kg: x[5] === '' ? NaN : num(x[5]), conv: num(x[6]), isConv: String(x[7]) === '1', back: String(x[8] == null ? '' : x[8]).trim() }; });
      // 在「裝箱」分頁、沒進「匯入馬可系統」分頁的：平常都是需採購品；晚班沒有按「全部確認回傳」時，整批都會在這裡
      (r.box || []).forEach(function (x) { box[String(x[0]).trim()] = { qty: num(x[3]), kg: String(x[5] == null ? '' : x[5]).trim() === '' ? NaN : num(x[5]), buy: /^true$/i.test(String(x[6]).trim()) }; });
      return { map: map, box: box, files: r.files };
    } catch (e) { return { error: '讀不到理貨表格：' + e.message }; }
  }

  /* ---------- 4. 運費群組：客戶 → 免運門檻 ---------- */
  function thrOf(t) {
    if (/固定運費\s*\$\s*0(?!\d)/.test(t)) return 0;
    var m = /\$([\d,]+(?:\.\d+)?)\s*以上/.exec(t);
    return m ? num(m[1]) : NaN;
  }
  function feeOf(t) { var m = /運費\s*\$\s*([\d,]+)\s*\$\s*0\s*~/.exec(t); return m ? num(m[1]) : 100; }
  async function readFreight() {
    var f = openFrame('/setting/freightGroup/list'), rows = [];
    var last = '', same = 0;
    await waitFor(function () {
      rows = [].map.call(f.contentDocument.querySelectorAll('tbody tr'), function (tr) { return { id: (fiberKey(tr) || '').replace(/\D/g, ''), t: txt(tr) }; });
      var sig = rows.map(function (r) { return r.t; }).join('|');
      if (rows.length && sig === last) same++; else same = 0;
      last = sig; return same >= 3;
    }, 30000, 300);
    f.remove();
    var res = { def: 800, fee: 100, byCustomer: {}, groups: [] };
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], thr = thrOf(r.t);
      if (/默認套用/.test(r.t)) { if (isFinite(thr)) res.def = thr; res.fee = feeOf(r.t); continue; }
      if (!/指定客戶/.test(r.t) || !r.id) { res.groups.push({ name: r.t.slice(0, 20), skipped: true }); continue; }
      var cnt = +((/指定客戶\s*(\d+)\s*個/.exec(r.t) || [])[1] || 0);
      status('讀運費群組：' + r.t.split(' ')[0] + '（' + cnt + ' 家）');
      // 編輯頁「套用客戶(N)」下面是「客戶名稱／客戶編號(或 -)」兩行一組；只讀不按儲存
      var e = openFrame('/setting/freightGroup/edit/' + r.id), names = null, lastSig = '', sameN = 0;
      names = await waitFor(function () {
        var t = e.contentDocument.body.innerText;
        var m = /套用客戶\((\d+)\)/.exec(t); if (!m || !+m[1]) return null;
        var a = t.indexOf('編輯/新增', m.index), b = t.indexOf('\n刪除', a);
        if (a < 0 || b < 0) return null;
        var ls = lines(t.slice(a + 5, b)), ns = [];
        for (var k = 0; k < ls.length; k += 2) ns.push(ls[k]);
        var sig = ns.join('|');
        if (ns.length === +m[1] && sig === lastSig) sameN++; else sameN = 0;
        lastSig = sig;
        return sameN >= 2 ? ns : null;
      }, 30000, 300);
      e.remove();
      (names || []).forEach(function (n) { res.byCustomer[n] = thr; });
      res.groups.push({ name: r.t.split(' ')[0], thr: thr, n: (names || []).length, cnt: cnt });
    }
    return res;
  }

  /* ---------- 4b. 自取（使用者 2026-12-16 定） ----------
   *   1. 下單備註寫自取，或客戶名稱有「自取」→ 自取，不收運費。
   *   2. 例外：客戶名稱有「自取」，但備註（下單備註或商品備註）請我們送（幫我送、要配送…）→ 有送，照一般運費算。
   * 備註怎麼寫算自取，跟 print.js、理貨 App 的 pickupFromText 是同一套（改規則要一起改）。 */
  var PK_RE = /自取/;
  var PK_NOT_RE = /(不|非|勿|別|免|無須|不用|不要|取消|改回)\s*自取|自取\s*(取消|改配送|改送|作廢)/;
  // 備註是不是請我們送貨：先拿掉「不用送」「補送、贈送」「送貨單」這類，再看有沒有「送」
  function asksDelivery(s) {
    s = String(s || '')
      .replace(/(不用|不要|不必|不需要?|無須|免|勿|別|取消|沒有?)\s*(再|幫我們?|幫忙|麻煩)*\s*(配|外)?送/g, '')
      .replace(/[贈補加多附奉]\s*送|送貨單|送[人禮的]/g, '');
    if (/(幫|請|麻煩|拜託|要|需|改|可以|一起|順便)[^，,。；;、\s]{0,3}送|配送|外送|送(到|來|過來|去|過去|貨)/.test(s)) return true;
    return /送/.test(s.replace(/送\s*[0-9０-９一二兩三四五六七八九十半]/g, '')); // 「送一包」是贈品
  }
  function pickupOf(o) {
    var named = PK_RE.test(o.customer), note = o.comment || '';
    if (!o.raw) return { pickup: !!o.rowPickup }; // 讀不到備註：照列表上的字判斷（畫面上會提醒）
    if (named) {
      var ask = [note].concat(Object.keys(o.gx).map(function (k) { return o.gx[k].note; })).filter(asksDelivery)[0];
      return ask ? { pickup: false, ask: ask } : { pickup: true };
    }
    return PK_RE.test(note) && !PK_NOT_RE.test(note) ? { pickup: true, byNote: true } : { pickup: false };
  }

  /* ---------- 4c. 運費該收多少 ----------
   * FREIGHT_JOIN：送同一個地方的客戶，運費合在一起算（使用者 2026-12-16 定）。用後台的客戶編號，
   * 不寫店名（這個專案是公開的）。要再加：多寫一組 ['編號', '編號']；客戶編號在後台客戶頁的網址。 */
  var FREIGHT_JOIN = [['4978', '4993']];
  function joinKey(o) {
    for (var i = 0; i < FREIGHT_JOIN.length; i++) if (o.buyerId && FREIGHT_JOIN[i].indexOf(o.buyerId) >= 0) return 'J' + i;
    return 'C' + o.customer;
  }
  // 商家優惠先抵運費；優惠比運費多的部分是別的折扣，不算運費算錯
  function netFee(fee, discount) { return Math.max(0, Math.round((fee - discount) * 10) / 10); }
  function calcFreight(f, fr) {
    var os = f.orders, go = os.filter(function (o) { return !o.pu.pickup; }); // go＝真的要送的單
    f.names = []; os.forEach(function (o) { if (f.names.indexOf(o.customer) < 0) f.names.push(o.customer); });
    f.ask = (os.filter(function (o) { return o.pu.ask; })[0] || { pu: {} }).pu.ask || '';
    // 門檻照客戶的運費群組；名稱有「自取」但這次要送的，他自己的群組是免運，改用預設群組。合併的取低的
    f.thr = Math.min.apply(null, (go.length ? go : os).map(function (o) { return o.pu.ask || !(o.customer in fr.byCustomer) ? fr.def : fr.byCustomer[o.customer]; }));
    f.inGroup = os.every(function (o) { return o.customer in fr.byCustomer; });
    f.sum = Math.round(os.reduce(function (s, o) { return s + (o.goods || 0); }, 0) * 10) / 10; // 去掉小數誤差，799.9999 不會被當成不到 800
    f.cur = os.reduce(function (s, o) { return s + (isFinite(o.fee) ? o.fee : 0); }, 0);
    f.pickup = !go.length; // 自取不收運費
    f.want = f.pickup || f.thr === 0 || f.sum >= f.thr ? 0 : fr.fee;
    f.pending = os.some(function (o) { return o.zero.length; });
    return f;
  }
  function buildFreight(orders, fr) {
    var by = {};
    orders.forEach(function (o) { var k = joinKey(o); (by[k] = by[k] || []).push(o); });
    return Object.keys(by).map(function (k) {
      var f = calcFreight({ orders: by[k] }, fr);
      f.orders.forEach(function (o) { o.fg = f; });
      return f;
    });
  }
  function freightBad(f) { return !!f && Math.abs(f.cur - f.want) > 0.5; }
  /* 會計在後台改過運費或重量後，送達前重讀一次這幾張（和同一組）的金額 */
  async function recheckFreight(list) {
    var fs = [], os = [];
    list.forEach(function (o) { if (o.fg && fs.indexOf(o.fg) < 0) { fs.push(o.fg); os = os.concat(o.fg.orders); } });
    await pool(os, 3, async function (o) {
      var p = await readPriceInfo(o.id);
      if (!p) return;
      o.priceInfo = p; o.fee = netFee(p.fee, p.discount); o.goods = Math.round((p.pay - p.fee + p.discount) * 10) / 10;
    });
    fs.forEach(function (f) { calcFreight(f, R.fr); f.checked = true; });
    return fs;
  }

  /* 訂單詳情的「價格明細」：運費金額、商家優惠、實際應付 */
  async function readPriceInfo(id) {
    var f = openFrame('/order/detail/' + id);
    try {
      var t = await waitFor(function () { var x = f.contentDocument.body.innerText; return /實際應付\s*NT\$/.test(x) ? x : null; }, 30000, 300);
      if (!t) return null;
      function amt(label) { var m = new RegExp(label + '\\s*\\n*\\s*-?\\s*NT\\$\\s*([\\d,.]+)').exec(t); return m ? num(m[1]) : 0; }
      return { fee: amt('運費金額'), discount: amt('商家優惠'), pay: amt('實際應付') };
    } finally { f.remove(); }
  }

  /* ---------- 一鍵已送達：訂單詳情頁「開始配送」→「已送達」（後台不能跳過配送中） ----------
   * 只按文字完全相符的按鈕；「取消訂單」永遠不碰。跳出確認視窗時，只有視窗裡沒有「取消訂單」字樣才按確定。 */
  function detailStatus(doc) {
    var t = doc.body.innerText, i = t.lastIndexOf('訂單詳情');
    if (i < 0 || t.indexOf('配送方式', i) < 0) return '';
    // 配送中的頁面上方有一顆「已送達」按鈕，字跟狀態一樣 → 按鈕上的字不算，取客戶名稱下面那行
    var btn = {};
    [].forEach.call(doc.querySelectorAll('button'), function (b) { btn[b.innerText.replace(/\s+/g, '')] = 1; });
    var ls = lines(t.slice(i, t.indexOf('配送方式', i))).filter(function (s) { return STATUS_RE.test(s); });
    var real = ls.filter(function (s) { return !btn[s]; });
    var pick = real.length ? real : ls;
    return pick[pick.length - 1] || '';
  }
  var NEXT_BTN = { '已接單': /^開始配送$/, '揀貨完成': /^開始配送$/, '配送中': /^(已送達|完成配送|確認送達|送達完成)$/ };
  function btnIn(root, t) { return [].find.call(root.querySelectorAll('button'), function (x) { return x.innerText.replace(/\s+/g, '') === t && !x.disabled; }); }
  // 附屬品沒人在看（使用者 2026-11-27 定）→ 直接把「訂單附屬品」開關關掉，不選品項
  async function fillAccessory(d, dr) {
    var sw = dr.querySelector('input[type=checkbox]');
    if (!sw) return { ok: false, msg: '找不到附屬品開關' };
    if (sw.checked) sw.click();
    var off = await waitFor(function () { var x = dr.querySelector('input[type=checkbox]'); return x && !x.checked; }, 3000, 150);
    return off ? { ok: true } : { ok: false, msg: '附屬品開關關不掉' };
  }
  /* ---------- 會計在面板上直接改數量：訂單詳情「商品明細 → 編輯」改「調整後數量」→「儲存」 ----------
   * 用 itemId（批次匯出 B 欄＝訂單頁 goods[].itemId）對到那一列；只改數量欄，其他不動。 */
  function orderGoods(doc) {
    var ps = doc.querySelectorAll('p,span'), seen = 0;
    for (var i = 0; i < ps.length && seen < 400; i++, seen++) {
      var k = Object.keys(ps[i]).find(function (x) { return x.indexOf('__reactFiber') === 0; });
      var f = k && ps[i][k];
      for (var j = 0; j < 30 && f; j++) {
        var pr = f.memoizedProps || {};
        if (Array.isArray(pr.goods) && pr.goods.length && pr.goods[0] && 'itemId' in pr.goods[0]) return pr.goods;
        f = f.return;
      }
    }
    return null;
  }
  function setInput(win, inp, v) {
    var setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, String(v));
    inp.dispatchEvent(new win.Event('input', { bubbles: true }));
    inp.dispatchEvent(new win.Event('change', { bubbles: true }));
    inp.dispatchEvent(new win.Event('blur', { bubbles: true }));
  }
  async function editQty(orderId, itemId, newQty) {
    if (DRY) { await sleep(500); return { ok: true, msg: '（演練）' }; }
    var f = openFrame('/order/detail/' + orderId);
    try {
      var goods = await waitFor(function () { return /實際應付/.test(f.contentDocument.body.innerText) && orderGoods(f.contentDocument); }, 30000, 300);
      if (!goods) return { ok: false, msg: '讀不到訂單品項' };
      var idx = goods.findIndex(function (g) { return String(g.itemId) === String(itemId); });
      if (idx < 0) return { ok: false, msg: '訂單裡找不到這個品項' };
      var d = f.contentDocument, w = f.contentWindow;
      // 按「商品明細」旁邊的「編輯」（頁面剛出來時按了可能沒反應 → 沒進編輯就再按）
      var rem = null;
      for (var t = 0; t < 5 && !rem; t++) {
        var eb = [].find.call(d.querySelectorAll('button'), function (b) { return b.innerText.replace(/\s+/g, '') === '編輯'; });
        if (!eb) return { ok: false, msg: '找不到「編輯」按鈕（訂單可能已經不能改）' };
        eb.click();
        rem = await waitFor(function () { return d.querySelector('input[name="goods.' + idx + '.remark"]'); }, 3000, 200);
      }
      if (!rem) return { ok: false, msg: '按了「編輯」沒有進入編輯模式' };
      var tr = rem.closest('tr');
      var ins = [].filter.call(tr.querySelectorAll('input'), function (i) { return i.type === 'text' && !i.name; });
      if (ins.length !== 2) return { ok: false, msg: '編輯畫面跟預期不一樣（找不到數量欄）' };
      var qIn = ins[1];
      if (Number(qIn.value) !== Number(goods[idx].quantity)) return { ok: false, msg: '數量欄對不上（' + qIn.value + '）' };
      setInput(w, qIn, newQty);
      await sleep(300);
      if (Number(qIn.value) !== Number(newQty)) return { ok: false, msg: '數量填不進去' };
      var saves = [].filter.call(d.querySelectorAll('button'), function (b) { return b.innerText.replace(/\s+/g, '') === '儲存' && !b.disabled; });
      if (!saves.length) return { ok: false, msg: '找不到「儲存」' };
      saves[saves.length - 1].click();
      // 有確認視窗就按確定（視窗裡不能有「取消訂單」）
      var dlg = await waitFor(function () {
        var g = [].find.call(d.querySelectorAll('[role=dialog]'), function (x) { return x.innerText.trim(); });
        if (!g || /取消訂單|取消此訂單|將不儲存/.test(g.innerText)) return null;
        return [].find.call(g.querySelectorAll('button'), function (x) { return /^(確定|確認|儲存)$/.test(x.innerText.replace(/\s+/g, '')); });
      }, 2500, 200);
      if (dlg) dlg.click();
      // 等離開編輯模式，再重新讀一次確認數量
      var done = await waitFor(function () { return !d.querySelector('input[name="goods.0.remark"]'); }, 15000, 300);
      if (!done) return { ok: false, msg: '按了儲存但沒有存起來，請到訂單頁確認' };
      w.location.reload();
      await sleep(1500);
      var g2 = await waitFor(function () { return /實際應付/.test(f.contentDocument.body.innerText) && orderGoods(f.contentDocument); }, 30000, 300);
      var now = g2 && g2.find(function (g) { return String(g.itemId) === String(itemId); });
      if (!now || Number(now.quantity) !== Number(newQty)) return { ok: false, msg: '存完再看數量是 ' + (now ? Number(now.quantity) : '?') + '，請到訂單頁確認' };
      return { ok: true, msg: '已改成 ' + Number(now.quantity) };
    } catch (e) { return { ok: false, msg: '錯誤：' + e.message }; }
    finally { f.remove(); }
  }
  async function deliverOne(o) {
    if (DRY) { await sleep(500); return { ok: true, msg: '✓ 已送達（演練）' }; }
    var f = openFrame('/order/detail/' + o.id);
    try {
      for (var step = 0; step < 5; step++) {
        var st = await waitFor(function () { return detailStatus(f.contentDocument); }, 30000, 300);
        if (!st) return { ok: false, msg: '讀不到訂單狀態' };
        if (st === '已送達') return { ok: true, msg: '✓ 已送達' };
        var re = NEXT_BTN[st];
        if (!re) return { ok: false, msg: '狀態是「' + st + '」，不處理' };
        var d = f.contentDocument;
        var b = [].find.call(d.querySelectorAll('button'), function (x) { return re.test(x.innerText.replace(/\s+/g, '')) && !x.disabled; });
        if (!b) return { ok: false, msg: '找不到「' + (st === '配送中' ? '已送達' : '開始配送') + '」按鈕' };
        b.click();
        if (st === '配送中') {
          // 按「已送達」會從右邊滑出「核對訂單附屬品」：把附屬品開關關掉，再按「確認已送達」
          // 頁面剛出來時按「已送達」後台不會反應 → 3 秒沒出現就再按，最多 5 次
          var dr = null;
          for (var tryN = 0; tryN < 5 && !dr; tryN++) {
            if (tryN) { var b2 = btnIn(d, '已送達'); if (!b2) break; b2.click(); }
            dr = await waitFor(function () {
              return [].find.call(d.querySelectorAll('.MuiDrawer-modal,[role=presentation]'), function (x) { return /核對訂單附屬品/.test(x.innerText) && btnIn(x, '確認已送達'); });
            }, 3000, 200);
          }
          if (!dr) return { ok: false, msg: '按了「已送達」但沒出現「核對訂單附屬品」，請手動確認' };
          var acc = await fillAccessory(d, dr);
          if (!acc.ok) { var back = btnIn(dr, '返回'); if (back) back.click(); return { ok: false, msg: acc.msg }; }
          btnIn(dr, '確認已送達').click();
          // 接著跳「確認訂單已送達？」→ 按「確定」
          var ok2 = await waitFor(function () {
            var g = [].find.call(d.querySelectorAll('[role=dialog]'), function (x) { return /確認訂單已送達/.test(x.innerText); });
            return g && !/取消訂單|取消此訂單/.test(g.innerText) ? btnIn(g, '確定') : null;
          }, 6000, 200);
          if (!ok2) return { ok: false, msg: '沒出現「確認訂單已送達？」視窗，請手動確認' };
          ok2.click();
          var changed2 = await waitFor(function () { var s2 = detailStatus(f.contentDocument); return s2 && s2 !== st ? s2 : null; }, 15000, 300);
          if (!changed2) { f.contentWindow.location.reload(); await sleep(1500); }
          continue;
        }
        // 會跳「訂單開始配送？」→ 按確定（視窗裡不能有「取消訂單」）；3 秒沒跳就再按一次，最多 5 次
        var dlgBtn = null;
        for (var tryM = 0; tryM < 5 && !dlgBtn; tryM++) {
          if (tryM) { var b3 = [].find.call(d.querySelectorAll('button'), function (x) { return re.test(x.innerText.replace(/\s+/g, '')) && !x.disabled; }); if (!b3) break; b3.click(); }
          dlgBtn = await waitFor(function () {
            var dlg = [].find.call(d.querySelectorAll('[role=dialog]'), function (x) { return x.innerText.trim(); });
            if (!dlg || /取消訂單|取消此訂單/.test(dlg.innerText)) return null;
            return [].find.call(dlg.querySelectorAll('button'), function (x) { return /^(確定|確認|是|送出|確定送達)$/.test(x.innerText.replace(/\s+/g, '')); });
          }, 3000, 200);
        }
        if (dlgBtn) dlgBtn.click();
        var changed = await waitFor(function () { var s2 = detailStatus(f.contentDocument); return s2 && s2 !== st ? s2 : null; }, 15000, 300);
        if (!changed) { f.contentWindow.location.reload(); await sleep(1500); }
      }
      return { ok: false, msg: '試了好幾次還不是已送達，請手動確認' };
    } catch (e) { return { ok: false, msg: '錯誤：' + e.message }; }
    finally { f.remove(); }
  }
  /* 把勾選的單改成已送達（紅、藍、綠三區共用）。同一張單可能同時在兩區，成功後兩邊的勾選框都拿掉。 */
  var BUSY = false;
  function setBusy(on) {
    BUSY = on;
    showDate(); // 送達處理中不能換日期
    [].forEach.call(box.querySelectorAll('.mk-mc-dv,.mk-dvgo'), function (e) { e.disabled = on; });
  }
  async function deliverPicked(todo, msgEl) {
    var done = 0, fail = [];
    function show(o, t, color) {
      [].forEach.call(box.querySelectorAll('.mk-mc-dvst[data-id="' + o.id + '"]'), function (el) { el.textContent = t; el.style.color = color; });
    }
    setBusy(true);
    try {
      await pool(todo, 2, async function (o) {
        show(o, '處理中…', '#888');
        o.working = true;
        var r = await deliverOne(o);
        o.working = false;
        show(o, r.msg, r.ok ? '#1b5e20' : '#b71c1c');
        if (r.ok) {
          done++; o.status = '已送達';
          [].forEach.call(box.querySelectorAll('.mk-dvl[data-id="' + o.id + '"]'), function (l) { l.remove(); });
        } else fail.push(o.customer + ' ' + o.no + '：' + r.msg);
        status('改成已送達：' + done + '/' + todo.length + (fail.length ? '，失敗 ' + fail.length : ''));
      });
    } finally { setBusy(false); }
    msgEl.innerHTML = '<b style="color:#1b5e20">完成 ' + done + ' 張</b>' + (fail.length ? '<div style="color:#b71c1c">' + fail.map(esc).join('<br>') + '</div>' : '');
  }

  /* ---------- 5. 檢查規則 ---------- */
  var FREE_NOTE = /補送|贈送|招待|免費|不收|取消|缺貨|下錯/;
  function baseUnit(u) { return String(u || '').split('|')[0].replace(/[（(].*$/, '').trim(); }
  var WEIGHT_U = /^(台斤|斤|公斤|兩|K|KG|kg|公克|克|g)$/;
  /* 異常代碼和判斷門檻跟「理貨作業 Web App」的 checkRow 同一套（兩邊改規則要一起改）：
   *   zero、same-as-qty、same-as-estimate、unit-06、too-much、far、each-weird、count-over
   * 早上多一條 backfill-diff：後台數字跟理貨表格回填值不一樣（輸入時打錯，只有早上查得到）。
   * 「數量異常學習清單」（常態 OK 清單試算表的分頁）裡「商品＋代碼」待審核／核准的，兩邊都不再提醒。
   * 早上再多兩條「重量沒進後台」（must＝一定要處理；不看學習清單，是漏做不是商品特性，2026-12-16）：
   *   not-boxed：理貨有秤、裝箱沒打勾 → 不在匯入頁，重量不會進後台（跟 print.js 出貨前比對同一條）
   *   no-weight：按件賣、秤重計價，數量還是當初訂的件數（多半是採購品等會計補）。
   *              起因：12/13 有一張訂 190 片的，沒補重量就送達，照 190 台斤算錢。 */
  function unitWord(unit) { var s = String(unit || ''), m = /秤重(台斤|公斤|斤|兩)/.exec(s); return m ? m[1] : baseUnit(s); }
  function kgToUnit(kg, unit) { // 跟 print.js 同一個換算；換不了回 NaN
    var u = unitWord(unit);
    return /^(台斤|斤)$/.test(u) ? kg / 0.6 : /^(公斤|K|KG|kg)$/.test(u) ? kg : u === '兩' ? kg / 0.0375 : /^(公克|克|g)$/.test(u) ? kg * 1000 : NaN;
  }
  function checkItem(it, pk, bx) {
    var flags = [], u = baseUnit(it.unit), byPiece = /秤重/.test(it.unit), isW = WEIGHT_U.test(u);
    var orig = pk ? pk.qty : NaN, cur = it.qty;
    var kg = pk && isFinite(pk.kg) ? pk.kg : NaN;                                   // 理貨實秤公斤
    var expectedKg = pk && isFinite(orig) && isFinite(pk.conv) && pk.conv > 0 ? orig * pk.conv : NaN; // 預估公斤
    if (!isFinite(cur)) { flags.push({ code: 'unreadable', lv: 2, t: '數量讀不到' }); return flags; }
    // 只有秤重的品項才比對回填值（按顆、按包的品項，理貨表格的回填是公斤換算，不適用）
    if ((isW || byPiece) && pk && pk.back !== '' && isFinite(num(pk.back)) && Math.abs(cur - num(pk.back)) > 0.011)
      flags.push({ code: 'backfill-diff', lv: 2, t: '系統是 ' + fmt(cur) + '，理貨表格回填 ' + pk.back + '（可能打錯）' });
    if (cur === 0) { if (!FREE_NOTE.test(it.note)) flags.push({ code: 'zero', lv: 1, t: '數量 0（缺貨？請確認）' }); return flags; }
    if (!pk && bx && isFinite(bx.kg)) {
      var w = Math.round(kgToUnit(bx.kg, it.unit) * 100) / 100;
      if (!isFinite(w) || Math.abs(w - cur) > Math.max(0.01, cur * 0.01))
        flags.push({ code: 'not-boxed', lv: 2, must: true, fill: isFinite(w) ? w : NaN, t: '理貨秤了 ' + fmt(bx.kg) + ' 公斤' + (isFinite(w) ? '（' + fmt(w) + ' ' + unitWord(it.unit) + '）' : '') + '，但裝箱沒打勾、重量沒匯入，後台還是 ' + fmt(cur) });
    } else if (!pk && byPiece && it.price > 0 && isFinite(it.orig) && Math.abs(cur - it.orig) < 0.001 && Math.abs(cur - Math.round(cur)) < 0.001 && !FREE_NOTE.test(it.note)) {
      flags.push({ code: 'no-weight', lv: 2, must: true, t: '重量還沒補：數量還是當初訂的 ' + fmt(cur) + ' ' + u + '，現在會照 ' + fmt(cur) + ' ' + unitWord(it.unit) + '算，' + money(cur * it.price) });
    }
    if (byPiece && isFinite(orig) && Math.abs(cur - orig) < 0.001 && (!pk || pk.back === ''))
      flags.push({ code: 'same-as-qty', lv: 2, t: '秤重計價，但數量還是 ' + fmt(cur) + '（跟訂購一樣，可能沒秤重）' });
    if (byPiece && isFinite(kg) && isFinite(expectedKg) && expectedKg > 0 && Math.abs(kg - expectedKg) < 0.001)
      flags.push({ code: 'same-as-estimate', lv: 2, t: '實秤 ' + fmt(kg) + ' 公斤剛好等於預估（秤重計價卻像沒秤，照抄預估）' });
    if (isFinite(orig) && orig > 0) {
      var ratio = cur / orig;
      if (isW || byPiece) {
        if (isW && ((ratio >= 0.55 && ratio <= 0.65) || (ratio >= 1.55 && ratio <= 1.75)))
          flags.push({ code: 'unit-06', lv: 2, t: '原訂 ' + fmt(orig) + ' → ' + fmt(cur) + '（剛好差 0.6 倍，可能台斤／公斤搞混）' });
        // 「太誇張」「差很多」只比重量單位（台斤、公斤…）。按顆／條／隻賣但秤重計價的
        // （例：山東大白 粒|秤重台斤計價 10 粒 → 69.57 台斤），訂的是顆數、回填的是重量，
        // 兩個數字不能直接比，改看下面「一個多重」。（2026-11-26，跟理貨 App 一起改）
        else if (isW && ratio > 5)
          flags.push({ code: 'too-much', lv: 2, t: '原訂 ' + fmt(orig) + ' → ' + fmt(cur) + '（太誇張）' });
        else if (isW && (ratio > 1.5 || ratio < 0.6))
          flags.push({ code: 'far', lv: 1, t: '原訂 ' + fmt(orig) + ' → ' + fmt(cur) + '（差很多，請確認）' });
        if (byPiece) { // 一個多重：有實秤公斤就用實秤，沒有就用回填數字換算（台斤計價 ×0.6；公斤計價不換）
          var each = (isFinite(kg) ? kg : cur * (/公斤計價/.test(it.unit) ? 1 : 0.6)) / orig;
          if (each > 15 || each < 0.05) flags.push({ code: 'each-weird', lv: 2, t: '一個約 ' + fmt(each) + ' 公斤（不合理，可能打錯）' });
        }
      } else if (ratio > 3) {
        flags.push({ code: 'count-over', lv: 2, t: '原訂 ' + fmt(orig) + ' → ' + fmt(cur) + '（多很多，可能打錯）' });
      }
    }
    return flags;
  }
  /* ---------- 5b. 整批重量沒進後台（2026-12-16 使用者問：晚班沒匯入時該如何發現） ----------
   * 重量要兩步才會進後台：理貨作業按「全部確認回傳」→ 理貨表格 → 匯入馬可。少一步，後台就還是客人原本訂的數量。
   *   not-returned：一半以上（至少 5 項）還沒進理貨表格的「匯入馬可系統」分頁、後台也沒人手動改過（需採購的不算）
   *   not-imported：理貨表格有重量，但一半以上（至少 5 項）後台還是原本訂的數量
   *   no-change   ：讀不到理貨表格（沒有價格密碼，或找不到這批）→ 只看後台：秤重品 8 項以上、數量有變的不到一成
   * 回 { bad: { code, t, how } 或 null, c: 各種品項數 }。門檻用 12/09～12/16 的真實批次調的（見 README）。 */
  function batchState(os, pk) {
    var c = { imp: 0, chg: 0, still: 0, noBox: 0, hand: 0, buy: 0, w: 0, moved: 0 };
    os.forEach(function (o) {
      (o.items || []).forEach(function (it) {
        var p = it.pk, b = it.bx, mv = isFinite(it.orig) && Math.abs(it.qty - it.orig) > 0.011; // mv＝後台的數量改過了
        if (isFinite(it.orig) && !(b && b.buy) && (WEIGHT_U.test(baseUnit(it.unit)) || /秤重/.test(it.unit))) { c.w++; if (mv) c.moved++; }
        if (p) {
          c.imp++;
          var back = p.back === '' ? NaN : num(p.back);
          if (isFinite(back) && isFinite(p.qty) && Math.abs(back - p.qty) > 0.011) { c.chg++; if (Math.abs(it.qty - p.qty) <= 0.011) c.still++; }
        } else if (b) { if (b.buy) c.buy++; else if (mv) c.hand++; else c.noBox++; }
      });
    });
    var r = null;
    if (c.noBox >= 5 && c.noBox >= (c.imp + c.hand + c.noBox) * 0.5)
      r = { code: 'not-returned', t: '理貨表格裡有 ' + c.noBox + ' 項還沒有重量、沒有裝箱 → 晚班沒有按「全部確認回傳」。', how: '請到「理貨作業」打開這一批 → 裝箱頁 → 按「全部確認回傳」，再等它匯入馬可。' };
    else if (c.still >= 5 && c.still >= c.chg * 0.5)
      r = { code: 'not-imported', t: '理貨表格已經有重量，但 ' + c.chg + ' 項裡有 ' + c.still + ' 項在後台還是客人原本訂的數量 → 沒有匯入馬可。', how: '請到辦公室那台電腦打開「🔄 自動匯入理貨結果」，它會把這一批匯進去。' };
    else if (!c.imp && !c.noBox && !c.hand && !c.buy && c.w >= 8 && c.moved < c.w * 0.1)
      r = { code: 'no-change', t: (pk.map ? '找不到這批的理貨表格' : '這台電腦讀不到理貨表格') + '，但後台 ' + c.w + ' 項秤重的商品裡只有 ' + c.moved + ' 項數量有變（平常一半以上會變）→ 重量很可能沒有匯入。', how: '請到「理貨作業」看這一批有沒有按「全部確認回傳」、有沒有顯示「已匯入馬可」。' };
    return { bad: r, c: c };
  }

  /* 數量異常學習清單：{ '商品|代碼': 狀態 }（讀常態 OK 清單網路程式 ?action=learned；讀不到就當作空的，照樣提醒） */
  var OK_API = 'https://script.google.com/macros/s/AKfycbxQK0BUWNmiNjh5sbU77y8X0YnerMfF7eakGQMjZJQxwsZBcw0Lh0QTDHjBognWIikpew/exec';
  async function readLearned() {
    try {
      var j = await (await fetch(OK_API + '?action=learned&t=' + Date.now())).json();
      var map = {};
      ((j && j.list) || []).forEach(function (x) { if (x.code && x.product) map[String(x.product).trim() + '|' + x.code] = x.status || true; });
      return map;
    } catch (e) { return {}; }
  }

  /* 異常紀錄：每次核對完，把抓到的重量／數量異常送到常態 OK 清單試算表的「異常紀錄」分頁，累積起來做分析。
   * 同一天＋同訂單＋同商品＋同代碼只記一次（網路程式那邊去重），所以重跑核對不會重複記。
   * 整批重量沒進後台的：那一批只記一列（代碼 not-returned／not-imported／no-change），裡面的單先不記。 */
  function origOf(it) { return it.pk && isFinite(it.pk.qty) ? it.pk.qty : isFinite(it.orig) ? it.orig : ''; }
  function logAnomalies(orders, batches) {
    var rows = [];
    (batches || []).forEach(function (b) {
      if (b.held) rows.push({ date: DATE, customer: '（整批 ' + b.orders.length + ' 張）', orderNo: '批次 ' + b.no, product: '整批重量', unit: '', code: b.bad.code, text: b.bad.t, orig: '', cur: '', kg: '', source: '早上核對' });
    });
    orders.forEach(function (o) {
      if (o.held) return;
      (o.items || []).forEach(function (it) {
        (it.flags || []).forEach(function (f) {
          if (!f.code) return;
          rows.push({ date: DATE, customer: o.customer, orderNo: o.no, product: it.name, unit: it.unit, code: f.code, text: f.t,
            orig: origOf(it), cur: isFinite(it.qty) ? it.qty : '',
            kg: it.pk && isFinite(it.pk.kg) ? it.pk.kg : '', source: '早上核對' });
        });
      });
    });
    if (!rows.length) return;
    if (DRY) { window.__MK_MC_LOG = rows; return; }
    fetch(OK_API, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ action: 'log', rows: rows }) })
      .then(function () { var el = $('mk-mc-status'); if (el) el.textContent += '　（' + rows.length + ' 筆異常已記錄到「異常紀錄」）'; })
      .catch(function () { var el = $('mk-mc-status'); if (el) el.textContent += '　（異常紀錄沒送出）'; });
  }

  /* 會計回報 → 常態 OK 清單網路程式（異常紀錄填處理結果；誤報送學習清單；漏抓新增一列） */
  var FB = [];
  function sendFeedback(p) {
    p.action = 'feedback'; p.who = '會計';
    if (DRY) { (window.__MK_MC_FB = window.__MK_MC_FB || []).push(p); return; }
    return fetch(OK_API, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(p) }).catch(function () {
      alert('回報沒送出（網路問題），請稍後再按一次。');
    });
  }

  /* ---------- 主流程 ---------- */
  var R = null;
  // 整批重量沒進後台的先扣住：不列進下面各區、不能勾選送達；會計按「照常核對」（b.release）就放行
  function hold() {
    R.batches.forEach(function (b) { b.held = !!b.bad && !b.release; b.orders.forEach(function (o) { o.held = b.held; }); });
  }
  async function run() {
    if (RUNNING) return;
    var T0 = Date.now();
    RUNNING = true; R = null; $('mk-mc-body').innerHTML = ''; showDate(); // 換日期時舊的先清掉，免得勾到別天的單
    try {
      status('讀取' + dayName() + '到貨的訂單…');
      var orders = (await readOrderList(DATE)).filter(function (o) { return o.status !== '已取消'; });
      if (!orders.length) { status(dayName() + '沒有到貨的訂單。'); return; }
      var T = await priceTools();
      var pkP = readPicking(), frP = readFreight(), lnP = readLearned();
      var bi = await readBatchItems(T, DATE, orders.map(function (o) { return o.id; }));
      var noBatch = orders.filter(function (o) { return !bi.items[o.id]; });
      if (noBatch.length) {
        status('有 ' + noBatch.length + ' 張單沒有出貨批次，改從訂單頁讀品項…');
        for (var again = 0; again < 2; again++) { // 頁面偶爾來不及開，讀不到的再試一次
          await pool(noBatch.filter(function (o) { return !bi.items[o.id]; }), 3, async function (o) {
            try { var its = await readDetailItems(o.id); if (its && its.length) { bi.items[o.id] = its; o.noBatch = true; } } catch (e) {}
          });
        }
      }
      status('讀理貨表格、運費群組…');
      var pk = await pkP, fr = await frP, learned = await lnP, skippedByLearn = 0;
      var pmap = pk.map || {}, bmap = pk.box || {};
      orders.forEach(function (o) {
        o.pu = pickupOf(o);
        o.items = bi.items[o.id] || null;
        o.batch = bi.batchOf[o.id] || '';
        o.flags = []; o.zero = [];
        if (o.raw) {
          o.fee = netFee(o.freightAmt, o.derate); o.priceInfo = { fee: o.freightAmt, discount: o.derate, pay: o.amount };
          o.goods = Math.round((o.amount - o.freightAmt + o.derate) * 10) / 10;
        }
        if (!o.items) { o.flags.push({ lv: 2, t: '讀不到這張單的品項（批次和訂單頁都讀不到），請手動確認' }); return; }
        var sum = 0;
        o.items.forEach(function (it) {
          var p = pmap[it.itemId];
          it.pk = p || null;
          it.bx = p ? null : bmap[it.itemId] || null;
          if (o.gx && o.gx[it.itemId]) it.orig = o.gx[it.itemId].orig; // 後台的「原訂數量」
          it.flags = checkItem(it, p, it.bx).filter(function (f) {
            if (f.code && !f.must && learned[String(it.name).trim() + '|' + f.code]) { skippedByLearn++; return false; }
            return true;
          });
          if (it.flags.length) o.flags.push({ item: it });
          // 價格 0：數量 0、或備註寫了補送／取消／缺貨等（本來就不收錢）不算，其他才是要補價的實價／外購品
          if (!(it.price > 0)) { if (it.qty > 0 && !FREE_NOTE.test(it.note)) o.zero.push(it); else o.freeN = (o.freeN || 0) + 1; }
          if (isFinite(it.qty) && isFinite(it.price)) sum += it.qty * it.price;
        });
        if (o.raw) return;
        o.goods = Math.round(sum * 10) / 10; // 列表讀不到運費明細時：加總品項，再用金額倒推運費
        var fee = o.amount - o.goods;
        o.fee = Math.abs(fee) < 1 ? 0 : (Math.abs(fee - fr.fee) < 1 ? fr.fee : Math.round(fee * 10) / 10);
      });
      // 運費：同客戶（和送同一個地方的客戶）合併
      var freight = buildFreight(orders, fr);
      // 要調整運費、列表又讀不到運費明細的單：打開訂單詳情看「運費金額／商家優惠」
      var fixOrders = []; freight.filter(freightBad).forEach(function (f) { fixOrders = fixOrders.concat(f.orders.filter(function (o) { return !o.raw; })); });
      if (fixOrders.length) {
        status('讀取 ' + fixOrders.length + ' 張要調運費的訂單明細…');
        await pool(fixOrders, 3, async function (o) { o.priceInfo = await readPriceInfo(o.id); });
      }
      // 整批重量有沒有進後台
      var byB = {};
      orders.forEach(function (o) { if (o.batch) (byB[o.batch] = byB[o.batch] || []).push(o); });
      var batches = Object.keys(byB).sort().map(function (no) { var st = batchState(byB[no], pk); return { no: no, orders: byB[no], bad: st.bad, c: st.c }; });
      if (!box.isConnected) return; // 核對到一半被關掉
      R = { orders: orders, freight: freight, batches: batches, pk: pk, fr: fr, skippedByLearn: skippedByLearn, learnedN: Object.keys(learned).length, secs: Math.round((Date.now() - T0) / 1000) };
      window.__MK_MC_R = R; // 給維護者除錯用
      hold();
      render();
      logAnomalies(orders, batches);
    } catch (e) {
      status('發生錯誤：' + e.message);
      console.error(e);
    } finally {
      RUNNING = false;
      showDate();
    }
  }

  /* ---------- 顯示 ---------- */
  function section(sec, title, color, inner, count) {
    return '<div data-sec="' + sec + '" style="margin-top:12px;border:1px solid ' + color + ';border-radius:8px;overflow:hidden">' +
      '<div style="background:' + color + ';color:#fff;padding:6px 10px;font-weight:700">' + title + (count != null ? '（' + count + '）' : '') + '</div>' +
      '<div style="padding:8px 10px">' + inner + '</div></div>';
  }
  function oLink(o) { return '<a href="/order/detail/' + esc(o.id) + '" target="_blank" style="color:#1565c0">' + esc(o.no) + '</a>' + (o.noBatch ? '<span title="後台手動建立、沒有出貨批次：品項從訂單頁讀，沒有理貨秤重資料" style="font-size:11px;color:#6a1b9a;margin-left:3px">(沒批次)</span>' : ''); }
  function canDv(o) { return !o.held && /^(已接單|揀貨完成|配送中)$/.test(o.status); }
  /* 這張單還有什麼沒處理。sec＝現在要在哪一區送達，那一區自己在看的事不算。
   * 「全選」不會勾到有事沒處理的單；自己勾的，第一次按送達時會列出來提醒。 */
  var LOOK = '重量異常還沒看';
  function leftOf(o, sec) {
    var a = [], must = false, look = false;
    o.flags.forEach(function (f) {
      if (!f.item) { a.push('品項讀不到'); return; }
      f.item.flags.forEach(function (x) { if (!x.done) { if (x.must) must = true; else look = true; } });
    });
    if (must) a.push('重量還沒補');
    if (look && sec !== 'r') a.push(LOOK);
    if (o.zero.length) a.push('價格 0 還沒補');
    if (sec !== 'b' && freightBad(o.fg)) a.push('運費還沒調');
    return a;
  }
  function dvSt(o) { return '<span class="mk-mc-dvst" data-id="' + esc(o.id) + '" style="color:#888;font-size:12px">' + (o.held ? '等重量匯入' : o.status !== '已接單' ? esc(o.status) : '') + '</span>'; }
  function dvBox(o) { return '<input type="checkbox" class="mk-mc-dv" value="' + esc(o.id) + '">'; }
  function dvCell(o) { // 紅色、藍色區：訂單編號旁邊的勾選框
    return (canDv(o) ? '<label class="mk-dvl" data-id="' + esc(o.id) + '" style="cursor:pointer;color:#2e7d4f;font-size:12px;white-space:nowrap">' + dvBox(o) + ' 送達</label> ' : '') + dvSt(o);
  }
  function dvBar(list, note) { // 紅、藍、綠每一區下面的「全選」和「改成已送達」；按鈕上的字由 render() 裡的 resetGo 填
    if (!list.some(canDv)) return '';
    return '<div style="margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<a href="#" class="mk-dvall" style="color:#2e7d4f;font-size:13px"></a>' +
      '<button class="mk-dvgo" style="padding:8px 16px;background:#2e7d4f;color:#fff;border:0;border-radius:6px;font-size:15px;cursor:pointer"></button><span class="mk-dvmsg" style="font-size:13px"></span></div>' +
      '<div style="color:#666;font-size:12px;margin-top:4px"><span class="mk-dvleft"></span>' + (note || '') + '</div>';
  }
  function freightCells(f) { // 運費表的後四格；重讀運費後只換這四格
    var bad = freightBad(f);
    function tip(t) { return '<div style="color:#8a5a00;font-size:12px">' + t + '</div>'; }
    var plan = !bad ? '<b style="color:#1b5e20">✓ 運費對了</b>' : f.want === 0 ? '<b>紅字的運費改 0</b>' + (f.pickup ? '（自取）' : '') :
      '<b>' + (f.orders.length > 1 ? '只留一張收 ' + R.fr.fee + '，其他改 0' : '應收 ' + R.fr.fee) + '</b>';
    var cur = f.orders.map(function (o) {
      var p = o.priceInfo, red = bad && f.want === 0 && o.fee > 0.5;
      return '<div style="min-height:24px' + (red ? ';color:#b71c1c;font-weight:700' : '') + '">' + (p ? '運費 ' + p.fee + (p.discount ? '<span style="color:#888">（商家優惠 −' + p.discount + '）</span>' : '') : isFinite(o.fee) ? o.fee : '?') + '</div>';
    }).join('');
    var waived = f.want > 0 && f.orders.some(function (o) { return o.priceInfo && o.priceInfo.discount > 0; });
    return '<td class="mk-fc" style="text-align:right">' + money(f.sum) + '</td><td class="mk-fc" style="text-align:right">' + f.thr + '</td><td class="mk-fc">' + cur + '</td><td class="mk-fc">' + plan +
      (bad && waived ? tip('目前用商家優惠抵掉運費，如果是特別處理就不用改') : '') + (bad && f.pending ? tip('有實價品還沒補，金額可能再變') : '') +
      (f.orders.some(function (o) { return o.held; }) ? tip('有一批重量還沒匯入，金額會再變，先不用改') : '') + '</td>';
  }
  function render() {
    var os = R.orders, live = os.filter(function (o) { return !o.held; });
    function hasMust(o) { return o.flags.some(function (f) { return !f.item || f.item.flags.some(function (x) { return x.must; }); }); }
    var flagged = live.filter(function (o) { return o.flags.length; });
    flagged = flagged.filter(hasMust).concat(flagged.filter(function (o) { return !hasMust(o); })); // 重量沒補的排前面
    var zeroO = live.filter(function (o) { return o.zero.length; });
    var frFix = R.freight.filter(function (f) { return (freightBad(f) || f.checked) && f.orders.some(function (o) { return !o.held; }); });
    var okO = live.filter(function (o) { return !o.flags.length && !o.zero.length && frFix.indexOf(o.fg) < 0; });
    var heldB = R.batches.filter(function (b) { return b.held; });
    var cnt = {}; os.forEach(function (o) { cnt[o.status] = (cnt[o.status] || 0) + 1; });
    var nbN = os.filter(function (o) { return o.noBatch; }).length, noRaw = os.filter(function (o) { return !o.raw; }).length;
    status(dayName() + '到貨 ' + os.length + ' 張（' + Object.keys(cnt).map(function (k) { return k + ' ' + cnt[k]; }).join('、') + '），用時 ' + R.secs + ' 秒。' +
      (heldB.length ? '　⚠ 有 ' + heldB.length + ' 批重量還沒進後台' : '') +
      (nbN ? '　沒批次 ' + nbN + ' 張（品項從訂單頁讀，沒有秤重資料）' : '') +
      (R.pk.error ? '\n⚠ ' + R.pk.error : '　理貨表格 ' + R.pk.files.length + ' 份') +
      '　數量異常學習清單 ' + R.learnedN + ' 條' + (R.skippedByLearn ? '（略過 ' + R.skippedByLearn + ' 項）' : '') +
      '　運費群組：' + R.fr.groups.map(function (g) { return g.skipped ? g.name + '(略過)' : g.name + ' ' + g.n + ' 家'; }).join('、') + '、其他 ' + R.fr.def + ' 免運');

    var h = '';
    FB = [];
    // 0. 讀不到理貨表格：重量檢查等於沒做，要大大提醒（沒有原訂數量就比不出 0.6 倍、差很多）
    if (R.pk.error) {
      h += '<div style="margin-top:10px;background:#fdecea;border:2px solid #c62828;border-radius:8px;padding:10px 12px;color:#b71c1c">' +
        '<b style="font-size:16px">⚠ ' + esc(R.pk.error) + '，重量／數量檢查大部分沒有做！</b>' +
        '<div style="color:#333;margin-top:4px">下面「沒發現問題」不代表重量沒問題。' + (R.pk.needKey ? '請負責人輸入「價格密碼」（跟「更新批次價格」同一組，只存在這台電腦），輸入後會重新核對：' : '請稍後再按一次「會計早上核對」。') + '</div>' +
        (R.pk.needKey ? '<div style="margin-top:6px;display:flex;gap:6px;max-width:420px"><input id="mk-mc-key" type="password" autocomplete="off" placeholder="價格密碼" style="flex:1;font:inherit;padding:4px 6px"><button id="mk-mc-keyok" style="font:inherit;padding:4px 14px;background:#2e7d4f;color:#fff;border:0;border-radius:6px;cursor:pointer">儲存並重新核對</button></div>' : '') +
        '</div>';
    }
    // 0b. 整批重量沒進後台：先扣住
    heldB.forEach(function (b) {
      var dn = b.orders.filter(function (o) { return o.status === '已送達'; }).length;
      h += '<div style="margin-top:10px;background:#fdecea;border:3px solid #c62828;border-radius:8px;padding:10px 12px;color:#b71c1c">' +
        '<b style="font-size:17px">⚠ 批次 ' + esc(b.no) + '：晚班的重量還沒進馬可後台！</b>' +
        '<div style="color:#333;margin-top:4px">' + esc(b.bad.t) + '<br><b>' + esc(b.bad.how) + '</b>匯入好之後重新按一次「會計早上核對」。</div>' +
        '<div style="color:#333;margin-top:4px">這批 ' + b.orders.length + ' 張單先不要送達，下面也先不列出來。' + (dn ? '（有 ' + dn + ' 張已經是「已送達」，重量要另外確認）' : '') + '</div>' +
        '<details style="color:#333;margin-top:4px;font-size:13px"><summary style="cursor:pointer">看這批有哪些單</summary>' + b.orders.map(function (o) { return esc(o.customer) + ' ' + oLink(o); }).join('、') + '</details>' +
        '<a href="#" class="mk-release" data-no="' + esc(b.no) + '" style="font-size:12px;color:#666">我確認過這批重量沒問題，照常核對</a></div>';
    });
    // 1. 重量／數量可疑
    var rows1 = '';
    flagged.forEach(function (o) {
      o.flags.forEach(function (f, fi) {
        var lk = oLink(o) + (fi === 0 ? '<div>' + dvCell(o) + '</div>' : '');
        if (!f.item) { rows1 += '<tr><td>' + esc(o.customer) + '</td><td>' + lk + '</td><td colspan="4" style="color:#b71c1c">' + esc(f.t) + '</td></tr>'; return; }
        var it = f.item, q0 = origOf(it);
        rows1 += '<tr><td>' + esc(o.customer) + '</td><td>' + lk + '</td><td>' + esc(it.name) + '</td><td>' + esc(it.unit) + '</td><td style="text-align:right">' +
          (q0 !== '' ? fmt(q0) + ' → ' : '') + '<b class="mk-cur" data-i="' + esc(o.id + '|' + it.itemId) + '">' + fmt(it.qty) + '</b>' + (it.pk && isFinite(it.pk.kg) ? '<div style="color:#888;font-size:12px">秤 ' + fmt(it.pk.kg) + ' kg</div>' : '') + '</td><td>' +
          it.flags.map(function (x) {
            var k = FB.push({ o: o, it: it, f: x }) - 1, nw = x.code === 'no-weight';
            return '<div style="color:' + (x.lv > 1 ? '#b71c1c' : '#8a5a00') + '">' + (x.lv > 1 ? '⚠ ' : '？ ') + esc(x.t) +
              ' <span class="mk-fb" data-k="' + k + '" style="white-space:nowrap">' + (x.done ||
              '<button class="mk-fbb" data-r="有錯" style="font-size:12px;padding:0 6px;margin-left:4px;cursor:pointer">' + (nw ? '✎ 補重量' : '✓ 有錯，要更改') + '</button>' +
              '<button class="mk-fbb" data-r="正常（誤報）" style="font-size:12px;padding:0 6px;margin-left:4px;cursor:pointer">' + (nw ? '✗ 重量沒錯，不用改' : '✗ 這是正常的') + '</button>') + '</span></div>';
          }).join('') + '</td></tr>';
      });
    });
    h += section('r', '⚠ 重量／數量要確認', '#c62828', rows1 ? '<table style="width:100%;border-collapse:collapse" class="mk-mc-t"><tr><th>客戶</th><th>訂單</th><th>品名</th><th>單位</th><th>原訂 → 現在</th><th>原因</th></tr>' + rows1 + '</table>' +
      dvBar(flagged, '看過沒問題、或已經改好的，直接勾起來送達就可以，不用每一項都按「有錯」或「正常」。') : '沒有可疑的品項 👍', flagged.length + ' 張單');

    // 2. 實價／外購品
    var rows2 = '';
    zeroO.forEach(function (o) { o.zero.forEach(function (it) {
      rows2 += '<tr><td>' + esc(o.customer) + '</td><td>' + oLink(o) + '</td><td>' + esc(it.name) + (it.note ? '<div style="color:#888;font-size:12px">' + esc(it.note) + '</div>' : '') + '</td><td>' + esc(it.unit) + '</td><td style="text-align:right">' + fmt(it.qty) + '</td></tr>';
    }); });
    h += section('o', '💰 實價／外購品（價格 0，要對照採購單補重量和價格）', '#ef6c00', rows2 ? '<table style="width:100%;border-collapse:collapse" class="mk-mc-t"><tr><th>客戶</th><th>訂單</th><th>品名</th><th>單位</th><th>目前數量</th></tr>' + rows2 + '</table><div style="color:#666;font-size:12px;margin-top:4px">到訂單頁補好重量和價格後，重新按一次「會計早上核對」，這張單就會移到能送達的地方。</div>' : '沒有價格 0 的品項', zeroO.length + ' 張單');

    // 3. 運費
    var rows3 = '', frO = [];
    function sub(t) { return '<div style="color:#888;font-size:12px">' + t + '</div>'; }
    frFix.forEach(function (f) {
      frO = frO.concat(f.orders);
      rows3 += '<tr data-f="' + R.freight.indexOf(f) + '"><td>' + f.names.map(esc).join('<br>＋ ') + (f.names.length > 1 ? sub('送同一個地方，合併計算') : '') +
        (f.ask ? sub('名稱有自取，但備註寫「' + esc(f.ask) + '」→ 照一般運費算') : f.inGroup ? '' : sub('預設群組')) + '</td><td>' +
        f.orders.map(function (o) { return '<div style="min-height:24px">' + oLink(o) + (o.pu.pickup ? ' <span style="color:#6a1b9a;font-size:12px">自取</span>' : '') + ' ' + dvCell(o) + '</div>'; }).join('') + '</td>' + freightCells(f) + '</tr>';
    });
    // 工具把哪些單算成自取、合併，列出來給會計對（不用處理）
    var memo = [], pn = live.filter(function (o) { return o.pu.byNote; });
    if (pn.length) memo.push('備註寫自取、不收運費：' + pn.map(function (o) { return esc(o.customer) + '「' + esc(o.comment) + '」'; }).join('、'));
    R.freight.forEach(function (f) {
      if (f.ask) memo.push('名稱有自取、但備註要送，照一般運費算：' + f.names.map(esc).join('、') + '「' + esc(f.ask) + '」');
      if (f.names.length > 1) memo.push('送同一個地方、合併算運費：' + f.names.map(esc).join(' ＋ ') + '，合計 ' + money(f.sum) + '（' + (f.want ? '收一次 ' + R.fr.fee : '免運') + '）');
    });
    h += section('b', '🚚 運費要調整（同客戶當天合併）', '#1565c0', (noRaw ? '<div style="color:#b71c1c">⚠ 有 ' + noRaw + ' 張單讀不到備註和客戶編號（後台可能改版）：「備註寫自取」和合併運費沒有算進去，請人工確認。</div>' : '') +
      (rows3 ? '<table style="width:100%;border-collapse:collapse" class="mk-mc-t"><tr><th>客戶</th><th>訂單</th><th>當天合計</th><th>免運門檻</th><th>目前運費</th><th>應該</th></tr>' + rows3 + '</table>' +
        dvBar(frO, '先按訂單編號到後台改好運費，再回來勾選送達。按下按鈕時會重新看一次運費，還沒改好會提醒。') : '運費都正確 👍') +
      (memo.length ? '<div style="color:#555;font-size:12px;margin-top:6px;border-top:1px dashed #ccc;padding-top:4px">' + memo.join('<br>') + '</div>' : ''), frFix.length + ' 家');

    // 4. 沒問題 → 勾選後一鍵改成已送達
    var okHtml = okO.length ? okO.map(function (o) {
      return '<label style="display:inline-block;margin:2px 12px 2px 0;cursor:pointer">' +
        (canDv(o) ? '<span class="mk-dvl" data-id="' + esc(o.id) + '">' + dvBox(o) + ' </span>' : '') +
        esc(o.customer) + ' ' + oLink(o) + ' ' + dvSt(o) + '</label>' +
        '<a href="#" class="mk-miss" data-id="' + esc(o.id) + '" style="font-size:11px;color:#999;margin:0 14px 0 -8px">回報漏抓</a>';
    }).join('') +
      '<div style="color:#666;font-size:12px;margin-top:4px">會計自己發現工具沒抓到的錯（重量、數量、單位），按該訂單旁的「回報漏抓」，寫下商品和問題，之後會用來加新規則。</div>' + dvBar(okO) : '沒有';
    h += section('g', '✅ 沒發現問題的訂單', '#2e7d4f', okHtml, okO.length + ' 張');
    $('mk-mc-body').innerHTML = '<style>.mk-mc-t th{background:#f5f5f5;text-align:left;padding:4px 6px;font-size:13px;position:sticky;top:0}.mk-mc-t td{border-top:1px solid #eee;padding:4px 6px;vertical-align:top;font-size:13px}</style>' + h;
    // 回報按鈕：有錯，要更改（面板上直接改數量；記到「異常紀錄」＝待追蹤，主任／客服三的提醒信會列出）／這是正常的（誤報送學習清單）
    function fbPayload(x, result, note, cur) {
      return { date: DATE, customer: x.o.customer, orderNo: x.o.no, product: x.it.name, unit: x.it.unit, code: x.f.code, text: x.f.t,
        orig: origOf(x.it), cur: isFinite(cur) ? cur : '', result: result, note: note };
    }
    function fbDone(x, wrap, t) { // 這一項處理完：把結果留在畫面上（重畫也還在）
      x.f.done = '<span style="color:#1b5e20;font-size:12px">✓ ' + esc(t) + '</span>';
      wrap.innerHTML = x.f.done;
      resetGo();
    }
    [].forEach.call(document.querySelectorAll('.mk-fbb'), bindFb);
    function bindFb(b) {
      b.onclick = function () {
        var wrap = b.closest('.mk-fb'), x = FB[+wrap.dataset.k], r = b.dataset.r, origHtml = wrap.innerHTML;
        // 補重量是會計每天要做的事，不是誰做錯：不送主任追蹤，也不進學習清單
        var nw = x.f.code === 'no-weight';
        if (r === '正常（誤報）') {
          if (x.f.must) { fbDone(x, wrap, '重量沒錯，不用改'); return; }
          var note = prompt('為什麼這是正常的？（可空白，例如：山東大白一顆本來就 4 公斤）', '');
          if (note === null) return;
          sendFeedback(fbPayload(x, r, note || '', x.it.qty));
          fbDone(x, wrap, '已回報：這是正常的（已送學習清單，主任核准後不再提醒）');
          return;
        }
        // 有錯，要更改：原地展開數量輸入框
        var u = baseUnit(x.it.unit);
        if (x.f.must) u = unitWord(x.it.unit); // 補重量：填的是計價的單位（台斤），不是件數
        wrap.innerHTML = '<span style="display:inline-flex;gap:4px;align-items:center;flex-wrap:wrap;color:#333;font-size:12px">' + (nw ? '重量' : '正確數量') + ' <input type="number" step="any" min="0" value="' + (nw ? '' : esc(fmt(isFinite(x.f.fill) ? x.f.fill : x.it.qty))) + '" style="width:80px;font:inherit;padding:1px 4px"> ' + esc(u) +
          ' <button data-a="save" style="font-size:12px;padding:0 6px;cursor:pointer;background:#c62828;color:#fff;border:0;border-radius:4px">改成這個數量</button>' +
          (nw ? '' : ' <button data-a="keep" style="font-size:12px;padding:0 6px;cursor:pointer">數量不改，只記錄有錯</button>') +
          ' <button data-a="back" style="font-size:12px;padding:0 6px;cursor:pointer">返回</button><span class="mk-edmsg"></span></span>';
        var inp = wrap.querySelector('input'), msg = wrap.querySelector('.mk-edmsg');
        inp.focus(); inp.select();
        wrap.querySelector('[data-a=back]').onclick = function () { wrap.innerHTML = origHtml; [].forEach.call(wrap.querySelectorAll('.mk-fbb'), bindFb); };
        if (!nw) wrap.querySelector('[data-a=keep]').onclick = function () {
          var why = prompt('數量不改的原因？（可空白，例如：客人說可以）', '');
          if (why === null) return;
          sendFeedback(fbPayload(x, '確認有錯', '數量不改' + (why ? '（' + why + '）' : ''), x.it.qty));
          fbDone(x, wrap, '已記錄有錯（數量不改），主任會收到追蹤提醒');
        };
        wrap.querySelector('[data-a=save]').onclick = async function () {
          var v = Number(inp.value);
          if (!(inp.value !== '' && isFinite(v) && v >= 0)) { msg.textContent = ' 請填數字'; return; }
          if (x.o.working) { msg.textContent = ' 這張單正在處理，等它做完再改'; return; }
          v = Math.round(v * 100) / 100;
          if (v === x.it.qty) { msg.textContent = nw ? ' 跟現在一樣；重量沒錯的話按「返回」→「重量沒錯，不用改」' : ' 數量沒變；不用改的話按「數量不改，只記錄有錯」'; return; }
          if (nw) { // 訂的是件數、填的是重量：改看一件多重
            var each = v * (/公斤計價/.test(x.it.unit) ? 1 : 0.6) / x.it.qty;
            if (v > 0 && (each > 5 || each < 0.02) && !confirm('這樣一' + baseUnit(x.it.unit) + '約 ' + Math.round(each * 1000) / 1000 + ' 公斤，對嗎？')) return;
          } else if (v > 0 && x.it.qty > 0 && (v / x.it.qty > 20 || x.it.qty / v > 20)) { if (!confirm('從 ' + fmt(x.it.qty) + ' 改成 ' + fmt(v) + '，差很多，確定嗎？')) return; }
          [].forEach.call(wrap.querySelectorAll('button,input'), function (e) { e.disabled = true; });
          msg.textContent = ' 改後台中…';
          x.o.working = true;
          var old = x.it.qty, res = await editQty(x.o.id, x.it.itemId, v);
          x.o.working = false;
          if (!res.ok) {
            msg.style.color = '#b71c1c'; msg.textContent = ' ✗ 沒改成：' + res.msg;
            [].forEach.call(wrap.querySelectorAll('button,input'), function (e) { e.disabled = false; });
            return;
          }
          x.it.qty = v; x.o.edited = true; // 改過重量：送達前要重看一次運費
          var cur = document.querySelector('.mk-cur[data-i="' + (x.o.id + '|' + x.it.itemId).replace(/"/g, '') + '"]');
          if (cur) cur.innerHTML = '<s style="color:#999">' + esc(fmt(old)) + '</s> ' + esc(fmt(v));
          if (!nw) sendFeedback(fbPayload(x, '確認有錯', '會計已改數量 ' + fmt(old) + ' → ' + fmt(v), v));
          fbDone(x, wrap, '後台已改成 ' + fmt(v) + ' ' + u + (nw ? '' : '，已記錄有錯，主任會收到追蹤提醒'));
        };
      };
    }
    // 回報漏抓：工具沒抓到、會計自己發現的錯
    [].forEach.call(document.querySelectorAll('.mk-miss'), function (a) {
      a.onclick = function (e) {
        e.preventDefault();
        var o = R.orders.filter(function (x) { return x.id === a.dataset.id; })[0];
        if (!o) return;
        var names = (o.items || []).map(function (it) { return it.name; });
        var prod = prompt('哪個商品有問題？\n（這張單的商品：' + names.slice(0, 15).join('、') + (names.length > 15 ? '…' : '') + '）', '');
        if (!prod) return;
        prod = prod.trim();
        var it = (o.items || []).filter(function (x) { return x.name === prod; })[0] || (o.items || []).filter(function (x) { return x.name.indexOf(prod) >= 0; })[0];
        var what = prompt('問題是什麼？（例如：訂 1 台斤給了 1 公斤、放山雞沒秤、數量打錯）', '');
        if (!what) return;
        sendFeedback({ date: DATE, customer: o.customer, orderNo: o.no, product: it ? it.name : prod, unit: it ? it.unit : '', code: 'missed', text: '',
          orig: it ? origOf(it) : '', cur: it && isFinite(it.qty) ? it.qty : '', result: '工具漏抓', note: what });
        a.textContent = '✓ 已回報';
        a.style.color = '#1b5e20';
      };
    });
    var keyOk = $('mk-mc-keyok');
    if (keyOk) keyOk.onclick = function () {
      var k = ($('mk-mc-key').value || '').trim();
      if (!k) return;
      try { localStorage.setItem(KEY_STORE, k); } catch (e) {}
      $('mk-mc-body').innerHTML = '';
      run();
    };
    [].forEach.call(box.querySelectorAll('.mk-release'), function (a) {
      a.onclick = function (e) {
        e.preventDefault();
        if (BUSY) return;
        var b = R.batches.filter(function (x) { return x.no === a.dataset.no; })[0];
        b.release = true; hold(); render(); logAnomalies(b.orders);
      };
    });
    /* 改成已送達：紅、藍、綠各一顆按鈕，只處理自己那一區勾的。按兩次才執行，第一次會列出還有什麼沒處理 */
    function inSec(root, only) { // 這一區還能送達的單；only=':checked'＝只要勾起來的
      var ids = [].map.call(root.querySelectorAll('.mk-mc-dv' + (only || '')), function (c) { return c.value; });
      return R.orders.filter(function (o) { return ids.indexOf(o.id) >= 0 && canDv(o); });
    }
    function resetGo() { // 勾選、改重量、送達之後：三區的按鈕都回到第一次按之前，數字重算
      [].forEach.call(box.querySelectorAll('.mk-dvgo'), function (go) {
        var root = go.closest('[data-sec]'), can = inSec(root), ok = can.filter(function (o) { return !leftOf(o, root.dataset.sec).length; }).length, al = root.querySelector('.mk-dvall');
        if (go.dataset.armed === '1') root.querySelector('.mk-dvmsg').innerHTML = ''; // 剛剛的提醒作廢
        go.dataset.armed = ''; go.style.background = '#2e7d4f'; go.style.display = can.length ? '' : 'none';
        go.textContent = '把勾選的 ' + inSec(root, ':checked').length + ' 張改成「已送達」';
        al.style.display = ok ? '' : 'none'; al.textContent = '全選（' + ok + ' 張）';
        root.querySelector('.mk-dvleft').textContent = ok < can.length ? '有 ' + (can.length - ok) + ' 張還有別的事沒處理（重量或價格沒補、運費沒調…），「全選」不會勾到，處理好請自己勾。' : '';
      });
    }
    resetGo();
    [].forEach.call(box.querySelectorAll('.mk-mc-dv'), function (c) {
      c.onchange = function () { // 同一張單在別區的勾選框一起動
        [].forEach.call(box.querySelectorAll('.mk-mc-dv'), function (x) { if (x.value === c.value) x.checked = c.checked; });
        resetGo();
      };
    });
    [].forEach.call(box.querySelectorAll('.mk-dvall'), function (a) {
      a.onclick = function (e) {
        e.preventDefault();
        if (BUSY) return;
        var root = a.closest('[data-sec]'), byId = {}; R.orders.forEach(function (o) { byId[o.id] = o; });
        var cbs = [].filter.call(root.querySelectorAll('.mk-mc-dv'), function (c) { return !leftOf(byId[c.value], root.dataset.sec).length; });
        var on = !cbs.every(function (c) { return c.checked; });
        cbs.forEach(function (c) { if (c.checked !== on) { c.checked = on; c.onchange(); } });
      };
    });
    [].forEach.call(box.querySelectorAll('.mk-dvgo'), function (go) {
      var root = go.closest('[data-sec]'), sec = root.dataset.sec, msg = root.querySelector('.mk-dvmsg');
      go.onclick = async function () {
        if (BUSY) return;
        var todo = inSec(root, ':checked');
        if (!todo.length) { msg.textContent = '請先勾選訂單'; return; }
        var ed = todo.filter(function (o) { return o.working; })[0];
        if (ed) { msg.textContent = ed.customer + ' 正在改數量，等改完再按'; return; }
        if (go.dataset.armed === '1') {
          go.dataset.armed = ''; go.textContent = '處理中…'; msg.innerHTML = '';
          await deliverPicked(todo, msg);
          resetGo();
          return;
        }
        // 運費原本不對的、剛剛在這裡改過重量的：先重讀一次運費，看改好了沒
        var re = todo.filter(function (o) { return o.edited || freightBad(o.fg); });
        if (re.length) {
          go.textContent = '重新看一次運費…'; msg.textContent = '';
          setBusy(true);
          try {
            (await recheckFreight(re)).forEach(function (f) {
              var tr = box.querySelector('tr[data-f="' + R.freight.indexOf(f) + '"]');
              if (tr) { [].forEach.call(tr.querySelectorAll('.mk-fc'), function (td) { td.remove(); }); tr.insertAdjacentHTML('beforeend', freightCells(f)); }
            });
          } finally { setBusy(false); }
        }
        var left = [], fgs = [];
        todo.forEach(function (o) {
          var a = leftOf(o, 'b').filter(function (t) { return sec !== 'r' || t !== LOOK; }), f = o.fg;
          if (a.length) left.push(esc(o.customer) + ' ' + esc(o.no) + '：' + a.join('、'));
          if (freightBad(f) && fgs.indexOf(f) < 0) { fgs.push(f); left.push(esc(f.names.join(' ＋ ')) + '：運費目前 ' + fmt(f.cur) + '，應該 ' + fmt(f.want)); } // 同一組只講一次
        });
        go.dataset.armed = '1'; go.style.background = '#c62828';
        go.textContent = '確定把 ' + todo.length + ' 張改成已送達？再按一次執行（改了就不能退回）';
        var un = 0; // 紅色區：還沒按「有錯／正常」的異常，提醒一下，不擋
        if (sec === 'r') todo.forEach(function (o) { o.flags.forEach(function (f) { if (f.item) f.item.flags.forEach(function (x) { if (!x.done && !x.must) un++; }); }); });
        msg.innerHTML = (left.length ? '<div style="color:#b71c1c"><b>⚠ 還有事沒處理，確定要送達嗎？</b><br>' + left.join('<br>') + '</div>' : '') +
          (un ? '<div style="color:#8a5a00">裡面有 ' + un + ' 項異常沒有按「有錯」或「正常」，都看過了再按。</div>' : '');
      };
    });
  }
  window.__MK_MC_RENDER = function () { render(); }; // 維護者除錯用

  /* 測試用：window.__MK_MC_DATE 可指定到貨日 */
  if (window.__MK_MC_DATE) { DATE = window.__MK_MC_DATE; }
  /* 測試用：只拿規則函式出來測，不跑流程 */
  if (window.__MK_MC_TEST) { box.remove(); window.__MK_MC_TEST({ asksDelivery: asksDelivery, pickupOf: pickupOf, buildFreight: buildFreight, netFee: netFee, checkItem: checkItem, batchState: batchState, readFreight: readFreight, freightJoin: FREIGHT_JOIN }); return; }
  run();
})();

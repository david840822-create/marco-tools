/* 馬可小幫手：月結文件（GitHub 上的 bill-docs.js）
 * 帳單生成之後用：一次印好每一家的 帳單＋明細（A4，同一家連在一起）、農民收據和 A5 正本（A5）、信封，並產生給客人的電子檔（一個 Excel，裡面有帳單和明細）。
 *   1. 讀「帳單管理 → 一般帳單」這個月出的帳單。
 *   2. 帳務系統「客戶資料」的勾選欄決定每家要哪些文件（價格網路程式 ?action=billing），畫面上可以臨時改，不會寫回去。
 *   3. 用帳單的客戶＋下單期間抓訂單；張數、金額跟帳單一樣才會印，不一樣就到帳單內頁照訂單 ID 重對，還是不一樣就不印。
 *   4. 「3 檢查送出」：該送帳單的每一家，開了沒、送到沒；司機在群組回報後，會計一車按一次。過期沒送的變紅字，小幫手選單也會提醒。
 * 跟「會計月結」的第 1 步（bill.js）看起來是同一個視窗，上面三個步驟可以切換。
 * 只讀不改：不生成帳單、不寄信、不改訂單。給客人的東西不放內部備註、一般價、客戶等級。
 * 這個專案是公開的：不寫客戶資料、信箱、帳號。
 */
(async function () {
  var PRICE_API = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  var KEY_STORE = 'mk-price-key', LS_ORDER = 'defaultOrderFilterData', LS_BILL = 'bill-filter', LS_DONE = 'mk-bill-printed', LS_FARM = 'mk-farmer', LS_WAIT = 'mk-env-wait', LS_SEQ = 'mk-bill-seq2', LS_SENT = 'mk-bill-sent', LS_LATE = 'mk-bill-late', LS_AREA = 'mk-area', ENV_MAX = 10; // ENV_MAX：後方進紙槽一次最多放幾個信封（Epson 同類機型的上限）
  /* 信封每次買的尺寸不一樣（2026-12-25 會計說的）：量了再填，記在這台電腦，單位公分。
   * 大小信封 2026-12-26 合成一種（會計說的），自己填尺寸，紙張怎麼送由程式判斷。印表機吃不下的（短邊超過 21.5 或長邊超過 35.5 公分）改印地址貼紙。 */
  var LS_ENV = 'mk-env-cm', LS_SET = 'mk-print-set', ENVS = { env: '信封' };
  if (!/super-marco\.com$/.test(location.hostname)) { alert('請在馬可供應商後台的頁面上使用。'); return; }
  var cs = document.currentScript && document.currentScript.src;
  var BASE = window.__MK_BASE || (cs ? cs.replace(/[^\/]*(\?.*)?$/, '') : 'https://david840822-create.github.io/marco-tools/');

  /* ---------- 小工具 ---------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { d = new Date(d); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function yuan(c) { return Math.round((Number(c) || 0)) / 100; } // 後台金額單位是分
  function money(n) { return (Math.round(n * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 }); }
  function norm(s) { return String(s || '').normalize('NFKC').replace(/[\s⭐★☆]/g, '').toLowerCase(); }
  async function waitFor(fn, timeout, step) { // 切到背後時計時器會變慢，用「有在跑的時間」算逾時
    step = step || 250; timeout = timeout || 15000;
    for (var used = 0, last = Date.now(); used < timeout;) {
      if (!document.body.contains(box)) throw new Error('已關閉'); // 視窗關掉或重開，舊的要停下來並還原篩選
      var r = null; try { r = fn(); } catch (e) { r = null; }
      if (r) return r;
      await sleep(step);
      var n = Date.now(); used += Math.min(n - last, Math.max(step * 4, 1000)); last = n;
    }
    return null;
  }
  function steady(read, times) {
    var last = null, same = 0;
    return function () { var v = read(); if (v && v === last) same++; else same = 0; last = v; return v && same >= (times || 3) ? v : null; };
  }
  function openFrame(url) {
    var f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1400px;height:1000px;visibility:hidden;';
    f.src = url; document.body.appendChild(f); return f;
  }
  function mouse(el, t) { var w = el.ownerDocument.defaultView; el.dispatchEvent(new w.MouseEvent(t, { bubbles: true, cancelable: true, view: w, button: 0 })); }
  function fiber(doc, pick) { // 從表格第一列往上找 React 資料；新舊兩份都看
    var tr = [].find.call(doc.querySelectorAll('table tbody tr'), function (t) { return /NT\$/.test(t.innerText); });
    var k = tr && Object.keys(tr).find(function (x) { return x.indexOf('__reactFiber') === 0; }), map = {}, hit = false;
    for (var i = 0, f = k && tr[k]; i < 60 && f && !hit; i++, f = f.return) [f.alternate, f].forEach(function (n) {
      var l = n && n.memoizedProps && pick(n.memoizedProps);
      if (Array.isArray(l) && l.length && l[0] && l[0].id != null) { hit = true; l.forEach(function (x) { map[String(x.id)] = x; }); }
    });
    return map;
  }
  function listOf(doc) { return fiber(doc, function (p) { return p.tableData && p.tableData.list; }); }
  function nextBtn(doc) { return [].find.call(doc.querySelectorAll('button'), function (b) { return /下一頁|next page/i.test(b.getAttribute('aria-label') || '') && !b.disabled; }); }
  async function size100(doc, n) {
    var lab = [].find.call(doc.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); });
    var ps = lab && lab.parentElement.querySelector('[role=button]');
    if (!ps || ps.innerText.trim() === '100') return;
    mouse(ps, 'mousedown');
    var opt = await waitFor(function () { return [].find.call(doc.querySelectorAll('li,[role=option]'), function (o) { return o.textContent.trim() === '100'; }); }, 5000);
    if (!opt) return;
    opt.click();
    await waitFor(function () { return doc.querySelectorAll('table tbody tr').length >= Math.min(n, 100); }, 20000);
  }
  /* 翻頁讀完；stop(這一頁) 回 true 就不再往下 */
  async function readPages(doc, read, stop, tell) {
    var out = {};
    for (var page = 1; page <= 200; page++) {
      var ok = await waitFor(steady(function () {
        var ks = Object.keys(read(doc));
        return ks.length && (page === 1 || ks.some(function (k) { return !out[k]; })) ? ks.sort().join() : null;
      }, 2), 90000);
      if (!ok) { if (page === 1) return out; throw new Error('翻頁讀到一半停住了，請再試一次'); }
      var m = read(doc); Object.keys(m).forEach(function (k) { out[k] = m[k]; });
      if (tell) tell(Object.keys(out).length);
      if (stop && stop(m)) break;
      var nx = nextBtn(doc); if (!nx) break;
      nx.click(); await sleep(400);
    }
    return out;
  }
  async function withLs(key, val, fn) { // 後台把篩選條件存在 localStorage，用完還原
    var prev = localStorage.getItem(key);
    function back() { if (prev == null) localStorage.removeItem(key); else localStorage.setItem(key, prev); }
    window.addEventListener('pagehide', back);
    try { if (val == null) localStorage.removeItem(key); else localStorage.setItem(key, val); return await fn(); }
    finally { window.removeEventListener('pagehide', back); back(); }
  }

  /* ---------- 讀資料 ---------- */
  /* 這個月出的帳單＝當月 16 日～下個月 15 日生成的（跟「會計月結帳單」每月 15 日以前做上個月同一個界線） */
  function windowOf(month) { var y = +month.slice(0, 4), m = +month.slice(5, 7); return { from: new Date(y, m - 1, 16), to: new Date(y, m, 16) }; }
  async function readBills(month) {
    var w = windowOf(month);
    return withLs(LS_BILL, null, async function () {
      var f = openFrame('/bill/own');
      try {
        var ok = await waitFor(steady(function () { return Object.keys(listOf(f.contentDocument)).sort().join(); }, 4), 60000);
        if (!ok) throw new Error('打不開「一般帳單」，請重新整理後台再試一次');
        await size100(f.contentDocument, 100);
        // 後台慢的時候改成 100 張還沒換好就會漏讀；等到真的有 100 張，或已經沒有下一頁
        if (!await waitFor(steady(function () { var d = f.contentDocument, n = Object.keys(listOf(d)).length; return n >= 100 || (n && !nextBtn(d)) ? String(n) : null; }, 3), 90000)) throw new Error('後台太慢，帳單沒有讀完整，請再按一次');
        var all = await readPages(f.contentDocument, listOf, function (m) { return Object.keys(m).some(function (k) { return new Date(m[k].createAt) < w.from; }); }, function (n) { status('讀取帳單…（' + n + '）'); });
        var list = Object.keys(all).map(function (k) { return all[k]; });
        if (list.some(function (b) { return !b.billNo || !b.buyerId || !b.fromDate || b.amount == null; })) throw new Error('後台改版，讀不到帳單資料，請找維護的人');
        return list.filter(function (b) { var t = new Date(b.createAt); return b.billStatus !== 'Invalid' && t >= w.from && t < w.to; });
      } finally { f.remove(); }
    });
  }
  async function readCustomers() {
    if (window.__MK_BILL_CUSTOMERS) return window.__MK_BILL_CUSTOMERS; // 測試用
    var key = localStorage.getItem(KEY_STORE) || '';
    if (!key) { key = (prompt('這台電腦還沒有價格密碼（跟「更新批次價格」同一個），請輸入：') || '').trim(); if (!key) throw new Error('沒有密碼'); }
    var j = await (await fetch(PRICE_API + '?action=billing&key=' + encodeURIComponent(key) + '&t=' + Date.now(), { redirect: 'follow' })).json();
    if (!j || !j.ok) { if (j && j.badKey) localStorage.removeItem(KEY_STORE); throw new Error((j && j.error) || '讀不到'); }
    if (!Array.isArray(j.customers)) throw new Error('價格網路程式還是舊版');
    localStorage.setItem(KEY_STORE, key);
    return j.customers;
  }
  var NOPRICE = null, TEL = '', TAG = '';
  async function loadNoPrice() { // 預算制客戶的名單只放在 print.js 一個地方
    if (NOPRICE) return;
    var s = window.__MK_PRINT_SRC || await (await fetch(BASE + 'print.js?t=' + Date.now())).text(), m = /var NO_PRICE = \[([^\]]*)\]/.exec(s);
    if (!m) throw new Error('讀不到「不印價格」的客戶名單，先不產生明細');
    TEL = (/var COMPANY = \{[^}]*phone: '([^']*)'/.exec(s) || [])[1] || ''; // 公司電話也只放在 print.js
    NOPRICE = m[1].split(',').map(function (x) { return norm(x.replace(/^\s*'|'\s*$/g, '')); }).filter(Boolean);
  }
  function hidePrice(name) { var n = norm(name); return !/私人|另購/.test(n) && NOPRICE.some(function (x) { return n.indexOf(x) >= 0; }); }
  /* 只抓勾選的客戶、帳單涵蓋的下單期間 */
  async function readOrders(bills) {
    var ids = bills.map(function (b) { return b.buyerId; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
    var from = bills.map(function (b) { return ymd(b.fromDate); }).sort()[0], to = bills.map(function (b) { return ymd(b.toDate); }).sort().pop();
    var end = new Date(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8) + 1); // 下單日篩選不含結束那天（2026-12-24 實測），要多給一天
    var cond = { condition: { page: 1, size: 100, keywords: '', buyerIds: [], buyers: ids.map(function (id) { return { id: id, name: '', email: '', number: null }; }), districtIds: [], deliverDate: {}, orderDate: { from: from.replace(/-/g, '/'), to: ymd(end).replace(/-/g, '/') }, deliverTime: [], billedStatus: [] }, status: 'total', orderBy: 'orderDate', selectedIds: [] };
    return withLs(LS_ORDER, JSON.stringify(cond), async function () {
      var f = openFrame('/order/own');
      try {
        function good() { // 列出來的都是勾選的客戶、都在期間內，才算篩選成功
          var m = listOf(f.contentDocument), ks = Object.keys(m);
          return ks.length && ks.every(function (k) { var d = ymd(m[k].createAt); return ids.indexOf(m[k].buyerId) >= 0 && d >= from && d <= to; }) ? ks.sort().join() : null;
        }
        if (!await waitFor(steady(good, 4), 60000)) throw new Error('訂單篩選沒成功，請再按一次');
        await size100(f.contentDocument, 100);
        var tab = [].find.call(f.contentDocument.querySelectorAll('button'), function (b) { return /^全部\(\d+\)$/.test(b.innerText.replace(/\s/g, '')); });
        var total = tab ? +/\((\d+)\)/.exec(tab.innerText)[1] : 0;
        var got = await readPages(f.contentDocument, listOf, null, function (n) { status(TAG + '讀取訂單明細…（' + n + '／' + total + ' 張）\n這個分頁不要關、不要切走。'); });
        if (!total || Object.keys(got).length < total) throw new Error('訂單沒有讀完整（' + Object.keys(got).length + '／' + total + '），請再按一次');
        return got;
      } finally { f.remove(); }
    });
  }
  async function billOrderIds(b) { // 帳單內頁列出的訂單 ID，最準但慢，只有對不起來才用；後台慢的時候會只讀到第一頁，少了就再讀一次
    var r = await billOrderIds1(b); return r.length && r.length < b.orderCount ? billOrderIds1(b) : r;
  }
  async function billOrderIds1(b) {
    var f = openFrame('/bill/detail/' + b.id);
    function rd(doc) { return fiber(doc, function (p) { return Array.isArray(p.data) && p.data[0] && p.data[0].orderNumAlias ? p.data : null; }); }
    try {
      if (!await waitFor(steady(function () { return Object.keys(rd(f.contentDocument)).join(); }, 3), 120000)) return [];
      if (b.orderCount > 10) await waitFor(function () { return [].find.call(f.contentDocument.querySelectorAll('p'), function (e) { return /每頁顯示筆數/.test(e.textContent); }); }, 15000); // 換頁的按鈕比表格晚出現
      await size100(f.contentDocument, Math.min(b.orderCount || 1, 100));
      return Object.keys(await readPages(f.contentDocument, rd));
    } finally { f.remove(); }
  }
  /* 帳單 ↔ 訂單：張數和金額都一樣才算對上 */
  function same(b, l) { return l.length === b.orderCount && Math.abs(l.reduce(function (s, o) { return s + o.amount; }, 0) - (Number(b.roundAmount) || 0) - b.amount) < 60; }
  async function attach(bills, all) {
    var list = Object.keys(all).map(function (k) { return all[k]; });
    for (var i = 0; i < bills.length; i++) {
      var b = bills[i], a = new Date(b.fromDate), z = new Date(b.toDate);
      var l = list.filter(function (o) { var t = new Date(o.createAt); return o.buyerId === b.buyerId && o.billed && !/cancel/i.test(o.orderStatus) && t >= a && t <= z && (!b.purchasingDepartmentId || o.purchasingDepartmentId === b.purchasingDepartmentId); });
      if (!same(b, l)) { // 期間跟別張帳單重疊：馬可開帳單時會同時更新那幾張訂單，用這個時間分。張數和金額都一樣才算
        var bt = +new Date(b.createAt), l2 = l.filter(function (o) { return Math.abs(new Date(o.updateAt) - bt) < 60000; }); if (same(b, l2)) l = l2;
      }
      if (!same(b, l) && !EARLY) {
        status('核對 ' + nameOf(b) + ' 的訂單…（馬可打開這張帳單比較慢，最久等 2 分鐘）');
        var ids = await billOrderIds(b); l = list.filter(function (o) { return ids.indexOf(String(o.id)) >= 0; });
      }
      b._l = 1; b._o = l.sort(function (x, y) { return new Date(x.deliverDate) - new Date(y.deliverDate) || x.id - y.id; });
      b._err = !same(b, l) && !EARLY ? '訂單跟帳單對不起來（帳單 ' + b.orderCount + ' 張 ' + money(yuan(b.amount)) + '，找到 ' + l.length + ' 張），沒有印' : '';
      if (!b._err) learnArea(b);
    }
  }
  function nameOf(b) { return String(b.buyerAbbrName || (b.buyer && (b.buyer.abbrName || b.buyer.name)) || '').trim(); }
  /* 寄帳單用聯絡地址（跟馬可帳單一樣），不是送貨地址。資料裡縣市只有代碼，
   * 用「送貨地址剛好就是聯絡地址」的訂單學出代碼對應的縣市；學不到就在表格提醒。 */
  var AREA = {}; try { AREA = JSON.parse(localStorage.getItem(LS_AREA)) || {}; } catch (e) {} // 學過的縣市記在這台電腦，只印少數幾家時也查得到
  function areaKey(s) { return s.contactAddressCityId && s.contactAddressDistrictId ? s.contactAddressCityId + '-' + s.contactAddressDistrictId : ''; } // 沒有代碼就不要學，會套到別家
  function learnArea(b) {
    var s = b.buyer || {}, d = String(s.contactAddressDetail || '').trim();
    if (d && areaKey(s)) b._o.forEach(function (o) { var a = String(o.deliverAddress || ''), i = a.indexOf(d), p = i > 0 ? a.slice(0, i).trim() : ''; if (/^\d{0,6}.{1,2}[縣市].{1,3}[區鄉鎮市]$/.test(p)) { var v = AREA[areaKey(s)] = AREA[areaKey(s)] || {}, w = v[plain(p)] = v[plain(p)] || { t: p, u: [] }; if (w.u.indexOf(b.buyerId) < 0 && w.u.length < 5) w.u.push(b.buyerId); } });
    try { localStorage.setItem(LS_AREA, JSON.stringify(AREA)); } catch (e) {}
  }
  function plain(t) { return noZip(t).replace(/台/g, '臺').replace(/\s/g, ''); } // 有沒有郵遞區號、台或臺，都算同一個地方
  function areaOf(s) { // 同一個代碼學到兩個不同的縣市（剛好路名一樣）：幾家客人都這樣寫的才算，一樣多就不用，改提醒手寫
    var v = AREA[areaKey(s)] || {}, l = Object.keys(v).sort(function (a, b) { return v[b].u.length - v[a].u.length; });
    return !l.length || (l[1] && v[l[1]].u.length === v[l[0]].u.length) ? '' : v[l[0]].t;
  }
  function addrOf(b) {
    var s = b.buyer || {}, d = String(s.contactAddressDetail || '').trim();
    if (!d) return (b._o && b._o.length ? b._o[b._o.length - 1].deliverAddress : '') || '';
    return /^\d{0,6}.{1,2}[縣市]/.test(d) ? d : (areaKey(s) ? areaOf(s) : '') + d;
  }
  /* 客戶資料的備註寫「要寄○○縣市…號」→ 信封改印那個地址（帳單上的地址照馬可，不變） */
  function memoAddr(b) { var m = /寄(?:到|至|去|給)?[\s:：]*((?:\d{3,6}\s*)?[^\d\s,，、。;；]{1,2}[縣市][^,，、。;；\s]*號(?:[^,，、。;；\s]*樓(?:之\d+)?)?)/.exec(b._c && b._c.memo || ''); return m ? m[1] : ''; }
  function mailOf(b) { return memoAddr(b) || addrOf(b); }
  /* ---------- 車號：馬可客戶資料的「配送路線」（2026-12-31 擁有者：信封一定要有車號） ----------
   * 帳單裡的客戶資料只有代號；代號對車號用馬可「客戶列表」篩每一車核對過。沒設或沒看過的代號一律「車號？」，不要猜。 */
  var ROUTE = { 10: '1車', 11: '2車', 12: '3車', 13: '4車', 14: '5車', 17: '自取' };
  function carOf(b) { return memoAddr(b) || /要寄|郵寄/.test(b._c && b._c.memo || '') ? '郵寄' : ROUTE[(b.buyer || {}).deliveryRouteId] || (/自取/.test(nameOf(b)) ? '自取' : '車號？'); }
  function carRank(c) { return /^\d/.test(c) ? parseInt(c, 10) : c === '自取' ? 90 : c === '郵寄' ? 91 : 99; }
  /* ---------- 第幾份：先排車號，同一車裡面再排客人；帳單、信封兩疊都照同一個順序 ----------
   * 同一車照「客戶資料」的順序（優先的在前）排號，記在這台電腦；之後新的客人接在那一車後面，已經有號碼的不變。換車的排到新的那一車最後。
   * 第幾份只出現在畫面和每車清單，給客人的紙和信封不印（2026-12-28 擁有者）；信封只印車號 */
  function seqKey(b) { return 'u' + b.buyerId; } // 只看馬可的客戶編號：改名、客戶資料讀不到，號碼都不能變
  function seqs() { try { return JSON.parse(localStorage.getItem(LS_SEQ)) || {}; } catch (e) { return {}; } }
  function numberAll(l, month) {
    var all = seqs(), q = all[month] || [], at = {}; q.forEach(function (x) { at[x.k] = x; });
    var now = {}; L.concat(l).forEach(function (b) { var k = seqKey(b); if (!now[k] || new Date(now[k].createAt) < new Date(b.createAt)) now[k] = b; }); // 同一家好幾張帳單，照最新那一張的路線
    L.concat(l).forEach(function (b) { var x = at[seqKey(b)]; b._car = NOCUST && x ? x.c : carOf(now[seqKey(b)]); }); // 客戶資料讀不到就不知道誰要郵寄，照之前記的
    function next(c) { return q.reduce(function (m, x) { return x.c === c ? Math.max(m, x.i) : m; }, 0) + 1; }
    l.slice().sort(function (a, b) {
      return (b._c && b._c.first ? 1 : 0) - (a._c && a._c.first ? 1 : 0) || (a._c ? a._c._i : 1e6) - (b._c ? b._c._i : 1e6) || a.buyerId - b.buyerId;
    }).forEach(function (b) {
      var k = seqKey(b), x = at[k];
      if (!x) q.push(at[k] = { k: k, n: nameOf(b), c: b._car, i: next(b._car) });
      else if (x.c !== b._car) { x.i = next(b._car); x.c = b._car; }
    });
    if (q.length) {
      all[month] = q; Object.keys(all).sort().slice(0, -12).forEach(function (m) { if (m !== month) delete all[m]; });
      try { localStorage.setItem(LS_SEQ, JSON.stringify(all)); } catch (e) { throw new Error('這台電腦的瀏覽器空間滿了，記不住順序，先不要印，請跟老闆說'); }
    }
    L.concat(l).forEach(function (b) { var x = at[seqKey(b)]; b._n = x && x.i; });
  }
  function group(b) { return b._car + '|' + Math.ceil(b._n / ENV_MAX); } // 信封一批＝同一車、同一組 10 份
  function byNo(a, b) { return carRank(a._car) - carRank(b._car) || (a._n || 1e6) - (b._n || 1e6); }
  /* 先印的信封：用上個月帳單的地址。名稱、收件人、地址有一個不一樣，記號就不一樣，開帳單後會提醒重印 */
  function earlyId(b, month) {
    var s = b.buyer || {}, f = sender(b);
    return 'early:' + month + ':' + seqKey(b) + ':' + hash([nameOf(b), b.buyerContactName, memoAddr(b), s.contactAddressDetail, areaKey(s), f.name, f.addr, carOf(b)].map(function (x) { return String(x || '').trim(); }).join('|'));
  }
  function hash(t) { for (var i = 0, h = 5381; i < t.length; i++) h = (h * 33 ^ t.charCodeAt(i)) >>> 0; return h.toString(36); }
  function mailTag(b) { return addrBad(b) ? 'a!' : 'a' + hash(plain(mailOf(b))); } // 先印的時候信封上實際印的地址；a!＝沒有縣市
  function earlyState(b, month, dn) { // 1＝先印好了；-1＝印過但地址或名稱變了
    var id = earlyId(b, month), pre = id.slice(0, id.lastIndexOf(':') + 1); if ((dn[id] || []).indexOf('env') >= 0) return 1;
    var had = Object.keys(dn).some(function (k) { return k.indexOf(pre) === 0 && dn[k].indexOf('env') >= 0; });
    return !had ? 0 : NOCUST ? 1 : -1; // 客戶資料讀不到就沒辦法比對，先當作印好，畫面上另外提醒
  }
  function addrBad(b) { return !/^\d{0,6}\s*.{1,2}[縣市].{1,3}[區鄉鎮市]/.test(mailOf(b)); } // 只看有沒有「市」字，會被路名裡的「市」騙過

  /* ---------- 文件內容 ---------- */
  function capital(n) { // 國字大寫金額
    var D = '零壹貳參肆伍陸柒捌玖', U = ['', '拾', '佰', '仟'], B = ['', '萬', '億'], out = '', zero = false;
    n = Math.round(n); if (n <= 0) return '零';
    var g = []; while (n) { g.push(n % 10000); n = Math.floor(n / 10000); }
    for (var i = g.length - 1; i >= 0; i--) {
      if (!g[i]) { zero = !!out; continue; }
      if (out && g[i] < 1000) zero = true;
      for (var k = 3, on = false; k >= 0; k--) {
        var d = Math.floor(g[i] / Math.pow(10, k)) % 10;
        if (d) { if (zero) out += '零'; zero = false; on = true; out += D[d] + U[k]; } else if (on) zero = true;
      }
      out += B[i]; zero = false;
    }
    return out;
  }
  function periodText(b) { var d = b._o.map(function (o) { return ymd(o.deliverDate); }).sort(); return d[0].replace(/-/g, '/') + '～' + d[d.length - 1].replace(/-/g, '/'); }
  /* 統編不印給客人（2026-12-28 擁有者：怕客人叫我們開發票），帳單、電子檔都不要再加回來 */
  function sup(b) { var s = b.supplier || {}; return { name: s.name || s.abbrName || '', addr: typeof s.address === 'string' ? s.address : '', tel: TEL }; }
  function hBill(b) {
    var s = sup(b), g = b._o.reduce(function (t, o) { return t + o.amount - (Number(o.freightAmount) || 0) + (Number(o.derateAmount) || 0); }, 0);
    var fr = b._o.reduce(function (t, o) { return t + (Number(o.freightAmount) || 0); }, 0), de = b._o.reduce(function (t, o) { return t + (Number(o.derateAmount) || 0); }, 0);
    return '<section class="pg bl"><div class="hd"><h1>' + esc(s.name) + '　帳單</h1><div>帳單編號 ' + esc(b.billNo) + '</div></div>' +
      '<div class="to"><b>' + esc(nameOf(b)) + '</b><div>' + esc([b.buyerContactName, b.buyer && b.buyer.contactPhone].filter(Boolean).join('　')) + '<br>' + esc(addrOf(b)) + '</div></div>' +
      '<div class="sum"><div><small>應付金額</small><b>NT$ ' + money(yuan(b.amount)) + '</b></div><div><small>付款期限</small><b>' + ymd(b.settleDate).replace(/-/g, '/') + '</b></div><div><small>送貨期間</small><span>' + periodText(b) + '</span></div><div><small>送貨</small><span>' + b._o.length + ' 次</span></div></div>' +
      '<table><thead><tr><th>送貨日期</th><th>訂單編號</th><th class="r">貨款</th><th class="r">運費</th><th class="r">優惠</th><th class="r">金額</th></tr></thead><tbody>' +
      b._o.map(function (o) { var f = Number(o.freightAmount) || 0, d = Number(o.derateAmount) || 0; return '<tr><td>' + ymd(o.deliverDate).replace(/-/g, '/') + '</td><td>' + esc(o.orderNumAlias) + '</td><td class="r">' + money(yuan(o.amount - f + d)) + '</td><td class="r">' + (f ? money(yuan(f)) : '') + '</td><td class="r">' + (d ? '-' + money(yuan(d)) : '') + '</td><td class="r">' + money(yuan(o.amount)) + '</td></tr>'; }).join('') +
      '<tr class="tt"><td colspan="2">合計' + (Number(b.roundAmount) ? '（抹零／折讓 ' + money(yuan(b.roundAmount)) + '）' : '') + '</td><td class="r">' + money(yuan(g)) + '</td><td class="r">' + money(yuan(fr)) + '</td><td class="r">' + (de ? '-' + money(yuan(de)) : '') + '</td><td class="r">' + money(yuan(b.amount)) + '</td></tr></tbody></table>' +
      '<div class="ft">' + esc([s.name, s.addr, s.tel].filter(Boolean).join('　')) + '</div></section>';
  }
  /* 帳單＋農民收據印在同一張 A4：上半帳單、下半農民收據，中間裁開，兩張都是 A5 大小（2026-12-31 擁有者：兩次列印合成一次）。
   * 上半最多放 HALF_MAX 次送貨；更多的帳單自己印整張 A4，農民收據另外一張。 */
  var HALF_MAX = 32; // 一欄最多 16 列，再多會碰到頁尾
  function hHalf(b) {
    var s = sup(b), fr = 0, de = 0, g = 0, n = b._o.length, per = n > 16 ? Math.ceil(n / 2) : n;
    b._o.forEach(function (o) { var f = Number(o.freightAmount) || 0, d = Number(o.derateAmount) || 0; fr += f; de += d; g += o.amount - f + d; });
    function tb(l) {
      return '<table><thead><tr><th>送貨日期</th><th>訂單編號</th><th class="r">貨款</th>' + (fr ? '<th class="r">運費</th>' : '') + (de ? '<th class="r">優惠</th>' : '') + '<th class="r">金額</th></tr></thead><tbody>' + l.map(function (o) {
        var f = Number(o.freightAmount) || 0, d = Number(o.derateAmount) || 0;
        return '<tr><td>' + ymd(o.deliverDate).slice(5).replace('-', '/') + '</td><td>' + esc(o.orderNumAlias) + '</td><td class="r">' + money(yuan(o.amount - f + d)) + '</td>' + (fr ? '<td class="r">' + (f ? money(yuan(f)) : '') + '</td>' : '') + (de ? '<td class="r">' + (d ? '-' + money(yuan(d)) : '') + '</td>' : '') + '<td class="r">' + money(yuan(o.amount)) + '</td></tr>';
      }).join('') + '</tbody></table>';
    }
    return '<div class="hf"><div class="hd"><h1>' + esc(s.name) + '　帳單</h1><div>帳單編號 ' + esc(b.billNo) + '</div></div>' +
      '<div class="to"><b>' + esc(nameOf(b)) + '</b><div>' + esc([b.buyerContactName, b.buyer && b.buyer.contactPhone].filter(Boolean).join('　')) + '<br>' + esc(addrOf(b)) + '</div></div>' +
      '<div class="sum"><div><small>應付金額</small><b>NT$ ' + money(yuan(b.amount)) + '</b></div><div><small>付款期限</small><b>' + ymd(b.settleDate).replace(/-/g, '/') + '</b></div><div><small>送貨期間</small><span>' + periodText(b) + '</span></div><div><small>送貨</small><span>' + n + ' 次</span></div></div>' +
      '<div class="tw">' + tb(b._o.slice(0, per)) + (n > per ? tb(b._o.slice(per)) : '') + '</div>' +
      '<div class="ttl">貨款 ' + money(yuan(g)) + (fr ? '　運費 ' + money(yuan(fr)) : '') + (de ? '　優惠 -' + money(yuan(de)) : '') + (Number(b.roundAmount) ? '　抹零／折讓 ' + money(yuan(b.roundAmount)) : '') + '　<b>合計 NT$ ' + money(yuan(b.amount)) + '</b></div>' +
      '<div class="ft">' + esc([s.name, s.addr, s.tel].filter(Boolean).join('　')) + '</div></div>';
  }
  function hPaper(b) { // 一家要的紙：帳單、農民收據、明細，照這個順序
    var f = b._d.farm ? hFarmer(farm(), yuan(b.amount), MONTH) : '', both = b._d.bill && f && b._o.length <= HALF_MAX, cut = '<div class="cut"><span>✂ 裁開</span></div>';
    return (both ? '<section class="pg two">' + hHalf(b) + cut + f + '</section>' : (b._d.bill ? hBill(b) : '') + (f ? '<section class="pg two">' + f + cut + '</section>' : '')) + (b._d.detail ? hDetail(b) : '');
  }
  function hOrder(b, o) {
    var np = hidePrice(nameOf(b)), f = Number(o.freightAmount) || 0, d = Number(o.derateAmount) || 0;
    return '<div class="od"><div class="oh"><b>' + ymd(o.deliverDate).replace(/-/g, '/') + '</b><span>' + esc(o.orderNumAlias) + '</span><span class="nm">' + esc(nameOf(b)) + '</span></div>' +
      (String(o.comment || '').trim() ? '<div class="cm">備註：' + esc(o.comment) + '</div>' : '') +
      '<table><thead><tr><th>品名</th><th class="r">數量</th><th>單位</th>' + (np ? '' : '<th class="r">單價</th><th class="r">金額</th>') + '</tr></thead><tbody>' +
      (o.goods || []).map(function (g) { return '<tr><td>' + esc(g.goodsName || g.name) + '</td><td class="r">' + Number(g.quantity) + '</td><td>' + esc(g.unitName) + '</td>' + (np ? '' : '<td class="r">' + yuan(g.price).toLocaleString('en-US') + '</td><td class="r">' + money(yuan(g.total)) + '</td>') + '</tr>'; }).join('') +
      '</tbody></table>' + (np ? '' : '<div class="ot">' + (f ? '運費 ' + money(yuan(f)) + '　' : '') + (d ? '優惠 -' + money(yuan(d)) + '　' : '') + '<b>合計 NT$ ' + money(yuan(o.amount)) + '</b></div>') + '</div>';
  }
  function hDetail(b) { return '<section class="pg"><div class="hd"><h1>' + esc(nameOf(b)) + '　送貨明細</h1><div>' + periodText(b) + '</div></div><div class="cols">' + b._o.map(function (o) { return hOrder(b, o); }).join('') + '</div></section>'; }
  /* ---------- 農民收據：照會計用的「農民收據_金額自動轉換.xlsx」一格一格排 ----------
   * 收款人（出售人）的姓名、住址、身分證字號、印章圖是個資，不寫進這個公開的專案：按「農民收據的收款人設定」選那個 Excel 帶入，只存在那台電腦。 */
  /*FARM*/
  function monthEnd(month) { var d = new Date(+month.slice(0, 4), +month.slice(5, 7), 0); return [d.getFullYear() - 1911, d.getMonth() + 1, d.getDate()]; }
  function hSeal(w) { // 有印章圖就用圖，沒有就用姓名畫一個橫的紅框章
    if (/^data:image\/(png|jpeg);base64,/.test(w.seal || '')) return '<img class="seal" src="' + esc(w.seal) + '">';
    var n = Array.from(w.name || ''), wd = 50 * Math.max(n.length, 1) + 20;
    return '<svg class="seal" viewBox="0 0 ' + wd + ' 70"><rect x="3" y="3" width="' + (wd - 6) + '" height="64" fill="none" stroke="#e00" stroke-width="6"/><g fill="#e00" font-family="DFKai-SB,BiauKai,標楷體,serif" font-weight="700" font-size="44">' +
      n.map(function (c, i) { return '<text x="' + (35 + 50 * i) + '" y="36" text-anchor="middle" dominant-baseline="central">' + esc(c) + '</text>'; }).join('') + '</g></svg>';
  }
  function hFarmer(f, amount, month) {
    var n = Math.round(amount), d = monthEnd(month);
    function row(h, c) { return '<tr style="height:' + h + 'mm">' + c + '</tr>'; }
    function td(t, cs, x) { return '<td' + (cs > 1 ? ' colspan="' + cs + '"' : '') + (x || '') + '>' + (t || '') + '</td>'; }
    var r = row(7.6, td('農(漁)民出售農(漁)產物收據', 9, ' class="t"')) +
      row(8.1, td('營利事業<br>統一編號', 3) + td('中華民國 ' + d[0] + ' 年 ' + d[1] + ' 月 ' + d[2] + ' 日', 6, ' class="m"')) +
      row(9.2, td('購貨商號名稱', 3) + td('', 3) + td('地址') + td('', 2)) +
      row(7.6, td('品名', 2) + td('數量') + td('單價') + td('金額', 2) + td('購貨商號印章', 3)) +
      row(7.6, td('青菜乙批', 2) + td('') + td('') + td('$' + n.toLocaleString('en-US') + '.00', 2, ' class="m"') + td('', 3, ' rowspan="6"'));
    for (var i = 0; i < 5; i++) r += row(7.6, td('', 2) + td('') + td('') + td('', 2));
    r += row(7.6, td('合計新臺幣(中文大寫)　' + capital(n) + '元整', 9, ' class="l"')) +
      row(7.6, td('此欄由稽征機關填寫', 2, ' rowspan="2"') + td('收入金額', 2) + td('必要費用額', 2) + td('所得稅') + td('稅籍號碼', 2)) + row(11.2, td('', 2) + td('', 2) + td('') + td('', 2)) +
      row(11, td('農(漁)民<br>姓名') + td('蓋章住址', 2) + td('縣市') + td('鄉鎮區<br>街路') + td('村里巷弄') + td('鄰號') + td('國民身分證統一號碼', 2, ' class="s"')) +
      row(10.6, td(hSeal(f), 1, ' class="sl"') + td(esc(f.addr), 6) + td(esc(f.id), 2));
    return '<div class="fm"><table><colgroup>' + [13.4, 9.7, 10.6, 10.5, 8.3, 10.6, 17.2, 11.1, 8.6].map(function (x) { return '<col style="width:' + x + '%">'; }).join('') + '</colgroup><tbody>' + r + '</tbody></table></div>';
  }
  var FARM_CSS = '.fm{font-family:DFKai-SB,BiauKai,標楷體,serif}.fm table{border-collapse:collapse;width:100%;table-layout:fixed}.fm td{border:.4mm solid #000;font-weight:700;text-align:center;vertical-align:middle;padding:0 1mm;font-size:11pt;line-height:1.15}.fm .t{font-size:16pt}.fm .m{font-size:12pt}.fm .s{font-size:10pt}.fm .l{text-align:left;font-size:12pt}.seal{display:block;margin:0 auto;max-width:100%;max-height:9.6mm}.fm .sl{padding:.3mm}';
  /*/FARM*/
  function farm() { try { return JSON.parse(localStorage.getItem(LS_FARM)) || {}; } catch (e) { return {}; } }
  function farmOk() { var f = farm(); return !!(f.name && f.addr && f.id && (f.seal || f.noSeal)); } // 以前設定過、還沒有印章圖的，要再選一次 Excel
  /* 從會計的農民收據 Excel 帶入住址、身分證字號、印章圖。檔案只在這台電腦裡讀，不會傳出去 */
  async function unzip(d) {
    try { return new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); } catch (e) { throw new Error('檔案壞了，請重新存一次再選'); }
  }
  async function readFarmFile(buf) {
    var u = new Uint8Array(buf), v = new DataView(buf), e = u.length - 22, out = {}, D = new TextDecoder();
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('這不是 Excel 檔（.xlsx）');
    for (var i = 0, p = v.getUint32(e + 16, true), n = v.getUint16(e + 10, true); i < n; i++) {
      var nl = v.getUint16(p + 28, true), nm = D.decode(u.subarray(p + 46, p + 46 + nl)), o = v.getUint32(p + 42, true), size = v.getUint32(p + 20, true), how = v.getUint16(p + 10, true);
      if (/^xl\/(sharedStrings\.xml|worksheets\/[^\/]+\.xml|media\/[^\/]+\.(png|jpe?g))$/i.test(nm)) {
        var s = o + 30 + v.getUint16(o + 26, true) + v.getUint16(o + 28, true), d = u.slice(s, s + size);
        out[nm] = how ? await unzip(d) : d;
      }
      p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    var txt = Object.keys(out).filter(function (k) { return /xml$/.test(k); }).map(function (k) { return D.decode(out[k]); }).join('');
    var all = (txt.match(/<(si|is)>[\s\S]*?<\/\1>/g) || []).map(function (x) { return x.replace(/<rPh[\s\S]*?<\/rPh>/g, '').replace(/<[^>]*>/g, '').normalize('NFKC').replace(/\s/g, ''); }), r = { miss: [] }; // 一格一段，格子裡有分段格式的合起來
    r.id = all.filter(function (x) { return idOk(x.toUpperCase()); })[0] || '';
    var ad = all.filter(function (x, i) { return /^.{1,3}[縣市].+\d.*號/.test(x) && all.indexOf(x) === i; }); r.addr = ad.length === 1 ? ad[0] : '';
    if (!r.addr) r.miss.push(ad.length ? '住址（檔案裡有 ' + ad.length + ' 個，請自己打）' : '住址（請自己打）'); if (!r.id) r.miss.push('身分證字號（請自己打）');
    var pic = Object.keys(out).filter(function (k) { return /media/.test(k); });
    if (pic.length === 1 && out[pic[0]].length < 300000) { var b = ''; out[pic[0]].forEach(function (c) { b += String.fromCharCode(c); }); r.seal = 'data:image/' + (/png$/i.test(pic[0]) ? 'png' : 'jpeg') + ';base64,' + btoa(b); }
    else r.miss.push(pic.length > 1 ? '印章（檔案裡有 ' + pic.length + ' 張圖，不知道是哪一張）' : pic.length ? '印章（圖太大）' : '印章（檔案裡沒有圖）');
    if (!r.id && !r.addr && !r.seal) throw new Error('這個檔案裡找不到住址、身分證字號和印章');
    return r;
  }
  /* 信封的寄件人抬頭：客戶資料有寫跟哪一家公司合作（co）就用那一家，沒有就用帳單上的供應商 */
  var CO = { '擎燁': { name: '擎燁有限公司', addr: '臺中市大雅區民生路一段202號' } };
  function sender(b) { return Object.assign({}, sup(b), CO[b._c && b._c.co]); }
  function hEnv(b, x) {
    var s = sender(b), who = String(b.buyerContactName || '').trim(); if (who === '會計') who = '';
    return envBox([s.name, s.addr, s.tel], mailOf(b), nameOf(b), who && norm(who) !== norm(nameOf(b)) ? who + '　啟' : '', x, carTag(b._car)); // 只有帳單上另外有聯絡人的才印「某某　啟」；「會計　啟」和郵遞區號不印（2026-12-28 擁有者）
  }
  function carTag(c) { return c ? '<div class="car">' + esc(c) + '</div>' : ''; } // 左上角大字，一堆信封裡一眼看得出是哪一車
  function noZip(t) { return String(t || '').replace(/^\s*[(（]?[\d０-９]{3}(?:[-－]?[\d０-９]{2,3})?[)）]?\s*(?=(?:[台臺]灣省)?[^\d\s]{1,2}[縣市]|[^\d\s]{1,3}[區鄉鎮市])/, '').trim(); }
  function envBox(from, addr, name, who, x, more) {
    addr = noZip(addr); from = from.map(noZip);
    if (x && x.v) { // 直式信封：地址在右、收件人在紅框裡、寄件人在左下
      return '<section class="env"><div class="ev"><div class="va">' + vt(addr) + '</div><div class="tn vn"><b style="letter-spacing:' + (name.length < 7 ? .45 : name.length < 11 ? .2 : .04) + 'em">' + vt(name) + '</b>' + (who ? '<span>' + vt(who) + '</span>' : '') + '</div><div class="fr vf">' + from.map(function (t) { return /^[\d-]+$/.test(t) ? esc(t) : vt(t); }).join('<br>') + '</div>' + (more || '') + '</div></section>';
    }
    return '<section class="env"><div class="ev">' + (more || '') + '<div class="fr">' + from.map(esc).join('<br>') + '</div><div class="tn"><div>' + esc(addr) + '</div><b>' + esc(name) + '</b>' + (who ? '<div>' + esc(who) + '</div>' : '') + '</div></div></section>';
  }
  function vt(t) { return esc(t).replace(/&#?\w+;|\d+/g, function (n) { return n[0] === '&' ? n : '<span style="' + (n.length < 4 ? 'text-combine-upright:all' : 'text-orientation:upright') + '">' + n + '</span>'; }); } // 直寫時數字站直
  /* ---------- 列印設定（只記在這台電腦） ---------- */
  function setting() { // 2026-12-26 擁有者：只留紙張大小。以前存的位移、字的大小、批數一律不看
    var v = {}, old = {}, e; try { v = JSON.parse(localStorage.getItem(LS_SET)) || {}; } catch (x) {}
    try { old = JSON.parse(localStorage.getItem(LS_ENV)) || {}; } catch (x) {} // 以前只記尺寸的
    e = v.env || (old.env ? { w: old.env[0], h: old.env[1] } : { w: 22, h: 11 });
    return { env: { w: +e.w || 0, h: +e.h || 0, pq: e.pn === 1 ? e.pq : undefined, pn: 1, v: true, dx: 0, dy: 0, pt: 100, flip: false, from: true } }; // 沒有 pn 的是裝「L6580 小信封」那時候的，要重裝一次
  }
  /* 信封直的進紙（短邊先進），所以紙是直的、字轉 90 度。x 的尺寸用公分 */
  function paperOf(x) { // 直式的寬高填反也可以；跟 DL 差 1 公分內一律當 DL 送
    if (x.v && x.w < x.h) x = Object.assign({}, x, { w: x.h, h: x.w });
    return Math.abs(x.w - 22) <= 1 && Math.abs(x.h - 11) <= 1 ? Object.assign({}, x, { w: 22, h: 11 }) : x; }
  function envCss(x0) {
    var x = paperOf(x0), W = Math.round(Math.max(x.w, x.h) * 100) / 10, H = Math.round(Math.min(x.w, x.h) * 100) / 10, r = x.v ? (x.flip ? 'translate(' + H + 'mm,' + W + 'mm) rotate(180deg)' : 'none') : x.w >= x.h ? (x.flip ? 'rotate(-90deg) translateX(-' + W + 'mm)' : 'rotate(90deg) translateY(-' + H + 'mm)') : x.flip ? 'translate(' + H + 'mm,' + W + 'mm) rotate(180deg)' : 'none';
    return '@page{size:' + H + 'mm ' + W + 'mm;margin:0}.env{width:' + H + 'mm;height:' + (W - 0.5) + 'mm;max-width:none!important;padding:0!important;color:#000}.ev{position:absolute;left:0;top:0;transform-origin:0 0;transform:' + r + ';' + evSize(x) + '}' + evText(x);
  }
  function evSize(x) { var a = x.w * 10, b = x.h * 10; if (x.v) { b = Math.max(x.w, x.h) * 10; a = Math.min(x.w, x.h) * 10; } return 'width:' + a + 'mm;height:' + b + 'mm'; }
  function evText(x, a) { // a＝選擇器前綴。字的大小用 em，太長時整塊縮小才不會被切掉
    a = a || ''; var z = x.pt / 100, off = 'margin:' + x.dy + 'mm 0 0 ' + x.dx + 'mm;';
    // 直式的位置照 2026-12-26 擁有者拍的信封量的（紅框：左 34.5%、寬 29%、上 24%、下 92%；左上是郵票和掛號欄，左下角是寄件人郵遞區號，都要避開）
    if (x.v) return a + '.car{position:absolute;left:5%;top:3%;font-size:40pt;font-weight:900;line-height:1.1;white-space:nowrap}' + a + '.va,' + a + '.vn,' + a + '.vf{position:absolute;writing-mode:vertical-rl;line-height:1.25;' + off + '}' + a + '.va{left:64.5%;top:26%;width:21%;height:64%;font-size:' + 21 * z + 'pt;letter-spacing:.12em}' + a + '.vn{left:35.5%;top:27%;width:27%;height:62%;font-size:' + 20 * z + 'pt;display:flex;flex-direction:row;align-items:center;justify-content:space-between}' + a + '.vn b{font-size:1.7em;min-height:0}' + a + '.vn span{white-space:nowrap;flex:none;letter-spacing:.15em}' + a + '.vf{left:4%;top:45%;width:29%;height:45%;font-size:' + 14 * z + 'pt' + (x.from ? '' : ';display:none') + '}';
    return a + '.fr{position:absolute;left:' + (10 + x.dx) + 'mm;top:' + (8 + x.dy) + 'mm;font-size:' + 9 * z + 'pt' + (x.from ? '' : ';display:none') + '}' + a + '.tn{position:absolute;left:calc(36% + ' + x.dx + 'mm);top:calc(40% + ' + x.dy + 'mm);right:6mm;font-size:' + 13 * z + 'pt}' + a + '.tn b{font-size:1.385em}';
  }
  /* 地址或名稱太長：在列印頁自己縮小字，還是放不下的寫在最上面 */
  function fitText() {
    var bad = []; [].forEach.call(document.querySelectorAll('.va,.vn,.vf'), function (t) {
      var f = parseFloat(getComputedStyle(t).fontSize), min = f * 0.45; if (!t.clientWidth) return;
      function over() { return t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1; }
      while (over() && f > min) { f *= 0.95; t.style.fontSize = f + 'px'; }
      var n = t.parentNode.querySelector('b').textContent; var g = document.createRange(), e = t.parentNode.getBoundingClientRect(); g.selectNodeContents(t); var q = g.getBoundingClientRect(); if ((over() || q.left < e.left - 1 || q.right > e.right + 1 || q.top < e.top - 1 || q.bottom > e.bottom + 1) && bad.indexOf(n) < 0) bad.push(n);
    });
    [].forEach.call(document.querySelectorAll('.env'), function (e) {
      if (e.querySelector('.vn')) return;
      var t = e.querySelector('.tn'), ev = e.querySelector('.ev'), lb = getComputedStyle(t).position === 'static', f = parseFloat(getComputedStyle(t).fontSize), min = f * 0.45;
      function over() { return lb ? e.scrollHeight > e.clientHeight + 1 : t.offsetTop + t.scrollHeight > ev.clientHeight - 11 || t.scrollWidth > t.clientWidth + 1; }
      while (over() && f > min) { f *= 0.95; t.style.fontSize = f + 'px'; }
      if (over()) bad.push(t.querySelector('b').textContent);
    });
    if (bad.length) { var d = document.createElement('div'); d.style.cssText = 'color:#c62828;font-weight:700'; d.textContent = '⚠ 字太多，這幾家會被切掉，請把字調小或往左、往上移：' + bad.join('、'); document.getElementById('bar').appendChild(d); }
  }
  function envBad(x) { // 印表機放不進去的尺寸（L6580 驅動程式：短邊 6.4～21.5、長邊至少 12.7 公分）
    if (!(x.w > 0 && x.h > 0)) return '還沒填寬和高';
    var a = Math.min(x.w, x.h), b = Math.max(x.w, x.h);
    return a < 6.4 || b < 12.7 ? '太小，印表機吃不進去（短邊至少 6.4、長邊至少 12.7 公分）' : '';
  }
  var PQ = { env: 'L6580 信封' };
  var CSS = '*{box-sizing:border-box}body{margin:0;font:11pt/1.45 "Noto Sans TC","Microsoft JhengHei",sans-serif;color:#000;background:#fff}h1{font-size:17pt;margin:0}table{width:100%;border-collapse:collapse}th,td{padding:1.1mm 1.5mm;text-align:left;border-bottom:.2mm solid #999}thead{display:table-header-group}tr{break-inside:avoid}.r{text-align:right;font-variant-numeric:tabular-nums}.pg{break-after:page;padding:0 .6mm}.pg:last-child{break-after:auto}' +
    '.hd{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:.5mm solid #000;padding-bottom:2mm;margin-bottom:3mm}.to{display:flex;justify-content:space-between;gap:8mm;margin-bottom:3mm}.to b{font-size:15pt}.to div{text-align:right}.sum{display:flex;gap:10mm;border:.3mm solid #000;padding:2.5mm 4mm;margin-bottom:4mm}.sum small{display:block}.sum b{font-size:15pt}.tt td{font-weight:700;border-top:.4mm solid #000}.ft{margin-top:4mm;font-size:9pt}' +
    '.dv h1{background:#000;color:#fff;padding:2mm 3mm;margin-bottom:3mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}.dv table{margin-top:3mm;font-size:12pt}.dv .no{font-size:15pt;font-weight:700;width:18mm}.dv5 h1{font-size:15pt;padding:1mm 3mm;margin-bottom:1.5mm}.dv5 table{margin-top:1.5mm;font-size:10.5pt}.dv5 .no{font-size:12pt}.dv5 td,.dv5 th{padding:.6mm 1.5mm;line-height:1.25}.dv .who1{max-width:60mm}.dv th,.dv .x,.dv .v{white-space:nowrap}.dv .x{color:#777}.dv .v{font-size:1.25em;line-height:1}.dv5 .who1{white-space:nowrap}.dv5 td:not(.no):not(.who1){font-size:9.5pt}' +
    '.bl tbody td{padding:.4mm 1.5mm;font-size:10.5pt}.cols{columns:2;column-gap:7mm;font-size:9pt}.od{break-inside:avoid;margin-bottom:4mm;border:.2mm solid #666;padding:1.5mm}.od th,.od td{padding:.5mm 1mm}.oh{display:flex;gap:3mm;align-items:baseline}.oh b{font-size:11pt}.nm{display:none}.ot{text-align:right;padding-top:1mm}.cm{font-weight:700}' +
    '.two{padding:0}.hf{height:137mm;position:relative;overflow:hidden}.hf .hd{padding-bottom:1mm;margin-bottom:2mm}.hf h1{font-size:14pt}.hf .to{margin-bottom:2mm;font-size:9.5pt;line-height:1.35}.hf .to b{font-size:14pt}.hf .sum{padding:1.2mm 3mm;margin-bottom:1.5mm;line-height:1.3}.hf .sum b{font-size:14pt}.tw{display:flex;gap:6mm;align-items:flex-start}.hf td,.hf th{padding:.15mm 1mm;font-size:9pt;line-height:1.28;white-space:nowrap}.ttl{text-align:right;font-size:10.5pt;margin-top:1mm}.ttl b{font-size:12pt}.hf .ft{position:absolute;left:0;bottom:0;margin:0}.cut{border-top:.3mm dashed #777;margin:3mm 0 4mm;height:0;text-align:center}.cut span{position:relative;top:-2.6mm;background:#fff;padding:0 2mm;font-size:7.5pt;color:#777}' +
    '.a5 .od{border:0;padding:0;margin:0;break-inside:auto;break-after:page;font-size:11pt}.a5 .od:last-child{break-after:auto}.a5 .nm{display:inline;font-weight:700}.a5 .od td,.a5 .od th{padding:1mm}.env{position:relative;overflow:hidden;break-after:page}.env:last-child{break-after:auto}.fr{position:absolute;left:10mm;top:8mm;font-size:9pt}.tn{position:absolute;left:36%;top:40%;right:8mm;font-size:13pt}.tn b{font-size:18pt}' +
    '#bar{position:sticky;top:0;background:#e8f5e9;border-bottom:2px solid #2e7d4f;padding:10px 16px;font-size:12pt;z-index:9}#bar button{font:700 13pt "Microsoft JhengHei";padding:6px 20px;background:#2e7d4f;color:#fff;border:0;border-radius:6px;cursor:pointer}@media print{#bar{display:none}}@media screen{.pg,.a5 .od,.env{margin:8mm auto;padding:12mm;box-shadow:0 0 6px #aaa;max-width:210mm}}';
  function page(title, tip, rule, body) { return '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + CSS + FARM_CSS + rule + '</style></head><body><div id="bar"><button onclick="print()">列印</button>　' + tip + '</div>' + body + (/class="env"/.test(body) ? '<script>(' + fitText + ')()<\/script>' : '') + '</body></html>'; }

  /* ---------- 給客人的明細 Excel：訂單清單＋訂單內容合成一張 ---------- */
  function sheetRows(b) {
    var np = hidePrice(nameOf(b)), H = ['送貨日期', '訂單編號', '客戶名稱', '收件人', '聯絡電話', '收件地址', '下單備註', '品名', '數量', '單位'].concat(np ? [] : ['單價', '小計', '貨品總價', '運費', '優惠', '訂單金額']), R = [H];
    b._o.forEach(function (o) {
      var f = Number(o.freightAmount) || 0, d = Number(o.derateAmount) || 0;
      (o.goods || []).forEach(function (g, i) { // 訂單層級的金額只寫在第一列，客人自己加總才不會重複
        R.push([ymd(o.deliverDate), String(o.orderNumAlias), nameOf(b), o.deliverName || '', String(o.deliverPhone || ''), o.deliverAddress || '', i ? '' : String(o.comment || ''), g.goodsName || g.name, Number(g.quantity), g.unitName || '']
          .concat(np ? [] : [yuan(g.price), yuan(g.total)].concat(i ? ['', '', '', ''] : [yuan(o.amount - f + d), yuan(f), yuan(d), yuan(o.amount)])));
      });
    });
    if (!np && Number(b.roundAmount)) { var z = H.map(function () { return ''; }); z[0] = '抹零／折讓'; z[15] = -yuan(b.roundAmount); R.push(z); } // 帳單上另外折掉的，寫出來客人加起來才會對
    if (!np) { var t = H.map(function () { return ''; }); t[0] = '帳單合計'; t[15] = yuan(b.amount); R.push(t); }
    return R;
  }
  async function zipTool() {
    var src = window.__MK_PRICE_SRC || await (await fetch(BASE + 'price.js?t=' + Date.now())).text(), T = null, prev = window.__MK_PRICE_TEST;
    window.__MK_PRICE_TEST = function (t) { T = t; };
    try { (0, eval)(src); await waitFor(function () { return T; }, 5000, 50); } finally { if (prev) window.__MK_PRICE_TEST = prev; else delete window.__MK_PRICE_TEST; }
    if (!T || !T.zip) throw new Error('Excel 工具載入失敗'); return T.zip;
  }
  /* 一個 Excel 可以有好幾個分頁。sheets＝[{ name, rows, w:[欄寬], bold:[第幾列], top:凍結列數, filter:標題在第幾列 }]
   * 格子放文字、數字，或 { f:公式, v:先算好的值 }（手機預覽不會重算，所以值一定要先算好）。 */
  function book(zip, sheets) {
    function col(i) { return String.fromCharCode(65 + i); }
    function txt(v) { return esc(String(v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')); }
    var X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', M = 'http://schemas.openxmlformats.org/', R = M + 'officeDocument/2006/relationships', T = 'application/vnd.openxmlformats-officedocument.spreadsheetml.', n = sheets.length;
    function sheet(s) {
      var body = s.rows.map(function (r, i) {
        var st = (s.bold || []).indexOf(i + 1) >= 0 ? ' s="1"' : '';
        return '<row r="' + (i + 1) + '">' + r.map(function (v, j) {
          if (v === '' || v == null) return '';
          var p = '<c r="' + col(j) + (i + 1) + '"' + st;
          if (v.f) return p + (typeof v.v === 'number' ? '' : ' t="str"') + '><f>' + txt(v.f) + '</f><v>' + txt(v.v) + '</v></c>';
          return typeof v === 'number' ? p + '><v>' + v + '</v></c>' : p + ' t="inlineStr"><is><t xml:space="preserve">' + txt(v) + '</t></is></c>';
        }).join('') + '</row>';
      }).join('');
      return '<worksheet xmlns="' + M + 'spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">' + (s.top ? '<pane ySplit="' + s.top + '" topLeftCell="A' + (s.top + 1) + '" activePane="bottomLeft" state="frozen"/>' : '') + '</sheetView></sheetViews><cols>' +
        s.w.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols><sheetData>' + body + '</sheetData>' + (s.filter ? '<autoFilter ref="A' + s.filter + ':' + col(s.w.length - 1) + s.rows.length + '"/>' : '') + '<pageSetup paperSize="9" orientation="' + (s.w.length > 8 ? 'landscape' : 'portrait') + '" fitToWidth="1" fitToHeight="0"/></worksheet>';
    }
    var F = {
      '[Content_Types].xml': '<Types xmlns="' + M + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + T + 'sheet.main+xml"/>' + sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + T + 'worksheet+xml"/>'; }).join('') + '<Override PartName="/xl/styles.xml" ContentType="' + T + 'styles+xml"/></Types>',
      '_rels/.rels': '<Relationships xmlns="' + M + 'package/2006/relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': '<workbook xmlns="' + M + 'spreadsheetml/2006/main" xmlns:r="' + R + '"><sheets>' + sheets.map(function (s, i) { return '<sheet name="' + txt(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets><calcPr fullCalcOnLoad="1"/></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + M + 'package/2006/relationships">' + sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + R + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') + '<Relationship Id="rId' + (n + 1) + '" Type="' + R + '/styles" Target="styles.xml"/></Relationships>',
      'xl/styles.xml': '<styleSheet xmlns="' + M + 'spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="11"/><name val="Microsoft JhengHei"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0" xfId="0"/><xf fontId="1" xfId="0" applyFont="1"/></cellXfs></styleSheet>'
    };
    sheets.forEach(function (s, i) { F['xl/worksheets/sheet' + (i + 1) + '.xml'] = sheet(s); });
    return zip(Object.keys(F).map(function (k) { return { name: k, data: new TextEncoder().encode(X + F[k]) }; }));
  }
  function detailSheet(b) { var r = sheetRows(b); return { name: '送貨明細', rows: r, w: [12, 15, 20, 10, 14, 34, 20, 28, 8, 7, 9, 10, 11, 8, 8, 11].slice(0, r[0].length), bold: r[r.length - 1][0] === '帳單合計' ? [1, r.length] : [1], top: 1, filter: 1 }; }
  function billSheet(b) { // 跟紙本帳單同樣的內容
    var s = sup(b), d = function (x) { return ymd(x).replace(/-/g, '/'); }, t = [0, 0, 0];
    var R = [[s.name + '　帳單'], ['客戶', nameOf(b)], ['帳單編號', String(b.billNo)], ['應付金額', yuan(b.amount)], ['付款期限', d(b.settleDate)], ['送貨期間', periodText(b)], [], ['送貨日期', '訂單編號', '貨款', '運費', '優惠', '金額']];
    b._o.forEach(function (o) { var f = Number(o.freightAmount) || 0, e = Number(o.derateAmount) || 0; t[0] += o.amount - f + e; t[1] += f; t[2] += e; R.push([d(o.deliverDate), String(o.orderNumAlias), yuan(o.amount - f + e), yuan(f) || '', e ? -yuan(e) : '', yuan(o.amount)]); });
    if (Number(b.roundAmount)) R.push(['抹零／折讓', '', '', '', '', -yuan(b.roundAmount)]);
    R.push(['合計', '', yuan(t[0]), yuan(t[1]) || '', t[2] ? -yuan(t[2]) : '', yuan(b.amount)]);
    var bold = [1, 4, 8, R.length]; R.push([], [[s.name, s.addr, s.tel].filter(Boolean).join('　')]);
    return { name: '帳單', rows: R, w: [13, 24, 11, 9, 9, 12], bold: bold };
  }

  /* ---------- 發票要分應稅、免稅的客戶 ----------
   * 哪一家要分：帳務系統「客戶資料」自己那一列的備註有「應稅」或「分稅」，或是另外有一列叫「客戶名稱-稅」（稅額另外記一列的）。
   * 照會計原本那份 Excel 的算法：應稅合計（未稅）× 5% 四捨五入＝稅額；總額＝貨款＋稅額。應稅品項清單在 tax-items.txt（品名|單位）。
   * 品名一樣、只是單位不同的也算應稅。清單沒有、又不是生鮮（馬可分類：蔬菜、菇、辛香料、水果、蛋）的，程式不猜，列出來給會計打勾，打勾後金額自己重算。 */
  var NOCUST = false, FRESH = [2021, 2025, 2027, 2045], TAXED = null;
  function taxKey(s) { return norm(s).replace(/^%/, ''); }
  function splitTax(b) { return !!b._tax; }
  function needTax(b, x, cust) { var m = x && x.memo || '', n = norm(nameOf(b)) + '-稅'; return /應稅|分稅/.test(m) && !/(不用|不要|不必|不需|免)分/.test(m) || cust.some(function (c) { return norm(c.name) === n; }); }
  async function loadTaxed() {
    if (TAXED) return;
    var r = window.__MK_TAX_SRC || await (async function () { var q = await fetch(BASE + 'tax-items.txt?t=' + Date.now()); if (!q.ok) throw new Error('讀不到應稅品項清單，先不做分稅的表'); return q.text(); })(), m = {};
    r.split(/\r?\n/).forEach(function (l) { l = l.trim(); if (l && l[0] !== '#') m[taxKey(l.split('|')[0])] = 1; });
    if (Object.keys(m).length < 50) throw new Error('應稅品項清單不完整，先不做分稅的表');
    TAXED = m;
  }
  function taxSheets(b) {
    var ask = [], at = {}, rows = [], sum = 0, tax = 0, S = '發票金額', Q0 = 17; // 要會計看的品項從第 17 列開始
    function fresh(g) { return FRESH.indexOf(Number(g.categoryId)) >= 0 || /蛋類/.test(g.category && g.category.name || ''); }
    function add(o, name, q, u, p, t, kind) {
      var mark = kind === 'tax' ? '✓' : '';
      if (kind === 'ask') {
        if (!at[name]) { at[name] = Q0 + ask.length; ask.push([name, u, 0, '']); }
        ask[at[name] - Q0][2] += t; mark = { f: "IF('" + S + "'!$E$" + at[name] + '="算應稅","✓","")', v: '' };
      }
      sum += t; if (kind === 'tax') tax += t;
      rows.push([ymd(o.deliverDate), String(o.orderNumAlias), name, q, u, yuan(p), yuan(t), mark]);
    }
    b._o.forEach(function (o) {
      (o.goods || []).forEach(function (g) { var n = String(g.goodsName || g.name || '').trim(); add(o, n, Number(g.quantity), g.unitName || '', g.price, Number(g.total) || 0, TAXED[taxKey(n)] ? 'tax' : fresh(g) || !Number(g.total) ? '' : 'ask'); });
      var f = Number(o.freightAmount) || 0, d = Number(o.derateAmount) || 0; if (f) add(o, '運費', 1, '', f, f, 'ask'); if (d) add(o, '優惠', 1, '', -d, -d, 'ask');
    });
    var rd = -(Number(b.roundAmount) || 0); if (rd) add(b._o[b._o.length - 1], '抹零／折讓', 1, '', rd, rd, 'ask');
    var gap = b.amount - sum; if (Math.abs(gap) >= 100) throw new Error('品項加起來跟帳單金額差 ' + money(yuan(-gap)) + ' 元，沒有做分稅的表');
    if (Math.abs(gap) >= 1) add(b._o[b._o.length - 1], '尾差', 1, '', gap, gap, ''); // 後台四捨五入的零頭，補上才會跟帳單一樣
    ask.forEach(function (a, k) { var d = 'TRIM(D' + (Q0 + k) + ')'; a[2] = yuan(a[2]); a.push({ f: 'IF(' + d + '="","",IF(OR(UPPER(' + d + ')="V",' + d + '="Ｖ",' + d + '="✓"),"算應稅","只認 V，請重打"))', v: '' }); });
    var last = rows.length + 1, all = Math.round(yuan(sum)), tx = Math.round(yuan(tax)), t5 = Math.round(tx * 5 / 100);
    var top = [[nameOf(b) + '　應稅／免稅'], ['送貨期間', periodText(b)], ['帳單編號', String(b.billNo)], [],
      ['貨款合計（未稅）', { f: "ROUND(SUM('送貨明細'!G2:G" + last + '),0)', v: all }],
      ['應稅貨款（未稅）', { f: "ROUND(SUMIFS('送貨明細'!G2:G" + last + ",'送貨明細'!H2:H" + last + ',"✓"),0)', v: tx }],
      ['免稅貨款', { f: 'B5-B6', v: all - tx }], ['稅額 5%', { f: 'ROUND(B6*5%,0)', v: t5 }], ['應收總額', { f: 'B5+B8', v: all + t5 }], [],
      ['要分給基金會的金額', '', '← 沒有就空著'], ['養護中心應收', { f: 'B9-B11', v: all + t5 }], [],
      [ask.length ? '下面 ' + ask.length + ' 樣不在應稅清單，請看一下：要課稅的在 D 欄打 V，上面的金額會自己重算。沒打的算免稅。' : '所有品項都對到了，沒有要另外看的。'],
      ['（清單有的已經算應稅；青菜、菇、辛香料、水果、蛋算免稅。）'], ask.length ? ['品名', '單位', '金額', '要課稅打 V', '結果'] : []];
    return [{ name: S, rows: top.concat(ask), w: [30, 22, 14, 14, 16], bold: [1, 9, 12, 16] },
      { name: '送貨明細', rows: [['送貨日期', '訂單編號', '品名', '數量', '單位', '單價', '小計', '應稅']].concat(rows), w: [12, 15, 30, 8, 14, 9, 10, 7], bold: [1], top: 1, filter: 1 }];
  }

  /* ---------- 畫面 ---------- */
  var old = document.getElementById('mk-bd'); if (old) old.remove();
  var box = document.createElement('div'); box.id = 'mk-bd';
  box.style.cssText = 'position:fixed;inset:3vh 3vw;z-index:2147483647;background:#fff;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 40px rgba(0,0,0,.3);font:14px/1.5 "Microsoft JhengHei",sans-serif;color:#222;display:flex;flex-direction:column;';
  var TB = 'font:700 15px Microsoft JhengHei;padding:7px 16px;border:0;border-radius:8px 8px 0 0;cursor:pointer;';
  box.innerHTML = '<style>#mk-bd td,#mk-bd th{padding:5px 8px;border-bottom:1px solid #eee;text-align:left}#mk-bd th{position:sticky;top:0;background:#f3f6f4}#mk-bd table{border-collapse:collapse;width:100%}#mk-bd .go{font:700 17px "Microsoft JhengHei";padding:10px 20px;border:0;border-radius:8px;background:#2e7d4f;color:#fff;cursor:pointer}#mk-bd .go.sm{font-size:14px;padding:6px 12px;background:#607d6b}#mk-bd .go:disabled{background:#aaa}#mk-bd input[type=checkbox]{width:18px;height:18px}#mk-bd .few .okr{display:none}#mk-bd .gear button{display:block;width:100%;font:inherit;text-align:left;padding:7px 14px;border:0;border-bottom:1px solid #eee;background:#fff;cursor:pointer}</style>' +
    '<div style="display:flex;align-items:flex-end;gap:6px;background:#2e7d4f;color:#fff;padding:8px 14px 0"><b style="font-size:17px;padding:0 8px 7px 0">🧾 會計月結</b><button id="mk-d-t1" style="' + TB + '">1 檢查開帳</button><button id="mk-d-t2" style="' + TB + '">2 列印</button><button id="mk-d-t3" style="' + TB + '">3 檢查送出</button><span style="flex:1"></span><span style="padding-bottom:7px"><input id="mk-d-m" type="month" title="帳款月份" style="font:inherit;color:#222;background:#fff;border:0;border-radius:4px;padding:1px 4px"> <button id="mk-d-run" style="font:inherit;padding:1px 12px;cursor:pointer">重新讀取</button></span>' +
    '<details class="gear" style="position:relative;padding-bottom:7px"><summary style="cursor:pointer;list-style:none;font-size:18px" title="不常用的設定">⚙️</summary><div style="position:absolute;right:0;top:30px;width:230px;background:#fff;color:#222;border:1px solid #2e7d4f;border-radius:6px;overflow:hidden;z-index:5;box-shadow:0 4px 16px rgba(0,0,0,.25)"><button id="mk-d-early">還沒開帳單，先印信封</button><button id="mk-d-fm">農民收據的收款人</button><button id="mk-d-ps">信封大小、試印</button></div></details><button id="mk-d-x" style="background:none;border:0;color:#fff;font-size:20px;cursor:pointer;padding-bottom:7px">✕</button></div>' +
    '<div id="mk-d-st" style="padding:8px 14px;color:#555;white-space:pre-line;border-bottom:1px solid #eee"></div><div id="mk-d-body" class="few" style="flex:1;overflow:auto;padding:0 14px"></div>' +
    '<div id="mk-d-bar" style="display:none;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 14px;border-top:2px solid #2e7d4f"><button class="go" data-k="a4">① 印帳單、收據（A4）</button><button class="go" data-k="env">② 印信封</button><span style="flex:1"></span><button class="go sm" data-k="a5">A5 正本</button><button class="go sm" data-k="xls">下載電子檔</button></div>';
  document.body.appendChild(box);
  var $ = function (id) { return box.querySelector('#' + id); };
  function status(s) { $('mk-d-st').textContent = s; }
  var BUSY = false, L = [], CACHE = {}, MONTH = '', EARLY = false; // EARLY＝還沒開帳單，先印信封；MONTH＝表格上這些帳單的月份，不是選單現在選的
  function first() { return document.getElementById('mk-bill'); } // 第 1 步的視窗，切過來時先藏著
  $('mk-d-x').onclick = function () { if (BUSY && !confirm('還在整理，確定要關掉嗎？')) return; box.remove(); var f = first(); if (f) { f.style.display = 'flex'; f.querySelector('#mk-b-x').click(); } };
  $('mk-d-t1').onclick = function () {
    if (BUSY) { status('還在讀，讀完再切換。'); return; }
    var f = first(), m = $('mk-d-m').value; box.remove();
    if (f && f.querySelector('#mk-b-m').value === m) { f.style.display = 'flex'; return; }
    window.__MK_BILL_MONTH = m; var s = document.createElement('script'); s.src = BASE + 'bill.js?t=' + Date.now(); document.body.appendChild(s);
  };
  var VIEW = window.__MK_BD_VIEW === 'sent' ? 'sent' : 'print', CUST = [], SAVED = null, DONE = '', OFF = {}; // DONE＝哪個月整個讀完；OFF＝檢查送出裡自己拿掉勾的
  function tabs() { $('mk-d-t1').style.background = '#a9c9b5'; [['mk-d-t2', 'print'], ['mk-d-t3', 'sent']].forEach(function (t) { $(t[0]).style.background = VIEW === t[1] ? '#fff' : '#a9c9b5'; }); $('mk-d-early').style.display = VIEW === 'print' ? '' : 'none'; }
  function view(v) {
    if (BUSY) { status('還在讀，讀完再切換。'); return; }
    var was = EARLY; VIEW = v; tabs(); if (was || !DONE) { run(); return; } // 先印信封那張表不是帳單，要重讀
    render(); say(); refresh();
  }
  $('mk-d-t2').onclick = function () { view('print'); }; $('mk-d-t3').onclick = function () { view('sent'); }; tabs();
  $('mk-d-m').onchange = function () { run(); };
  [].forEach.call(box.querySelectorAll('.gear button'), function (b) { b.addEventListener('click', function () { box.querySelector('.gear').open = false; }); });
  function sizeOf(k) { var x = setting()[k]; return envBad(x) ? null : [x.w, x.h]; }
  (function () { var d = new Date(); if (d.getDate() <= 15) d.setDate(0); $('mk-d-m').value = window.__MK_BILL_MONTH || d.getFullYear() + '-' + pad2(d.getMonth() + 1); })();
  function lock(v) { BUSY = v; $('mk-d-run').disabled = $('mk-d-early').disabled = $('mk-d-m').disabled = v; $('mk-d-ps').disabled = v; [].forEach.call(box.querySelectorAll('#mk-d-sf input,#mk-d-sf select'), function (e) { e.disabled = v; }); [].forEach.call(box.querySelectorAll('#mk-d-body input'), function (e) { e.disabled = v; }); [].forEach.call(box.querySelectorAll('.go'), function (b) { b.disabled = v; }); }
  function doneMap() { try { var d = JSON.parse(localStorage.getItem(LS_DONE)) || {}; Object.keys(d).forEach(function (i) { d[i] = d[i].map(function (k) { return k === 'big' ? 'env' : k; }); }); return d; } catch (e) { return {}; } }
  // 「客戶資料」勾「收據」的一律印農民收據，沒有一般收據了（2026-12-28 擁有者：我要的收據是農民收據）
  var COLS = [['bill', '帳單'], ['detail', '明細'], ['farm', '農民收據'], ['a5', 'A5正本'], ['env', '信封'], ['file', '電子檔']], LCOLS = COLS.slice(0, 5); // LCOLS：每車清單的欄位

  async function run(early) {
    early = early === true;
    var month = $('mk-d-m').value; if (BUSY || !/^\d{4}-\d{2}$/.test(month)) return;
    if (waiting() && VIEW === 'print') { envRun([], 0); status('請先在下面回報剛剛那一批信封有沒有印好，再讀取。不然同一批會再印一次。'); return; }
    lock(true); unready(); $('mk-d-body').innerHTML = ''; $('mk-d-bar').style.display = 'none'; CACHE = {}; EARLY = early; L = []; DONE = ''; SAVED = null;
    try {
      var by = {}, warn = '', cust = []; NOCUST = false;
      try { status('讀客戶要哪些文件…'); var c = cust = await readCustomers(); CUST = c; c.forEach(function (x, i) { x._i = i; by[norm(x.name)] = x; }); c.forEach(function (x) { if (x.marcoName) by[norm(x.marcoName)] = x; }); }
      catch (e) { if (early) throw new Error('讀不到帳務系統的客戶資料，先不印信封（' + e.message + '）'); NOCUST = true; CUST = []; warn = '\n⚠ 讀不到帳務系統的客戶資料（' + e.message + '），先預設每家只印帳單和信封，其他請按「看全部」自己勾；電子檔先不能做。先印過的信封也沒辦法比對地址，請自己看一下。'; }
      status('讀取帳單…');
      var cur = await readBills(month), dn = doneMap(), skip = 0, nox = 0; MONTH = month;
      if (early) { // 用上個月的帳單當名單和地址；這個月已經開好帳單的走原本的，不在這裡印
        var pm = new Date(+month.slice(0, 4), +month.slice(5, 7) - 2, 1), had = {}; cur.forEach(function (b) { b._c = by[norm(nameOf(b))] || null; had[seqKey(b)] = 1; });
        status('讀取上個月的帳單…'); var got = {};
        cur = (await readBills(pm.getFullYear() + '-' + pad2(pm.getMonth() + 1))).sort(function (a, b) { return new Date(b.createAt) - new Date(a.createAt); }).filter(function (b) {
          b._c = by[norm(nameOf(b))] || null; var x = b._c, k = seqKey(b); if (had[k] || got[k]) return false; got[k] = 1;
          if (!x || !(x.bill || x.detail || x.receipt || x.farm || x.a5)) { nox++; return false; } // 客戶資料對不到、不印紙本的，等帳單開好再說
          if (!memoAddr(b) && !String((b.buyer || {}).contactAddressDetail || '').trim()) { skip++; return false; }
          b._bid = b.id; b.id = earlyId(b, month); return true;
        });
      }
      L = cur;
      if (!early) { await loadNoPrice(); SAVED = window.__MK_BD_SAVED || await readSaved(month); }
      L.forEach(function (b) {
        var x = b._c = by[norm(nameOf(b))] || null, elec = x && x.file && !x.paper; // 只要電子檔的不印紙本明細；帳單、農民收據、信封照各自的勾選
        b._tax = needTax(b, x, cust);
        b._d = { bill: !x || x.bill !== false, detail: !elec && !!(x && x.detail && !x.a5), farm: !!(x && (x.farm || x.receipt)), a5: !!(x && x.a5), env: false, file: !!(x && x.file) || splitTax(b) };
        var odd = b._d.farm && !x.farm && /收據/.test(x.memo || ''); // 備註有寫收據要特別開的（要寫品名、金額不同…），程式照帳單開會不對，不先勾
        b._d.env = b._d.bill || b._d.detail || b._d.a5 || b._d.farm; // 沒有紙本的不印信封，信封那一疊才會跟文件對得上
        b._odd = odd; if (odd) b._d.farm = false;
        b._w = Object.assign({}, b._d); // 這家全部要裝的（每車清單用）；已經印過的也算，自己改勾選的跟著改
        if (early) { b._d = { env: true }; b._tax = b._odd = false; }
      });
      L.forEach(function (b) {
        var h = dn[b.id] || [], es = earlyState(b, month, dn); if (early && es === 1) es = 0; b._early = es; if (es === 1) h = h.concat('env'); // 分批出帳時，這一種開過列印頁的不要再印一次；還沒印的那幾種照樣勾著
        if (h.indexOf('a4') >= 0) b._d.bill = b._d.detail = false;
        ['farm', 'a5', 'env'].forEach(function (k) { if (h.indexOf(k) >= 0) b._d[k] = false; });
        if (h.indexOf('xls') >= 0) b._d.file = false;
        b._on = (early || b.billStatus !== 'CheckOut') && Object.keys(b._d).some(function (k) { return b._d[k]; });
      });
      var due = {}; L.forEach(function (b) { var t = +new Date(b.settleDate); if (!(due[b.buyerId] <= t)) due[b.buyerId] = t; });
      numberAll(L.filter(function (b) { return early || b.billStatus !== 'CheckOut'; }), month); // 已付款的不佔號碼，自己勾要印時再給
      if (!early) L.forEach(function (b) { if (moved(b, dn) && b.billStatus !== 'CheckOut' && b._w.env) b._d.env = b._on = true; }); // 換車的，信封要重印
      L.sort(function (a, b) { return byNo(a, b) || due[a.buyerId] - due[b.buyerId] || a.buyerId - b.buyerId || new Date(a.settleDate) - new Date(b.settleDate); }); // 同一家的帳單排在一起
      var seen = L.filter(function (b) { return dn[b.id] && b.billStatus !== 'CheckOut'; }).length, nod = !warn && L.length && !L.some(function (b) { var c = b._c; return c && (c.receipt || c.detail || c.file || c.farm); });
      render(); if (early) { status('還沒開帳單，先印 ' + month + ' 的信封：' + L.length + ' 家，地址用上個月的帳單。' + (skip ? '（' + skip + ' 家沒有聯絡地址，等開帳單後再印）' : '') + (nox ? '（' + nox + ' 家客戶資料對不到或不印紙本，沒有列）' : '') + '\n這個月不會叫貨的，把前面的勾拿掉。按下面的 ②；印好的信封照順序放，開帳單後帳單會照一樣的順序印。\n先印信封和之後印帳單，請用同一台電腦。'); return; }
      DONE = month; if (!NOCUST) late(sentRows()); // 沒打開第 3 步也要會提醒
      WARN = warn + (nod ? '\n⚠ 客戶資料還沒有人勾收據、明細或電子檔，現在只會印帳單和信封。' : '') + (seen ? '\n' + seen + ' 張以前開過列印頁，不會重複印；卡紙或沒印好，按「看全部」把那一家再勾起來。' : ''); say();
    } catch (e) { status('發生錯誤：' + e.message); console.error(e); } finally { lock(false); refresh(); }
  }
  var WARN = '';
  function say() {
    if (VIEW === 'sent') { status(L.length ? '司機在群組回報送到了，就按那一車的「都送到了」。沒送到的先把那一家的勾拿掉再按。' + WARN.replace(/\n\d+ 張以前[^\n]*/, '') : MONTH + ' 還沒有開帳單。' + WARN); return; }
    status(L.length ? '沒問題的不用看，直接按下面 ①、②。帳單和信封都照車號排，每一車前面有一張清單。' + WARN : '這個月還沒有帳單。請先做「1 檢查開帳」。' + WARN);
  }
  $('mk-d-run').onclick = function () { run(); };
  $('mk-d-early').onclick = function () { run(true); };
  function render() {
    if (VIEW === 'sent') { renderSent(); return; }
    var dn = doneMap(), FEW = $('mk-d-body').classList.contains('few');
    $('mk-d-body').innerHTML = !L.length ? '' : '<div id="mk-d-sum" style="padding:10px 0;font-size:17px"></div><table><tr><th><input type="checkbox" id="mk-d-all"></th><th>車號</th><th>客戶</th><th>金額</th><th>付款期限</th>' + COLS.map(function (c) { return '<th>' + c[1] + '</th>'; }).join('') + '<th>注意</th></tr>' + L.map(function (b, i) {
      return '<tr data-r="' + i + '"><td><input type="checkbox" data-on="' + i + '"' + (b._on ? ' checked' : '') + '></td><td style="white-space:nowrap">' + esc(b._car || '') + (b._n ? '－' + b._n : '') + '</td><td>' + (b._c && b._c.first ? '⭐ ' : '') + '<a href="/bill/detail/' + esc(b._bid || b.id) + '" target="_blank" style="color:#1565c0">' + esc(nameOf(b)) + '</a></td><td>' + money(yuan(b.amount)) + '</td><td>' + ymd(b.settleDate).slice(5) + '</td>' +
        COLS.map(function (c) { return '<td><input type="checkbox" data-i="' + i + '" data-k="' + c[0] + '"' + (b._d[c[0]] ? ' checked' : '') + '></td>'; }).join('') +
        '<td class="nt" data-i="' + i + '">' + note(b, dn) + '</td></tr>';
    }).join('') + '</table>';
    $('mk-d-bar').style.display = L.length ? 'flex' : 'none'; odd();
    var all = $('mk-d-all'); if (all) all.onchange = function () { L.forEach(function (b) { b._on = all.checked; }); [].forEach.call(box.querySelectorAll('[data-on]'), function (e) { e.checked = all.checked; }); refresh(); };
    [].forEach.call(box.querySelectorAll('[data-on]'), function (e) { e.onchange = function () { L[+e.dataset.on]._on = e.checked; refresh(); }; });
    [].forEach.call(box.querySelectorAll('td input[data-k]'), function (e) { e.onchange = function () { var b = L[+e.dataset.i]; b._d[e.dataset.k] = b._w[e.dataset.k] = e.checked; refresh(); }; });
  }
  /* 只留要看的：有紅字的那幾家。沒問題的收起來，按「看全部」才出現（2026-12-31 擁有者：所有 OK 的直接過，只留異常） */
  function odd() {
    var n = 0, dn = doneMap(), cars = {};
    L.forEach(function (b, i) {
      var tr = box.querySelector('tr[data-r="' + i + '"]'), bad = EARLY || (b.billStatus !== 'CheckOut' || b._on) && /#b71c1c|對不到/.test(note(b, dn)); if (!tr) return;
      tr.className = bad ? '' : 'okr'; if (bad) n++; if (b._on) (cars[b._car] = cars[b._car] || {})[b.buyerId] = 1;
    });
    var s = $('mk-d-sum'); if (!s) return; var few = $('mk-d-body').classList.contains('few');
    s.innerHTML = '<b>要印的：</b>' + (Object.keys(cars).sort(function (a, b) { return carRank(a) - carRank(b); }).map(function (c) { return esc(c) + ' ' + Object.keys(cars[c]).length + ' 家'; }).join('　') || '沒有') +
      '<div style="font-size:15px;color:' + (n ? '#b71c1c' : '#1b5e20') + '">' + (n ? '下面 ' + n + ' 張要看一下' + (EARLY ? '' : '，其他都沒問題') : '✓ 都沒問題，不用看') + '　<button id="mk-d-few" style="font:inherit;font-size:13px;padding:1px 10px;cursor:pointer">' + (few ? '看全部 ' + L.length + ' 張' : '只看有問題的') + '</button></div>';
    $('mk-d-few').onclick = function () { $('mk-d-body').classList.toggle('few'); odd(); };
    box.querySelector('#mk-d-body table').style.display = few && !n ? 'none' : '';
  }

  /* ---------- 3 檢查送出 ----------
   * 該送的＝「客戶資料」有勾帳單的每一家。結帳週期看同一張表的「結帳週期」欄（空白＝整個月），要改就改那一欄。
   * 送到＝司機拍照回報群組後，會計一車按一次（2026-12-31 擁有者）。記在這台電腦；已付款的不用按。
   * 提醒：週期結束第 2 天黃、第 4 天紅；離付款期限 2 天內也算紅；備註寫「○號前」的，前 1 天紅。 */
  function sents() { try { return JSON.parse(localStorage.getItem(LS_SENT)) || {}; } catch (e) { return {}; } }
  function setSent(ks, v) {
    var j = sents(), old = Date.now() - 400 * 864e5; ks.forEach(function (k) { if (v) j[k] = v; else delete j[k]; });
    Object.keys(j).forEach(function (k) { if (j[k].t < old) delete j[k]; });
    try { localStorage.setItem(LS_SENT, JSON.stringify(j)); return true; } catch (e) { status('沒有記錄到：這台電腦的瀏覽器空間滿了，請跟老闆說。'); return false; }
  }
  function cycleOf(month, t) { // 跟 bill.js 的 periodOf 同一套；看不懂的當整個月
    var y = +month.slice(0, 4), m = +month.slice(5, 7), c = /^(\d{1,2})-(\d{1,2})$/.exec(String(t || '').normalize('NFKC').replace(/[~～－–—−]/g, '-').replace(/\s/g, ''));
    return c && +c[1] === +c[2] + 1 && +c[1] <= 28 ? { from: new Date(y, m - 2, +c[1]), to: new Date(y, m - 1, +c[2]) } : { from: new Date(y, m - 1, 1), to: new Date(y, m, 0) };
  }
  function limits(per, bills, memo) { // y＝開始提醒，r＝變紅字
    var D = 864e5, end = +per.to, y = end + 2 * D, r = end + 4 * D;
    bills.forEach(function (b) { r = Math.min(r, new Date(ymd(b.settleDate).replace(/-/g, '/')) - 2 * D); });
    var m = /(\d{1,2})\s*[號日]\s*[以之]?前/.exec(String(memo || '').normalize('NFKC')); if (m && +m[1] >= 1 && +m[1] <= 31) { var d = new Date(per.to); d = new Date(d.getFullYear(), d.getMonth() + (+m[1] > d.getDate() ? 0 : 1), +m[1]); r = Math.min(r, d - D); }
    r = Math.max(r, end + D); return { y: Math.min(y, r), r: r }; // 週期還沒結束不會叫
  }
  function readSaved(month) { // 第 1 步「檢查開帳」存在這台電腦的訂單：看得出哪一家有叫貨卻沒開帳單
    return new Promise(function (ok) {
      setTimeout(function () { ok(null); }, 3000);
      try {
        var q = indexedDB.open('mk-bill', 1); q.onupgradeneeded = function () { q.result.createObjectStore('kv'); }; q.onerror = q.onblocked = function () { ok(null); };
        q.onsuccess = function () {
          try { var g = q.result.transaction('kv').objectStore('kv').get('m' + month); g.onsuccess = function () { q.result.close(); var c = g.result, m = {}; if (!c || !c.done || !c.parts) { ok(null); return; } Object.keys(c.parts).forEach(function (k) { c.parts[k].list.forEach(function (o) { if (!m[o.id] || m[o.id].at <= (o.at || c.parts[k].at)) m[o.id] = Object.assign({}, o, { at: o.at || c.parts[k].at }); }); }); ok({ at: c.start || c.done, list: Object.keys(m).map(function (k) { return m[k]; }).filter(function (o) { return !/cancel/i.test(o.status); }) }); // 已取消的不算漏開
           }; g.onerror = function () { ok(null); }; } catch (e) { ok(null); }
        };
      } catch (e) { ok(null); }
    });
  }
  function sentRows() {
    var j = sents(), now = Date.now(), seen = {}, out = [];
    CUST.forEach(function (c) {
      var hand = hidePrice(c.name), k0 = norm(c.name); if (!c.bill && !hand || seen[k0]) return; seen[k0] = 1; // hand＝預算制，帳單不是從馬可開的，送出去自己按
      var per = cycleOf(MONTH, c.cycle), a = ymd(per.from), z = ymd(per.to), key = 'no:' + MONTH + ':' + k0, nm = [k0, c.marcoName && norm(c.marcoName)];
      var bs = hand ? [] : L.filter(function (b) { return b._c === c || nm.indexOf(norm(nameOf(b))) >= 0; }), lim = limits(per, bs, c.memo), r = { c: c, key: key, bills: bs, lim: lim, hand: hand, ids: bs.map(function (b) { return 'b' + b.id; }) };
      var last = bs.reduce(function (m, b) { return Math.max(m, +new Date(b.createAt)); }, 0), end = +per.to + 864e5, left = SAVED && SAVED.at > last ? SAVED.list.filter(function (o) { return nm.indexOf(norm(o.customer)) >= 0 && o.date >= a && o.date <= z; }) : [];
      r.car = hand ? '預算制' : !bs.length ? '' : !bs.some(function (b) { return LCOLS.some(function (x) { return b._w[x[0]]; }); }) ? '電子檔' : bs[0]._car || carOf(bs[0]);
      r.left = left; r.skip = j[key] && j[key].why;
      if (r.skip && !bs.length) r.st = 'skip'; // 後來還是開了帳單，就照有帳單的算
      else if (hand) { r.ids = [key]; r.st = j[key] ? 'ok' : 'wait'; }
      else if (now >= end && left.length && !r.skip) r.st = 'miss';
      else if (!bs.length) r.st = now < end ? 'early' : SAVED && SAVED.at >= end ? 'none' : 'unknown'; // 週期還沒結束，不算漏開；檢查得太早，也不能說沒叫貨
      else r.st = bs.every(function (b) { return b.billStatus === 'CheckOut' || j['b' + b.id]; }) ? 'ok' : 'wait';
      r.lv = /^(ok|skip|none|early)$/.test(r.st) ? 0 : r.st === 'miss' || now >= lim.r ? 2 : now >= lim.y ? 1 : 0;
      out.push(r);
    });
    return out;
  }
  function strange() { // 有未出帳的單、但對不到客戶資料的（改名、新客人），不然這裡完全看不到
    if (!SAVED) return []; var know = {}, a = ymd(cycleOf(MONTH, '').from), z = ymd(cycleOf(MONTH, '').to), m = {}; CUST.forEach(function (c) { know[norm(c.name)] = 1; if (c.marcoName) know[norm(c.marcoName)] = 1; });
    SAVED.list.forEach(function (o) { if (o.date >= a && o.date <= z && !know[norm(o.customer)] && !hidePrice(o.customer)) m[o.customer] = 1; });
    return Object.keys(m);
  }
  function late(rows) {
    if (DONE !== MONTH || !MONTH) return; // 沒讀完整，不要蓋掉原本的提醒 // 給小幫手選單提醒用：只存幾號開始提醒，不存名字
    try { var l = rows.filter(function (r) { return !r.hand && (r.st === 'wait' || r.st === 'miss'); }).map(function (r) { return r.st === 'miss' ? Math.min(r.lim.y, r.lim.r) : r.lim.y; }), j = JSON.parse(localStorage.getItem(LS_LATE)) || {}; j[MONTH] = l; Object.keys(j).sort().slice(0, -3).forEach(function (m) { delete j[m]; }); localStorage.setItem(LS_LATE, JSON.stringify(j)); } catch (e) {}
  }
  function renderSent() {
    $('mk-d-bar').style.display = 'none'; unready(); var e = $('mk-d-body');
    if (NOCUST) { e.innerHTML = '<p style="color:#b71c1c">讀不到客戶資料，不知道該送哪幾家。請按「重新讀取」。</p>'; return; }
    if (!DONE) { e.innerHTML = ''; return; }
    var rows = sentRows(), by = function (s) { return rows.filter(function (r) { return r.st === s; }); }, dn = doneMap(); late(rows);
    var miss = by('miss').concat(by('unknown')), wait = by('wait'), ok = by('ok'), none = by('none'), early = by('early'), skip = by('skip'), cars = {}, main = rows.filter(function (r) { return !r.hand; });
    wait.concat(ok).forEach(function (r) { (cars[r.car] = cars[r.car] || []).push(r); });
    function n(l) { return l.filter(function (r) { return !r.hand; }).length; }
    function box1(t, v, c) { return '<div style="padding:6px 16px;border-radius:8px;background:' + c + '"><b style="font-size:22px">' + v + '</b> ' + t + '</div>'; }
    function why(r) {
      var t = r.lv === 2 ? '<b style="color:#c62828">⚠ 太晚了還沒送到</b>　' : r.lv === 1 ? '<b style="color:#b45f06">該送了</b>　' : '';
      if (!r.hand && r.st === 'wait' && r.bills.some(function (b) { return b.billStatus !== 'CheckOut' && (dn[b.id] || []).indexOf('a4') < 0; })) t += '<span style="color:#777">這台電腦沒有印過</span>　';
      return t + (r.c.memo ? '<span style="color:#8a5a00">' + esc(r.c.memo) + '</span>' : '');
    }
    var h = '<div style="display:flex;gap:10px;flex-wrap:wrap;padding:12px 0;font-size:16px">' + box1('家該送', n(main) - none.length - skip.length - early.length, '#eef3f0') + box1('家送到了', n(ok), '#e8f5e9') + box1('家還沒送到', n(wait), n(wait) ? '#fff8e1' : '#e8f5e9') + box1('家漏開帳單', by('miss').length, by('miss').length ? '#ffcdd2' : '#e8f5e9') + '</div>';
    if (!SAVED) h += '<div style="background:#fff8e1;padding:8px 12px;border-radius:6px">⚠ 還不能查「有沒有漏開」：這台電腦這個月還沒做過「1 檢查開帳」的整個月檢查。做完再回來看。</div>';
    else if (L.some(function (b) { return +new Date(b.createAt) > SAVED.at; })) h += '<div style="background:#fff8e1;padding:8px 12px;border-radius:6px">漏開是照 ' + ymd(SAVED.at).slice(5) + ' ' + new Date(SAVED.at).toTimeString().slice(0, 5) + ' 檢查的結果；之後才開的帳單沒有查到有沒有漏單。要準的話，到「1 檢查開帳」按「更新到現在」。</div>';
    if (miss.length) h += '<h3 style="margin:14px 0 4px;color:#c62828">漏開、還沒有帳單的</h3><table>' + miss.map(function (r) { var s = r.left.reduce(function (t, o) { return t + o.amount; }, 0); return '<tr><td><b>' + esc(r.c.name) + '</b></td><td>' + (r.st === 'miss' ? '<b style="color:#c62828">有 ' + r.left.length + ' 張單、' + money(s) + ' 元沒開進帳單</b>' + (r.bills.length ? '（這個月開過 ' + r.bills.length + ' 張，但沒有包含這些）' : '') : '還不知道有沒有叫貨') + '　' + esc(r.c.memo || '') + '</td><td><button data-skip="' + esc(r.key) + '" style="font:inherit;padding:2px 12px;cursor:pointer">這個月不開</button></td></tr>'; }).join('') + '</table>';
    Object.keys(cars).sort(function (a, b) { return (a === '預算制' ? 200 : a === '電子檔' ? 100 : carRank(a)) - (b === '預算制' ? 200 : b === '電子檔' ? 100 : carRank(b)); }).forEach(function (c) {
      var l = cars[c].sort(function (a, b) { return b.lv - a.lv || (a.bills[0] && a.bills[0]._n || 0) - (b.bills[0] && b.bills[0]._n || 0); }), w = l.filter(function (r) { return r.st === 'wait'; }), hot = w.some(function (r) { return r.lv === 2; });
      h += '<div style="border:2px solid ' + (hot ? '#c62828' : w.length ? '#e0a800' : '#2e7d4f') + ';border-radius:10px;margin:12px 0;padding:8px 14px"><div style="display:flex;align-items:center;gap:14px"><b style="font-size:24px">' + esc(c) + '</b><span style="font-size:16px;flex:1">' + (w.length ? '還有 <b>' + w.length + '</b> 家沒送到（共 ' + l.length + ' 家）' : '✓ ' + l.length + ' 家都送到了') + '</span>' +
        (w.length ? c === '預算制' ? '<span style="color:#555">這幾家帳單另外做，送出去一家一家勾</span>' : '<button data-car="' + esc(c) + '" style="font:700 17px Microsoft JhengHei;padding:8px 20px;border:0;border-radius:8px;background:#2e7d4f;color:#fff;cursor:pointer">' + (c === '電子檔' ? '都寄出了' : '這車都送到了') + '</button>' : '') + '</div>' +
        (w.length ? '<table>' + w.map(function (r) { return '<tr><td style="width:30px"><input type="checkbox" data-s="' + esc(r.key) + '"' + (c === '預算制' || OFF[r.key] ? '' : ' checked') + '></td><td><b>' + esc(r.c.name) + '</b></td><td>' + why(r) + '</td></tr>'; }).join('') + '</table>' : '') +
        (l.length > w.length ? '<details><summary style="cursor:pointer;color:#555">看送到的 ' + (l.length - w.length) + ' 家（按錯了在這裡改回來）</summary>' + l.filter(function (r) { return r.st === 'ok'; }).map(function (r) { var mine = r.ids.filter(function (k) { return sents()[k]; }); return '<div style="padding:3px 0">✓ ' + esc(r.c.name) + (mine.length ? '　<button data-undo="' + esc(r.key) + '" style="font:inherit;font-size:12px;cursor:pointer">改回還沒送到</button>' : '　<span style="color:#777">已付款</span>') + '</div>'; }).join('') + '</details>' : '') + '</div>';
    });
    if (early.length) h += '<p style="color:#555">結帳週期還沒到的 ' + early.length + ' 家，先不列。</p>';
    var un = strange(); if (un.length) h += '<div style="background:#fff8e1;padding:8px 12px;border-radius:6px;margin:12px 0">⚠ 有單沒開帳單、客戶資料也沒有的 ' + un.length + ' 家：' + un.map(esc).join('、') + '。當場收現金的不用理；要月結的，請在帳務系統「客戶資料」加一列或填馬可的名稱。</div>';
    if (none.length || skip.length) h += '<details style="margin:12px 0;color:#555"><summary style="cursor:pointer">不用送的 ' + (none.length + skip.length) + ' 家（這個月沒叫貨，或你按了「這個月不開」）</summary>' + none.map(function (r) { return '<div>' + esc(r.c.name) + '：沒有叫貨</div>'; }).join('') + skip.map(function (r) { return '<div>' + esc(r.c.name) + '：' + esc(r.skip) + '　<button data-undo="' + esc(r.key) + '" style="font:inherit;font-size:12px;cursor:pointer">改回來</button></div>'; }).join('') + '</details>';
    e.innerHTML = h;
    function find(k) { return rows.filter(function (r) { return r.key === k; })[0]; }
    function each(q, f) { [].forEach.call(e.querySelectorAll(q), f); }
    each('[data-car]', function (b) { b.onclick = function () {
      var ks = [], c = 0; [].forEach.call(b.parentNode.parentNode.querySelectorAll('[data-s]'), function (x) { if (x.checked) { c++; ks = ks.concat(find(x.dataset.s).ids); } });
      if (!c) { status('這一車都沒有勾。'); return; } if (setSent(ks, { t: Date.now() })) { renderSent(); status(b.dataset.car + '：' + c + ' 家記好了。'); }
    }; });
    each('[data-s]', function (x) { var r = find(x.dataset.s); x.onchange = function () { if (!r.hand) { OFF[r.key] = !x.checked; return; } if (setSent(r.ids, { t: Date.now() })) renderSent(); }; });
    each('[data-undo]', function (b) { b.onclick = function () { var r = find(b.dataset.undo); if (setSent(r.ids.concat(r.key), null)) renderSent(); }; });
    each('[data-skip]', function (b) { b.onclick = function () { var t = prompt('為什麼這個月不開？（例如：併到下個月）'); if (t && t.trim() && setSent([b.dataset.skip], { t: Date.now(), why: t.trim() })) renderSent(); else if (t != null) status('要寫原因才會記。'); }; });
  }
  function note(b, dn) {
    var t = []; if (b._err) t.push('<b style="color:#b71c1c">' + esc(b._err) + '</b>');
    if (b._c && b._c.file && !b._c.paper && b._c.detail) t.push('明細只給電子檔');
    if (splitTax(b)) t.push('<b style="color:#1b5e20">電子檔＝應稅／免稅分開的表，給會計開發票用</b>');
    if (b._c && b._c.invoice) t.push('<b style="color:#8a5a00">要開發票（人工）</b>');
    if (b._odd) t.push('<b style="color:#b71c1c">收據要另外開，沒有先勾</b>');
    if (b._c && b._c.memo) t.push('<b style="color:#8a5a00">備註：' + esc(b._c.memo) + '</b>');
    if (b._d.env) { if (memoAddr(b)) t.push('<b style="color:#1b5e20">信封印備註的地址</b>'); else if (/寄/.test(b._c && b._c.memo || '')) t.push('<b style="color:#b71c1c">備註有寫到寄送，信封地址請自己看過</b>'); }
    if (b._early === 1) {
      var tag = (dn[earlyId(b, MONTH)] || []).filter(function (j) { return j[0] === 'a' && j !== 'a4' && j !== 'a5'; })[0];
      t.push(tag === 'a!' ? '<b style="color:#b71c1c">先印的信封沒有縣市，請手寫補上</b>' : tag && !addrBad(b) && tag !== mailTag(b) ? '<b style="color:#b71c1c">先印的信封地址跟現在查到的不一樣，請核對，不對就把信封勾起來重印</b>' : '<span style="color:#1b5e20">信封先印好了</span>');
    }
    if (b._early === -1 && (dn[b.id] || []).indexOf('env') < 0) t.push('<b style="color:#b71c1c">地址或名稱變了，先印的那個信封不要用，重印</b>');
    if (b.billStatus === 'CheckOut' && !EARLY) t.push('已付款');
    if (!b._c && !NOCUST) t.push('客戶資料對不到');
    if (b._on && b._car === '車號？') t.push('<b style="color:#b71c1c">馬可沒有設配送路線，信封會印「車號？」。到馬可「客戶列表」設好再重新讀取</b>');
    if (moved(b, dn)) t.push('<b style="color:#b71c1c">車號從 ' + esc(moved(b, dn)) + ' 改成 ' + esc(b._car) + '，之前印的信封不要用，已經勾起來重印</b>');
    if (b._l && !b._err && b._d.env && addrBad(b)) t.push('<b style="color:#b71c1c">信封地址沒有縣市，請手寫補上</b>');
    if (dn[b.id]) t.push('<span style="color:#1b5e20">已開過：' + esc(dn[b.id].map(function (k) { return { a4: 'A4', farm: '農民收據', a5: 'A5正本', env: '信封', xls: '電子檔' }[k]; }).filter(Boolean).join('、')) + '</span>');
    return t.join('　');
  }
  function want(k) { if (VIEW === 'sent' || EARLY && k !== 'env') return []; return L.filter(function (b) { var d = b._d; return b._on && (k === 'a4' ? d.bill || d.detail || d.farm : k === 'xls' ? d.file : d[k]); }); }
  function envKey(b) { return b.buyerId + '|' + nameOf(b); }
  function envs(l) { var seen = {}; return l.filter(function (b) { var k = envKey(b); if (seen[k]) return false; return seen[k] = true; }); } // 同一家好幾張帳單，信封只印一個
  function refresh() { unready(); [].forEach.call(box.querySelectorAll('.go'), function (b) { var e = ENVS[b.dataset.k], l = want(b.dataset.k), n = e ? envs(l).length : l.length, u = e ? ' 個' : ' 張帳單'; b.disabled = BUSY || !n; b.textContent = b.textContent.replace(/　\d+ (個|張帳單)$/, '') + '　' + n + u; if (b.classList.contains('sm')) b.style.display = n ? '' : 'none'; }); if (VIEW === 'sent') return; odd(); if (!BUSY && waiting()) envRun([], 0); } // 還有一批沒回報，一直擺在畫面上
  /* 資料讀好、頁面做好，再讓人按一下打開。先開新分頁的話，後台分頁會被 Chrome 當背景放慢，讀幾分鐘像當掉 */
  function unready() { var d = $('mk-d-rd'); if (d) d.remove(); }
  /* 信封防呆：一次只給一批、最多 ENV_MAX 個；沒回報哪幾家沒印好，不給下一批。沒印好的自動排回去。ok 是空的＝只補回報（剛打開、改了勾選） */
  function waiting() { try { var w = JSON.parse(localStorage.getItem(LS_WAIT)); return w && w.l && w.l.length ? w : null; } catch (e) { return null; } }
  function envRun(ok, bad) {
    unready(); var d = document.createElement('div'), w = waiting(), x = setting().env, dn = doneMap(), B = 'font:700 18px Microsoft JhengHei;padding:10px 26px;margin:4px;border:0;border-radius:8px;color:#fff;cursor:pointer;background:';
    function same(b) { return ok.filter(function (o) { return envKey(o) === envKey(b); }); }
    function was(b) { return same(b).every(function (o) { return (dn[o.id] || []).indexOf('env') >= 0 && !moved(o, dn); }); }
    function open(l, sub) {
      if (!sizeOf('env')) { unready(); status('信封的寬和高不對，沒有打開。請看「列印設定」，改好再按一次。'); return false; }
      return openPage(build('env', l, sub));
    }
    d.id = 'mk-d-rd'; d.style.cssText = 'padding:12px 14px;background:#fff8e1;border-top:2px solid #e0a800;text-align:center;max-height:38vh;overflow:auto;font-size:16px;line-height:1.8';
    if (w) {
      d.innerHTML = '<b>剛剛那一批 ' + w.l.length + ' 個信封' + (w.m ? '（' + esc(w.m) + '）' : '') + '，等印表機停下來，數一下有沒有都印好？</b><br><button data-all style="' + B + '#2e7d4f">✓ ' + w.l.length + ' 個都印好了</button><button data-some style="' + B + '#b45f06">有沒印好的</button>' +
        '<div data-l style="display:none;text-align:left;max-width:640px;margin:0 auto"><b>沒印出來、印壞、卡住的，把那一家打勾：</b>　<button data-none>全部都沒印出來</button><br>' + w.l.map(function (o, i) { return '<label style="display:inline-block;width:49%;cursor:pointer"><input type="checkbox" value="' + i + '" style="width:18px;height:18px;vertical-align:-3px"> ' + (i + 1) + '. ' + esc(o.n) + '</label>'; }).join('') + '<div style="text-align:center"><button data-fin style="' + B + '#c62828"></button></div></div>';
      var boxes = [].slice.call(d.querySelectorAll('[data-l] input')), cnt = function () { var n = boxes.filter(function (c) { return c.checked; }).length, f = d.querySelector('[data-fin]'); f.disabled = !n; f.style.opacity = n ? 1 : .5; f.textContent = n ? '這 ' + n + ' 個沒印好，要重印' : '請先打勾'; };
      var fin = function (miss) {
        var now = waiting(); if (!now || now.id !== w.id) { if (ok.length || now) ready('env', ok, bad); else unready(); status('這一批已經在別的分頁回報過了，沒有重複記錄。'); return; }
        var ids = []; w.l.forEach(function (o, i) { if (miss.indexOf(i) < 0) o.ids.forEach(function (id) { ids.push({ id: id, x: o.x, c: o.c }); }); });
        try { mark('env', ids); } catch (e) { status('沒有記錄到：這台電腦的瀏覽器空間滿了。信封先不要再印，請跟老闆說。'); console.error(e); return; }
        localStorage.removeItem(LS_WAIT); renote();
        var list = ok.length ? ok : want('env'), lost = miss.filter(function (i) { return !list.some(function (b) { return w.l[i].ids.indexOf(b.id) >= 0; }); }).map(function (i) { return w.l[i].n; });
        if (ok.length) ready('env', ok, bad); else unready();
        status((miss.length ? '印好 ' + (w.l.length - miss.length) + ' 個，' + miss.length + ' 個要重印。先把卡住、印壞的信封拿掉。' : '這一批 ' + w.l.length + ' 個都記好了。') +
          (miss.length > lost.length ? '\n要重印的已經排進下一批，補印的請放回原本的順序。' : '') + (ok.length || !list.length ? '' : '\n要繼續印，請按下面的 ②。') +
          (lost.length ? '\n⚠ 這幾家還沒印，也不在現在勾選的裡面：' + lost.join('、') + '。請選' + (w.m ? ' ' + w.m : '原本的月份') + '、按' + (EARLY || !L.length ? '「先印信封」（還沒開帳單）或「讀取帳單」（已經開了）' : '「讀取帳單」') + '，把這幾家的信封勾起來再印。' : ''));
      };
      d.querySelector('[data-all]').onclick = function () { fin([]); };
      d.querySelector('[data-some]').onclick = function () { d.querySelector('[data-l]').style.display = ''; cnt(); };
      d.querySelector('[data-none]').onclick = function () { boxes.forEach(function (c) { c.checked = true; }); cnt(); };
      boxes.forEach(function (c) { c.onchange = cnt; });
      d.querySelector('[data-fin]').onclick = function () { fin(boxes.filter(function (c) { return c.checked; }).map(function (c) { return +c.value; })); };
    } else {
      var all = envs(ok), neu = all.filter(function (b) { return !was(b); }), old = all.filter(was), p = neu.filter(function (b) { return group(b) === group(neu[0]); }), left = neu.filter(function (b, i) { return !i || group(b) !== group(neu[i - 1]); }).length; // 一批＝同一車的同一組 10 份
      d.innerHTML = (neu.length ? '<b>共 ' + all.length + ' 個信封，已印好 ' + old.length + ' 個，還有 ' + neu.length + ' 個，分 ' + left + ' 批印。</b><br>① 印表機後面放 <b style="color:#c62828;font-size:20px">' + p.length + ' 個</b>信封（<b>' + esc(p[0]._car) + '</b> 第 ' + p[0]._n + (p.length > 1 ? '～' + p[p.length - 1]._n : '') + ' 份，多放會卡紙）　② <button data-go style="' + B + '#c62828">印這一批 ' + p.length + ' 個</button><br><small>印表機選「<b>' + PQ.env + '</b>」。這一批：' + esc(nameOf(p[0])) + (p.length > 1 ? ' ～ ' + esc(nameOf(p[p.length - 1])) : '') + '</small>'
        : '<b style="color:#2e7d4f;font-size:18px">✓ ' + all.length + ' 個信封都印好了</b>') +
        (old.length ? '<div>要重印哪一家：<select data-r style="font:inherit;max-width:320px"><option value="">選客戶…</option>' + old.map(function (b, i) { return '<option value="' + i + '">' + esc(nameOf(b)) + '</option>'; }).join('') + '</select></div>' : '');
      if (neu.length) d.querySelector('[data-go]').onclick = function () {
        dn = doneMap(); if (waiting() || p.some(was)) { ready('env', ok, bad); status('別的分頁剛印過，已經更新，請看下面。'); return; }
        try {
          var id = Date.now() + '-' + Math.random(), rec = JSON.stringify({ id: id, m: MONTH, l: p.map(function (b) { return { n: nameOf(b), ids: same(b).map(function (o) { return o.id; }), x: EARLY ? mailTag(b) : '', c: b._car }; }) });
          localStorage.setItem(LS_WAIT, rec); // 先記下來再打開，中途關掉也會問
          var o = false; try { o = open(p, left > 1 ? '（這批 ' + p.length + ' 個，還有 ' + (left - 1) + ' 批）' : ''); } finally { if (!o && (waiting() || {}).id === id) localStorage.removeItem(LS_WAIT); }
          if (!o) return;
          envRun(ok, bad); status('這一批 ' + p.length + ' 個已打開。到新分頁按「列印」，印完回來這裡回報。' + (bad ? '\n⚠ 有 ' + bad + ' 張帳單的訂單跟帳單對不起來，沒有印，請看表格的紅字。' : ''));
        } catch (e) { status(e.name === 'QuotaExceededError' ? '這台電腦的瀏覽器空間滿了，沒有印。請跟老闆說。' : '打不開列印頁：' + e.message); console.error(e); }
      };
      var r = d.querySelector('[data-r]'); if (r) r.onchange = function () { if (this.value === '') return; var b = old[+this.value]; this.value = ''; if (open([b], '（重印）')) status('重印 1 個：' + nameOf(b) + '。後面放 1 個信封，到新分頁按「列印」。'); };
    }
    box.insertBefore(d, $('mk-d-bar'));
  }
  function ready(k, ok, bad) {
    if (k === 'env' && (waiting() || !tooBig(sizeOf(k) || [22, 11]))) return envRun(ok, bad);
    unready(); var d = document.createElement('div'), E = ENVS[k], u = E ? ' 個' : ' 張帳單', t = { a4: '帳單、收據', a5: 'A5 正本' }[k] || E + '地址貼紙', dn = doneMap(), parts = [];
    function same(b) { return E ? ok.filter(function (o) { return envKey(o) === envKey(b); }) : [b]; }
    function was(b) { return same(b).every(function (o) { return kinds(k, o).every(function (j) { return (dn[o.id] || []).indexOf(j) >= 0 && !(E && moved(o, dn)); }); }); }
    var all = E ? envs(ok) : ok, neu = all.filter(function (b) { return !was(b); }), old = all.filter(was); // 印過的另外切：改了一批幾個或勾選，也不會跟沒印的混在一起重印
    function split(l, re) { if (l.length) parts.push({ l: l, re: re }); }
    split(neu, false); split(old, true);
    function name(p) { return (p.re ? '重印 ' : '打開 ') + t + '（' + p.l.length + u + '）' + (p.re ? '' : '，去列印'); }
    function btns(re) { return parts.map(function (p, i) { var big = !re; return p.re === re ? '<button data-p="' + i + '" style="font:700 ' + (big ? 18 : 15) + 'px Microsoft JhengHei;padding:10px ' + (big ? 30 : 14) + 'px;margin:3px;border:0;border-radius:8px;color:#fff;cursor:pointer"></button>' : ''; }).join(''); }
    d.id = 'mk-d-rd'; d.style.cssText = 'padding:12px 14px;background:#fff8e1;border-top:2px solid #e0a800;text-align:center;max-height:38vh;overflow:auto';
    d.innerHTML = btns(false) +
      (old.length ? '<div style="margin-top:8px">' + (neu.length ? '' : '<b>勾選的都打開過了。</b>') + '以前打開過的 ' + old.length + u + '，要重印才按：' + btns(true) + '</div>' : '');
    [].forEach.call(d.querySelectorAll('[data-p]'), function (b) {
      var p = parts[+b.dataset.p]; b.textContent = name(p); b.style.background = p.re ? '#757575' : '#c62828';
      b.onclick = function () {
        try {
          if (E && !sizeOf(k)) { unready(); status('信封的寬和高不對，沒有打開。請看「列印設定」，改好再按一次。'); return; }
          var keep = p.l.map(function (b) { return Object.assign({}, b._d); }), html;
          try { // 只補印還沒印的那一種：帳單印過、後來才勾農民收據的，不要把帳單也再印一份
            if (!p.re && !E) p.l.forEach(function (b) { var h = dn[b.id] || []; if (h.indexOf('a4') >= 0) b._d.bill = b._d.detail = false; if (h.indexOf('farm') >= 0) b._d.farm = false; });
            html = build(k, p.l, p.re ? '（重印）' : '');
          } finally { p.l.forEach(function (b, i) { b._d = keep[i]; }); }
          if (!openPage(html)) return;
          try { mark(k, [].concat.apply([], p.l.map(same))); } catch (e) { status('列印頁有打開，可以印。但這台電腦的瀏覽器空間滿了，沒有記到「已開過」，下次不要重印這一疊，請跟老闆說。'); console.error(e); return; }
          b.textContent = '✓ ' + name(p); b.style.background = '#2e7d4f';
          status('已打開 ' + t + '（' + p.l.length + u + '）。請到新分頁按「列印」，一定要選單面列印。' + (bad ? '\n⚠ 有 ' + bad + ' 張帳單的訂單跟帳單對不起來，沒有印，請看表格的紅字。' : ''));
          renote();
        } catch (e) { status(e.name === 'QuotaExceededError' ? '這台電腦的瀏覽器空間滿了，沒有印。請跟老闆說。' : '打不開列印頁：' + e.message); console.error(e); }
      };
    });
    box.insertBefore(d, $('mk-d-bar'));
  }
  function openPage(h) {
    var win = window.open('', '_blank'); if (!win) { status('瀏覽器擋住了新分頁，請允許這個網站開新分頁後再按一次。'); return false; }
    win.document.open(); win.document.write(h); win.document.close(); return true;
  }
  function kinds(k, b) { return k !== 'a4' ? [k] : (b._d.bill || b._d.detail ? ['a4'] : []).concat(b._d.farm ? ['farm'] : []); } // 帳單和農民收據一起印、分開記，才能只補印其中一種
  function moved(b, dn) { var c = (dn[b.id] || []).filter(function (j) { return j.slice(0, 2) === 'c:'; })[0]; c = c && c.slice(2); return c && b._car && c !== b._car ? c : ''; } // 信封印的時候是哪一車，跟現在不一樣
  function mark(k, ok) { var dn = doneMap(); ok.forEach(function (b) { if (k === 'env' && (b.c || b._car)) dn[b.id] = (dn[b.id] || []).filter(function (j) { return j.slice(0, 2) !== 'c:'; }).concat('c:' + (b.c || b._car)); var a = dn[b.id] = dn[b.id] || []; kinds(k, b).forEach(function (j) { if (a.indexOf(j) < 0) a.push(j); }); if (b.x) dn[b.id] = a.filter(function (j) { return j[0] !== 'a' || j === 'a4' || j === 'a5'; }).concat(b.x); }); localStorage.setItem(LS_DONE, JSON.stringify(dn)); }
  function renote() { var dd = doneMap(); [].forEach.call(box.querySelectorAll('.nt'), function (c) { c.innerHTML = note(L[+c.dataset.i], dd); }); if (VIEW === 'print') odd(); }
  function tooBig(z) { return Math.min(z[0], z[1]) > 21.5 || Math.max(z[0], z[1]) > 35.5; }
  function build(k, l, sub) {
    sub = sub || '';
    if (k === 'a4') return page('月結帳單' + sub, '紙張選 <b>A4</b>，<b>一定要選單面列印</b>（雙面會把別家的印在背面）。有虛線的那一張從中間裁開：上半是帳單，下半是農民收據。', '@page{size:A4;margin:9mm 9mm 7mm}@media screen{.two{padding:9mm!important}}', withLists(l, hPaper));
    if (k === 'a5') return page('A5 正本' + sub, '印表機放 <b>A5</b> 的紙，紙張選 <b>A5</b>，<b>單面列印</b>。', '@page{size:A5;margin:9mm}', '<div class="a5">' + l.map(function (b) { return b._o.map(function (o) { return hOrder(b, o); }).join(''); }).join('') + '</div>');
    var x = setting()[k], z = [x.w, x.h], e = envs(l);
    if (tooBig(z)) return page(ENVS[k] + '地址貼紙', '這個信封印表機放不進去，改印<b>地址貼紙</b>。紙張選 <b>A4</b>，單面，沿虛線剪下來貼。', '@page{size:A4;margin:10mm}.lbs{display:flex;flex-wrap:wrap}.lbs .env{position:relative;width:95mm;height:55mm;margin:0!important;padding:5mm!important;border:.2mm dashed #888;color:#000;box-shadow:none!important;break-after:auto;break-inside:avoid}.lbs .car{float:right;font-size:26pt;font-weight:900;line-height:1}.lbs .fr{position:static;font-size:' + 8 * x.pt / 100 + 'pt;margin-bottom:3mm' + (x.from ? '' : ';display:none') + '}.lbs .tn{position:static;font-size:' + 11 * x.pt / 100 + 'pt}.lbs .tn b{font-size:1.27em}', '<div class="lbs">' + e.map(function (b) { return hEnv(b); }).join('') + '</div>');
    return envPage(k, x, ENVS[k] + sub, e.map(function (b) { return hEnv(b, x); }).join(''));
  }
  /* 每車清單：這一車有哪幾家、每家要裝什麼，最右邊給司機送到打勾。上面有別家的名字，所以字寫很大叫人不要寄出去；不寫金額 */
  function listPage(car) {
    var q = (seqs()[MONTH] || []).filter(function (x) { return x.c === car; }).sort(function (a, b) { return a.i - b.i; }), n = 0;
    var r = q.map(function (x) {
      var bs = L.filter(function (b) { return seqKey(b) === x.k; }), live = bs.filter(function (b) { return b.billStatus !== 'CheckOut' || b._on; });
      // 一種紙一欄：有就打勾，沒有就寫「沒有」（2026-12-28 擁有者：帳單一欄直接顯示有什麼、沒有什麼）
      var tds = LCOLS.map(function (c) {
        var has = live.filter(function (b) { return b._w[c[0]]; });
        return '<td>' + (c[0] === 'farm' && !has.length && live.some(function (b) { return b._odd; }) ? '<b>另外開</b>' : !has.length ? '<span class="x">沒有</span>' : '<b class="v">✓</b>' + (has.length > 1 && c[0] !== 'env' ? ' ' + has.length + ' 份' : '')) + '</td>';
      }).join('');
      if (live.some(function (b) { return b._err; })) tds = '<td colspan="' + LCOLS.length + '"><b>⚠ 帳單沒印出來，信封先不要封</b></td>';
      else if (!live.length) tds = '<td colspan="' + LCOLS.length + '"><b>' + (bs.length ? '已付款，不用送' : '還沒有帳單，信封先抽出來') + '</b></td>';
      else if (live.some(function (b) { return b._w.file; }) && !live.some(function (b) { return b._odd || LCOLS.some(function (c) { return b._w[c[0]]; }); })) tds = '<td colspan="' + LCOLS.length + '">只給電子檔，不用裝信封</td>';
      else if (live.some(function (b) { return b._w.env; })) n++;
      return '<tr><td class="no">' + x.i + '</td><td class="who1"><b>' + esc(bs.length ? nameOf(bs[0]) : x.n) + '</b></td>' + tds + '<td class="v">□</td></tr>';
    }).join('');
    return '<section class="pg dv"><h1>' + esc(car) + '　帳單清單　共 ' + n + ' 封</h1><div>' + esc(MONTH) + '　自己看的，<b>不要寄出去</b>。後面的紙和信封都照這個順序，打勾的全部放進同一個信封。</div><table><thead><tr><th>第幾份</th><th>客戶</th>' + LCOLS.map(function (c) { return '<th>' + c[1] + '</th>'; }).join('') + '<th>送到</th></tr></thead><tbody>' + r + '</tbody></table></section>';
  }
  function withLists(l, f) { // 只印一家（補印）不用清單
    var one = l.every(function (b) { return b.buyerId === l[0].buyerId; }), last = '';
    return l.map(function (b) { var p = !one && b._car !== last ? listPage(b._car) : ''; last = b._car; return p + f(b); }).join('');
  }
  function envPage(k, x, title, body) {
    return page(title, '印表機選「<b>' + PQ[k] + '</b>」，信封直的放在印表機<b>後面</b>的進紙槽，封口那一頭朝下，要印的那面朝自己。', envCss(x), body);
  }
  /* 試印一個：綠色，同一個信封可以重複試；正式的一律黑色 */
  function testPage(k, x) {
    var F = ['蔬鄉合作社', CO['擎燁'].addr, TEL || '電話'];
    return envPage(k, x, ENVS[k] + ' 試印', envBox(F, '臺中市○○區測試路 100 號', '測試客戶', '', x, carTag('3車'))).replace('</head>', '<style>.env,.env *{color:#009a3e!important}</style></head>');
  }
  /* 把尺寸寫進「信封印表機設定.cmd」再下載，會計按兩下就好，不用再打一次 */
  function printerFile(k, z) {
    var url = BASE + encodeURIComponent('信封印表機設定.cmd');
    return fetch(url, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (t) {
      if (t.indexOf('@echo off') !== 0) throw 0;
      t = t.replace(/\r?\n/g, '\r\n').replace('@echo off\r\n', '@echo off\r\nset "MK_ENV_SIZE=' + z + '"\r\n');
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: 'application/octet-stream' })); a.download = ENVS[k] + ' ' + z + ' 印表機設定.cmd';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
      status('已下載「' + a.download + '」。到下載的地方按兩下打開，看到綠色的「設好了」就可以試印。瀏覽器或電腦跳出警告時，選「保留」「執行」。'); return true;
    }).catch(function () { status('設定檔沒有下載成功，請檢查網路再按一次。'); return false; });
  }
  function setForm() { // 只有信封大小要填，其他都固定（2026-12-26 擁有者）
    var o = box.querySelector('#mk-d-sf'); if (o) { o.remove(); return; }
    var x = setting().env, d = document.createElement('div'), P = [['22,11', '一般 22 × 11'], ['24.1,10.5', '10 號 24.1 × 10.5'], ['23,12', '中式 23 × 12'], ['16.2,11.4', '小張 16.2 × 11.4']];
    loadNoPrice().catch(function () {}); // 試印要用公司電話，先讀好
    d.id = 'mk-d-sf'; d.style.cssText = 'padding:16px 20px;background:#f3f8f4;border-bottom:2px solid #2e7d4f;font-size:17px;line-height:2.2';
    d.innerHTML = '<style>#mk-d-sf button{font:700 16px Microsoft JhengHei;padding:7px 18px;cursor:pointer}#mk-d-sf input,#mk-d-sf select{font:inherit}</style><b>信封大小</b>　<select data-s><option value="">自己量</option>' + P.map(function (p) { return '<option value="' + p[0] + '">' + p[1] + '</option>'; }).join('') + '</select>　寬 <input data-f="w" type="number" step="0.1" style="width:80px"> 高 <input data-f="h" type="number" step="0.1" style="width:80px"> 公分　<button data-t>試印 1 個</button>　<button data-c>關閉</button>' +
      '<div data-m></div><div data-q0><button data-q>設定這台電腦的印表機</button> <span></span></div><div style="font-size:14px;line-height:1.7;color:#444" data-h></div>';
    function q(s) { return d.querySelector(s); }
    function show() {
      var bad = envBad(x), big = !bad && tooBig([x.w, x.h]), pp = paperOf(x), z = pp.w + 'x' + pp.h, same = x.pq === z, k = x.w + ',' + x.h;
      q('[data-m]').textContent = bad || (big ? '這個大小印表機放不進去，會改印 A4 地址貼紙' : ''); q('[data-m]').style.color = '#c62828';
      q('[data-t]').disabled = !!bad || big; q('[data-q0]').style.display = bad || big ? 'none' : '';
      q('[data-q]').style.cssText = same ? 'border:0;background:none;color:#666;text-decoration:underline;font-size:14px;font-weight:400;padding:0' : ''; q('[data-q]').textContent = same ? '重新設定這台電腦的印表機' : '設定這台電腦的印表機';
      q('[data-q0] span').textContent = same ? '' : '← ' + (x.pq ? '換了大小，要再按一次' : '這台電腦第一次用，先按這個') + '，下載的檔案按兩下'; q('[data-q0] span').style.color = '#b45f06';
      q('[data-h]').innerHTML = bad || big ? '' : '信封放印表機<b>後面</b>，一次最多 ' + ENV_MAX + ' 個，封口朝下，要印的那面朝自己。<br>放信封時印表機螢幕會問紙張，選 <b>' + (pp.w === 22 && pp.h === 11 ? 'DL 110 × 220' : Math.round(Math.min(pp.w, pp.h) * 10) + ' × ' + Math.round(Math.max(pp.w, pp.h) * 10)) + ' 公釐、普通紙</b>；選錯會印歪或不印。';
      q('[data-s]').value = P.some(function (p) { return p[0] === k; }) ? k : '';
    }
    function fill() { q('[data-f=w]').value = x.w || ''; q('[data-f=h]').value = x.h || ''; }
    function save() { try { localStorage.setItem(LS_SET, JSON.stringify({ env: { w: x.w, h: x.h, pq: x.pq, pn: 1 } })); } catch (e) { status('沒有存成功：這台電腦的瀏覽器空間滿了。'); } refresh(); show(); }
    [].forEach.call(d.querySelectorAll('[data-f]'), function (e) { e.onchange = function () { x[e.dataset.f] = Math.min(Math.max(Number(e.value) || 0, 0), 60); fill(); save(); }; });
    q('[data-s]').onchange = function () { if (!this.value) return; var v = this.value.split(','); x.w = +v[0]; x.h = +v[1]; fill(); save(); };
    q('[data-t]').onclick = function () { openPage(testPage('env', x)); };
    q('[data-c]').onclick = function () { d.remove(); };
    q('[data-q]').onclick = function () { var pp = paperOf(x), z = pp.w + 'x' + pp.h; printerFile('env', z).then(function (ok) { if (ok) { x.pq = z; save(); } }); };
    fill(); show(); box.insertBefore(d, $('mk-d-body'));
  }
  $('mk-d-ps').onclick = setForm;
  function farmForm() {
    var f = farm(), d = document.createElement('div'); var o = box.querySelector('#mk-d-ff'); if (o) o.remove();
    d.id = 'mk-d-ff'; d.style.cssText = 'padding:12px 14px;background:#fff8e1;border-top:1px solid #e0c060;display:flex;gap:10px;flex-wrap:wrap;align-items:center';
    d.innerHTML = '<b>農民收據的收款人</b><label style="cursor:pointer;border:1px solid #888;border-radius:4px;padding:5px 10px;background:#fff">① 選「農民收據」Excel 帶入 <input type="file" accept=".xlsx" style="display:none"></label><span data-p style="display:inline-flex;width:110px;height:36px"></span><label>② 姓名 <input data-f="name" size="8"></label><label>住址 <input data-f="addr" size="32"></label><label>身分證字號 <input data-f="id" size="12" autocomplete="off"></label><button data-s style="font:inherit;font-weight:700;padding:5px 16px;cursor:pointer">存在這台電腦</button><button data-c style="font:inherit;padding:5px 12px;cursor:pointer">關閉</button>';
    var seal = f.seal || '', sealOf = seal ? f.name : '', IN = d.querySelectorAll('input[data-f]'), pv = d.querySelector('[data-p]'); pv.innerHTML = seal ? hSeal({ seal: seal }) : '';
    [].forEach.call(IN, function (i) { i.value = f[i.dataset.f] || ''; });
    d.querySelector('input[type=file]').onchange = async function () {
      var file = this.files[0]; this.value = ''; if (!file) return;
      try {
        var r = await readFarmFile(await file.arrayBuffer()); [].forEach.call(IN, function (i) { if (i.dataset.f !== 'name') i.value = r[i.dataset.f] || ''; }); // 上一個人的資料一律清掉，免得混在一起
        seal = r.seal || ''; sealOf = ''; pv.innerHTML = seal ? hSeal(r) : '';
        status('帶入好了：' + [r.addr && '住址', r.id && '身分證字號', r.seal && '印章'].filter(Boolean).join('、') + '。' + (r.miss.length ? '\n⚠ 沒帶到：' + r.miss.join('、') + '。' : '') + '請看一下對不對，姓名自己打，再按「存在這台電腦」。');
      } catch (e) { status('讀不了這個檔案：' + e.message); }
    };
    d.querySelector('[data-c]').onclick = function () { d.remove(); };
    d.querySelector('[data-s]').onclick = function () {
      var v = { seal: seal }; [].forEach.call(IN, function (i) { v[i.dataset.f] = i.value.trim(); }); v.id = v.id.toUpperCase();
      if (!v.name || !v.addr) { status('姓名和住址都要填。'); return; }
      if (!idOk(v.id)) { status('身分證字號不對，請再看一次。'); return; }
      if (seal && sealOf && sealOf !== v.name) { status('姓名換人了，印章還是上一個人的。請重新選這個人的 Excel。'); return; }
      if (!seal && !confirm('沒有印章圖，收據會印程式用姓名畫的紅框章。這樣可以嗎？')) return;
      v.noSeal = !seal;
      try { localStorage.setItem(LS_FARM, JSON.stringify(v)); } catch (e) { status('沒有存成功：這台電腦的瀏覽器空間滿了。'); return; }
      d.remove(); unready(); status('存好了，只存在這台電腦。請再按一次 ①。');
    };
    box.insertBefore(d, $('mk-d-bar'));
  }
  function idOk(s) { // 國民身分證檢查碼
    if (!/^[A-Z][12]\d{8}$/.test(s)) return false;
    var c = 'ABCDEFGHJKLMNPQRSTUVXYWZIO'.indexOf(s[0]) + 10, t = Math.floor(c / 10) + c % 10 * 9;
    for (var i = 1; i < 9; i++) t += +s[i] * (9 - i);
    return (t + +s[9]) % 10 === 0;
  }
  $('mk-d-fm').onclick = farmForm;
  async function make(k) { // k：a4、a5、env、xls
    if (BUSY) return; var l = want(k); if (!l.length) return;
    if (k === 'a4' && l.some(function (b) { return b._d.farm; }) && !farmOk()) { farmForm(); status('有勾農民收據：請先選農民收據的 Excel 帶入收款人（這台電腦只要做一次），存好再按一次 ①。'); return; }
    if (ENVS[k] && !sizeOf(k)) { if (!box.querySelector('#mk-d-sf')) setForm(); status('請先量一下' + ENVS[k] + '，把寬和高（公分）填在上面的「列印設定」，再按一次。'); return; }
    unready(); var go = null, TT = document.title;
    document.title = '⏳ 整理中，請不要切走';
    lock(true);
    try {
      if (l.some(function (b) { return !b._n; })) { numberAll(l, MONTH); L.sort(byNo); render(); lock(true); l = want(k); }
      await loadNoPrice();
      var need = l.filter(function (b) { return !CACHE[b.id] && !(EARLY && !addrBad(b)); }); // 先印信封只要地址，知道的不用讀訂單
      need.sort(function (a, b) { return new Date(a.fromDate) - new Date(b.fromDate); }); // 期間相近的放一起讀；分批，中途出錯時前面讀好的不用重來
      for (var q = 0; q < need.length; q += 25) {
        var part = need.slice(q, q + 25); if (EARLY) { part = part.filter(addrBad); if (!part.length) continue; } // 前面幾批學到縣市的，不用再讀
        TAG = need.length > 25 ? '第 ' + (q / 25 + 1) + '/' + Math.ceil(need.length / 25) + ' 批　' : '';
        status(TAG + '讀取訂單明細…'); await attach(part, await readOrders(part)); part.forEach(function (b) { if (!b._err) CACHE[b.id] = 1; });
      }
      var ok = l.filter(function (b) { return !b._err; }), bad = l.length - ok.length;
      if (!ok.length) throw new Error('勾選的 ' + l.length + ' 張帳單，訂單都跟帳單對不起來，沒有印');
      if (k === 'xls') {
        if (NOCUST) throw new Error('讀不到帳務系統的客戶資料，不知道哪幾家的發票要分應稅、免稅，先不做電子檔。請按「讀取帳單」再試一次');
        var zip = await zipTool(), fs = [], used = {}, m = MONTH, done = [];
        for (var i = 0; i < ok.length; i++) {
          var b = ok[i], np = hidePrice(nameOf(b)), sh;
          try { // 一家做不出來，不要害其他家也沒有
            if (b._tax && np) throw new Error('備註要分稅，但這一家是不印價格的客戶，沒有做電子檔');
            if (b._tax) { await loadTaxed(); sh = taxSheets(b); } else sh = np ? [detailSheet(b)] : [billSheet(b), detailSheet(b)];
          } catch (e) { b._err = e.message; delete CACHE[b.id]; bad++; continue; }
          var nm = (nameOf(b) + '_' + m + (b._tax ? '_應稅免稅' : np ? '_送貨明細' : '_帳單明細')).replace(/[\\\/:*?"<>|]/g, '_'); if (used[nm]) nm += '_' + b.billNo; used[nm] = 1;
          fs.push({ name: nm + '.xlsx', blob: await book(zip, sh) }); done.push(b);
        }
        ok = done; if (!ok.length) throw new Error('沒有做出電子檔，原因請看表格的紅字');
        var out = fs[0].blob, fn = fs[0].name;
        if (fs.length > 1) { var ent = []; for (var j = 0; j < fs.length; j++) ent.push({ name: fs[j].name, data: new Uint8Array(await fs[j].blob.arrayBuffer()) }); out = new Blob([await zip(ent)], { type: 'application/zip' }); fn = m + '_電子檔_' + fs.length + '家.zip'; }
        if (window.__MK_BD_CAPTURE) window.__MK_BD_CAPTURE(k, fs); else { var a = document.createElement('a'); a.href = URL.createObjectURL(out); a.download = fn; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000); }
      } else {
        go = function () { ready(k, ok, bad); };
        if (window.__MK_BD_CAPTURE) window.__MK_BD_CAPTURE(k, build(k, ok));
      }
      if (k === 'xls') mark(k, ok);
      status((k === 'xls' ? '好了，' + ok.length + ' 家的檔案在「下載」，請看過再寄給客人。' : k === 'env' && waiting() ? '請先回報剛剛那一批信封，才能印下一批。' : '整理好了，請按下面紅色按鈕打開列印頁。') + (bad ? '\n⚠ 有 ' + bad + ' 張帳單沒有做，原因請看表格的紅字。' : ''));
    } catch (e) { status('發生錯誤：' + e.message); console.error(e); }
    finally { document.title = TT; lock(false); renote(); refresh(); if (go) go(); }
  }
  [].forEach.call(box.querySelectorAll('.go'), function (b) { b.onclick = function () { make(b.dataset.k); }; });
  if (window.__MK_BD_MANUAL) { if (waiting()) envRun([], 0); } else run(); // 打開就自己讀，不用再按一次
  window.__MK_BD = { ready: ready, setting: setting, envCss: envCss, testPage: testPage, setForm: setForm, build: build, book: book, billSheet: billSheet, detailSheet: detailSheet, taxSheets: taxSheets, loadTaxed: loadTaxed, zipTool: zipTool, loadNoPrice: loadNoPrice, run: run, make: make, bills: function () { return L; }, refresh: refresh, render: render, capital: capital, hFarmer: hFarmer, readFarmFile: readFarmFile, sheetRows: sheetRows, windowOf: windowOf, view: view, sentRows: sentRows, limits: limits, cycleOf: cycleOf, carOf: carOf, numberAll: numberAll, setSaved: function (s) { SAVED = s; } };
})();

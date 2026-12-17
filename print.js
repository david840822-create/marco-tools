/* 馬可後台：依車號排序列印出貨明細（書籤小工具）
 * 用法：在 supply-admin.super-marco.com 任一頁按書籤 → 勾選批次 → 產生出貨單 → 列印
 * 原理：用後台自己的頁面（隱藏 iframe）讀取每個批次的訂單與車次，
 *      再載入官方「出貨明細」版面，把每張單依車次 A01→A02→…→B01… 重新排列合併成一份。
 */
(async function () {
  var ORIGIN = location.origin;
  var CS = document.currentScript && document.currentScript.src;
  var BASE = window.__MK_BASE || (CS ? CS.replace(/[^\/]*(\?.*)?$/, '') : 'https://david840822-create.github.io/marco-tools/');
  if (!/super-marco\.com$/.test(location.hostname)) {
    alert('請在馬可供應商後台（supply-admin.super-marco.com）的頁面上使用這個書籤。');
    return;
  }
  var old = document.getElementById('mk-sort-panel');
  if (old) old.remove();

  /* ---------- 小工具 ---------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function txt(el) { return (el && el.innerText || '').replace(/\s+/g, ' ').trim(); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function loadFrame(url, ready, timeout) {
    timeout = timeout || 40000;
    return new Promise(function (resolve, reject) {
      var f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1400px;height:1000px;visibility:hidden;';
      f.src = url;
      document.body.appendChild(f);
      var t0 = Date.now();
      var iv = setInterval(function () {
        var r = null;
        try { r = ready(f.contentDocument, f.contentWindow); } catch (e) { r = null; }
        if (r) { clearInterval(iv); resolve({ frame: f, result: r }); }
        else if (Date.now() - t0 > timeout) { clearInterval(iv); f.remove(); reject(new Error('載入逾時：' + url)); }
      }, 200);
    });
  }

  /* 等到某個數量連續穩定 N 次才算載入完成 */
  function stableCounter(getCount, times) {
    var last = -1, same = 0;
    return function (doc) {
      var n = getCount(doc);
      if (n > 0 && n === last) same++; else same = 0;
      last = n;
      return same >= (times || 3) ? n : 0;
    };
  }

  function rowOrderId(tr) {
    var k = Object.keys(tr).find(function (k) { return k.indexOf('__reactFiber') === 0; });
    var f = k && tr[k];
    for (var i = 0; i < 8 && f; i++) {
      if (typeof f.key === 'string' && /^data-\d+$/.test(f.key)) return f.key.slice(5);
      f = f.return;
    }
    return null;
  }

  function carKey(car) {
    var m = /^\s*([A-Za-z])\s*0*(\d*)\s*$/.exec(car || '') || /([A-Za-z])\s*0*(\d+)/.exec(car || '');
    if (!m) return { letter: '~', num: 9999, label: car || '未分車' };
    var L = m[1].toUpperCase();
    if (!m[2]) return { letter: L, num: 9998, label: L };
    return { letter: L, num: parseInt(m[2], 10), label: L + String(m[2]).padStart(2, '0') };
  }


  /* ---------- 出貨單客製（要改名單或文字，改這裡就好） ----------
   * 版面原則（2026-11-24 重排）：一張 A5 給兩種人看
   *   上方「司機區」：車號、客戶名稱、配送日期最大；配送備註／訂單備註有寫才出現（加粗加框）；地址、收件人小字一行。
   *   中間「客人區」：品名、數量、單價、金額，數字去掉多餘的 .0；右側備註框說明價格與秤重。
   *   最下方：合計（右）＋公司名稱、地址、電話（左，小字）。
   * NO_PRICE      預算制客戶：整張單不印單價、金額、合計。客戶名稱（去掉空白）「包含」其中一個就算；
   *               但名稱有「私人」的（私人購買）照常印價格。
   * PRICE_NOTE    一般客戶右側備註框（\n 換行，第一行加粗）。
   * NOPRICE_NOTE  預算制客戶右側備註框。
   * COMPANY       公司名稱（空白＝用後台的供應商名稱）、電話。
   * COL_W         欄寬：序號、品名、數量/單位、單價、金額、備註（加起來 100%）。 */
  var NO_PRICE = ['勝智老人長期照顧中心', '慈恩老人養護中心', '佳恩(清泉)長照', '潭秀幼兒園', '廍子幼兒園', '葳群公益慈善事業基金會', '永靖葳群', '葳群-珍瑩外籍', '葳群外籍'];
  var PRICE_NOTE = '※ 價格僅供核對\n・秤重計價的品項（雞鴨、肉品、海鮮等），依出貨時實際秤重計價，單上的數量、金額可能與實際不同。\n・代購等品項價格可能調整。\n實際金額以系統帳單為準。';
  var NOPRICE_NOTE = '※ 秤重計價的品項\n（雞鴨、肉品、海鮮等）依出貨時實際秤重，數量可能與單上不同。';
  var COMPANY = { name: '蔬鄉合作社', phone: '04-25603868' };
  var COL_W = ['4%', '27%', '18%', '8%', '11%', '32%'];
  var CAR_NUM = true; /* 車號方塊改顯示：A→1車、B→2車、C→3車… */

  /* ---------- 自取：出貨單跟理貨儀表板連動（2026-11-30 使用者要求） ----------
   * 固定配送（有車號）的客戶改自取時，理貨儀表板、貼紙、採購單都顯示「自取」，出貨單也要一樣，
   * 不然出貨單還排在原本那台車，貨就被送出去了。
   *   - 哪些訂單是自取：問「理貨作業」App（?api=pickup）。跟儀表板同一份清單，含組長在裝箱頁手動加／取消的。
   *     理貨 App 回的是訂單商品 ID，這裡用批次匯出檔把商品 ID 對回訂單編號（不用名字對）。
   *     理貨 App 的網址每台電腦自己存（跟「自動匯入理貨結果」同一個 mk-tally-url），不寫進這個公開的 repo。
   *   - 問不到（這台沒設定網址、理貨 App 還是舊版、網路問題）→ 只照訂單備註判斷，面板和出貨單上方都會提醒。
   *   - 自取、有配送路線、還沒分配車次的單 → 分到自取專用的車次 PICKUP_LETTER，不會分到原本那台車。
   *     已經分配好的單不動（跟原本一樣只處理未分配的），只提醒。沒有配送路線的自取單後台不能勾選，照舊不分配。
   *   - 出貨單：車號方塊印「自取」（小字附原本的車號），自己排一疊，放在所有車的後面。
   * 備註怎麼寫算自取，跟理貨 App 的 pickupFromText 是同一套（改規則兩邊一起改）。 */
  var PICKUP_LETTER = 'G';
  var TALLY_URL_KEY = 'mk-tally-url';
  var PK_RE = /自取/;
  var PK_NOT_RE = /(不|非|勿|別|免|無須|不用|不要|取消|改回)\s*自取|自取\s*(取消|改配送|改送|作廢)/;
  var PK_MARKET_RE = /([\u4e00-\u9fff]{0,2})市場\s*自取/;
  var PK_STOP_RE = /[到在去於至請會要我明今後天早晚上下午中直接改成為一樣還是送放拿]/;
  function pickupFromText(note) {
    var s = String(note == null ? '' : note).trim();
    if (!s || !PK_RE.test(s) || PK_NOT_RE.test(s)) return null;
    var m = s.match(PK_MARKET_RE);
    if (!m) return { tag: '自取' };
    return { tag: (PK_STOP_RE.test(m[1]) ? '' : m[1]) + '市場自取' };
  }
  function pickKey() { return { letter: '|', num: 0, label: '自取' }; } /* 排在 A～Z 車後面、「未分車」前面 */

  var MK_CSS = ''
    /* 整張單：字型、表格線 */
    + '.product-section{font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif!important;color:#000}'
    + '.product-table{border-collapse:collapse!important}'
    + '.product-table thead tr.customer-header th{font-size:11px!important;font-weight:400!important;border-top:0!important;border-bottom:1px solid #000!important;padding:2px 4px!important;white-space:nowrap}'
    + '.product-table tbody td{font-size:12.5px!important;padding:1.5px 4px!important;line-height:1.35!important;border:0!important;border-bottom:0.5px dotted #999!important;white-space:normal!important;overflow-wrap:anywhere;word-break:break-word;vertical-align:top}'
    + '.product-table tbody tr:last-child td{border-bottom:0!important}'
    + '.product-table .col-sequence{text-align:center!important;color:#555;padding-left:0!important;padding-right:0!important}'
    + '.product-table .col-product{text-align:left!important}'
    + '.product-table tbody td.mk-qty{text-align:left!important;padding-left:8px!important;padding-right:2px!important;white-space:nowrap!important}'
    /* 「數量」標題對齊單位：8（左留白）＋58（數字框）＋3（間隔）＝69px */
    + '.product-table thead tr.customer-header th.col-quantity{text-align:left!important;padding-left:69px!important;padding-right:0!important}'
    + '.product-table .col-price,.product-table .col-amount{text-align:right!important}'
    + '.product-table td.mk-qty .mk-n{display:inline-block!important;width:auto!important;min-width:58px;text-align:right!important;vertical-align:top}'
    + '.product-table td.mk-qty .mk-u{display:inline-block!important;width:auto!important;text-align:left!important;margin-left:3px;vertical-align:top;white-space:nowrap}'
    + '.product-table td.mk-qty .mk-ux{display:inline;font-size:9.5px;color:#333;white-space:nowrap}'
    /* 右側備註框 */
    + '.product-table td.mk-note-td{border:0!important;padding:0 0 0 8px!important;vertical-align:top!important}'
    + '.product-table thead th.mk-note-h{padding-left:8px!important;text-align:left!important}'
    + '.mk-note-box{border:0.5px solid #000;border-radius:3px;padding:3px 6px;margin-top:2px;font-size:10px;line-height:1.4;color:#000;font-weight:400;text-align:left;white-space:normal;word-break:break-all}'
    + '.mk-note-box b{font-weight:700;font-size:10.5px}'
    + '.mk-note-box .mk-nl{display:block;margin-top:1px}'
    /* 司機區 */
    + '.product-table thead tr.supplier-header th{padding:0 0 3px 0!important;border:0!important}'
    + '.mk-head{text-align:left;font-weight:400;color:#000}'
    + '.mk-d1{display:grid;grid-template-columns:auto 1fr auto;align-items:stretch;border:1.5px solid #000;border-radius:3px;overflow:hidden}'
    + '.mk-car{background:#000;color:#fff;font-size:26px;font-weight:700;padding:0 12px;display:flex;align-items:center;justify-content:center;min-width:70px;white-space:nowrap;-webkit-print-color-adjust:exact;print-color-adjust:exact}'
    + '.mk-car.mk-pick{flex-direction:column;line-height:1.1;padding:2px 12px}'
    + '.mk-car.mk-pick-long{font-size:16px;max-width:150px;white-space:normal;text-align:center}'
    + '.mk-pick-o{font-size:10px;font-weight:400;margin-top:2px;white-space:nowrap}'
    + '.mk-cust{padding:2px 10px;display:flex;flex-direction:column;justify-content:center;min-width:0}'
    + '.mk-big{font-size:21px;font-weight:700;line-height:1.2;overflow-wrap:anywhere}'
    + '.mk-date{padding:2px 12px;border-left:1.5px solid #000;display:flex;flex-direction:column;align-items:center;justify-content:center;white-space:nowrap}'
    + '.mk-lbl{font-size:10px;font-weight:400;line-height:1.1;color:#333}'
    + '.mk-date .mk-dv{font-size:21px;font-weight:700;line-height:1.15}'
    + '.mk-hot{display:flex;gap:6px;align-items:baseline;margin-top:3px;border:1px solid #000;border-left:5px solid #000;border-radius:2px;padding:2px 6px;font-size:14px;font-weight:700;line-height:1.35}'
    + '.mk-hot .mk-tag{flex:0 0 auto;font-size:10.5px;font-weight:700;white-space:nowrap}'
    + '.mk-hot .mk-tx{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}'
    + '.mk-addr{display:flex;gap:12px;margin:3px 0 2px;font-size:11px;line-height:1.35;color:#000}'
    + '.mk-addr .mk-a{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}'
    + '.mk-addr .mk-rc{flex:0 1 auto;max-width:45%;overflow-wrap:anywhere;text-align:right}'
    + '.mk-addr .mk-k{color:#444;margin-right:4px}'
    /* 頁尾：公司資料（左）＋合計（右） */
    + '.mk-foot{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;border-top:1px solid #000;margin-top:2px;padding:3px 4px 0;font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#000}'
    + '.mk-co{font-size:10px;line-height:1.35;color:#222}.mk-co b{font-size:13.5px;color:#000;margin-right:8px;letter-spacing:1px}.mk-co span{margin-right:8px;white-space:nowrap}'
    + '.mk-tot{font-size:11px;white-space:nowrap;text-align:right}.mk-tot span{margin-left:10px}.mk-tot b{font-size:15px;margin-left:4px}';

  function val(x) { return x && x !== '-' ? x : ''; }
  /* 數字整理：1.00 → 1、450.0 → 450、1,250.0 → 1,250、393.30 → 393.3 */
  function tidyNum(s) {
    return String(s).replace(/(\d)\.(\d*?)0+(?=\D|$)/g, function (m, a, b) { return a + (b ? '.' + b : ''); });
  }

  /* 重排抬頭（司機區）。讀不到必要欄位就保留後台原本的樣子，不冒險。 */
  /* 出貨明細上的訂單備註（判斷自取用；讀不到回空字串） */
  function secOrderNote(sec) {
    var v = '';
    [].forEach.call(sec.querySelectorAll('thead tr.supplier-header > th .info-item'), function (it) {
      var l = it.querySelector('.info-label'), x = it.querySelector('.info-value');
      if (l && l.textContent.replace(/\s+/g, '') === '訂單備註') v = x ? x.textContent.replace(/\s+/g, ' ').trim() : '';
    });
    return v && v !== '-' ? v : '';
  }
  /* pickup＝這張單是自取（{tag, route}）：車號方塊改印牌子的字 */
  function headerV2(sec, pickup) {
    var th = sec.querySelector('thead tr.supplier-header > th');
    if (!th) return null;
    var info = {};
    [].forEach.call(th.querySelectorAll('.info-item'), function (it) {
      var l = it.querySelector('.info-label'), v = it.querySelector('.info-value');
      if (l) info[l.textContent.replace(/\s+/g, '')] = v ? v.textContent.replace(/\s+/g, ' ').trim() : '';
    });
    if (!('客戶名稱' in info) || !('配送日期' in info) || !('送貨地址' in info)) return null;
    function g(sel) { var e = th.querySelector(sel); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; }
    var co = { name: COMPANY.name || g('.supplier-name'), addr: g('.supplier-addr'), phone: COMPANY.phone || g('.supplier-phone') };
    var carEl = th.querySelector('.car-number');
    var car = carEl ? carEl.textContent.trim() : '';
    var m = /^([A-Za-z])$/.exec(car);
    if (CAR_NUM && m) car = (m[1].toUpperCase().charCodeAt(0) - 64) + '車';
    var dm = /(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/.exec(info['配送日期']);
    var date = dm ? (+dm[2]) + '/' + (+dm[3]) : info['配送日期'];
    function hot(k, v) { return val(v) ? '<div class="mk-hot"><span class="mk-tag">' + k + '</span><span class="mk-tx">' + esc(v) + '</span></div>' : ''; }
    th.innerHTML = '<div class="mk-head">'
      + '<div class="mk-d1">'
      + (pickup
        ? '<div class="mk-car mk-pick' + (pickup.tag.length > 3 ? ' mk-pick-long' : '') + '">' + esc(pickup.tag) + (pickup.route ? '<span class="mk-pick-o">原' + esc(pickup.route) + '</span>' : '') + '</div>'
        : '<div class="mk-car">' + esc(car || '-') + '</div>')
      + '<div class="mk-cust"><span class="mk-lbl">客戶名稱</span><div class="mk-big">' + esc(info['客戶名稱']) + '</div></div>'
      + '<div class="mk-date"><span class="mk-lbl">配送日期</span><span class="mk-dv">' + esc(date) + '</span></div>'
      + '</div>'
      + hot('配送備註', info['配送備註'])
      + hot('訂單備註', info['訂單備註'])
      + '<div class="mk-addr"><span class="mk-a"><span class="mk-k">送貨地址</span>' + esc(val(info['送貨地址']) || '-') + '</span>'
      + (val(info['收件人']) ? '<span class="mk-rc"><span class="mk-k">收件人</span>' + esc(info['收件人']) + '</span>' : '') + '</div>'
      + '</div>';
    return co;
  }

  function nameKey(x) { return String(x || '').replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')').toLowerCase(); }
  function isNoPrice(name) {
    var n = nameKey(name);
    if (/私人/.test(n)) return false; // 客戶名稱有「私人」＝私人購買，要印價格（例如慈恩的私人單）
    return !!n && NO_PRICE.some(function (x) { return x && n.indexOf(nameKey(x)) >= 0; });
  }
  /* 改出貨單版面：司機區、欄位、數字、備註欄、頁尾；預算制客戶拿掉價格 */
  function customize(sec, noPrice, pickup) {
    var doc = sec.ownerDocument;
    var table = sec.querySelector('table.product-table') || sec.querySelector('table');
    if (!table) return;
    var co = headerV2(sec, pickup);
    var cg = table.querySelector('colgroup');
    if (cg) {
      var col = doc.createElement('col'); col.className = 'mk-col-note'; cg.appendChild(col);
      [].forEach.call(cg.children, function (c, i) { if (COL_W[i]) c.style.setProperty('width', COL_W[i], 'important'); });
    }
    [].forEach.call(table.querySelectorAll('thead th[colspan]'), function (th) {
      var n = +th.getAttribute('colspan'); if (n >= 5) th.setAttribute('colspan', n + 1);
    });
    var hr = table.querySelector('thead tr.customer-header') || [].slice.call(table.querySelectorAll('thead tr')).pop();
    if (hr) {
      var q = hr.querySelector('th.col-quantity'); if (q) q.textContent = '數量';
      var s0 = hr.querySelector('th.col-sequence'); if (s0) s0.textContent = '#';
      var th = doc.createElement('th'); th.className = 'mk-note-h'; th.textContent = '備註'; hr.appendChild(th);
    }
    [].forEach.call(table.querySelectorAll('tbody tr'), function (tr) {
      var tds = tr.children;
      if (tds.length >= 5) {
        tds[0].classList.add('col-sequence'); tds[1].classList.add('col-product');
        var qty = tds[2]; qty.classList.add('mk-qty');
        var sp = qty.querySelectorAll('span');
        if (sp.length >= 2) {
          sp[0].textContent = tidyNum(sp[0].textContent.trim()); sp[0].className = 'mk-n';
          /* 單位像「條|秤重台斤計價」：文字不改、不換行，「|」後面的說明用小字 */
          var u = sp[1].textContent.trim(), cut = u.indexOf('|');
          sp[1].className = 'mk-u';
          if (cut > 0) sp[1].innerHTML = esc(u.slice(0, cut)) + '<span class="mk-ux">' + esc(u.slice(cut)) + '</span>';
        }
        else qty.textContent = tidyNum(qty.textContent.trim());
        [].forEach.call(tr.querySelectorAll('td.col-price, td.col-amount'), function (c) { c.textContent = tidyNum(c.textContent.trim()); });
      }
      var td = doc.createElement('td'); td.className = 'mk-note-td'; tr.appendChild(td);
    });
    /* 頁尾：合計＋公司資料（取代後台的「貨品總價／運費／總計」那一列） */
    var tot = '';
    var sum = sec.querySelector('.summary-section');
    if (sum && !noPrice) {
      var items = {};
      [].forEach.call(sum.querySelectorAll('.summary-item'), function (it) {
        var k = it.querySelector('.col-span-item'), v = it.querySelector('.info-value');
        if (k && v) items[k.textContent.replace(/\s+/g, '')] = tidyNum(v.textContent.replace(/\s+/g, ' ').trim());
      });
      var ship = items['運費'] || '';
      var hasShip = ship && !/^NT\$?\s*0$/.test(ship.replace(/\s+/g, ' '));
      if (items['總計']) tot = (hasShip ? '<span>貨品 ' + esc(items['貨品總價'] || '') + '</span><span>運費 ' + esc(ship) + '</span>' : '') + '<span>合計<b>' + esc(items['總計']) + '</b></span>';
    }
    [].forEach.call(sec.querySelectorAll('.summary-section'), function (el) { el.remove(); });
    if (co) {
      var foot = doc.createElement('div'); foot.className = 'mk-foot';
      foot.innerHTML = '<div class="mk-co"><b>' + esc(co.name || '') + '</b>' + (co.addr ? '<span>' + esc(co.addr) + '</span>' : '') + (co.phone ? '<span>電話 ' + esc(co.phone) + '</span>' : '') + '</div>'
        + '<div class="mk-tot">' + tot + '</div>';
      sec.appendChild(foot);
    }
    if (noPrice) { // 預算制：整張單都不印價格
      [].forEach.call(table.querySelectorAll('th.col-price, th.col-amount, td.col-price, td.col-amount'), function (el) { el.textContent = ''; });
      sec.setAttribute('data-mk-noprice', '1');
    }
  }
  /* 切頁之後：每一頁的備註欄合併成一格，放說明文字 */
  function placeNote(html) {
    var t = document.createElement('template');
    t.innerHTML = html;
    var sec = t.content.firstElementChild;
    if (!sec) return html;
    var cells = sec.querySelectorAll('tbody td.mk-note-td');
    if (!cells.length) return html;
    cells[0].setAttribute('rowspan', cells.length);
    var lines = (sec.getAttribute('data-mk-noprice') ? NOPRICE_NOTE : PRICE_NOTE).split('\n');
    cells[0].innerHTML = '<div class="mk-note-box"><b>' + esc(lines[0]) + '</b>' + lines.slice(1).map(function (l, i) {
      return '<span class="mk-nl"' + (i === lines.length - 2 && lines.length > 2 ? ' style="font-weight:700"' : '') + '>' + esc(l) + '</span>';
    }).join('') + '</div>';
    for (var i = 1; i < cells.length; i++) cells[i].remove();
    return sec.outerHTML;
  }


  /* ---------- 長訂單分頁：每一頁都有完整抬頭 ----------
   * 紙張 210×140mm、邊界 2mm → 可印區 206×136mm。
   * 用隱藏 iframe 套「列印用 CSS」量每張單的高度，超過一頁就自己切開，
   * 每一頁都複製抬頭（客戶、地址、車號），並標上「第 1/2 頁」。 */
  var PAGE_W_MM = 206, PAGE_H_MM = 136, SAFE_MM = 8;

  function markPage(sec, name, p, n) {
    var doc = sec.ownerDocument;
    var tag = doc.createElement('span');
    tag.className = 'mk-pg';
    tag.textContent = '（第 ' + p + '/' + n + ' 頁）';
    tag.setAttribute('style', 'font-weight:700;margin-left:4px;white-space:nowrap');
    var head = sec.querySelector('thead') || sec;
    var target = null;
    if (name) {
      [].some.call(head.querySelectorAll('*'), function (el) {
        if (!el.children.length && el.textContent.trim() === name) { target = el; return true; }
        return false;
      });
    }
    if (target) { target.appendChild(tag); return; }
    var th = head.querySelector('th') || head;
    th.insertBefore(tag, th.firstChild);
  }

  async function paginate(list, css, open, close, bodyCls) {
    var f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1200px;height:2000px;visibility:hidden;';
    document.body.appendChild(f);
    var d = f.contentDocument;
    d.open();
    d.write('<!doctype html><html><head><meta charset="utf-8"><base href="' + ORIGIN + '/">'
      + '<style>' + css.replace(/@media\s+print/gi, '@media all') + '</style>'
      + '<style>html,body{margin:0!important;padding:0!important}body{width:' + PAGE_W_MM + 'mm!important}</style>'
      + '</head><body class="' + esc(bodyCls || '') + '">' + open + list.map(function (s) { return s.html; }).join('') + close + '</body></html>');
    d.close();
    try { await d.fonts.ready; } catch (e) {}
    await sleep(400);
    var limit = (PAGE_H_MM - SAFE_MM) * 96 / 25.4;
    var secs = d.querySelectorAll('.product-section');
    var out = [];
    list.forEach(function (s, i) {
      var sec = secs[i];
      var table = sec && sec.querySelector('table');
      var tbody = table && table.querySelector('tbody');
      var total = sec ? sec.getBoundingClientRect().height : 0;
      if (!tbody || total <= limit) { s.pages = 1; out.push(s); return; }
      var rows = [].slice.call(tbody.rows);
      var hs = rows.map(function (r) { return r.getBoundingClientRect().height; });
      var tableH = table.getBoundingClientRect().height;
      var overhead = tableH - tbody.getBoundingClientRect().height; /* 抬頭 + 欄位標題 */
      var tail = total - tableH;                                     /* 合計列 */
      var chunks = [], cur = [], used = overhead;
      rows.forEach(function (r, idx) {
        if (cur.length && used + hs[idx] > limit) { chunks.push(cur); cur = []; used = overhead; }
        cur.push(idx); used += hs[idx];
      });
      if (used + tail > limit && cur.length > 1) {
        var moved = [];
        while (cur.length > 1 && used + tail > limit) { var k = cur.pop(); used -= hs[k]; moved.unshift(k); }
        chunks.push(cur); cur = moved;
      }
      chunks.push(cur);
      if (chunks.length < 2) { s.pages = 1; out.push(s); return; }
      chunks.forEach(function (ch, ci) {
        var c = sec.cloneNode(true);
        var cb = c.querySelector('tbody');
        [].slice.call(cb.rows).forEach(function (r, idx) { if (ch.indexOf(idx) < 0) r.remove(); });
        if (ci < chunks.length - 1) {
          [].slice.call(c.children).forEach(function (el) { if (el.tagName !== 'TABLE') el.remove(); });
        }
        markPage(c, s.o.name, ci + 1, chunks.length);
        out.push({ html: c.outerHTML, o: s.o, k: s.k, seq: s.seq, page: ci + 1, pages: chunks.length });
      });
    });
    f.remove();
    return out;
  }

  /* ---------- 取得批次清單 ---------- */
  function readBatchList(doc) {
    var seen = {}, list = [];
    doc.querySelectorAll('a[href*="/delivery-batch/edit/"]').forEach(function (a) {
      var m = /\/delivery-batch\/edit\/(\d+)$/.exec(a.getAttribute('href') || '');
      var tr = a.closest('tr');
      if (!m || !tr || seen[m[1]]) return;
      seen[m[1]] = 1;
      var t = txt(tr);
      var no = (/\b(\d{8})\b/.exec(t) || [])[1] || '';
      var dt = (/(\d{4}\/\d{2}\/\d{2})\s+(\d{2}:\d{2})/.exec(t) || []);
      var status = (/(進行中|已結束|已停止|已中斷|[^\s]*完成)/.exec(t) || [])[1] || '';
      list.push({ id: m[1], no: no, date: dt[1] || '', time: dt[2] || '', status: status });
    });
    return list;
  }

  var panel = document.createElement('div');
  panel.id = 'mk-sort-panel';
  panel.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;width:340px;max-height:85vh;overflow:auto;background:#fff;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.25);font:14px/1.5 "Microsoft JhengHei",sans-serif;color:#222;padding:14px;';
  panel.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><b style="font-size:16px;color:#2e7d4f">依車號列印出貨單</b><span id="mk-x" style="cursor:pointer;font-size:20px;line-height:1">×</span></div><div id="mk-body">讀取批次中…</div><div id="mk-status" style="margin-top:8px;color:#555;font-size:13px;white-space:pre-line"></div>';
  document.body.appendChild(panel);
  panel.querySelector('#mk-x').onclick = function () { clearOpenBtn(); panel.remove(); };
  var body = panel.querySelector('#mk-body');
  var statusEl = panel.querySelector('#mk-status');
  function status(s) {
    statusEl.textContent = s;
    var bad = /^⚠⚠/.test(s); // 車次沒分完：整段紅色粗體
    statusEl.style.color = bad ? '#b71c1c' : '#555';
    statusEl.style.fontWeight = bad ? '700' : '';
    statusEl.style.fontSize = bad ? '14px' : '13px';
  }

  var batches = readBatchList(document);
  if (!batches.length) {
    try {
      var got = await loadFrame(ORIGIN + '/delivery-batch/list', stableCounter(function (d) { return readBatchList(d).length; }, 3));
      batches = readBatchList(got.frame.contentDocument);
      got.frame.remove();
    } catch (e) {
      body.textContent = '讀不到批次列表，請先到「出貨批次管理」列表頁再按一次書籤。';
      return;
    }
  }

  /* 全部不勾，使用者自己勾要列印的批次 */
  var html = '<div style="font-size:13px;color:#666;margin-bottom:6px">請勾選要列印的批次（可以勾好幾個）：</div>';
  var lastDate = null;
  batches.forEach(function (b) {
    if (b.date !== lastDate) {
      html += '<div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center"><b style="color:#2e7d4f">' + esc(b.date) + ' 建立</b><a href="#" class="mk-day" data-date="' + esc(b.date) + '" style="font-size:12px;color:#2e7d4f">整天全選</a></div>';
      lastDate = b.date;
    }
    html += '<label style="display:block;cursor:pointer;padding:2px 0"><input type="checkbox" class="mk-b" value="' + esc(b.id) + '" data-no="' + esc(b.no) + '" data-date="' + esc(b.date) + '"> ' + esc(b.no) + '　<span style="color:#888">' + esc(b.time) + ' ' + esc(b.status) + '</span> <span class="mk-pst" data-id="' + esc(b.id) + '"></span></label>';
  });
  html += '<div id="mk-pricewarn"></div><div id="mk-checkres"></div>';
  html += '<label style="display:block;margin-top:8px;font-size:13px"><input type="checkbox" id="mk-autoalloc" checked> 先自動分配還沒分配的車次（1車→A … 6車→F）</label>';
  html += '<label style="display:block;font-size:13px"><input type="checkbox" id="mk-skipcancel" checked> 排除「已取消」訂單</label>';
  html += '<button id="mk-go" style="margin-top:10px;width:100%;padding:10px;background:#2e7d4f;color:#fff;border:0;border-radius:6px;font-size:15px;cursor:pointer">產生出貨單（依車號排序）</button>';
  body.innerHTML = html;
  [].forEach.call(panel.querySelectorAll('.mk-day'), function (a) {
    a.onclick = function (e) {
      e.preventDefault();
      var boxes = [].filter.call(panel.querySelectorAll('.mk-b'), function (c) { return c.getAttribute('data-date') === a.getAttribute('data-date'); });
      var allOn = boxes.every(function (c) { return c.checked; });
      boxes.forEach(function (c) { c.checked = !allOn; });
      a.textContent = allOn ? '整天全選' : '取消整天';
      resetPriceGate();
      clearOpenBtn();
    };
  });

  /* ---------- 價格更新提醒：今天的批次還沒用「更新批次價格」更新過，列印前先警示 ---------- */
  var PRICE_API = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  var upd = null, priceGateOpen = false;
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function mdLabel(d) { var p = String(d).split('-'); return p.length === 3 ? (+p[1]) + '/' + (+p[2]) : d; }
  function batchDay(b) { // 批次建立的作業日 yyyy-MM-dd（凌晨 0～6 點建的算前一天）
    var m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(b.date || '');
    if (!m) return '';
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (b.time && +b.time.slice(0, 2) < 6) d.setDate(d.getDate() - 1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function priceTodo(b) { // 今天的批次、還沒用今天的價格檔更新 → 回傳說明；否則 ''
    if (!upd || batchDay(b) !== upd.today || /已停止|已中斷/.test(b.status)) return '';
    // 只有每天第一批（有預訂單）需要更新價格
    var same = batches.filter(function (x) { return batchDay(x) === batchDay(b) && !/已停止|已中斷/.test(x.status); });
    same.sort(function (x, y) { return (x.date + x.time) < (y.date + y.time) ? -1 : 1; });
    if (!same.length || same[0].id !== b.id) return '';
    var e = upd.log && upd.log[b.no];
    if (!e) return '還沒更新價格';
    if (e.file !== batchDay(b)) return '用了 ' + mdLabel(e.file) + ' 的價格檔';
    return '';
  }
  function resetPriceGate() {
    priceGateOpen = false;
    var w = panel.querySelector('#mk-pricewarn'), g = panel.querySelector('#mk-go');
    if (w) w.innerHTML = '';
    if (g) { g.textContent = '產生出貨單（依車號排序）'; g.style.background = '#2e7d4f'; }
  }
  [].forEach.call(panel.querySelectorAll('.mk-b'), function (c) { c.addEventListener('change', resetPriceGate); });
  (async function () {
    try {
      var seen = [], stop = []; // 順便回報看到的批次（給每天定時寄信提醒用）
      batches.forEach(function (b) { if (/^\d{8}$/.test(b.no)) (/已停止|已中斷/.test(b.status) ? stop : seen).push(b.no); });
      var r = await fetch(PRICE_API + '?action=status&seen=' + seen.slice(0, 30).join(',') + '&stop=' + stop.slice(0, 30).join(','), { redirect: 'follow' });
      var j = await r.json();
      if (j && j.ok) upd = j;
    } catch (e) { upd = null; }
    batches.forEach(function (b) {
      var el = panel.querySelector('.mk-pst[data-id="' + b.id + '"]');
      if (!el || !upd) return;
      var t = priceTodo(b), e = upd.log && upd.log[b.no];
      if (t) el.innerHTML = '<span style="color:#b71c1c;font-size:12px;font-weight:700">⚠ ' + esc(t) + '</span>';
      else if (e && e.file === batchDay(b)) el.innerHTML = '<span style="color:#1b5e20;font-size:12px">✓ 已更新價格</span>';
    });
  })();

  /* ---------- 讀一個批次：訂單 ID、客戶、車次、車次分配進度 ---------- */
  async function readBatch(b, skipCancel) {
    var bp = await loadFrame(ORIGIN + '/delivery-batch/edit/' + b.id, stableCounter(function (d) {
      var rows = d.querySelectorAll('table tbody tr');
      if (!rows.length || !rowOrderId(rows[0]) || !/車次分配\s*\d+\s*\/\s*\d+/.test(d.body.innerText)) return 0;
      return rows.length;
    }, 2));
    var d = bp.frame.contentDocument, warns = [];
    var heads = [].slice.call(d.querySelectorAll('table thead th')).map(txt);
    var iCar = heads.findIndex(function (h) { return h.indexOf('車次') >= 0; });
    var iName = heads.findIndex(function (h) { return h.indexOf('客戶名稱') >= 0; });
    var iState = heads.findIndex(function (h) { return h.indexOf('訂單狀態') >= 0; });
    var iNo = heads.findIndex(function (h) { return h.indexOf('訂單編號') >= 0; });
    var bodyText = d.body.innerText;
    var pageInfo = (/共\s*(\d+)\s*頁/.exec(bodyText) || [])[1];
    if (pageInfo && +pageInfo > 1) warns.push('批次 ' + b.no + ' 有 ' + pageInfo + ' 頁，只抓到第 1 頁（請把「每頁顯示筆數」調大）');
    var am = /車次分配\s*(\d+)\s*\/\s*(\d+)/.exec(bodyText);
    var orders = [];
    d.querySelectorAll('table tbody tr').forEach(function (tr) {
      var tds = tr.children, id = rowOrderId(tr);
      if (!id) return;
      var state = iState >= 0 ? txt(tds[iState]) : '';
      if (skipCancel && /取消/.test(state)) return;
      orders.push({
        id: id, batch: b.no,
        orderNo: iNo >= 0 ? txt(tds[iNo]) : '',
        name: iName >= 0 ? (tds[iName].innerText || '').split('\n')[0].trim() : '',
        car: iCar >= 0 ? txt(tds[iCar]) : ''
      });
    });
    bp.frame.remove();
    return { orders: orders, warns: warns, alloc: am ? { done: +am[1], total: +am[2] } : null };
  }

  /* ---------- 一個批次的完整流程：(分配車次) → 讀訂單 → 載入出貨明細 ---------- */
  async function processBatch(b, opts, prog) {
    prog(b, '讀取訂單…');
    var r = await readBatch(b, opts.skipCancel);
    var res = { b: b, warns: r.warns, allocLog: null, secs: [], css: null, chain: null, pickNames: [], pickWarn: [] };
    var pick = (opts.pick && opts.pick[b.id]) || null; /* 出貨前比對時問好的自取清單 */
    if (opts.autoAlloc && r.alloc && r.alloc.done < r.alloc.total) {
      prog(b, '分配車次中（' + r.alloc.done + '/' + r.alloc.total + ' 已分配）…');
      var pickIds = {};
      if (pick) r.orders.forEach(function (o) { if (pick.byNo[o.orderNo]) pickIds[o.id] = 1; });
      var a = await allocRun(b, { ids: pickIds, byNote: !(pick && pick.ok) });
      res.allocLog = a.log;
      res.allocMissed = a.missed;
      if (a.changed) { prog(b, '重新讀取車次…'); r = await readBatch(b, opts.skipCancel); }
    }
    var orders = r.orders;
    if (!orders.length) { res.warns.push('批次 ' + b.no + ' 沒有可列印的訂單'); return res; }
    /* 名稱有「自取」、後台沒有配送路線（車號沒輸入、後台不能分車）的單 → 照自取印（2026-12-07，跟出貨前比對同一個判斷）。
     * 要先到車次分配頁確認真的沒有路線：有路線的（例如「…-市場自取」走 5車）照車號印。 */
    var noRouteIds = {}, candIds = {};
    var nameCand = orders.filter(function (o) { return carKey(o.car).letter === '~' && /自取/.test(o.name); });
    nameCand.forEach(function (o) { candIds[o.id] = 1; });
    if (nameCand.length) {
      prog(b, '確認名稱有「自取」的單有沒有配送路線…');
      try { (await inAllocQueue(function () { return readUnallocAll(b); })).forEach(function (x) { if (x.id && candIds[x.id] && x.n < 1) noRouteIds[x.id] = 1; }); }
      catch (e) { res.warns.push('批次 ' + b.no + '：讀不到車次分配頁面，' + nameCand.map(function (o) { return o.name; }).join('、') + ' 沒辦法確認是不是自取（' + ((e && e.message) || e) + '）'); }
    }

    prog(b, '載入出貨明細（' + orders.length + ' 張）…');
    var ids = orders.map(function (o) { return o.id; });
    var fallback = stableCounter(function (dd) { return dd.querySelectorAll('.product-section').length; }, 5);
    var pp = await loadFrame(ORIGIN + '/delivery-batch/edit/' + b.id + '/picking-detail?orderIds=' + ids.join(','), function (dd) {
      var n = dd.querySelectorAll('.product-section').length;
      return n >= ids.length ? n : fallback(dd);
    }, 60000);
    var pd = pp.frame.contentDocument;
    await sleep(150);
    var secs = [].slice.call(pd.querySelectorAll('.product-section'));
    if (secs.length !== orders.length) res.warns.push('批次 ' + b.no + '：訂單 ' + orders.length + ' 筆，但出貨明細只有 ' + secs.length + ' 張，請核對');
    var css = '';
    [].forEach.call(pd.styleSheets, function (s) {
      try { [].forEach.call(s.cssRules, function (rr) { css += rr.cssText + '\n'; }); }
      catch (e) { if (s.href) css += '@import url("' + s.href + '");\n'; }
    });
    var chain = [];
    var p = secs[0] && secs[0].parentElement;
    while (p && p !== pd.body) { chain.unshift({ tag: p.tagName.toLowerCase(), cls: p.className || '', style: p.getAttribute('style') || '' }); p = p.parentElement; }
    chain.bodyCls = pd.body.className; chain.htmlCls = pd.documentElement.className;
    res.css = css; res.chain = secs.length ? chain : null;
    secs.forEach(function (sec, i) {
      var o = orders[i];
      if (!o) return;
      if (o.name && sec.innerText.indexOf(o.name) < 0) res.warns.push('對應可能有誤：' + o.name + '（' + o.orderNo + '）');
      o.noPrice = isNoPrice(o.name);
      /* 自取：先看理貨儀表板的清單；問不到才照訂單備註。已經在自取車次裡的也算。 */
      var k = carKey(o.car), note = secOrderNote(sec), noteTag = pickupFromText(note);
      var pu = pick && pick.byNo[o.orderNo] ? pick.byNo[o.orderNo] : null;
      if (!pu && k.letter === PICKUP_LETTER) {
        pu = { tag: '自取', route: '', src: 'car' };
        if (pick && pick.ok) res.pickWarn.push(o.name + '：在自取車次（' + PICKUP_LETTER + '），但理貨儀表板沒有列為自取，請確認（出貨單照自取印）');
      }
      if (!pu && noteTag && !(pick && pick.ok)) pu = { tag: noteTag.tag, route: '', src: 'note' };
      if (!pu && noRouteIds[o.id]) {
        if (pick && pick.ok && pick.offNo[o.orderNo]) res.pickWarn.push(o.name + '：名稱有「自取」、後台沒有配送路線，但理貨儀表板標為「不是自取」，請確認（出貨單照沒有車次印）');
        else pu = { tag: '自取', route: '', src: 'name' };
      }
      if (pu) {
        o.pickup = pu;
        res.pickNames.push(o.name + (pu.route ? '（原' + pu.route + '）' : ''));
        if (k.letter !== PICKUP_LETTER && k.letter !== '~') res.pickWarn.push(o.name + '：自取，但後台車次是 ' + k.label + '（出貨單照自取印、排在自取那一疊；後台車次請改到 ' + PICKUP_LETTER + '）');
      } else if (noteTag && pick && pick.ok && !pick.offNo[o.orderNo]) {
        res.pickWarn.push(o.name + '：訂單備註寫「' + note + '」，但理貨儀表板沒有列為自取（備註可能是後來才加的），請確認');
      }
      var c = sec.cloneNode(true);
      try { customize(c, o.noPrice, o.pickup || null); } catch (e) { res.warns.push('版面調整失敗（' + o.name + '）：' + e.message); c = sec; }
      res.secs.push({ html: c.outerHTML, o: o, k: o.pickup ? pickKey() : k });
    });
    var noCar = orders.filter(function (o) { return carKey(o.car).letter === '~' && !o.pickup; });
    if (noCar.length) res.warns.push('批次 ' + b.no + ' 有 ' + noCar.length + ' 張沒有車次（排在最後）：' + noCar.map(function (o) { return o.name; }).join('、'));
    pp.frame.remove();
    return res;
  }

  /* ---------- 產生出貨單前先比對（2026-11-27 使用者要求）：馬可後台 vs 理貨表格、車號有沒有輸入 ----------
   * 第一次按「產生出貨單」只做比對、把結果列在面板；看過再按一次才真的產生（新分頁要在按下的當下開，不能先等比對）。
   * 理貨表格：價格網路程式 ?action=picking&days=3（最近 3 天理貨表格「匯入馬可系統」分頁），要這台電腦有「價格密碼」。
   * 判斷（用 11/25～11/26 六個批次實測調過，沒有誤報）：
   *   - 後台數量 ≠ 理貨表格「數量(回填)」→ 沒匯入或匯入後被改；一半以上不一樣＝這批看起來還沒匯入
   *   - 理貨表格回填空白 → 還沒回填
   *   - 整張訂單一項都不在理貨表格，而且裡面有「平常會在理貨表格上」的商品 → 可能是表格產生後才加進批次
   *     （單一品項不在表上不報：豆腐、肉品、冷凍品等本來就不在理貨表格，會一直誤報）
   *     「匯入馬可系統」只列已裝箱打勾的品項；需採購／沒裝箱的在「裝箱」分頁（網路程式 box），
   *     在裝箱分頁就算有在理貨表格（2026-11-30：兩張整張都是需採購品的單被誤報）
   *   - 在裝箱分頁、有秤重但沒進匯入頁 → 回填不會套用；實秤換算後跟後台不一樣才報，要手動改
   *   - 車次分配頁「未分配」的單沒有配送路線、名稱也沒有「自取」→ 車號沒輸入（會被當成沒車次排最後） */
  var check = { key: '', res: null };
  function pickedKey() { return [].map.call(panel.querySelectorAll('.mk-b:checked'), function (c) { return c.value; }).join(',') + '|' + (panel.querySelector('#mk-autoalloc').checked ? 1 : 0); }
  function resetCheck() {
    check = { key: '', res: null };
    var el = panel.querySelector('#mk-checkres'), g = panel.querySelector('#mk-go');
    if (el) el.innerHTML = '';
    clearOpenBtn();
    if (g && !priceGateOpen) { g.textContent = '產生出貨單（依車號排序）'; g.style.background = '#2e7d4f'; }
  }
  [].forEach.call(panel.querySelectorAll('.mk-b, #mk-autoalloc'), function (c) { c.addEventListener('change', resetCheck); });
  panel.querySelector('#mk-skipcancel').addEventListener('change', function () { clearOpenBtn(); });
  function fmtN(n) { return isFinite(n) ? String(Math.round(n * 1000) / 1000) : '?'; }
  /* 實秤公斤 → 後台單位的數量（「粒|秤重台斤計價」這類照「|」後面的計價單位）；換不了回 null */
  function unitWord(unit) {
    var s = String(unit || ''), m = /秤重(台斤|公斤|斤|兩)/.exec(s);
    return m ? m[1] : s.split('|')[0].trim();
  }
  function kgToUnit(kg, unit) {
    var u = unitWord(unit);
    if (/^(台斤|斤)$/.test(u)) return kg / 0.6;
    if (/^(公斤|K|KG|kg)$/.test(u)) return kg;
    if (u === '兩') return kg / 0.0375;
    if (/^(公克|克|g)$/.test(u)) return kg * 1000;
    return null;
  }
  async function priceTools() {
    var src = await (await fetch(BASE + 'price.js?t=' + Date.now())).text();
    var T = null;
    window.__MK_PRICE_TEST = function (t) { T = t; };
    try { (0, eval)(src); } finally { delete window.__MK_PRICE_TEST; }
    for (var i = 0; i < 50 && !T; i++) await sleep(100);
    if (!T) throw new Error('載入 price.js 失敗');
    return T;
  }
  async function readPickingRows() {
    var key = ''; try { key = localStorage.getItem('mk-price-key') || ''; } catch (e) {}
    if (!key) return { error: '這台電腦還沒輸入「價格密碼」，讀不到理貨表格，這次只檢查車號' };
    try {
      var r = await (await fetch(PRICE_API + '?key=' + encodeURIComponent(key) + '&action=picking&days=3', { redirect: 'follow' })).json();
      if (!r.ok) return { error: r.badKey ? '價格密碼不對，讀不到理貨表格，這次只檢查車號' : '讀不到理貨表格（' + (r.error || '原因不明') + '），這次只檢查車號' };
      var P = {}, known = {}, B = {};
      r.rows.forEach(function (x) { P[String(x[0]).trim()] = x; known[String(x[2] || '').trim()] = 1; });
      (r.box || []).forEach(function (x) { B[String(x[0]).trim()] = x; }); // 在「裝箱」分頁、沒進匯入頁的（多半是需採購品）
      return { P: P, known: known, B: B, hasBox: !!r.box, files: r.files || [] };
    } catch (e) { return { error: '讀不到理貨表格（' + e.message + '），這次只檢查車號' }; }
  }
  /* 理貨 App 的網址（這台電腦存的）；沒有或格式不對回 '' */
  function tallyUrl() {
    var u = ''; try { u = localStorage.getItem(TALLY_URL_KEY) || ''; } catch (e) {}
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) ? u : '';
  }
  /* 問理貨 App：這幾個批次哪些訂單是自取。回 { by: {批次編號: 那一批的結果}, error, noUrl } */
  async function readTallyPickups(picked) {
    var url = tallyUrl();
    if (!url) return { by: {}, noUrl: true, error: '這台電腦還沒設定「理貨作業」的網址，問不到理貨儀表板的自取清單' };
    var q = picked.map(function (p) {
      var b = batches.filter(function (x) { return x.id === p.id; })[0] || {};
      return p.no + '~' + String(b.date || '').replace(/\D/g, '') + String(b.time || '').replace(/\D/g, '');
    }).join(',');
    try {
      var r = await fetch(url + '?api=pickup&batches=' + encodeURIComponent(q), { cache: 'no-store' });
      var text = await r.text(), j = null;
      try { j = JSON.parse(text); } catch (e) { j = null; }
      if (!j) return { by: {}, error: '理貨作業 App 還是舊版（沒有自取清單的功能），問不到自取清單' };
      if (!j.ok) return { by: {}, error: '理貨作業 App 回報錯誤：' + (j.error || '原因不明') };
      var by = {};
      (j.batches || []).forEach(function (x) { by[x.no] = x; });
      return { by: by, error: '' };
    } catch (e) { return { by: {}, error: '問不到理貨儀表板的自取清單：連不上理貨作業 App，或它還是舊版（' + e.message + '）' }; }
  }
  /* 把理貨 App 回的自取清單（訂單商品 ID）對到這一批後台的訂單（訂單編號）。
   * rows＝批次匯出檔的訂單資料（B 訂單商品ID、F 訂單編號）；live＝這批沒取消的訂單 {訂單編號: 訂單}。 */
  function resolvePickup(tp, rows, live) {
    var pick = { ok: false, overrides: false, byNo: {}, offNo: {}, asks: [], lost: [], why: '' };
    if (!tp) { pick.why = '理貨 App 沒有回這一批'; return pick; }
    if (!tp.found) { pick.why = tp.error || '找不到這一批的理貨表格'; return pick; }
    if (!rows) { pick.why = '這批的訂單匯出失敗，對不到訂單'; return pick; }
    var noOf = {};
    rows.forEach(function (r) {
      var id = String(r.B == null ? '' : r.B).trim(), no = String(r.F == null ? '' : r.F).trim();
      if (id && no) noOf[id] = no;
    });
    function nosOf(e) {
      var seen = {};
      (e.itemIds || []).forEach(function (id) { var no = noOf[String(id).trim()]; if (no) seen[no] = 1; });
      return Object.keys(seen);
    }
    pick.ok = true; pick.overrides = tp.overrides !== false; pick.sheet = tp.sheet || '';
    (tp.pickups || []).forEach(function (e) {
      var nos = nosOf(e);
      if (nos.length === 1 && (!live || live[nos[0]])) pick.byNo[nos[0]] = { tag: e.tag || '自取', route: e.route || '', src: e.src || '', manual: !!e.manual, seq: e.seq, customer: e.customer || '' };
      else pick.lost.push(e);
    });
    (tp.asks || []).forEach(function (e) { var nos = nosOf(e); pick.asks.push({ e: e, no: nos.length === 1 ? nos[0] : '' }); });
    (tp.off || []).forEach(function (e) { nosOf(e).forEach(function (no) { pick.offNo[no] = 1; }); });
    return pick;
  }
  async function checkBatch(b, T, pk, autoAlloc, tp) {
    var issues = [], notes = [], stat = {};
    // 1. 車次分配頁「以訂單顯示」的未分配列表
    //    讀不到只少檢查車號，下面的自取、重量照樣比（2026-12-16：以前這一頁逾時，整批就都沒比）
    var un = [], vf = null;
    try {
      vf = await loadFrame(ORIGIN + '/delivery-batch/edit/' + b.id + '?pageType=vehicle', function (d) { return readVehicles(d) ? 1 : 0; }, 40000);
      un = await showOrders(vf.frame.contentDocument);
    } catch (e) { un = []; issues.push({ lv: 2, t: '車次分配頁讀不到（' + e.message + '），這批沒有檢查車號' }); }
    finally { if (vf) vf.frame.remove(); }
    // 2. 這一批的訂單（已取消的不算）和匯出檔：自取要用商品 ID 對訂單，理貨表格比對也用同一份
    var live = null, liveList = [];
    try { liveList = (await readBatch(b, true)).orders; live = {}; liveList.forEach(function (x) { live[x.orderNo] = x; }); } catch (e) { live = null; liveList = []; }
    var o = null, exportErr = '';
    try { o = T.readOrders(T.openBook(await T.unzip(await T.exportBatch(b)))); } catch (e) { o = null; exportErr = e.message; }
    // 3. 自取
    var pick = resolvePickup(tp && tp.by ? tp.by[b.no] : null, o && o.rows, live);
    var idPick = {};
    liveList.forEach(function (x) { if (pick.byNo[x.orderNo]) idPick[x.id] = pick.byNo[x.orderNo]; });
    var nameOf = function (no, fallback) { return (live && live[no] && live[no].name) || fallback || no; };
    var pkNos = Object.keys(pick.byNo);
    if (pkNos.length) {
      var toAlloc = un.filter(function (r) { return r.id && idPick[r.id] && r.n >= 1 && !r.cb.disabled; }).length;
      notes.push({ t: '自取 ' + pkNos.length + ' 張：出貨單車號印「自取」、排在最後一疊' + (toAlloc ? '；其中 ' + toAlloc + ' 張還沒分配車次，' + (autoAlloc ? '會分到自取車次 ' + PICKUP_LETTER : '「先自動分配」沒有勾，不會分配') : ''),
        list: pkNos.map(function (no) { var p = pick.byNo[no]; return nameOf(no, p.customer) + (p.route ? '（原' + p.route + '）' : '') + (p.manual ? '〔組長手動〕' : ''); }) });
      var wrong = pkNos.filter(function (no) { var x = live && live[no], L = x ? carKey(x.car).letter : '~'; return L !== '~' && L !== PICKUP_LETTER; });
      if (wrong.length) issues.push({ lv: 2, t: wrong.length + ' 張是自取，但已經分在別的車次。出貨單會照自取印、排在自取那一疊；後台車次請手動改到 ' + PICKUP_LETTER + '（或到理貨儀表板確認是不是真的自取）',
        list: wrong.map(function (no) { return nameOf(no) + ' ' + carKey(live[no].car).label; }) });
    }
    if (pick.asks.length) issues.push({ lv: 2, t: pick.asks.length + ' 張的商品備註提到自取，理貨儀表板還沒確認是不是自取。請組長在裝箱頁「自取清單」按「是自取／不是」，再重新勾選批次比對',
      list: pick.asks.map(function (a) { return nameOf(a.no, a.e.customer) + (a.e.note ? '：' + a.e.note : ''); }) });
    if (pick.lost.length) issues.push({ lv: 1, t: pick.lost.length + ' 張理貨儀表板的自取單對不到這批的訂單（可能已取消，或不在這個批次）',
      list: pick.lost.map(function (e) { return (e.customer || '序號 ' + e.seq) + (e.route ? '（' + e.route + '）' : ''); }) });
    if (pick.ok) {
      var strayG = liveList.filter(function (x) { return carKey(x.car).letter === PICKUP_LETTER && !pick.byNo[x.orderNo]; });
      if (strayG.length) issues.push({ lv: 2, t: strayG.length + ' 張在自取車次（' + PICKUP_LETTER + '），但理貨儀表板沒有列為自取（可能被取消了），請確認', list: strayG.map(function (x) { return x.name; }) });
      if (!pick.overrides) issues.push({ lv: 1, t: '讀不到組長手動加／取消的自取（理貨 App 連不上暫存區），這批只照備註判斷' });
    } else if (!(tp && tp.error)) {
      issues.push({ lv: 1, t: '問不到這批的自取清單（' + pick.why + '），這批只照訂單備註判斷自取' });
    }
    // 4. 車號
    var noRoute = un.filter(function (r) { return r.n < 1 && !/自取/.test(r.name) && !(r.id && idPick[r.id]) && !(!pick.ok && pickupFromText(r.note)); });
    if (noRoute.length) issues.push({ lv: 2, t: noRoute.length + ' 張沒有配送路線（車號沒輸入），會被當成沒車次排在最後', list: noRoute.map(function (r) { return r.name; }) });
    var unRouted = un.filter(function (r) { return r.n >= 1 && !r.cb.disabled; });
    if (unRouted.length && !autoAlloc) issues.push({ lv: 1, t: unRouted.length + ' 張還沒分配車次（「先自動分配」沒有勾）', list: unRouted.map(function (r) { return r.route + ' ' + r.name; }) });
    // 5. 理貨表格
    if (!pk.P) return { b: b, issues: issues, notes: notes, stat: stat, pick: pick };
    if (!o) throw new Error('這批的訂單匯出失敗（' + exportErr + '）');
    if (live) { var liveNo = {}; liveList.forEach(function (x) { liveNo[x.orderNo] = 1; }); live = liveNo; } // 下面只用來判斷「沒取消」
    var inT = 0, diff = [], blank = [], byO = {}, wNoImp = [];
    o.rows.forEach(function (r) {
      var id = String(r.B == null ? '' : r.B).trim(), no = String(r.F == null ? '' : r.F).trim();
      if (!id || (live && no && !live[no])) return;
      var g = byO[no] || (byO[no] = { c: r.D, no: no, t: 0, known: 0, box: 0 });
      var p = pk.P[id], bx = pk.B && pk.B[id];
      if (p) {
        g.t++; inT++;
        var bk = String(p[8] == null ? '' : p[8]).trim(), L = Number(r.L);
        var u = String(r.I || '').split('|')[0];
        if (bk === '') blank.push(r.D + ' ' + r.H);
        else if (Math.abs(Number(bk) - L) > 0.001) diff.push(r.D + ' ' + r.H + '：後台 ' + fmtN(L) + '，理貨表格 ' + fmtN(Number(bk)) + ' ' + u);
      } else if (bx) {
        /* 在理貨表格上，但沒裝箱打勾 → 不在「匯入馬可系統」，回填不會套用。有秤重的要跟後台比 */
        g.box++;
        var kg = String(bx[5] == null ? '' : bx[5]).trim();
        if (kg !== '' && isFinite(Number(kg))) {
          var want = kgToUnit(Number(kg), String(r.I || '')), L2 = Number(r.L);
          if (want == null || Math.abs(want - L2) > Math.max(0.01, L2 * 0.01))
            wNoImp.push(r.D + ' ' + r.H + '：實秤 ' + fmtN(Number(kg)) + ' 公斤' + (want == null ? '' : '（約 ' + fmtN(Math.round(want * 100) / 100) + ' ' + unitWord(r.I) + '）') + '，後台 ' + fmtN(L2) + ' ' + String(r.I || '').split('|')[0]);
        }
      } else if (pk.known[String(r.H || '').trim()]) g.known++;
    });
    stat = { orders: Object.keys(byO).length, items: inT };
    var gap = weightGap(o.rows, live, pk, b.no);
    if (!inT && gap) { /* 下面的 gap 會寫是哪一種，不重複報 */ }
    else if (!inT) issues.push({ lv: 2, t: '找不到這批的理貨表格（最近 3 天的理貨表格裡沒有這批的品項，可能還沒產生）' });
    else {
      if (diff.length) issues.push({ lv: 2, t: (diff.length >= 5 && diff.length >= inT * 0.5 ? '這批看起來還沒匯入理貨結果！' : '') + diff.length + ' 項後台數量跟理貨表格不一樣（沒匯入，或匯入後有人改過）', list: diff });
      if (blank.length) issues.push({ lv: 1, t: blank.length + ' 項理貨表格還沒回填數量', list: blank });
      if (wNoImp.length) issues.push({ lv: 2, t: wNoImp.length + ' 項有秤重、但裝箱沒打勾（不在「匯入馬可系統」，回填不會套用），後台數量跟實秤不一樣，請手動改', list: wNoImp });
      /* 整張單的品項都不在理貨表格（匯入頁和裝箱頁都沒有）才報；只有需採購／沒裝箱品項的單是正常的（2026-11-30 修正誤報） */
      var lost = Object.keys(byO).filter(function (k) { return byO[k].t === 0 && byO[k].box === 0 && byO[k].known > 0; });
      if (lost.length) issues.push({ lv: 2, t: lost.length + ' 張訂單整張不在理貨表格' + (pk.hasBox ? '（匯入頁和裝箱頁都找不到，可能是理貨表格產生後才加進批次，沒有理貨）' : '「匯入馬可系統」頁（可能是需採購／還沒裝箱的品項，或理貨表格產生後才加進批次）'), list: lost.map(function (k) { return byO[k].c + ' ' + k; }) });
    }
    if (gap) issues.push({ lv: 2, t: gap.t });
    // weighed＝重量有比對到；一項都對不到理貨表格的不算，交給 Apps Script 去看理貨作業的狀態
    var weighed = !!gap || Object.keys(byO).some(function (k) { return byO[k].t || byO[k].box; });
    return { b: b, issues: issues, notes: notes, stat: stat, pick: pick, gap: gap, live: live, weighed: weighed };
  }
  /* 整批重量沒匯入（2026-12-16 擁有者要求：沒匯入重量就印出貨單＝異常，要通知客服和生產部）。
   * 只看「整批」，單項不一樣的照舊只在畫面上提醒。門檻跟會計早上核對（morning.js）一樣：一半以上、至少 5 項。
   *   not-imported：理貨表格有重量，後台還是客人原本訂的數量
   *   not-returned：還在「裝箱」分頁、沒有全部確認回傳（需採購的不算，後台手動改過的不算）
   *   no-sheet    ：找不到這批的理貨表格（只看這兩天的批次；單裡平常會理貨的商品至少 5 項）
   * 回 {code, t} 或 null */
  function weightGap(rows, live, pk, batchNo) {
    var c = { imp: 0, chg: 0, still: 0, box: 0, hand: 0, noBox: 0, known: 0 };
    var same = function (a, b) { return Math.abs(Number(a) - Number(b)) <= 0.011; };
    var has = function (v) { return String(v == null ? '' : v).trim() !== '' && isFinite(Number(v)); };
    rows.forEach(function (r) {
      var id = String(r.B == null ? '' : r.B).trim(), no = String(r.F == null ? '' : r.F).trim();
      if (!id || (live && no && !live[no])) return;
      var p = pk.P[id], bx = pk.B && pk.B[id];
      if (p) {
        c.imp++;
        if (has(p[8]) && has(p[3]) && !same(p[8], p[3])) { c.chg++; if (same(r.L, p[3])) c.still++; }
      } else if (bx) {
        c.box++;
        if (/^true$/i.test(String(bx[6]).trim())) return; // 需採購
        if (has(bx[3]) && !same(r.L, bx[3])) c.hand++; else c.noBox++;
      } else if (pk.known[String(r.H || '').trim()]) c.known++;
    });
    if (c.still >= 5 && c.still >= c.chg * 0.5) return { code: 'not-imported', t: '理貨表格已經有重量，但 ' + c.chg + ' 項裡有 ' + c.still + ' 項在後台還是客人原本訂的數量（沒有匯入馬可）' };
    if (c.noBox >= 5 && c.noBox >= (c.imp + c.hand + c.noBox) * 0.5) return { code: 'not-returned', t: '理貨表格裡有 ' + c.noBox + ' 項還沒裝箱、沒有「全部確認回傳」，重量沒有進後台' };
    var d = /^(\d\d)(\d\d)(\d\d)\d\d$/.exec(String(batchNo || ''));
    if (!c.imp && !c.box && c.known >= 5 && d && Date.now() - new Date(2000 + Number(d[1]), Number(d[2]) - 1, Number(d[3])).getTime() < 2 * 86400000)
      return { code: 'no-sheet', t: '找不到這批的理貨表格，重量沒有進後台' };
    return null;
  }
  /* 比對完到按下「仍要產生」之間可能已經匯入了 → 理貨表格和後台數量都重讀再看一次（一次兩批，跟比對時一樣）。
   * 讀不到就當作「沒辦法確認」（拿掉 weighed），由 Apps Script 去看理貨作業的狀態，不拿舊結果說沒匯入 */
  async function recheckGaps(picked, res, weighed) {
    var out = {}, freshP = readPickingRows(), todo = picked.filter(function (b) { return res.gap[b.id]; }), i = 0;
    async function worker() {
      while (i < todo.length) {
        var b = todo[i++], g = null;
        try {
          var rows = res.T.readOrders(res.T.openBook(await res.T.unzip(await res.T.exportBatch(b)))).rows, fresh = await freshP;
          if (!fresh.P) throw new Error(fresh.error);
          g = weightGap(rows, res.gap[b.id].live, fresh, b.no);
        } catch (e) { delete weighed[b.id]; }
        if (g) out[b.id] = g;
      }
    }
    await Promise.all([worker(), worker()]);
    return out;
  }
  /* 時間 → yyyyMMddHHmm */
  function stampOf(d) { var z = function (n) { return ('0' + n).slice(-2); }; return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + z(d.getHours()) + z(d.getMinutes()); }
  /* 重量沒匯入就產生了出貨單 → 「異常紀錄」記一列（同一批只記一次）；Apps Script 約 5 分鐘內寄信給客服和生產部。
   *   print-no-weight：比對過，確定整批沒匯入
   *   print-unchecked：這台電腦比對不了（沒有價格密碼、比對失敗、對不到理貨表格）→ Apps Script 去看理貨作業的狀態，沒匯入才寄信 */
  function logNoWeight(results, gaps, weighed, printAt) {
    var rows = results.filter(function (r) { return (gaps[r.b.id] || !weighed[r.b.id]) && r.secs && r.secs.length; }).map(function (r) {
      var g = gaps[r.b.id], b = batches.filter(function (x) { return x.id === r.b.id; })[0] || {};
      return { date: '20' + r.b.no.slice(0, 2) + '-' + r.b.no.slice(2, 4) + '-' + r.b.no.slice(4, 6), customer: '（整批 ' + r.secs.length + ' 張）', orderNo: '批次 ' + r.b.no, product: '整批重量', unit: '',
        code: g ? 'print-no-weight' : 'print-unchecked', text: g ? g.t : '產生出貨單時沒辦法比對重量，由系統查理貨作業有沒有匯入（不一定有問題）。批次建立 ' + String(b.date || '').replace(/\D/g, '') + String(b.time || '').replace(/\D/g, '') + '，產生 ' + printAt, orig: '', cur: r.secs.length, kg: '', source: '出貨單' };
    });
    if (!rows.length) return;
    try { fetch(OK_API, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ action: 'log', rows: rows }) }).catch(function () {}); } catch (e) {}
  }
  async function runCheck(picked, autoAlloc) {
    status('出貨前比對：讀理貨表格、自取清單、各批次資料…');
    var pkP = readPickingRows(), tpP = readTallyPickups(picked), T = await priceTools(), pk = await pkP, tp = await tpP, out = [], i = 0;
    async function worker() {
      while (i < picked.length) {
        var b = picked[i++];
        try { out.push(await checkBatch(b, T, pk, autoAlloc, tp)); }
        catch (e) { out.push({ b: b, issues: [{ lv: 2, t: '比對失敗：' + e.message }], notes: [], stat: {}, pick: null }); }
        status('出貨前比對：' + out.length + '/' + picked.length + ' 批完成…');
      }
    }
    await Promise.all([worker(), worker()]);
    out.sort(function (x, y) { return x.b.no < y.b.no ? -1 : 1; });
    return { batches: out, pkError: pk.error || '', tallyError: tp.error || '', tallyNoUrl: !!tp.noUrl, pk: pk, T: T };
  }
  function renderCheck(res) {
    var bad = res.batches.some(function (r) { return r.issues.some(function (x) { return x.lv > 1; }); });
    var warn = !!res.pkError || !!res.tallyError || res.batches.some(function (r) { return r.issues.length; });
    var h = '<div style="margin-top:8px;border:2px solid ' + (bad ? '#c62828' : warn ? '#ef6c00' : '#2e7d4f') + ';border-radius:6px;padding:8px;font-size:13px;background:' + (bad ? '#fdecea' : warn ? '#fff4e5' : '#eef7f1') + '">' +
      '<b style="font-size:14px;color:' + (bad ? '#b71c1c' : warn ? '#8a5a00' : '#1b5e20') + '">' + (bad ? '⚠ 出貨前比對：有問題，請先確認' : res.pkError && !res.batches.some(function (r) { return r.issues.length; }) ? '？ 出貨前比對：車號都有，但理貨表格沒有比對到' : warn ? '？ 出貨前比對：有地方要留意' : '✓ 出貨前比對：馬可後台跟理貨表格一致、車號都有') + '</b>';
    if (res.pkError) h += '<div style="color:#b71c1c;margin-top:4px">' + esc(res.pkError) + '</div>';
    if (res.tallyError) h += '<div style="color:#b71c1c;margin-top:4px">⚠ ' + esc(res.tallyError) + '，自取只照訂單備註判斷（組長手動加／取消的看不到）。'
      + (res.tallyNoUrl ? ' <a href="#" id="mk-tally-set" style="color:#0b57d0">貼上理貨作業網址</a>' : '') + '</div>';
    res.batches.forEach(function (r) {
      h += '<div style="margin-top:6px"><b>批次 ' + esc(r.b.no) + '</b>' + (r.stat.items ? '<span style="color:#666">（' + r.stat.orders + ' 張單、' + r.stat.items + ' 項有對到理貨表格）</span>' : '') + '：' + (r.issues.length ? '' : '<span style="color:#1b5e20">✓ 沒問題</span>');
      (r.notes || []).forEach(function (x) {
        h += '<div style="color:#111;margin-left:8px"><b>● ' + esc(x.t) + '</b></div>';
        if (x.list && x.list.length) h += '<div style="margin-left:22px;color:#333;font-size:12px">' + x.list.slice(0, 15).map(esc).join('<br>') + (x.list.length > 15 ? '<br>…還有 ' + (x.list.length - 15) + ' 筆' : '') + '</div>';
      });
      r.issues.forEach(function (x) {
        h += '<div style="color:' + (x.lv > 1 ? '#b71c1c' : '#8a5a00') + ';margin-left:8px">' + (x.lv > 1 ? '⚠ ' : '？ ') + esc(x.t) + '</div>';
        if (x.list && x.list.length) h += '<div style="margin-left:22px;color:#333;font-size:12px">' + x.list.slice(0, 15).map(esc).join('<br>') + (x.list.length > 15 ? '<br>…還有 ' + (x.list.length - 15) + ' 筆' : '') + '</div>';
      });
      h += '</div>';
    });
    var gap = {}, gapNos = [], weighed = {}, noCmp = [];
    res.batches.forEach(function (r) { if (r.weighed) weighed[r.b.id] = 1; else noCmp.push(r.b.no); });
    if (noCmp.length) h += '<div style="margin-top:8px;color:#8a5a00">？ 批次 ' + esc(noCmp.join('、')) + ' 沒辦法確認重量有沒有匯入，請先到理貨作業看是不是「已匯入馬可」。產生後系統也會查，沒匯入會寄信通知客服和生產部。</div>';
    res.batches.forEach(function (r) { if (r.gap) { gap[r.b.id] = { gap: r.gap, live: r.live }; gapNos.push(r.b.no); } });
    if (gapNos.length) { bad = true; h += '<div style="margin-top:8px;background:#c62828;color:#fff;border-radius:6px;padding:8px;font-weight:700">批次 ' + esc(gapNos.join('、')) + ' 的重量還沒匯入！<br>現在印，出貨單上是客人原本訂的數量；系統會寄信通知客服和生產部。</div>'; }
    h += '<div style="margin-top:6px;color:#333">' + (bad ? '請先到後台處理（匯入理貨結果、補配送路線等），再重新勾選批次比對一次。確定不用處理，再按一次下面的紅色按鈕。' : '再按一次下面的按鈕產生出貨單。') + '</div></div>';
    panel.querySelector('#mk-checkres').innerHTML = h;
    var setLink = panel.querySelector('#mk-tally-set');
    if (setLink) setLink.onclick = function (e) { // 第一次用：貼上理貨作業的網址（只存在這台電腦），存好之後重新比對
      e.preventDefault();
      var u = String(prompt('請貼上「理貨作業」的網址（平板上開的那個，結尾是 /exec）') || '').trim().replace(/[?#].*$/, '');
      if (!u) return;
      if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) { alert('網址不對：要是 https://script.google.com/macros/s/…/exec'); return; }
      try { localStorage.setItem(TALLY_URL_KEY, u); } catch (err) {}
      resetCheck();
      status('已存好理貨作業網址，請再按一次「產生出貨單」重新比對。');
    };
    var pickMap = {};
    res.batches.forEach(function (r) { if (r.pick) pickMap[r.b.id] = r.pick; });
    return { bad: bad, warn: warn, pick: pickMap, gap: gap, weighed: weighed, pk: res.pk, T: res.T };
  }

  panel.querySelector('#mk-go').onclick = async function () {
    var picked = [].slice.call(panel.querySelectorAll('.mk-b:checked')).map(function (c) { return { id: c.value, no: c.getAttribute('data-no') }; });
    if (!picked.length) { status('請先勾選要列印的批次'); return; }
    /* 今天的批次還沒更新價格：第一次按先警示（不用跳視窗，避免新分頁被擋），再按一次才列印 */
    if (!priceGateOpen) {
      var todo = picked.map(function (p) {
        var b = batches.filter(function (x) { return x.id === p.id; })[0];
        var t = b ? priceTodo(b) : '';
        return t ? p.no + '：' + t : '';
      }).filter(Boolean);
      if (todo.length) {
        priceGateOpen = true;
        panel.querySelector('#mk-pricewarn').innerHTML = '<div style="margin-top:8px;background:#fdecea;border:2px solid #c62828;color:#b71c1c;border-radius:6px;padding:8px;font-size:14px">' +
          '<b>⚠ 價格還沒更新！</b><br>' + todo.map(esc).join('<br>') +
          '<div style="margin-top:4px;font-size:13px;color:#333">請先回選單按「💲 更新批次價格」。<br>確定不用更新，再按一次下面的紅色按鈕才會列印。</div></div>';
        this.textContent = '仍要列印（價格還沒更新）';
        this.style.background = '#c62828';
        status('');
        return;
      }
    }
    var opts = { skipCancel: panel.querySelector('#mk-skipcancel').checked, autoAlloc: panel.querySelector('#mk-autoalloc').checked, pick: (check.res && check.res.pick) || {} };
    /* 出貨前比對：這次勾的批次還沒比對過 → 先比對、列出結果，不產生（再按一次才產生） */
    if (check.key !== pickedKey()) {
      clearOpenBtn();
      var goBtn = this;
      goBtn.disabled = true; goBtn.style.opacity = .6; goBtn.textContent = '比對中…';
      panel.querySelector('#mk-checkres').innerHTML = '';
      var cr;
      try { cr = renderCheck(await runCheck(picked, opts.autoAlloc)); }
      catch (e) {
        panel.querySelector('#mk-checkres').innerHTML = '<div style="margin-top:8px;color:#b71c1c">⚠ 比對失敗：' + esc(e.message) + '</div>';
        cr = { bad: true };
      }
      check = { key: pickedKey(), res: cr };
      opts.pick = (cr && cr.pick) || {};
      goBtn.disabled = false; goBtn.style.opacity = 1;
      goBtn.textContent = cr.bad ? '已看過，仍要產生出貨單' : '比對完成，產生出貨單';
      goBtn.style.background = cr.bad ? '#c62828' : '#2e7d4f';
      status(cr.bad ? '⚠ 出貨前比對有問題，請看上面紅色的地方。' : '出貨前比對完成，再按一次產生出貨單。');
      return;
    }
    this.disabled = true; this.style.opacity = .6;
    var T0 = Date.now();
    /* 2026-12-07：以前一按就先開新分頁，後台分頁跑到背後，Chrome 會把背後的分頁放慢，
     * 分配車次頁面等不到（12/7 兩批整批沒分到車次、出貨單沒有車號）。
     * 改成留在後台分頁跑完，好了再按「打開出貨單」開新分頁（按按鈕開的分頁不會被瀏覽器擋）。 */
    clearOpenBtn();
    var runKey = pickedKey(), runNos = picked.map(function (p) { return p.no; }).join('、');
    var wentHidden = document.hidden;
    var onVis = function () { if (document.hidden) wentHidden = true; };
    document.addEventListener('visibilitychange', onVis);
    /* 比對時重量還沒匯入的，再看一次（等的時候改勾選、切分頁，上面都已經開始記了） */
    var gaps = {}, weighed = Object.assign({}, check.res && check.res.weighed), printAt = stampOf(new Date());
    if (check.res && check.res.gap && Object.keys(check.res.gap).length) {
      status('再看一次重量匯入了沒…');
      gaps = await recheckGaps(picked, check.res, weighed);
    }

    /* 所有批次同時處理（以前是一個一個來） */
    var progress = {};
    function prog(b, s) {
      progress[b.no] = s;
      status('整理出貨單中…請留在這個分頁，不要切到別的分頁（切走會變慢，車次可能分不完）'
        + (wentHidden ? '\n⚠ 剛剛有切到別的分頁，請留在這裡等它跑完' : '') + '\n'
        + picked.map(function (p) { return p.no + '：' + (progress[p.no] || '等待中…'); }).join('\n'));
    }
    var results;
    try {
      results = await Promise.all(picked.map(function (b) {
        return processBatch(b, opts, prog).then(function (r) { prog(b, '完成'); return r; },
          function (e) { prog(b, '失敗：' + e.message); return { b: b, warns: ['批次 ' + b.no + ' 發生錯誤：' + e.message], secs: [] }; });
      }));
    } catch (e) {
      document.removeEventListener('visibilitychange', onVis);
      status('發生錯誤：' + e.message);
      this.disabled = false; this.style.opacity = 1;
      return;
    }
    var cssText = null, wrapperChain = null, sections = [], warns = [], allocNotes = [], missedNotes = [], pickNames = [], pickWarns = [];
    results.forEach(function (r) {
      pickNames = pickNames.concat(r.pickNames || []);
      pickWarns = pickWarns.concat(r.pickWarn || []);
      if (r.allocLog && r.allocLog.length) allocNotes.push(r.b.no + '：' + r.allocLog.join('；'));
      if (r.allocMissed && r.allocMissed.length) missedNotes.push('批次 ' + r.b.no + ' 有 ' + r.allocMissed.length + ' 張沒分到車次：' + r.allocMissed.map(function (x) { return x.route + ' ' + x.name; }).join('、'));
      warns = warns.concat(r.warns || []);
      if (cssText === null && r.css !== null && r.chain) { cssText = r.css; wrapperChain = r.chain; }
      (r.secs || []).forEach(function (s) { s.seq = sections.length; sections.push(s); });
    });
    if (cssText === null) cssText = '';
    cssText += '\n' + MK_CSS;

    /* 有配送路線（n車）卻沒分到車次 → 大紅字，不能只是一行小字（2026-11-27：2車整批漏分沒人發現） */
    var missedHtml = missedNotes.length ? '<div style="margin:0 0 8px;background:#fdecea;border:3px solid #c62828;color:#b71c1c;border-radius:8px;padding:10px 12px;font-size:17px;font-weight:700">⚠ 車次沒有分完！<div style="font-size:14px;font-weight:400;margin-top:4px">' + missedNotes.map(esc).join('<br>') + '<br>已經自動重試一次還是失敗，請到後台「車次分配」手動分好，再重新產生出貨單。</div></div>' : '';
    var missedText = missedNotes.length ? '⚠⚠ 車次沒有分完！\n' + missedNotes.join('\n') + '\n請到後台「車次分配」手動分好，再重新產生出貨單。\n\n' : '';
    // 車次沒分完 → 記到「異常紀錄」（code=alloc-missed）；每天的提醒信（只寄客服，10:00／16:00／19:00／00:30）會一直列出，直到 N 欄寫了處理結果
    if (missedNotes.length) logAllocMissed(results, wentHidden);
    logNoWeight(results, gaps, weighed, printAt);

    if (!sections.length) { document.removeEventListener('visibilitychange', onVis); status(missedText + '沒有可列印的訂單。\n' + warns.join('\n')); this.disabled = false; this.style.opacity = 1; return; }

    /* 3) 依車號排序：A 車 → B 車 …，沒有車次的排最後。
          同一台車裡，同一位客人（不同批次）的訂單排在一起，
          客人之間的先後用他在這台車最前面的車次號碼決定。 */
    var cust = function (s) { return String(s.o.name || '').replace(/\s+/g, '') || ('#' + s.seq); };
    var grp = {};
    sections.forEach(function (s) {
      var g = s.k.letter + '|' + cust(s);
      var cur = grp[g];
      if (!cur || s.k.num < cur.num || (s.k.num === cur.num && s.seq < cur.seq)) grp[g] = { num: s.k.num, seq: s.seq };
    });
    sections.sort(function (a, b) {
      if (a.k.letter !== b.k.letter) return a.k.letter < b.k.letter ? -1 : 1;
      var ga = grp[a.k.letter + '|' + cust(a)], gb = grp[b.k.letter + '|' + cust(b)];
      if (ga !== gb) { if (ga.num !== gb.num) return ga.num - gb.num; return ga.seq - gb.seq; }
      if (a.k.num !== b.k.num) return a.k.num - b.k.num;
      return a.seq - b.seq;
    });
    var nCust = Object.keys(grp).length;

    var counts = {};
    sections.forEach(function (s) { var L = s.k.letter === '~' ? '未分車' : s.k.letter === '|' ? '自取' : s.k.letter + ' 車'; counts[L] = (counts[L] || 0) + 1; });
    var summary = Object.keys(counts).map(function (k) { return '<b>' + k + '</b> ' + counts[k] + ' 張'; }).join('　');
    var nOrders = sections.length;

    var open = '', close = '';
    (wrapperChain || [{ tag: 'div', cls: 'container', style: '' }]).forEach(function (w) {
      open += '<' + w.tag + ' class="' + esc(w.cls) + '"' + (w.style ? ' style="' + esc(w.style) + '"' : '') + '>';
      close = '</' + w.tag + '>' + close;
    });

    /* 4) 長訂單切頁，每頁都有抬頭 */
    status('檢查品項較多、需要兩頁以上的訂單…');
    try { sections = await paginate(sections, cssText, open, close, wrapperChain && wrapperChain.bodyCls); }
    catch (e) { warns.push('分頁檢查失敗（' + e.message + '），長訂單第 2 頁可能沒有抬頭'); }
    sections.forEach(function (s) { try { s.html = placeNote(s.html); } catch (e) {} });
    var noPriceNames = sections.filter(function (s) { return s.o.noPrice && (!s.page || s.page === 1); }).map(function (s) { return s.k.label + ' ' + s.o.name; });
    var multi = sections.filter(function (s) { return s.page === 1 && s.pages > 1; });
    var nPages = sections.length;

    var listRows = sections.filter(function (s) { return !s.page || s.page === 1; }).map(function (s, i) {
      return '<tr><td>' + (i + 1) + '</td><td><b>' + esc(s.k.label) + '</b></td><td>' + esc(s.o.name) + (s.pages > 1 ? ' <b>（' + s.pages + ' 頁）</b>' : '') + '</td><td>' + esc(s.o.orderNo) + '</td><td>' + esc(s.o.batch) + '</td></tr>';
    }).join('');
    var title = '出貨明細_依車號_' + picked.map(function (p) { return p.no; }).join('_');
    var out = '<!doctype html><html class="' + esc((wrapperChain && wrapperChain.htmlCls) || '') + '"><head><meta charset="utf-8"><base href="' + ORIGIN + '/"><title>' + esc(title) + '</title>'
      + '<style>' + cssText + '</style>'
      + '<style>.mk-toolbar{font:14px/1.6 "Microsoft JhengHei",sans-serif;background:#f3faf5;border:1px solid #b9dcc5;border-radius:8px;padding:12px 16px;margin:12px auto;max-width:900px}'
      + '.mk-toolbar button{background:#2e7d4f;color:#fff;border:0;border-radius:6px;padding:8px 22px;font-size:16px;cursor:pointer;margin-right:10px}'
      + '.mk-toolbar table{border-collapse:collapse;margin-top:8px;width:100%;font-size:13px}.mk-toolbar td{border-top:1px solid #dde;padding:2px 6px}'
      + '.mk-warn{color:#b00020;white-space:pre-line;margin-top:6px}@media print{.mk-toolbar{display:none!important}}</style>'
      + '</head><body class="' + esc((wrapperChain && wrapperChain.bodyCls) || '') + '">'
      + '<div class="mk-toolbar">' + missedHtml + (missedNotes.length
        ? '<button onclick="if(confirm(\'⚠ 車次沒有分完，這份出貨單的車次是錯的！\\n建議先到後台手動分好再重新產生。\\n\\n確定還是要印？\'))window.print()">列印</button>'
        : '<button onclick="window.print()">列印</button>') + '共 <b>' + nCust + '</b> 位客戶、<b>' + nOrders + '</b> 張訂單、<b>' + nPages + '</b> 頁，已依車號排序（同車同客人排在一起）：' + summary
      + (multi.length ? '<div style="margin-top:4px">品項較多、印成多頁的：' + multi.map(function (s) { return esc(s.k.label + ' ' + s.o.name) + '（' + s.pages + ' 頁）'; }).join('、') + '，每頁都有抬頭和「第 X/Y 頁」。</div>' : '')
      + (noPriceNames.length ? '<div style="margin-top:4px">預算制、<b>不印價格</b>的：' + esc(noPriceNames.join('、')) + '</div>' : '')
      + (pickNames.length ? '<div style="margin-top:4px"><b>自取 ' + pickNames.length + ' 張</b>（車號印「自取」，排在最後一疊，不要交給司機）：' + esc(pickNames.join('、')) + '</div>' : '')
      + (pickWarns.length ? '<div style="margin-top:4px;background:#fdecea;border:2px solid #c62828;color:#b71c1c;border-radius:6px;padding:6px 10px"><b>⚠ 自取要確認</b><br>' + pickWarns.map(esc).join('<br>') + '</div>' : '')
      + (allocNotes.length ? '<div style="margin-top:4px;color:#8a5a00">自動分配車次：' + esc(allocNotes.join('　')) + '</div>' : '')
      + (warns.length ? '<div class="mk-warn">⚠ ' + esc(warns.join('\n⚠ ')) + '</div>' : '')
      + '<details><summary style="cursor:pointer;margin-top:6px">查看列印順序</summary><table><tr><td>#</td><td>車次</td><td>客戶</td><td>訂單編號</td><td>批次</td></tr>' + listRows + '</table></details>'
      + '<div style="font-size:12px;color:#888;margin-top:4px">（這個綠色區塊不會被印出來）</div></div>'
      + open + sections.map(function (s) { return s.html; }).join('') + close
      + '</body></html>';

    // 車次沒分完：出貨單分頁跳出一定要按「確定」的提醒（印的人一定看得到）
    var missedAlert = missedNotes.length ? '⚠ 車次沒有分完！\n\n' + missedNotes.join('\n') + '\n\n已經自動重試一次還是失敗。請先到後台「車次分配」手動分好，再重新產生出貨單。\n（已自動記錄，負責人會收到提醒信）' : '';
    document.removeEventListener('visibilitychange', onVis);
    var stale = pickedKey() !== runKey; // 處理中改了勾選：這份只有開始時勾的批次
    var staleMsg = stale ? '⚠ 處理中有改勾選：這份出貨單只有批次 ' + runNos + '，要包含新勾的批次請再按一次「產生出貨單」。\n' : '';
    var doneMsg = missedText + staleMsg + '完成！共 ' + nCust + ' 位客戶、' + nOrders + ' 張訂單、' + nPages + ' 頁（用時 ' + Math.round((Date.now() - T0) / 1000) + ' 秒）。請按上面的「打開出貨單」。' + (pickNames.length ? '\n自取 ' + pickNames.length + ' 張：' + pickNames.join('、') : '') + (pickWarns.length ? '\n⚠ 自取要確認：' + pickWarns.join('\n⚠ ') : '') + (allocNotes.length ? '\n自動分配車次：' + allocNotes.join('；') : '') + (warns.length ? '\n⚠ ' + warns.join('\n⚠ ') : '');
    status(doneMsg);
    showOpenBtn(this, nOrders, missedNotes.length > 0, runNos, stale, function () {
      var win = window.open('', '_blank');
      if (win) {
        win.document.open(); win.document.write(out); win.document.close();
        if (missedAlert) setTimeout(function () { try { win.focus(); win.alert(missedAlert); } catch (e) { alert(missedAlert); } }, 300);
      } else {
        status('瀏覽器擋住了新分頁，改在目前頁面顯示（列印完按「上一頁」回後台）。');
        document.open(); document.write(out); document.close();
        if (missedAlert) setTimeout(function () { alert(missedAlert); }, 300);
      }
    });
    this.disabled = false; this.style.opacity = 1;
  };
  /* 「打開出貨單」按鈕：整理好才出現，放在「產生出貨單」下面；換勾選批次就拿掉（避免開到舊的） */
  /* 重開小幫手時標題可能還是「✅ 出貨單好了」，原本的標題記在 window 上 */
  var docTitle0 = /^✅/.test(document.title) ? (window.__mkDocTitle0 || '馬可供應商後台') : document.title;
  window.__mkDocTitle0 = docTitle0;
  function clearOpenBtn() {
    var old = panel.querySelector('#mk-open');
    if (old) old.remove();
    if (/^✅/.test(document.title)) document.title = docTitle0;
  }
  function showOpenBtn(goBtn, n, missed, nos, stale, open) {
    clearOpenBtn();
    var ob = document.createElement('button');
    ob.id = 'mk-open';
    ob.textContent = (missed ? '⚠ 車次沒分完！' : stale ? '⚠ 勾選已改，' : '📄 ') + '打開出貨單（批次 ' + nos + '，' + n + ' 張）';
    ob.style.cssText = 'margin-top:8px;width:100%;padding:12px;background:' + (missed || stale ? '#c62828' : '#1565c0') + ';color:#fff;border:0;border-radius:6px;font-size:16px;font-weight:700;cursor:pointer';
    ob.onclick = function () { document.title = docTitle0; open(); };
    goBtn.parentNode.insertBefore(ob, goBtn.nextSibling);
    if (!/^✅/.test(document.title)) { docTitle0 = document.title; window.__mkDocTitle0 = docTitle0; }
    document.title = '✅ 出貨單好了';
    try { ob.scrollIntoView({ block: 'nearest' }); } catch (e) {}
  }

  /* ================= 自動分配車次：1車→A、2車→B … 6車→F =================
   * 用後台自己的「車次分配」頁面操作（隱藏視窗），只處理「未分配車次列表」裡的訂單，
   * 已經分配好的訂單完全不動。缺少的車次會用後台的「新增車次」補上。 */
  var LETTERS = 'ABCDEF';
  function leaf(doc, t) {
    return [].find.call(doc.querySelectorAll('body *'), function (e) { return !e.children.length && e.textContent.trim() === t; });
  }
  function btn(doc, t) {
    return [].find.call(doc.querySelectorAll('button'), function (b) { return b.innerText.replace(/\s+/g, '') === t; });
  }
  async function waitFor(fn, timeout, step) {
    var t0 = Date.now();
    while (Date.now() - t0 < (timeout || 15000)) {
      var r = null; try { r = fn(); } catch (e) { r = null; }
      if (r) return r;
      await sleep(step || 200);
    }
    return null;
  }
  /* 「以車次顯示」：目前有哪些車次 */
  function readVehicles(doc) {
    if (!btn(doc, '新增車次')) return null;
    var table = doc.querySelector('table'); if (!table) return null;
    return [].map.call(table.querySelectorAll('tbody tr'), function (tr) { return txt(tr.children[0]); }).filter(Boolean);
  }
  /* 「以訂單顯示」：未分配的訂單（第一欄是勾選框，配送路線例如「2車」） */
  function readUnalloc(doc) {
    var h = leaf(doc, '未分配車次列表');
    if (!h || !leaf(doc, '已分配車次列表')) return null;
    var box = h.parentElement.parentElement.parentElement;
    if (getComputedStyle(box).display === 'none') return [];
    var ths = [].map.call(box.querySelectorAll('thead th'), txt);
    var iRoute = ths.findIndex(function (x) { return x.indexOf('配送路線') >= 0; });
    var iName = ths.findIndex(function (x) { return x.indexOf('客戶名稱') >= 0; });
    var iNote = ths.findIndex(function (x) { return x.indexOf('訂單備註') >= 0; });
    var out = [];
    box.querySelectorAll('tbody tr').forEach(function (tr) {
      var tds = tr.children;
      var cb = tds[0] && tds[0].querySelector('input[type=checkbox]');
      if (!cb) return;
      var route = iRoute >= 0 && tds[iRoute] ? txt(tds[iRoute]) : '';
      var m = /(\d+)\s*車/.exec(route);
      var n = m ? parseInt(m[1], 10) : 0;
      /* 「客戶地址／訂單備註」那一格有兩段字：地址、訂單備註（沒有就是 -） */
      var ps = iNote >= 0 && tds[iNote] ? tds[iNote].querySelectorAll('p') : [];
      var note = ps.length ? txt(ps[ps.length - 1]) : '';
      out.push({ cb: cb, id: rowOrderId(tr), route: route || '-', n: n, letter: n >= 1 && n <= LETTERS.length ? LETTERS[n - 1] : '', name: iName >= 0 && tds[iName] ? txt(tds[iName]) : '', note: note === '-' ? '' : note });
    });
    return out;
  }
  function stable(fn, times) {
    var last = null, same = 0;
    return function () {
      var r = fn();
      var key = r ? JSON.stringify(r.map(function (x) { return typeof x === 'string' ? x : x.route + '|' + x.name + '|' + x.cb.checked; })) : null;
      if (r && key === last) same++; else same = 0;
      last = key;
      return same >= (times || 2) ? r : null;
    };
  }
  async function showVehicles(doc) {
    var b = btn(doc, '以車次顯示'); if (b) b.click();
    var v = await waitFor(stable(function () { return readVehicles(doc); }, 2), 20000);
    if (!v) throw new Error('「以車次顯示」載入逾時');
    return v;
  }
  async function showOrders(doc) {
    var b = btn(doc, '以訂單顯示'); if (!b) throw new Error('找不到「以訂單顯示」');
    b.click();
    var r = await waitFor(stable(function () { return readUnalloc(doc); }, 3), 60000); // 2026-12-07：20 秒 → 60 秒（訂單多、電腦慢時 20 秒不夠）
    if (!r) throw new Error('「以訂單顯示」載入逾時');
    return r;
  }

  /* 分配車次：跑一次；還有「有配送路線卻沒分到」的單（或中途出錯）→ 重新開分配頁面再跑一次。
   * 兩次都沒分完的，回傳 missed，產生出貨單時用大紅字提醒（2026-11-27：兩個批次的 2車 整批漏分、只有一行小字沒人看到）。 */
  /* 好幾個批次一起印時，分配車次一次只做一個批次（同時開好幾個分配頁面比較容易出錯） */
  /* 車次沒分完 → 送一列到「常態 OK 清單」試算表的「異常紀錄」（網路程式 action=log，同一天＋批次只記一次）。
   * 定時提醒信讀 G 欄 alloc-missed、N 欄空白的列：只寄客服（2026-12-04 起），10:00／16:00／19:00／00:30，N 欄寫了處理結果就不再提醒。
   * 分配頁面兩次都讀不到時，會先再開一次頁面只讀確認（allocLeft），真的有單沒分到才記；還是讀不到才記「讀不到（錯誤原因）」。 */
  var OK_API = 'https://script.google.com/macros/s/AKfycbxQK0BUWNmiNjh5sbU77y8X0YnerMfF7eakGQMjZJQxwsZBcw0Lh0QTDHjBognWIikpew/exec';
  function logAllocMissed(results, wentHidden) {
    var d = new Date(), day = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    var rows = results.filter(function (r) { return r.allocMissed && r.allocMissed.length; }).map(function (r) {
      return { date: day, customer: r.allocMissed.map(function (x) { return x.name; }).join('、').slice(0, 200), orderNo: '批次 ' + r.b.no, product: '車次分配', unit: '',
        code: 'alloc-missed', text: '出貨單自動分配車次沒分完（重試一次仍失敗）：' + r.allocMissed.map(function (x) { return x.route + ' ' + x.name; }).join('、').slice(0, 300) + (wentHidden ? '（處理中後台分頁有被切到背後）' : ''),
        orig: '', cur: r.allocMissed.length, kg: '', source: '出貨單' };
    });
    if (!rows.length) return;
    try { fetch(OK_API, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ action: 'log', rows: rows }) }).catch(function () {}); } catch (e) {}
  }
  var allocQueue = Promise.resolve();
  function inAllocQueue(fn) { // 車次分配頁一次只開一個（分配中再開別批的分配頁容易出錯）
    var p = allocQueue.then(fn);
    allocQueue = p.catch(function () {});
    return p;
  }
  function allocRun(b, pk) { return inAllocQueue(function () { return allocRunOne(b, pk); }); }
  async function allocRunOne(b, pk) {
    var log = [], changed = false, last = null;
    for (var tryNo = 1; tryNo <= 2; tryNo++) {
      var r;
      try { r = await allocOnce(b, pk); }
      catch (e) { r = { log: ['⚠ 分配車次出錯：' + (e && e.message || e)], changed: false, left: null, err: (e && e.message) || String(e) }; }
      if (tryNo === 2) r.log = r.log.map(function (s) { return '重試：' + s; });
      log = log.concat(r.log);
      changed = changed || r.changed;
      last = r;
      var routed = r.left && r.left.filter(function (x) { return x.n >= 1; });
      if (routed && !routed.length) break;
      if (tryNo === 1) await sleep(1500);
    }
    /* 兩次都讀不到分配頁面（後台慢、逾時）→ 先再開一次頁面只讀不分配，看是不是真的有單沒分到。
     * 2026-12-04：11/29、12/1、12/2 三筆「讀不到」被記成車次沒分完，後台其實都分好了，提醒信天天寄（擁有者同意改）。 */
    var left = last.left, why = last.err || '';
    if (!left) {
      log.push('分配頁面讀不到，重新查一次');
      try { left = await allocLeft(b); } catch (e) { why = (e && e.message) || String(e); left = null; }
      if (left) changed = true; // 讓 processBatch 重新讀車次
    }
    var missed = left ? left.filter(function (x) { return x.n >= 1; }) : [{ route: '?', name: '分配頁面讀不到（' + (why || '原因不明') + '），請到後台確認' }];
    return { log: log, changed: changed, missed: missed.map(function (x) { return { route: x.route, name: x.name }; }) };
  }
  /* 只讀：開分配頁面，回傳「未分配車次列表」的每一列（含沒有配送路線、不能勾的；讀不到會丟錯誤） */
  async function readUnallocAll(b) {
    var f = await loadFrame(ORIGIN + '/delivery-batch/edit/' + b.id + '?pageType=vehicle', function (d) { return readVehicles(d) ? 1 : 0; }, 60000);
    try {
      await showOrders(f.frame.contentDocument);
      await waitFor(stable(function () { return readUnalloc(f.frame.contentDocument); }, 3), 8000);
      return (readUnalloc(f.frame.contentDocument) || []).map(function (r) { return { id: r.id, route: r.route, n: r.n, name: r.name, disabled: !!r.cb.disabled }; });
    } finally { f.frame.remove(); }
  }
  /* 只讀：還沒分配、可以勾的單 */
  async function allocLeft(b) {
    return (await readUnallocAll(b)).filter(function (r) { return !r.disabled; });
  }

  /* pk＝自取：{ ids: {訂單ID: 1}（理貨儀表板列為自取的單）, byNote: true（問不到理貨 App 時，照那一列的訂單備註判斷）} */
  async function allocOnce(b, pk) {
    var log = [], changed = false, left = null;
    var isPick = function (r) {
      if (!pk || r.n < 1 || r.cb.disabled) return false; // 沒有配送路線的單後台不能勾，不處理
      return !!((r.id && pk.ids && pk.ids[r.id]) || (pk.byNote && pickupFromText(r.note)));
    };
    var f = await loadFrame(ORIGIN + '/delivery-batch/edit/' + b.id + '?pageType=vehicle', function (d) { return readVehicles(d) ? 1 : 0; }, 40000);
    var doc = f.frame.contentDocument;
    try {
      var vehicles = await showVehicles(doc);
      var rows = await showOrders(doc);
      var todo = rows.filter(function (r) { return (r.letter || isPick(r)) && !r.cb.disabled; });
      var need = LETTERS.split('').filter(function (L) { return todo.some(function (r) { return r.letter === L && !isPick(r); }); });
      if (todo.some(isPick)) need.push(PICKUP_LETTER); // 自取專用車次（後台新增車次是照字母順序給，中間缺的會一起補）
      var missing = need.filter(function (L) { return vehicles.indexOf(L) < 0; });

      /* 1) 缺車次就新增（後台會自動取下一個字母，例如 E、F） */
      if (missing.length) {
        vehicles = await showVehicles(doc);
        var addedNames = [];
        for (var guard = 0; guard < 8 && need.some(function (L) { return vehicles.indexOf(L) < 0; }); guard++) {
          var before = vehicles.length;
          btn(doc, '新增車次').click();
          var v = await waitFor(function () { var x = readVehicles(doc); return x && x.length > before ? x : null; }, 12000);
          if (!v) { log.push('⚠ 新增車次沒有反應'); break; }
          await sleep(300);
          var now = readVehicles(doc) || v;
          now.forEach(function (x) { if (vehicles.indexOf(x) < 0) addedNames.push(x); });
          vehicles = now;
          changed = true;
        }
        if (addedNames.length) log.push('新增車次 ' + addedNames.join('、'));
        rows = await showOrders(doc);
      }

      /* 2) 先把自取的單分到自取車次，再依配送路線分到對應車次（n = 0 那一輪是自取） */
      for (var n = 0; n <= LETTERS.length; n++) {
        var L = n ? LETTERS[n - 1] : PICKUP_LETTER;
        var what = n ? n + '車' : '自取';
        var inGroup = n ? (function (nn) { return function (r) { return r.n === nn && !r.cb.disabled && !isPick(r); }; })(n) : isPick;
        rows = readUnalloc(doc) || [];
        var mine = rows.filter(inGroup);
        if (!mine.length) continue;
        if (vehicles.indexOf(L) < 0) { log.push('⚠ 沒有車次 ' + L + '，' + what + ' ' + mine.length + ' 筆沒分配'); continue; }
        rows.forEach(function (r) { if (r.cb.checked && mine.indexOf(r) < 0) r.cb.click(); });
        mine.forEach(function (r) { if (!r.cb.checked) r.cb.click(); });
        var ab = await waitFor(function () {
          var sel = (/已選訂單：\s*(\d+)/.exec(doc.body.innerText) || [])[1];
          return +sel === mine.length && btn(doc, '分配車次');
        }, 6000);
        if (!ab) { log.push('⚠ ' + what + ' 勾選失敗，沒分配'); continue; }
        ab.click();
        var item = await waitFor(function () {
          return [].find.call(doc.querySelectorAll('li[role="menuitem"], .MuiMenuItem-root'), function (li) { return txt(li) === L; });
        }, 8000);
        if (!item) { log.push('⚠ 選單裡沒有車次 ' + L + '（' + what + '）'); continue; }
        if (item.getAttribute('aria-disabled') === 'true' || item.classList.contains('Mui-disabled')) {
          log.push('⚠ 車次 ' + L + ' 已出貨，' + what + ' ' + mine.length + ' 筆沒分配');
          var bd = doc.querySelector('.MuiBackdrop-root, .MuiPopover-root > div[aria-hidden]'); if (bd) bd.click();
          mine.forEach(function (r) { if (r.cb.checked) r.cb.click(); });
          await sleep(300);
          continue;
        }
        item.click();
        var ok = await waitFor(function () {
          var r = readUnalloc(doc); return r && !r.some(inGroup) ? 1 : null;
        }, 20000);
        if (ok) { changed = true; log.push(what + '→' + L + ' ' + mine.length + ' 筆'); }
        else log.push('⚠ ' + what + '→' + L + ' 分配後沒看到更新，請到後台確認');
        await waitFor(stable(function () { return readUnalloc(doc); }, 2), 5000);
      }
      await waitFor(stable(function () { return readUnalloc(doc); }, 3), 6000);
      left = (readUnalloc(doc) || []).filter(function (r) { return !r.cb.disabled; });
      if (left.length) log.push('還有 ' + left.length + ' 筆沒分配（配送路線：' + left.map(function (r) { return r.route; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).join('、') + '）');
    } finally {
      f.frame.remove();
    }
    return { log: log, changed: changed, left: left };
  }
})();

/* ===== 重量沒匯入的通知信（2026-12-16 擁有者交代） =====
 * 放在 Apps Script 專案「每日報價自動備份」，自己一個檔（跟 price-feed.gs 共用 TIME_ZONE、emailsOf_、
 * OK_SPREADSHEET_ID、OK_SHEET_URL、OK_LOG_GID）。排程每 5 分鐘跑一次 checkWeightAlerts，有事才寄：
 *
 *   1. 晚上重量沒匯入 → 客服＋主任
 *      01:30～06:00：理貨作業已經「全部確認回傳」20 分鐘以上，還沒匯入馬可。
 *      03:00 起　　：當晚的理貨表格還沒按「全部確認回傳」。
 *   2. 沒匯入重量就印出貨單 → 客服＋生產部
 *      print.js 產生出貨單時會在「異常紀錄」記一列：print-no-weight＝比對過，確定整批沒匯入；
 *      print-unchecked＝那台電腦比對不了（例如沒有價格密碼），由這裡去看理貨作業的狀態，沒匯入才寄。
 *   3. 早上有異常 → 會計
 *      08:00～09:00：昨晚還是沒匯入的批次。　05:00～18:00：會計早上核對記下來的異常（今天到貨、還沒處理的）。
 *
 * 時間是用 2026/12/01～12/15 共 61 批的真實紀錄挑的：平常 00:30～02:15 才匯入，01:30 以前檢查會天天誤報。
 * 同一批、同一次確認、同一種狀況只寄一次（寄過的記在指令碼屬性 WEIGHT_ALERT_SENT 開頭的三個）。
 * 連續 3 次讀不到理貨作業的資料 → 寄一封「檢查不了，請人工確認」給原本要收信的人，一晚一封。
 *
 * 指令碼屬性（信箱、網址都不寫進程式，這個專案的程式是公開的）：
 *   PRICE_REMIND_EMAIL（客服）、SUPERVISOR_EMAIL（主任）：本來就有
 *   PRODUCTION_EMAIL（生產部）、ACCOUNT_EMAIL（會計）：可多個，用逗號隔開
 *   TALLY_URL：理貨作業的網址（/exec 結尾），用來問「有沒有匯入」的資料放在哪裡。只讀，不會改理貨作業的資料
 * 第一次使用：設好屬性 → 執行一次 setupWeightAlerts（建立排程，寄一封測試信給擁有者）。
 */
var WA_SENT = 'WEIGHT_ALERT_SENT', WA_REFRESH = 'WEIGHT_ALERT_FS_REFRESH';
var WA_WAIT_MIN = 20;                        // 確認回傳後幾分鐘還沒匯入才算
var WA_NIGHT = ['01:30', '06:00'], WA_UNCONFIRMED = '03:00', WA_MORNING = ['08:00', '09:00'], WA_CHECK = ['05:00', '18:00'];
var WA_MAX_PER_DAY = 8;                      // 同一種信一天最多幾封（「異常紀錄」的網路程式任何人都能送資料，避免被灌信）
var WA_HOW_IMPORT = '已經確認過的：到辦公室電腦打開馬可後台 → 馬可小幫手 → 「🔄 自動匯入理貨結果」。那一批旁邊有「匯入」按鈕就按下去，等它顯示「已匯入馬可」。';
var WA_HOW_CONFIRM = '還沒確認、或確認後又改過的：到「理貨作業」打開這一批 → 裝箱頁 → 按「全部確認回傳」，再等它匯入馬可。';

/* 排程跑的就是這個。四件事分開做，一件失敗不影響其他的；失敗的最後一起丟出來（Apps Script 會通知擁有者） */
function checkWeightAlerts() {
  var now = new Date(), errs = [];
  [waPrinted_, waNight_, waMorning_, waChecked_].forEach(function (f) {
    try { f(now); } catch (e) { errs.push(String((e && e.message) || e)); }
  });
  if (errs.length) throw new Error('重量通知檢查失敗：' + errs.join('；'));
}

/* ---------- 1. 晚上：還沒匯入 → 客服＋主任 ---------- */
function waNight_(now) {
  var hm = waFmt_(now, 'HH:mm'), to = waTo_('PRICE_REMIND_EMAIL', 'SUPERVISOR_EMAIL');
  if (hm < WA_NIGHT[0] || hm >= WA_NIGHT[1]) return;
  var bad = waTry_('night', now, to, function () { return waNotImported_(now, hm >= WA_UNCONFIRMED, 'night'); });
  waSend_('night', bad, to, function (list) {
    return { subject: '🚨 馬可：' + list.length + ' 批的重量還沒匯入後台',
      body: waBatchText_(list) + '\n\n匯入之前請先不要印出貨單，不然單子上是客人原本訂的數量。\n\n' + waFoot_('客服和主任') };
  });
}

/* ---------- 3a. 早上：昨晚的還是沒匯入 → 會計 ---------- */
function waMorning_(now) {
  var hm = waFmt_(now, 'HH:mm'), to = waTo_('ACCOUNT_EMAIL');
  if (hm < WA_MORNING[0] || hm >= WA_MORNING[1]) return;
  var bad = waTry_('morning', now, to, function () { return waNotImported_(now, true, 'morning'); });
  waSend_('morning', bad, to, function (list) {
    return { subject: '🚨 馬可：昨晚有 ' + list.length + ' 批的重量沒有匯入',
      body: waBatchText_(list) + '\n\n這幾批的訂單請先不要改「已送達」：後台還是客人原本訂的數量，金額會算錯。\n請先聯絡客服或主任把重量匯進去，再做早上核對。\n\n' + waFoot_('會計') };
  });
}

/* ---------- 2. 沒匯入就印出貨單 → 客服＋生產部 ---------- */
function waPrinted_(now) {
  var from = waFmt_(new Date(now.getTime() - 3 * 86400000), 'yyyyMMdd'), till = waFmt_(new Date(now.getTime() + 86400000), 'yyyyMMdd');
  var bad = [], ask = [], seen = waSent_('print');
  waLogRows_().forEach(function (r) {
    var code = String(r[6] || '').trim(), m = /^批次 ((\d{6})\d{2})$/.exec(String(r[3] || '').trim());
    if (!m || (code !== 'print-no-weight' && code !== 'print-unchecked')) return;
    var day = waDay_(r[1]);
    if (day !== '20' + m[2] || day < from || day > till) return; // 日期跟批次編號對不起來的不理
    var t = String(r[7] || '');
    if (code === 'print-no-weight') bad.push({ key: m[1], name: '批次 ' + m[1],
      why: /找不到/.test(t) ? '找不到這批的理貨表格，請先確認理貨表格有沒有產生' : /確認回傳/.test(t) ? '理貨作業還沒「全部確認回傳」，重量沒有進後台' : '理貨表格有重量，但沒有匯入馬可' });
    else if (!seen['print:' + m[1]] && !seen['print:?' + m[1]]) { var c = /建立 (\d{12})，產生 (\d{12})/.exec(t); if (c) ask.push({ no: m[1], created: c[1], printed: c[2] }); }
  });
  var err = null;
  if (ask.length) try { // 印的那台電腦比對不了：看理貨作業的狀態。確定已匯入的就不再問
    var st = waStatus_(now), done = [];
    ask.filter(function (x) { return !bad.some(function (y) { return y.key === x.no; }); }).slice(0, 20).forEach(function (x) {
      var s = waSheetOf_(x.created, st.sheets), d = s && st.byId[s.id];
      if (s && s.id === st.testFileId) return done.push(x.no);
      if (!s) { // 理貨表格可能晚幾分鐘才產生 → 批次建立 30 分鐘後還找不到才算
        if (waFmt_(new Date(now.getTime() - 30 * 60000), 'yyyyMMddHHmm') > x.created) bad.push({ key: x.no, name: '批次 ' + x.no, why: '找不到這批的理貨表格，請先確認理貨表格有沒有產生' });
        return;
      }
      if (d && d.status === 'done') { // 匯入的時間要比印的早才算沒事
        if (waFmt_(new Date(d.at), 'yyyyMMddHHmm') <= x.printed) return done.push(x.no);
        return bad.push({ key: x.no, name: '批次 ' + x.no, why: '印的時候理貨作業還沒顯示已匯入，' + waFmt_(new Date(d.at), 'HH:mm') + ' 才匯入。請核對印出來的數量，不對就重新產生出貨單' });
      }
      bad.push({ key: x.no, name: '批次 ' + x.no, why: d ? '理貨作業已經確認回傳，但還沒匯入馬可' : '理貨作業還沒「全部確認回傳」，重量沒有進後台' });
    });
    if (done.length) waRemember_('print', done.map(function (n) { return '?' + n; }));
  } catch (e) { err = e; } // 讀不到：已經確定的照寄，錯誤最後再丟
  waSend_('print', bad, waTo_('PRICE_REMIND_EMAIL', 'PRODUCTION_EMAIL'), function (list) {
    return { subject: '🚨 馬可：重量還沒匯入就印了出貨單（' + list.slice(0, 3).map(function (x) { return x.name; }).join('、') + (list.length > 3 ? '…共 ' + list.length + ' 批' : '') + '）',
      body: list.slice(0, 20).map(function (x) { return '・' + x.name + '：' + x.why; }).join('\n') +
        '\n\n這幾批出貨單上的數量是客人原本訂的，不是實際秤的重量，請先不要拿去出貨。\n請先把重量匯入馬可，再重新產生出貨單：\n・' + WA_HOW_CONFIRM + '\n・' + WA_HOW_IMPORT + '\n\n' + waFoot_('客服和生產部') };
  });
  if (err) throw err;
}

/* ---------- 3b. 會計早上核對記下來的異常 → 會計 ---------- */
function waChecked_(now) {
  var hm = waFmt_(now, 'HH:mm');
  if (hm < WA_CHECK[0] || hm >= WA_CHECK[1]) return;
  var today = waFmt_(now, 'yyyyMMdd');
  var bad = waLogRows_().filter(function (r) {
    return waDay_(r[1]) === today && String(r[11] || '').trim() === '早上核對' && !String(r[12] || '').trim();
  }).map(function (r) {
    return { key: waHash_([r[3], r[4], r[6]].join('|')), name: waClean_(r[2], 30) + '｜' + waClean_(r[3], 20) + '｜' + waClean_(r[4], 30), why: waClean_(r[7], 120) };
  });
  waSend_('check', bad, waTo_('ACCOUNT_EMAIL'), function (list) {
    return { subject: '⚠ 馬可：今天早上核對有 ' + list.length + ' 項異常，請確認',
      body: list.slice(0, 60).map(function (x) { return '・' + x.name + '：' + x.why; }).join('\n') +
        (list.length > 60 ? '\n…還有 ' + (list.length - 60) + ' 項，請看「異常紀錄」' : '') +
        '\n\n請在「馬可小幫手 → ☀️ 會計早上核對」處理完再改「已送達」。已經處理過的不用理會。\n全部紀錄：' + OK_SHEET_URL + '\n\n' + waFoot_('會計') };
  });
}

/* ---------- 哪幾批還沒匯入 ----------
 * 理貨作業的狀態：confirm＝全部確認回傳，marco.status＝pending／importing／error／done（手動匯入後在儀表板標記的也是 done）。
 * 只看「前一晚」和再前一晚的批次（看檔名開頭的 M/DD；明天的預訂單不算，等它那一晚再看）。
 * withUnconfirmed＝連前一晚「還沒按全部確認回傳」的一起找。回 [{key, name, why, how}] */
function waNotImported_(now, withUnconfirmed, kind) {
  var st = waStatus_(now), nowT = now.getTime(), bad = [];
  var night = new Date(nowT - (Number(waFmt_(now, 'H')) < 6 ? 6 : 24) * 3600000), N = waFmt_(night, 'yyyyMMdd'), P = waFmt_(new Date(night.getTime() - 86400000), 'yyyyMMdd');
  var wait = [];
  st.sheets.forEach(function (s) {
    var d = st.byId[s.id];
    if (s.id === st.testFileId || s.night > N || s.night < P) return;
    if (!d) { if (withUnconfirmed && s.night === N) bad.push({ key: 'u' + s.id, name: s.label, how: WA_HOW_CONFIRM, why: '理貨作業還沒按「全部確認回傳」，重量沒有進後台' }); return; }
    if (d.status === 'done' || (d.status === 'importing' && nowT - d.at < 10 * 60000)) return; // 已匯入、正在匯入
    wait.push({ s: s, d: d, min: (nowT - d.confirmAt) / 60000 });
  });
  // 有一批（還沒寄過的）超過 20 分鐘，就一起列出其他還在等的（確認 5 分鐘以上），免得同一件事連寄好幾封。
  // 寄過的不算：有一批一直卡著時，後面正常的批次還是等滿 20 分鐘才報
  var sent = waSent_(kind);
  if (wait.some(function (x) { return x.min >= WA_WAIT_MIN && !sent[kind + ':' + x.s.id + ':' + x.d.confirmAt]; })) wait.forEach(function (x) {
    if (x.min < 5) return;
    var at = waFmt_(new Date(x.d.confirmAt), 'HH:mm'), stale = x.d.rev > x.d.confirmRev;
    bad.push({ key: x.s.id + ':' + x.d.confirmAt, name: x.s.label, how: stale ? WA_HOW_CONFIRM : WA_HOW_IMPORT,
      why: stale ? at + ' 確認後又有修改，要重新按「全部確認回傳」才會匯入'
        : at + ' 已經全部確認回傳，但還沒匯入馬可' + (x.d.status === 'error' ? '（匯入失敗：' + (waClean_(x.d.msg, 60) || '原因不明') + '）' : '') });
  });
  var nth = function (x) { return x.name.replace(/[一二三四五六七八九]/, function (c) { return '一二三四五六七八九'.indexOf(c) + 1; }); };
  return bad.sort(function (a, b) { return nth(a) < nth(b) ? -1 : 1; });
}
/* 最近 4 天的理貨表格＋確認／匯入狀態。同一次執行只讀一遍 */
var WA_STATUS = null, WA_ROWS = null;
function waStatus_(now) {
  if (WA_STATUS) return WA_STATUS;
  var cfg = waTallyConfig_(), since = new Date(now.getTime() - 4 * 86400000), byId = {};
  waStages_(cfg, since.getTime()).forEach(function (d) { byId[d.id] = d; });
  return (WA_STATUS = { testFileId: cfg.testFileId, byId: byId, sheets: waSheets_(since) });
}
/* 正式的理貨表格：檔名「M/DD第N批理貨表格_yy/MM/dd HH:mm:ss」。複製出來研究的、測試的檔名不一樣，不會被算進來 */
function waSheets_(since) {
  var q = "name contains '理貨表格' and mimeType = 'application/vnd.google-apps.spreadsheet' and createdTime > '" + since.toISOString() + "' and trashed = false";
  var out = [], token = '';
  do {
    var r = waJson_(UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files?corpora=allDrives&includeItemsFromAllDrives=true&supportsAllDrives=true&pageSize=100&fields=nextPageToken,files(id,name)&q=' +
      encodeURIComponent(q) + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true }), '搜尋理貨表格');
    (r.files || []).forEach(function (f) {
      var m = /^(\d{1,2})\/(\d{1,2})第.{1,3}批理貨表格_(\d{2})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(f.name || '').trim());
      if (!m) return;
      var year = 2000 + Number(m[3]) + (Number(m[1]) === 1 && Number(m[4]) === 12 ? 1 : 0); // 12/31 先建的 1/1 預訂單
      out.push({ id: f.id, label: String(f.name).split('理貨表格')[0], night: year + wa2_(m[1]) + wa2_(m[2]),
        at: Date.parse('20' + m[3] + '-' + wa2_(m[4]) + '-' + wa2_(m[5]) + 'T' + wa2_(m[6]) + ':' + m[7] + ':' + (m[8] || '00') + '+08:00') });
    });
    token = r.nextPageToken || '';
  } while (token);
  return out;
}
/* 馬可批次的建立時間（yyyyMMddHHmm）→ 產生時間最接近的理貨表格：早 90 秒到晚 6 分鐘（跟理貨作業的 stageFindSheet_ 同一條） */
function waSheetOf_(created, sheets) {
  var m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(created), best = null;
  if (!m) return null;
  var t = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':00+08:00');
  sheets.forEach(function (s) {
    var late = s.at - t;
    if (late >= -90000 && late <= 360000 && (!best || Math.abs(late) < Math.abs(best.at - t))) best = s;
  });
  return best;
}
/* 暫存區（Firestore）設定跟理貨作業拿，快取 6 小時 */
function waTallyConfig_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('waTallyConfig');
  if (hit) return JSON.parse(hit);
  var url = String(PropertiesService.getScriptProperties().getProperty('TALLY_URL') || '').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) throw new Error('還沒設定 TALLY_URL（理貨作業網址）');
  var j = waJson_(UrlFetchApp.fetch(url + '?api=stage-config', { muteHttpExceptions: true }), '讀理貨作業設定');
  if (!j.ok || !j.firebase || !j.firebase.projectId || !j.firebase.apiKey) throw new Error('理貨作業沒有回傳設定');
  var cfg = { projectId: j.firebase.projectId, apiKey: j.firebase.apiKey, testFileId: j.testFileId || '' };
  cache.put('waTallyConfig', JSON.stringify(cfg), 21600);
  return cfg;
}
/* 匿名登入（理貨作業自己的伺服器也是這樣讀）；通行證快取 50 分鐘 */
function waToken_(cfg) {
  var cache = CacheService.getScriptCache(), hit = cache.get('waFsToken');
  if (hit) return hit;
  var props = PropertiesService.getScriptProperties(), refresh = props.getProperty(WA_REFRESH), key = encodeURIComponent(cfg.apiKey), token = '';
  if (refresh) {
    var r = UrlFetchApp.fetch('https://securetoken.googleapis.com/v1/token?key=' + key, { method: 'post', payload: { grant_type: 'refresh_token', refresh_token: refresh }, muteHttpExceptions: true });
    if (r.getResponseCode() === 200) token = JSON.parse(r.getContentText()).id_token || '';
  }
  if (!token) {
    var j = waJson_(UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + key,
      { method: 'post', contentType: 'application/json', payload: JSON.stringify({ returnSecureToken: true }), muteHttpExceptions: true }), '登入理貨作業暫存區');
    token = j.idToken || '';
    if (j.refreshToken) props.setProperty(WA_REFRESH, j.refreshToken);
  }
  if (!token) throw new Error('登入理貨作業暫存區失敗');
  cache.put('waFsToken', token, 3000);
  return token;
}
/* sinceT 以後確認回傳的批次（只讀需要的欄位） */
function waStages_(cfg, sinceT) {
  var query = { structuredQuery: {
    select: { fields: ['rev', 'confirm.at', 'confirm.rev', 'marco.status', 'marco.at', 'marco.msg'].map(function (f) { return { fieldPath: f }; }) },
    from: [{ collectionId: 'tallyStage' }],
    where: { fieldFilter: { field: { fieldPath: 'confirm.at' }, op: 'GREATER_THAN', value: { integerValue: String(sinceT) } } },
    limit: 200 } };
  var url = 'https://firestore.googleapis.com/v1/projects/' + cfg.projectId + '/databases/(default)/documents:runQuery';
  function run() { return UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(query), headers: { Authorization: 'Bearer ' + waToken_(cfg) }, muteHttpExceptions: true }); }
  var res = run();
  if (res.getResponseCode() === 401 || res.getResponseCode() === 403) { CacheService.getScriptCache().remove('waFsToken'); res = run(); }
  function val(v) { return !v ? '' : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? Number(v.doubleValue) : 'stringValue' in v ? v.stringValue : ''; }
  function sub(f, k) { return (f[k] && f[k].mapValue && f[k].mapValue.fields) || {}; }
  return waJson_(res, '讀匯入狀態').filter(function (x) { return x.document; }).map(function (x) {
    var f = x.document.fields || {}, c = sub(f, 'confirm'), m = sub(f, 'marco');
    return { id: x.document.name.split('/').pop(), rev: Number(val(f.rev)) || 0, confirmAt: val(c.at), confirmRev: Number(val(c.rev)) || 0, status: val(m.status), at: val(m.at) || 0, msg: val(m.msg) };
  });
}
/* 「異常紀錄」：讀不到要當成錯誤（okLogRows_ 讀不到會回空的，看起來像沒事）。先 export，不行再 gviz */
function waLogRows_() {
  if (WA_ROWS) return WA_ROWS;
  var auth = { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true }, base = 'https://docs.google.com/spreadsheets/d/' + OK_SPREADSHEET_ID;
  var urls = [base + '/export?format=csv&gid=' + OK_LOG_GID, base + '/gviz/tq?tqx=out:csv&headers=1&sheet=' + encodeURIComponent('異常紀錄')];
  for (var i = 0; i < urls.length; i++) {
    var res = UrlFetchApp.fetch(urls[i], auth);
    if (res.getResponseCode() !== 200) continue;
    var csv = Utilities.parseCsv(res.getContentText()), h = csv[0] || [];
    if (/異常代碼/.test(h[6]) && /來源/.test(h[11]) && /處理結果/.test(h[12])) return (WA_ROWS = csv.slice(1));
  }
  throw new Error('讀不到「異常紀錄」（或欄位被移動了）');
}

/* ---------- 寄信：只寄還沒寄過的 ---------- */
function waProp_(kind) { return kind === 'check' || kind === 'print' ? WA_SENT + '_' + kind.toUpperCase() : WA_SENT; } // 從「異常紀錄」來的筆數可能很多，分開放，爆了不影響晚上、早上的信
function waSent_(kind) { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(waProp_(kind)) || '{}'); } catch (e) { return {}; } }
/* 加上新的、丟掉太舊的；一個屬性最多約 9,000 字，會爆就改記「今天不再寄」 */
function waPack_(kind, sent, keys, day) {
  var keep = waFmt_(new Date(Date.now() - (kind === 'check' ? 0 : 6) * 86400000), 'yyyyMMdd'), out = {};
  Object.keys(sent).forEach(function (k) { if (String(sent[k]) >= keep) out[k] = sent[k]; });
  keys.forEach(function (k) { out[kind + ':' + k] = day; });
  var text = JSON.stringify(out);
  if (text.length <= 8500) return text;
  out = {}; out[kind + ':ALL'] = day;
  return JSON.stringify(out);
}
function waRemember_(kind, keys) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { PropertiesService.getScriptProperties().setProperty(waProp_(kind), waPack_(kind, waSent_(kind), keys, waFmt_(new Date(), 'yyyyMMdd'))); } finally { lock.releaseLock(); }
}
function waSend_(kind, items, to, make) {
  if (!items || !items.length) return;
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var props = PropertiesService.getScriptProperties(), name = waProp_(kind), before = props.getProperty(name), sent = waSent_(kind), day = waFmt_(new Date(), 'yyyyMMdd');
    if (sent[kind + ':ALL'] === day) return;
    var fresh = items.filter(function (x) { return !sent[kind + ':' + x.key]; });
    var n = Object.keys(sent).filter(function (k) { return k.indexOf(kind + ':#') === 0 && sent[k] === day; }).length;
    if (!fresh.length || n >= WA_MAX_PER_DAY) return;
    // 先記再寄：記不進去就不寄（不然會每 5 分鐘重寄）；寄失敗就把紀錄還原，下次再寄
    props.setProperty(name, waPack_(kind, sent, fresh.map(function (x) { return x.key; }).concat('#' + day + n), day));
    try {
      var mail = make(fresh), owner = Session.getEffectiveUser().getEmail();
      MailApp.sendEmail(to || owner, mail.subject.slice(0, 200), (!to || WA_MISS[to] ? '（有收件人的信箱還沒設定，所以也寄給系統管理者）\n\n' : '') + mail.body);
    } catch (e) { props.setProperty(name, before || '{}'); throw e; }
  } finally { lock.releaseLock(); }
}
/* 讀理貨作業的狀態；連續 3 次讀不到 → 寄一封「檢查不了」（一晚一封），不然大家會以為沒信＝沒事 */
function waTry_(kind, now, to, f) {
  var cache = CacheService.getScriptCache(), k = 'waFail_' + kind;
  try { var r = f(); cache.remove(k); return r; }
  catch (e) {
    var n = Number(cache.get(k) || 0) + 1; cache.put(k, String(n), 1800);
    if (n >= 3) waSend_('fail', [{ key: kind + waFmt_(now, 'yyyyMMdd') }], to, function () {
      return { subject: '⚠ 馬可：系統檢查不了重量有沒有匯入，請人工確認',
        body: '現在讀不到理貨作業的資料，所以沒辦法自動檢查重量有沒有匯入馬可。\n請到「理貨作業」的裝箱頁，看每一批是不是都顯示「已匯入馬可」。\n\n' + waFoot_(kind === 'night' ? '客服和主任' : '會計') };
    });
    throw e;
  }
}
/* 好幾個屬性的信箱合起來，重複的只留一個；有一個屬性是空的就加寄給擁有者，不會默默少寄一邊 */
var WA_MISS = {};
function waTo_() {
  var out = [], miss = false, add = function (x) { x = x.toLowerCase(); if (out.indexOf(x) < 0) out.push(x); };
  [].forEach.call(arguments, function (p) { var l = emailsOf_(p); if (!l.length) miss = true; l.forEach(add); });
  if (miss) { add(Session.getEffectiveUser().getEmail()); WA_MISS[out.join(',')] = 1; }
  return out.join(',');
}
function waBatchText_(list) {
  var hows = [];
  list.forEach(function (x) { if (hows.indexOf(x.how) < 0) hows.push(x.how); });
  return list.map(function (x) { return '・' + x.name + '：' + x.why; }).join('\n') + '\n\n處理方式\n' + hows.map(function (h) { return '・' + h; }).join('\n');
}
function waFoot_(who) { return '後台：https://supply-admin.super-marco.com/delivery-batch/list\n（這封信由 Apps Script「每日報價自動備份」的重量檢查寄出，寄給' + who + '；同一件事只寄一次）'; }
function waFmt_(d, f) { return Utilities.formatDate(d, TIME_ZONE, f); }
function wa2_(n) { return ('0' + n).slice(-2); }
/* 到貨日欄可能是 2026-12-16 或 2026/12/16 → 20261216 */
function waDay_(v) { var m = /^(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(String(v || '').trim()); return m ? m[1] + wa2_(m[2]) + wa2_(m[3]) : ''; }
/* 「異常紀錄」的網路程式任何人都能送資料：放進信裡的字先拿掉網址（含 xxx.com 這種）、換行，並限制長度 */
function waClean_(s, n) { return String(s == null ? '' : s).slice(0, 300).replace(/https?:\/\/\S*/gi, '').replace(/[\w-]+(\.[\w-]+)*\.[a-z]{2,}(\/\S*)?/gi, '').replace(/\s+/g, ' ').trim().slice(0, n); }
function waHash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8).slice(0, 5).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
function waJson_(res, what) {
  if (res.getResponseCode() !== 200) throw new Error(what + '失敗（HTTP ' + res.getResponseCode() + '）');
  try { return JSON.parse(res.getContentText()); } catch (e) { throw new Error(what + '失敗（回傳的不是資料）'); }
}

/* 在編輯器手動執行一次：檢查設定、建立每 5 分鐘的排程，寄一封測試信給擁有者（不會寄給同事） */
function setupWeightAlerts() {
  if (!emailsOf_('PRODUCTION_EMAIL').length || !emailsOf_('ACCOUNT_EMAIL').length) throw new Error('還沒設定 PRODUCTION_EMAIL 或 ACCOUNT_EMAIL');
  var to = [['晚上沒匯入', waTo_('PRICE_REMIND_EMAIL', 'SUPERVISOR_EMAIL')], ['沒匯入就印出貨單', waTo_('PRICE_REMIND_EMAIL', 'PRODUCTION_EMAIL')], ['早上有異常', waTo_('ACCOUNT_EMAIL')]];
  var st = waStatus_(new Date()), rows = waLogRows_().length; // 讀得到才建立排程
  var wait = st.sheets.filter(function (s) { var d = st.byId[s.id]; return d && d.status !== 'done'; });
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'checkWeightAlerts') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('checkWeightAlerts').timeBased().everyMinutes(5).create();
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), '✅ 馬可：重量通知已設定（測試信）',
    to.map(function (x) { return '・' + x[0] + ' → ' + x[1]; }).join('\n') +
    '\n\n最近 4 天有 ' + st.sheets.length + ' 批理貨表格，已確認、還沒匯入的：' + (wait.length ? wait.map(function (x) { return x.label; }).join('、') : '沒有') + '\n「異常紀錄」讀到 ' + rows + ' 列');
  console.log('已建立排程；收件人 ' + to.map(function (x) { return x[0] + ' ' + x[1].split(',').length + ' 位'; }).join('、'));
}

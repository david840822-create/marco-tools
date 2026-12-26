/**
 * 疏失記錄表＋客服交接記錄表（「部門交接-每週待辦事項」試算表）
 *
 * 這是一個「獨立」的 Apps Script 專案（script.google.com 新專案），
 * 不放在試算表裡 LINE 機器人那個專案，免得互相影響。
 *
 * 第一次使用：函式選單選 TL_setup → 執行 → 授權。
 *   會建好：疏失記錄表格、客服交接記錄表格（原本的空白分頁）、每週盤點、
 *          人員名單、客戶名單、下拉選單設定，並設定「編輯時自動處理」和
 *          每天 08:00 寄提醒信；下午 16:00、17:00、18:00 檢查，有今天的疏失就寄（寄過就停），沒有就先問會計。
 *   再跑一次 TL_setup 是安全的：只會重設格式／下拉／公式，不會動已經填的資料。
 *
 * 這個檔案在 GitHub 是公開的：不要寫入信箱、客戶資料。
 * 人員的信箱填在試算表「人員名單」分頁（試算表本身是私人的）。
 */

// 要加進「人員名單」的人或要補的信箱：[姓名, 部門, 信箱, 備註]。
// 名單裡已經有這個名字 → 只補空白的部門、信箱；姓名留空 → 用信箱比對，沒有就加一列。
// 公開版保持空白（信箱只放在私人版本或試算表裡）。
var TL_EXTRA_PEOPLE = [];

// 「記錄小幫手」（ChatGPT）寫入用的密碼。公開版留空：改用指令碼屬性 TL_API_KEY（執行 TL_makeApiKey 產生）。
var TL_API_KEY = '';

// 要先放進「客戶名單」的客戶（理貨表格看不到的，例如醫院）：[客戶名稱, 手動設定, 備註]。公開版保持空白。
var TL_EXTRA_CUSTOMERS = [];

var TL = {
  SS_ID: '1cMlszHzbHvAK_BVps4FC8dahIrsNoK_V2q2qpzcWbAI',
  ERR: '疏失記錄表格',
  CS: '客服交接記錄表格',
  WEEK: '每週盤點',
  PEOPLE: '人員名單',
  CUST: '客戶名單',
  LISTS: '下拉選單設定',
  LINE_PEOPLE: 'LINE機器人 任務中心-人員對照表',
  // 不用了、要刪掉的舊分頁（LINE 機器人那一套，使用者 2026-12-03 說刪）
  OLD_SHEETS: ['LINE機器人 任務中心-訊息紀錄', 'LINE機器人 任務中心-人員對照表', 'LINE機器人 任務中心-待辦看板',
    '控制面板', '流程適用客戶', '流程模板'],
  FRONT_TABS: ['任務中心-尚未交辦事項', '疏失記錄表格', '客服交接記錄表格', '每週盤點'], // 排在最前面
  HIDE_TABS: ['下拉選單設定', '人員名單', '客戶名單'],                                  // 平常不用看的
  PAUSE_DAYS: 30,     // 客戶超過幾天沒出現在理貨表格 → 暫停
  BACKFILL_DAYS: 45,  // 第一次同步往回抓幾天的理貨表格
  // 理貨表格放在共用雲端硬碟「蔬鄉"日常作業"」：當天的在資料夾裡，之後收進「理貨表格N月」子資料夾
  TALLY_ROOT: '1Qz0ufLQuBCeMcNcDsm2PVYNDyRAZSrmN',
  ROWS: 1000,      // 資料列準備到第幾列
  FIRST: 3,        // 第 1 列說明、第 2 列標題、第 3 列開始是資料
  TZ: 'Asia/Taipei',
  ERR_TYPES: ['數量錯', '品項錯', '秤重錯', '漏送、少送', '送錯客戶', '價格、報價錯', '品質不良',
    '延遲送達', '單據或系統登打錯', '採購問題（缺貨、叫錯貨）', '其他'],
  DEPTS: ['採購', '行政', '生產（理貨）', '物流', '會計', '客服', '業務', '門市', '外部（廠商、客人）', '待確認', '台中採購'],
  ERR_STAGES: ['處理中', '結案', '不是我的', '退回重做', '不用處理'],
  NOT_MINE: '不是我的',
  UNSURE: '待確認',       // 這個「部門」的負責人＝最後決定的人（第二次被退、不知道給誰）
  QUALITY: '品質不良',    // 這個類型每天 08:00 另外寄一封給採購負責人
  CS_TYPES: ['採購', '報價', '詢價', '詢品', '其他'],
  CS_STAGES: ['處理中', '等客人或廠商回覆', '已完成（已回覆客人）'],
  CS_DONE: '已完成（已回覆客人）',
  C_IN: '#cfe2f3',    // 藍：發現的人填
  C_DO: '#d9ead3',    // 綠：處理的人填
  C_AUTO: '#eeeeee',  // 灰：自動
  C_MEET: '#d9d2e9',  // 紫：開會填
  C_BANNER: '#fff2cc'
};

// 疏失記錄表格 欄位（順序＝A、B、C…）
var TL_ERR_COLS = [
  { h: '日期', w: 95, who: 'in', date: true, note: '打了「發生什麼事」會自動填今天；也可以點兩下自己選日期。' },
  { h: '進度（自動）', w: 170, who: 'auto', note: '自動顯示，不用填也不要改：\n🔴 還沒指派（沒選責任部門）\n🟡 某某 處理中\n🙋 某某 說不是他的\n🔁 某某 退回重做\n🟢 已結案\n⚠️ 結案但沒寫處理紀錄' },
  { h: '發生什麼事', w: 280, who: 'in', wrap: true, note: '直接寫客訴或疏失內容。\n例：客人來電說少送 2 箱高麗菜。' },
  { h: '圖片', w: 130, who: 'in', note: '放照片：點這格 →「插入」→「圖片」→「將圖片插入儲存格」。\n也可以貼相片連結。' },
  { h: '客戶', w: 130, who: 'in', wrap: true, note: '可以打字搜尋；名單裡沒有的客戶直接打名字也可以。' },
  { h: '疏失類型', w: 120, who: 'in', note: '知道就選；不確定先留空，處理的人再補。' },
  // 2026-12-14 擁有者要求：「當下怎麼處理」是行政登記時就要寫的（交接給後面處理的人），改成藍色、放在疏失類型後面
  { h: '當下怎麼處理（含成本損失）', w: 220, who: 'in', wrap: true, note: '登記的人寫：當下怎麼處理、有沒有成本損失，交接給後面處理的人。\n例：隔天補送 2 箱（多跑一趟）；折讓 300 元；客人說不用補、扣帳。' },
  // 2026-12-17 擁有者要求：不要再等人認領，登記時就照責任部門直接指派
  { h: '負責人', w: 90, who: 'do', note: '照「責任部門」自動指派，要負責處理、追蹤到結案。\n兩個人的：其中一個處理、結案就好。\n不是你的：「處理階段」選「不是我的」，再到最右邊填原因、應該給哪個部門。' },
  { h: '處理階段', w: 100, who: 'do', note: '處理中 → 結案。\n結案前一定要有「當下怎麼處理」和「改善做法」，不然會變紅、也不會收起來。\n不用處理的選「不用處理」。\n不是你的選「不是我的」。\n開會覺得不行就改「退回重做」。' },
  { h: '為什麼會發生', w: 180, who: 'do', wrap: true, note: '原因。例：裝箱時沒有再點一次箱數。' },
  { h: '責任部門', w: 110, who: 'do', note: '這件是哪個部門的問題。登記時就會填；空白的話選了部門，系統就自動指派負責人。\n不確定選「待確認」。\n已經有負責人以後，改這格不會換人；要換人請用「不是我的」。' },
  { h: '責任人', w: 90, who: 'do', note: '誰的問題。不確定選「待確認」，之後再補。' },
  { h: '改善做法（要調整的流程／規則）', w: 220, who: 'do', wrap: true, note: '以後怎麼避免。例：裝箱後由組長再點一次箱數。\n每週開會會一起看這一欄。' },
  { h: '結案日期（自動）', w: 95, who: 'auto', date: true, note: '選「結案」後自動填。' },
  { h: '開會意見', w: 180, who: 'meet', wrap: true, note: '每週開會時填。\n覺得處理不對：寫原因，並把「處理階段」改成「退回重做」。' },
  { h: '不是我的：原因', w: 180, who: 'do', wrap: true, note: '「處理階段」選「不是我的」時填：為什麼不是你的。\n例：查過出貨紀錄，出門前是好的，是路上壓到。' },
  { h: '不是我的：應該給哪個部門', w: 120, who: 'do', note: '原因和部門都填了，系統就會轉過去、寄信通知對方。\n同一件第二次被退，會交給最後決定的人。' },
  { h: '轉派紀錄（自動）', w: 220, who: 'auto', wrap: true, note: '自動記錄：哪天、從誰轉給誰、為什麼。' }
];

// 客服交接記錄表格 欄位
// 疏失記錄表格 每一欄在第幾格（從 0 算；跟上面 TL_ERR_COLS 的順序一樣）
var TL_E = { DATE: 0, STATUS: 1, WHAT: 2, PHOTO: 3, CUST: 4, TYPE: 5, HANDLED: 6, WHO: 7, STAGE: 8,
  WHY: 9, DEPT: 10, BLAME: 11, IMPROVE: 12, CLOSED: 13, MEET: 14, NM_WHY: 15, NM_DEPT: 16, LOG: 17 };

var TL_CS_COLS = [
  { h: '日期', w: 95, who: 'in', date: true, note: '打了「客人要什麼」會自動填今天；也可以點兩下自己選日期。' },
  { h: '進度（自動）', w: 170, who: 'auto', note: '自動顯示，不用填也不要改：\n🔴 還沒人接\n🟡 某某 處理中\n🔵 某某 等回覆\n🟢 已完成\n⚠️ 完成但沒寫結果' },
  { h: '登記的客服', w: 90, who: 'in', note: '誰登記的（之後要回覆客人的人）。' },
  { h: '類型', w: 80, who: 'in', note: '採購／報價／詢價／詢品／其他' },
  { h: '客戶', w: 130, who: 'in', wrap: true, note: '可以打字搜尋；名單裡沒有的客戶直接打名字也可以。' },
  { h: '客人要什麼', w: 280, who: 'in', wrap: true, note: '品名、數量、什麼時候要。\n例：牛番茄 20 斤，週五前要報價。' },
  { h: '圖片／附件', w: 130, who: 'in', note: '放照片：點這格 →「插入」→「圖片」→「將圖片插入儲存格」。\n也可以貼連結。' },
  { h: '接手人', w: 90, who: 'do', note: '接手處理的人，選自己的名字。\n選了之後進度會變「某某 處理中」。' },
  { h: '狀態', w: 140, who: 'do', note: '處理中 → 等客人或廠商回覆 → 已完成（已回覆客人）。\n選「已完成」前要先寫「處理結果」。' },
  { h: '處理結果／回覆內容', w: 240, who: 'do', wrap: true, note: '報了多少、找到什麼貨、怎麼回覆客人。' },
  { h: '完成日期（自動）', w: 95, who: 'auto', date: true, note: '選「已完成」後自動填。' }
];

/* ================= 第一次設定（執行這個） ================= */

function TL_setup() {
  var t0 = Date.now();
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  var lists = TL_setupLists_(ss);
  TL_setupPeople_(ss);
  TL_mergePeople_(ss);
  TL_setBlameFormula_(ss);
  TL_setupCustomers_(ss);
  TL_setupErr_(ss, lists);
  TL_setupCs_(ss, lists);
  TL_setupWeek_(ss);
  TL_cleanupOnce_(ss);
  TL_setupTriggers_(ss);
  SpreadsheetApp.flush();
  // 客戶名單第一次同步（抓近 45 天的理貨表格）。時間不夠會停在一半，之後每小時自動接著抓。
  var r = TL_syncCustomers_(ss, t0 + 4.5 * 60 * 1000);
  Logger.log('完成：三張表、下拉選單、自動處理、每天 08:00／16:00～18:00 提醒信都設定好了。\n' +
    '客戶名單：看了 ' + r.files + ' 個理貨表格，新增 ' + r.added + ' 家客戶' + (r.more ? '（還沒看完，之後每小時會自動接著做）' : '') + '。');
}

/* ================= 2026-12-14 欄位搬家：「當下怎麼處理」從 L（綠）搬到 G（藍，疏失類型後面） =================
 * 貼上新程式、存檔後，下一次有人編輯疏失表／寄提醒信／記錄小幫手寫入時會自動搬一次（資料跟著整欄搬，不會亂）。
 * 想馬上搬：函式選單選 TL_upgradeHandledColumn → 執行。搬過了再執行也不會怎樣。 */
function TL_upgradeHandledColumn() {
  var moved = TL_migrateErrLayout_(SpreadsheetApp.openById(TL.SS_ID));
  Logger.log(moved ? '已經把「當下怎麼處理」搬到 G 欄（疏失類型後面），表頭、顏色、下拉選單、每週盤點都更新好了。'
                   : '不用搬：已經是新的欄位順序了。');
}

function TL_isOldErrLayout_(sh) {
  var h = sh.getRange(2, 1, 1, Math.min(sh.getMaxColumns(), 15)).getDisplayValues()[0];
  return h[6] === '認領人' && String(h[11] || '').indexOf('當下怎麼處理') === 0;
}

// 2026-12-17：右邊多三欄（不是我的：原因、應該給哪個部門、轉派紀錄），還沒加就要更新
function TL_needRouteCols_(sh) {
  if (sh.getMaxColumns() < TL_ERR_COLS.length) return true;
  return sh.getRange(2, TL_E.LOG + 1).getDisplayValue() !== TL_ERR_COLS[TL_E.LOG].h;
}

function TL_migrateErrLayout_(ss) {
  var sh = ss.getSheetByName(TL.ERR);
  if (!sh || !(TL_isOldErrLayout_(sh) || TL_needRouteCols_(sh))) return false;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return false;
  try {
    var isOld = TL_isOldErrLayout_(sh);
    if (!isOld && !TL_needRouteCols_(sh)) return false; // 別的程式剛剛搬好了
    var widths = [];
    if (isOld) {
      sh.getRange(1, 2, 1, sh.getMaxColumns() - 1).breakApart(); // 第 1 列說明是合併儲存格，先拆開才能搬欄
      sh.moveColumns(sh.getRange('L1'), 7);                      // L 整欄搬到 G 前面（負責人以後往右一格）
    } else {
      for (var c = 1; c <= Math.min(sh.getMaxColumns(), 15); c++) widths.push(sh.getColumnWidth(c)); // 大家調過的欄寬留著
    }
    SpreadsheetApp.flush();
    var lists = TL_setupLists_(ss);
    TL_setupErr_(ss, lists);   // 重寫表頭、顏色、說明、下拉選單、進度公式
    widths.forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
    TL_setupWeek_(ss);         // 每週盤點的公式跟著新欄位
    SpreadsheetApp.flush();
    console.log('疏失記錄表格：欄位已更新');
    return true;
  } finally {
    lock.releaseLock();
  }
}

/* ================= 編輯時自動處理（觸發器） ================= */

function TL_onEdit(e) {
  try {
    if (!e || !e.range) return;
    var range = e.range, sh = range.getSheet(), name = sh.getName();
    if (name !== TL.ERR && name !== TL.CS) return;
    if (name === TL.ERR) TL_migrateErrLayout_(e.source); // 舊欄位順序 → 自動搬一次
    // A1 勾選框：顯示全部／只看還沒結案
    if (range.getRow() === 1 && range.getColumn() === 1) {
      TL_applyHide_(sh);
      return;
    }
    var r0 = Math.max(range.getRow(), TL.FIRST), r1 = range.getLastRow();
    if (r1 < r0 || r1 - r0 > 50) return; // 大量貼上就不逐列處理
    var msgs = [];
    for (var r = r0; r <= r1; r++) {
      var m = (name === TL.ERR) ? TL_processErrRow_(sh, r) : TL_processCsRow_(sh, r);
      if (m) msgs.push(m);
    }
    if (name === TL.ERR) msgs = msgs.concat(TL_routeAfterEdit_(e.source, sh, r0, r1)); // 指派負責人、處理「不是我的」
    if (name === TL.ERR) { var sorted = TL_sortAfterEdit_(sh, r0, r1); if (sorted) msgs.push(sorted); }
    if (msgs.length) {
      try { e.source.toast(msgs.join('\n'), '記錄表', 6); } catch (x) { /* 沒辦法顯示就算了 */ }
    }
  } catch (err) {
    console.error(err);
  }
}

function TL_processErrRow_(sh, r) {
  var n = TL_ERR_COLS.length;
  var v = sh.getRange(r, 1, 1, n).getValues()[0];
  var date = v[TL_E.DATE], what = v[TL_E.WHAT], who = v[TL_E.WHO], stage = v[TL_E.STAGE], closed = v[TL_E.CLOSED];
  var msg = '';
  if (!date && what !== '') sh.getRange(r, TL_E.DATE + 1).setValue(TL_today_());
  if (who !== '' && stage === '') { sh.getRange(r, TL_E.STAGE + 1).setValue('處理中'); v[TL_E.STAGE] = stage = '處理中'; }
  var done = TL_isClosed_(TL.ERR, v);
  if (done) {
    if (closed === '') sh.getRange(r, TL_E.CLOSED + 1).setValue(TL_today_());
    if (!TL_showAll_(sh)) { sh.hideRows(r); msg = '第 ' + r + ' 列已結案，已經收起來了（勾 A1 方格可以看全部）。'; }
  } else {
    if (closed !== '') sh.getRange(r, TL_E.CLOSED + 1).clearContent();
    if (stage === '結案') msg = '第 ' + r + ' 列：要先寫好「當下怎麼處理」和「改善做法」才算結案。';
  }
  return msg;
}

function TL_processCsRow_(sh, r) {
  var n = TL_CS_COLS.length;
  var v = sh.getRange(r, 1, 1, n).getValues()[0];
  var date = v[0], want = v[5], who = v[7], stage = v[8], result = v[9], doneAt = v[10];
  var msg = '';
  if (!date && want !== '') sh.getRange(r, 1).setValue(TL_today_());
  if (who !== '' && stage === '') { sh.getRange(r, 9).setValue('處理中'); stage = '處理中'; }
  var done = stage === TL.CS_DONE && result !== '';
  if (done) {
    if (doneAt === '') sh.getRange(r, 11).setValue(TL_today_());
    if (!TL_showAll_(sh)) { sh.hideRows(r); msg = '第 ' + r + ' 列已完成，已經收起來了（勾 A1 方格可以看全部）。'; }
  } else {
    if (doneAt !== '') sh.getRange(r, 11).clearContent();
    if (stage === TL.CS_DONE) msg = '第 ' + r + ' 列：要先寫好「處理結果／回覆內容」才算完成。';
  }
  return msg;
}

function TL_showAll_(sh) {
  return sh.getRange(1, 1).getValue() === true;
}

function TL_isClosed_(name, v) {
  if (name === TL.ERR) {
    var st = v[TL_E.STAGE];
    return (st === '結案' && v[TL_E.HANDLED] !== '' && v[TL_E.IMPROVE] !== '') || st === '不用處理';
  }
  return v[8] === TL.CS_DONE && v[9] !== '';
}

// 依 A1 勾選框：打勾＝全部顯示；沒勾＝收起已結案／已完成的列
function TL_applyHide_(sh) {
  var name = sh.getName();
  var n = (name === TL.ERR) ? TL_ERR_COLS.length : TL_CS_COLS.length;
  var last = sh.getLastRow();
  if (last < TL.FIRST) return;
  var count = last - TL.FIRST + 1;
  sh.showRows(TL.FIRST, count);
  if (TL_showAll_(sh)) return;
  var vals = sh.getRange(TL.FIRST, 1, count, n).getValues();
  var start = -1;
  for (var i = 0; i <= vals.length; i++) {
    var closed = i < vals.length && TL_isClosed_(name, vals[i]);
    if (closed && start < 0) start = i;
    if (!closed && start >= 0) { sh.hideRows(TL.FIRST + start, i - start); start = -1; }
  }
}

/* ================= 指派負責人（疏失記錄表格） =================
 * 2026-12-17 擁有者要求：不要再等人認領，照責任部門直接指派；不是他的再選「不是我的」轉出去。
 * 哪個部門給誰：「下拉選單設定」分頁 G 欄（跟 B 欄的部門同一列；兩個人用「、」隔開）。公開版程式不寫人名。
 * 規則：
 *   - 負責人空白＋有責任部門 → 填那個部門的負責人。
 *   - 責任部門也空白 → 用類型、內容判斷；看不出來先給生產（理貨）（2026-12-25 擁有者要求：先派一個，錯了再退）。
 *   - 「不是我的」＋原因＋部門都有 → 第一次直接轉過去；第二次（或那個部門沒有負責人）交給「待確認」的負責人決定。
 *   - 已經有負責人的，只改「責任部門」不會換人（處理的人查清楚後會更正部門）；
 *     例外：被退件、等「待確認」負責人決定的，選了部門就轉過去。 */
function TL_names_(s) {
  return String(s || '').split(/[、,，\/]/).map(function (x) { return x.trim(); }).filter(function (x) { return x; });
}

function TL_deptOwners_(ss) {
  var sh = ss.getSheetByName(TL.LISTS), map = {};
  if (!sh || sh.getMaxColumns() < 7) return map;
  sh.getRange(2, 1, 59, 7).getValues().forEach(function (v) {
    var d = String(v[1]).trim(), who = TL_names_(v[6]).join('、');
    if (d && who) map[d] = who;
  });
  return map;
}

// 2026-12-23 擁有者要求：行政沒有 key 單的，一律算晚班（晚班行政由生產部負責）
function TL_noKeyIn_(what) {
  return /(沒有?|未|漏)\s*(key|打|建|接)\s*(到|進|in)?\s*單|採購單.{0,3}(未見|沒有|沒看到|查無)/i.test(String(what || ''));
}

// 小幫手送來的部門再對一次規則（它分不出「採購」和「台中採購」）
function TL_fixDept_(dept, type, what) {
  if ((dept === '行政' || dept === '採購' || dept === '台中採購') && TL_noKeyIn_(what)) return '生產（理貨）';
  if (dept === '採購' && String(type || '').indexOf('採購問題') === 0) return '台中採購';
  return dept;
}

// 用類型（品質不良再看內容）猜部門；一定會回一個部門
function TL_guessDept_(type, what) {
  type = String(type || ''); what = String(what || '');
  if (TL_noKeyIn_(what)) return '生產（理貨）';
  if (type === '數量錯') return '生產（理貨）';
  if (type === '單據或系統登打錯') return '行政';
  if (type.indexOf('採購問題') === 0) return '台中採購'; // 2026-12-23 擁有者要求：缺貨、叫錯貨只給台中採購；品質不良照舊給「採購」
  if (type === TL.QUALITY) {
    if (/切開|內部|裡面|黑心|過熟|蟲/.test(what)) return '採購';            // 外表看不出來的
    if (/壓|撞|破|損壞|表面|表皮|外觀|爛/.test(what)) return '生產（理貨）'; // 一看就知道、出貨前沒挑出來的
    return '採購';
  }
  // 2026-12-25 擁有者要求：不要留「還沒指派」，先派一個，錯了再用「不是我的」退回來
  if (type === '送錯客戶' || type === '延遲送達') return '物流';
  if (type === '價格、報價錯') return '行政';
  if (type === '品項錯' || type === '秤重錯' || type === '漏送、少送') return '生產（理貨）';
  // 沒選類型、或選「其他」：看內容；真的看不出來先給生產（理貨）
  if (/少送|漏送|沒送到|少.{0,4}[個包箱件斤]/.test(what)) return '生產（理貨）';
  if (/送錯|晚到|遲到|延遲/.test(what)) return '物流';
  if (/未採購|沒採購|漏採購|少採購|缺貨/.test(what)) return '台中採購';
  if (/品質|黑心|過熟|有蟲|腐爛|發霉/.test(what)) return TL_guessDept_(TL.QUALITY, what);
  if (/價格|報價|單價|告知客戶|打錯|抄單|貨單/.test(what)) return '行政';
  return '生產（理貨）';
}

// 處理一列（會直接寫進表格、也會改 v）。回 {msg, mail}；沒事回 null。force：寄信前整批補，不等「當下怎麼處理」填完
function TL_routeRow_(sh, r, v, owners, force) {
  if (v[TL_E.WHAT] === '' || v[TL_E.STAGE] === '結案' || TL_isClosed_(TL.ERR, v)) return null;
  var set = function (c, x) { sh.getRange(r, c + 1).setValue(x); v[c] = x; };
  var boss = owners[TL.UNSURE] || '';
  if (v[TL_E.STAGE] === TL.NOT_MINE) {
    var to = String(v[TL_E.NM_DEPT]).trim(), why = String(v[TL_E.NM_WHY]).trim();
    if (!why || !to) return { msg: '第 ' + r + ' 列「不是我的」：請到最右邊填' + (why ? '' : '原因') + (!why && !to ? '、' : '') + (to ? '' : '應該給哪個部門') + '，填完才會轉出去。' };
    if (to === v[TL_E.DEPT]) return { msg: '第 ' + r + ' 列：本來就是「' + to + '」，請選別的部門。' };
    var direct = v[TL_E.LOG] === '' && to !== TL.UNSURE && !!owners[to];
    var next = direct ? owners[to] : boss;
    if (!next) return { msg: '第 ' + r + ' 列：「' + to + '」還沒設定負責人，轉不出去。' };
    var from = String(v[TL_E.WHO]) || '（沒有負責人）';
    var line = TL_today_().slice(5) + ' ' + from + ' → ' + next + '：' + why + (direct || to === TL.UNSURE ? '' : '（認為應該給「' + to + '」，請決定）');
    set(TL_E.LOG, (v[TL_E.LOG] ? v[TL_E.LOG] + '\n' : '') + line);
    set(TL_E.DEPT, direct ? to : TL.UNSURE);
    set(TL_E.WHO, next);
    set(TL_E.STAGE, '處理中');
    set(TL_E.NM_WHY, '');
    set(TL_E.NM_DEPT, '');
    return { msg: '第 ' + r + ' 列已轉給 ' + next + '，並寄信通知。', mail: { to: next, v: v.slice(), line: line, decide: !direct } };
  }
  var who = String(v[TL_E.WHO]).trim(), dept = String(v[TL_E.DEPT]).trim();
  var decided = who !== '' && who === boss && v[TL_E.LOG] !== '' && dept !== '' && dept !== TL.UNSURE; // 退件後已經決定給誰
  if (who !== '' && !decided) return null;
  if (!dept) {
    if (!force && !TL_errFilled_(v)) return null; // 登記的人還在填
    dept = TL_guessDept_(v[TL_E.TYPE], v[TL_E.WHAT]);
    if (!dept) return { msg: '第 ' + r + ' 列：請選「責任部門」，系統才知道要指派給誰。' };
    set(TL_E.DEPT, dept);
  }
  if (!owners[dept] || owners[dept] === who) return null;
  if (decided) set(TL_E.LOG, v[TL_E.LOG] + '\n' + TL_today_().slice(5) + ' ' + who + ' 決定 → ' + owners[dept]);
  set(TL_E.WHO, owners[dept]);
  if (v[TL_E.STAGE] === '') set(TL_E.STAGE, '處理中');
  return { msg: '第 ' + r + ' 列已指派給 ' + owners[dept] + '（' + dept + '）。',
    mail: decided ? { to: owners[dept], v: v.slice(), line: who + ' 決定由 ' + owners[dept] + ' 處理' } : null };
}

// 處理 r0～r1 列。呼叫的人自己先拿鎖；信等鎖放掉再寄
function TL_routeRows_(ss, sh, r0, r1, force) {
  var out = { msgs: [], mails: [] };
  if (r1 < r0) return out;
  var owners = TL_deptOwners_(ss);
  sh.getRange(r0, 1, r1 - r0 + 1, TL_ERR_COLS.length).getValues().forEach(function (v, i) {
    var o = TL_routeRow_(sh, r0 + i, v, owners, force);
    if (!o) return;
    if (o.msg) out.msgs.push(o.msg);
    if (o.mail) out.mails.push(o.mail);
  });
  SpreadsheetApp.flush();
  return out;
}

function TL_routeAfterEdit_(ss, sh, r0, r1) {
  var lock = LockService.getScriptLock(), out;
  if (!lock.tryLock(10000)) return []; // 忙碌就算了，08:00、17:00 寄信前會再補
  try { out = TL_routeRows_(ss, sh, r0, r1, false); } finally { lock.releaseLock(); }
  TL_sendPassOn_(ss, out.mails);
  return out.msgs;
}

// 寄提醒信前、或手動執行：還沒指派的補指派、填好的「不是我的」轉出去
function TL_routeNow() {
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  TL_migrateErrLayout_(ss);
  var sh = ss.getSheetByName(TL.ERR), lock = LockService.getScriptLock(), out;
  if (!lock.tryLock(20000)) { console.warn('試算表忙碌中，這次沒指派'); return; }
  try { out = TL_routeRows_(ss, sh, TL.FIRST, sh.getLastRow(), true); } finally { lock.releaseLock(); }
  TL_sendPassOn_(ss, out.mails);
  console.log('指派：' + (out.msgs.join('\n') || '沒有要處理的'));
}

// 轉件通知：寄給新的負責人
function TL_sendPassOn_(ss, mails) {
  if (!mails.length) return;
  var people = TL_people_(ss), link = TL_errLink_(ss);
  mails.forEach(function (m) {
    try {
      var to = TL_mailsOf_(people, m.to);
      if (!to.length) { console.warn('轉件通知沒有信箱可以寄'); return; }
      var body = TL_mailBody_([
        { title: m.decide ? '🙋 這件疏失被退回，請你決定由哪個部門處理' : '🔁 有一件疏失轉給你處理', groups: TL_groupErr_([m.v]) },
        { title: '轉過來的原因', items: [m.line] },
        { title: '接下來', items: [m.decide ? '到表格把「責任部門」改成要處理的部門，系統就會轉過去；要自己處理就不用改。'
          : '請到表格處理、寫改善做法後結案。真的不是你的，「處理階段」選「不是我的」，並填原因和部門。'] }
      ], link, { title: m.decide ? '🙋 疏失被退回，請你決定' : '🔁 有一件疏失轉給你', now: new Date() });
      MailApp.sendEmail({ to: to.join(','), subject: '【記錄表】' + (m.decide ? '疏失被退回，請你決定給誰' : '有一件疏失轉給你') +
        '：' + (m.v[TL_E.CUST] ? m.v[TL_E.CUST] + ' ' : '') + String(m.v[TL_E.WHAT]).replace(/\s+/g, ' ').slice(0, 25), body: body.text, htmlBody: body.html, name: '記錄表提醒' });
    } catch (x) { console.error('轉件通知沒寄成功：' + x); }
  });
}

/* ================= 照日期排序（疏失記錄表格） =================
 * 2026-12-15 擁有者要求：A 欄要照日期排（舊的在上面，同一天照原本先後），手動、AI 輸入都要。
 * 順序真的不對才排（排序那一刻別人正在打字有可能填錯列，所以能不動就不動）。
 * 這裡不上鎖，呼叫的人自己先拿鎖。排好會回 {舊列號: 新列號}；沒排回 null。
 * skipHalf：有「日期不照順序、但還沒填完」的列就先不排（手動輸入用，免得填到一半整列跳走）。 */
function TL_sortErr_(sh, skipHalf) {
  var n = TL_ERR_COLS.length;
  var vals = TL_rows_(sh, n);
  var count = 0;
  vals.forEach(function (v, i) {
    if (v.some(function (x, c) { return c !== TL_E.STATUS && x !== ''; })) count = i + 1;
  });
  if (count < 2) return null;
  var keys = [], max = '', bad = false, half = false;
  for (var i = 0; i < count; i++) {
    var k = vals[i][TL_E.DATE] === '' ? '' : TL_dayKey_(vals[i][TL_E.DATE]);
    if (k && !/^\d{4}\/\d{2}\/\d{2}$/.test(k)) return null; // 有看不懂的日期就不動
    keys.push(k || '9999');                                    // 沒日期的排最後
    if (!k) continue;
    if (k < max) { bad = true; if (!TL_errFilled_(vals[i])) half = true; }
    else max = k;
  }
  if (!bad || (skipHalf && half)) return null;
  var order = keys.map(function (k, i) { return i; }).sort(function (a, b) {
    return keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : a - b;
  });
  sh.showRows(TL.FIRST, count); // 收起來的列先打開，排完再照規則收
  sh.getRange(TL.FIRST, 1, count, n).sort({ column: TL_E.DATE + 1, ascending: true });
  SpreadsheetApp.flush();
  TL_applyHide_(sh);
  var map = {};
  order.forEach(function (from, to) { map[TL.FIRST + from] = TL.FIRST + to; });
  return map;
}

// 登記的人該填的都填了（日期、發生什麼事、疏失類型、當下怎麼處理）
function TL_errFilled_(v) {
  return [TL_E.DATE, TL_E.WHAT, TL_E.TYPE, TL_E.HANDLED].every(function (c) { return v[c] !== ''; });
}

// 手動編輯後：改到的列有填完，才檢查要不要排
function TL_sortAfterEdit_(sh, r0, r1) {
  var rows = sh.getRange(r0, 1, r1 - r0 + 1, TL_ERR_COLS.length).getValues();
  if (!rows.some(TL_errFilled_)) return '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return ''; // 忙碌就算了，08:00、17:00 會再排
  try {
    var map = TL_sortErr_(sh, true);
    if (!map) return '';
    return map[r0] && map[r0] !== r0 ? '已照日期排序，你剛剛那筆移到第 ' + map[r0] + ' 列。' : '已照日期排序。';
  } finally { lock.releaseLock(); }
}

// 寄提醒信前、或手動執行：整張照日期排好
function TL_sortErrNow() {
  var sh = SpreadsheetApp.openById(TL.SS_ID).getSheetByName(TL.ERR);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) { console.warn('試算表忙碌中，這次沒排序'); return; }
  try {
    console.log(TL_sortErr_(sh, false) ? '疏失記錄表格：已照日期排好' : '疏失記錄表格：順序本來就對，沒有動');
  } finally { lock.releaseLock(); }
}

// 記錄小幫手寫完後排序，並把回報的列號、連結換成排好後的。資料已經寫進去了，排序失敗也不能回報失敗（會重複登記）
function TL_sortAfterApi_(ss, results) {
  try {
    var done = results.filter(function (r) { return r.ok && !r.dry && r.table === TL.ERR; });
    if (!done.length) return;
    var map = TL_sortErr_(ss.getSheetByName(TL.ERR), false);
    if (!map) return;
    done.forEach(function (r) {
      r.row = map[r.row] || r.row;
      r.link = r.link.replace(/range=A\d+$/, 'range=A' + r.row);
    });
  } catch (x) { console.error('排序沒成功：' + x); }
}

/* ================= 每天 08:00、17:00 提醒信（觸發器） =================
 * 2026-12-07 擁有者要求：拿掉 00:00；沒有要處理的事就不寄；信裡只列有事的項目（0 件的、「今天登記了哪些」都不列）。
 * 2026-12-14 擁有者要求：疏失每天都會有，週一～六哪天一筆都沒有 → 一定寄、最上面警示（08:00 查昨天；週日休息不算）。
 * 2026-12-25 擁有者要求：下午改成 16:00、17:00、18:00 各檢查一次。有今天的疏失 → 寄，當天後面就不用再查；
 *   沒有 → 只問會計是不是真的沒有。18:00 還是沒有 → 再催會計、通知擁有者，其他人照常收自己還沒結案的。週六寄擁有者這週登記情況。 */

function TL_remind() {
  try { TL_routeNow(); } catch (x) { console.error(x); }   // 還沒指派的先指派
  try { TL_sortErrNow(); } catch (x) { console.error(x); } // 再照日期排好；排不了照樣寄
  var now = new Date(), qualitySent = false;
  var pm = Number(Utilities.formatDate(now, TL.TZ, 'H')) >= 12;
  var lock = TL_dayLock_();
  try {
    try { TL_readReplies_(now); } catch (x) { console.error('讀會計回信沒成功：' + x); }
    if (pm) TL_afternoon_(now);
  } finally { if (lock) lock.releaseLock(); }
  if (pm) return;
  try { qualitySent = TL_sendQuality_(false, now); } catch (x) { console.error(x); }
  TL_sendReminder_(false, now, qualitySent);
}

// 下午檢查和讀回信不要同時跑（跟寫表格的鎖分開）
function TL_dayLock_() {
  var lock = LockService.getUserLock();
  if (lock.tryLock(60000)) return lock;
  console.warn('另一個檢查還在跑');
  return null;
}

function TL_dayLog_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('TL_DAYLOG') || '{}'); } catch (x) { console.error(x); return {}; }
}

function TL_saveDayLog_(log) {
  Object.keys(log).sort().slice(0, -14).forEach(function (k) { delete log[k]; });
  PropertiesService.getScriptProperties().setProperty('TL_DAYLOG', JSON.stringify(log));
}

/* 下午的檢查。每天的情形記在指令碼屬性 TL_DAYLOG：{日期: {asked: 問過會計幾次, at: 幾點看到有登記, none: 幾點回信說沒有, done: 當天結束了}} */
function TL_afternoon_(now) {
  var key = Utilities.formatDate(now, TL.TZ, 'yyyy/MM/dd'), hm = Utilities.formatDate(now, TL.TZ, 'HH:mm');
  var log = TL_dayLog_(), d = log[key] || { asked: 0 };
  if (d.done) { console.log('今天已經寄過，不用再查'); return; }
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  var count = TL_rows_(ss.getSheetByName(TL.ERR), TL_ERR_COLS.length).filter(function (v) {
    return v[TL_E.WHAT] !== '' && TL_dayKey_(v[TL_E.DATE]) === key;
  }).length;
  var plan = TL_afternoonPlan_(count, Utilities.formatDate(now, TL.TZ, 'u'), hm);
  if (plan.ask && !d.none) {
    d.asked++;
    try { TL_askClerk_(ss, now, d.asked, plan.send); } catch (x) { console.error('問會計的信沒寄成功：' + x); }
  }
  if (plan.send) {
    TL_sendReminder_(false, now, false);
    d.done = true;
    if (count) d.at = hm;
  }
  log[key] = d;
  TL_saveDayLog_(log);
  if (plan.week) {
    try { TL_sendWeekLog_(log, now); } catch (x) { console.error('這週登記情況沒寄成功：' + x); }
  }
}

// 要做什麼：ask 問會計、send 寄提醒信（當天結束）、week 寄這週登記情況。weekday：1～7（7＝週日）
function TL_afternoonPlan_(count, weekday, hm) {
  var last = hm >= '17:30'; // 觸發器前後會差 15 分鐘，18:00 那次可能提早
  var off = weekday === '7';
  var send = count > 0 || off || last;
  return { ask: count === 0 && !off, send: send, week: send && weekday === '6' };
}

/* ---------- 讀會計的回信（2026-12-25 擁有者要求） ----------
 * 只看會計寄來、主旨是「今天真的沒有疏失嗎？」的回信（問的那封的回覆），每 15 分鐘看一次（16～22 點），早上 8 點寄信前再看一次。
 * 回「沒有」→ 記下來，當天不再問。回疏失（一行一件）→ 補進疏失表，再寄給負責的人。「等等再登記」這種不算。 */
function TL_replyTick() {
  var now = new Date(), h = Number(Utilities.formatDate(now, TL.TZ, 'H'));
  if (h < 16 || h >= 22) return;
  var lock = TL_dayLock_();
  if (!lock) return; // 下次再看
  try { if (TL_readReplies_(now)) TL_afternoon_(now); } finally { lock.releaseLock(); }
}

// 回傳 true＝補了今天的疏失、今天的提醒信還沒寄（請呼叫的人接著寄）
function TL_readReplies_(now) {
  var ss = SpreadsheetApp.openById(TL.SS_ID), people = TL_people_(ss);
  var clerks = TL_mailsOf_(people, TL_deptOwners_(ss)['會計']).map(function (m) { return m.toLowerCase(); });
  if (!clerks.length) return false;
  var props = PropertiesService.getScriptProperties(), seen = [];
  try { seen = JSON.parse(props.getProperty('TL_REPLY_SEEN') || '[]'); } catch (x) { console.error(x); }
  var today = Utilities.formatDate(now, TL.TZ, 'yyyy/MM/dd'), needSend = false, msgs = [];
  GmailApp.search('newer_than:3d {' + clerks.map(function (m) { return 'from:' + m; }).join(' ') + '}', 0, 30).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      var from = (String(m.getFrom()).match(/[^\s<>"]+@[^\s<>"]+/) || [''])[0].toLowerCase();
      if (clerks.indexOf(from) < 0 || String(m.getSubject()).indexOf('今天真的沒有疏失嗎') < 0) return;
      if (seen.indexOf(m.getId()) < 0) msgs.push(m);
    });
  });
  msgs.sort(function (a, b) { return a.getDate() - b.getDate(); }).forEach(function (m) {
    var r = TL_parseReply_(m.getPlainBody()), key = TL_replyDay_(m.getSubject(), m.getDate());
    var hm = Utilities.formatDate(m.getDate(), TL.TZ, 'HH:mm'), rows = [];
    if (r.items.length) rows = TL_addReplyRows_(ss, key, r.items);
    seen.push(m.getId());
    props.setProperty('TL_REPLY_SEEN', JSON.stringify(seen.slice(-60)));
    var log = TL_dayLog_(), d = log[key] || { asked: 0 };
    if (r.items.length) { delete d.none; if (d.done && !d.at) d.at = hm; }
    else if (r.none) d.none = hm;
    log[key] = d;
    TL_saveDayLog_(log);
    console.log('會計回信 ' + key + '：' + (r.items.length ? '補登 ' + rows.length + ' 件' : r.none ? '確認沒有疏失' : '看不出有沒有，先不處理'));
    if (!rows.length) return;
    if (key === today && !d.done) needSend = true;
    else TL_sendAdded_(ss, key, rows);
  });
  return needSend;
}

// 主旨裡的「12/25」是哪一天（跨年的話算去年）
function TL_replyDay_(subject, sent) {
  var m = String(subject).match(/(\d{1,2})\/(\d{1,2})/), day = Utilities.formatDate(sent, TL.TZ, 'yyyy/MM/dd');
  if (!m) return day;
  var md = '/' + ('0' + m[1]).slice(-2) + '/' + ('0' + m[2]).slice(-2), k = day.slice(0, 4) + md;
  return k > day ? (Number(day.slice(0, 4)) - 1) + md : k;
}

// 回信內容 → {none: 說沒有, items: [一行一件]}
function TL_parseReply_(body) {
  var out = { none: false, items: [] }, lines = String(body || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var x = lines[i].trim();
    // 引用的原信、簽名檔以下都不看
    if (/^>|<[^<>\s]+@[^<>\s]+>|寫道[:：]?$|wrote:$|^-{2,}|^_{5,}|^(寄件者|寄件人|From)[:：]/i.test(x)) break;
    x = x.replace(/^(\d{1,2}[.、)）](?!\d)|[・•●*\-])\s*/, '').trim();
    if (!x || /^(從|透過)?我的.{0,12}(傳送|寄出)|^Sent from|^取得.*Outlook/i.test(x)) continue;
    var y = x.replace(/[\s。.!！~～，,]/g, '');
    if (/^(老闆|小老闆)?(您好|你好|哈囉|嗨|謝謝|感謝|收到|好|好的|OK|了解|知道了|辛苦了|不好意思|抱歉)*$/i.test(y)) continue;
    if (/^(對|是|是的|嗯|確認|確定|好的?)?(今天|今日)?(目前)?(真的|確定)?(都|是)?(沒有|沒|無)(任何)?(疏失|錯誤|問題|紀錄|記錄)?(喔|哦|唷|了|謝謝)*$/.test(y)) { out.none = true; continue; }
    if (/等等|等一下|等下|稍後|晚點|待會|馬上|還沒(登|弄|打|key|處理|整理)|(已|已經|剛剛?)(登記|補上|補登|打|key|填)|再(登記|補|弄|打|填)/i.test(y) && y.length <= 25) continue;
    if (/[:：]$/.test(x) || /^(補充)?(以下|如下|漏了|漏掉的?|有漏|有疏失|有)$/.test(y)) continue;
    if (y.length < 4) continue;
    out.items.push(x);
  }
  if (out.items.length) out.none = false;
  return out;
}

// 「中山醫院，少送高麗菜 2 顆」→ 客戶、內容。客戶名單對得到（剛好一家）才拆，不然整行放內容
function TL_splitReply_(line, names) {
  var m = line.match(/^([^，,：:\s]{2,})[，,：:\s]+(.{2,})$/);
  if (!m) return { customer: '', what: line };
  var hit = names.indexOf(m[1]) >= 0 ? [m[1]] : names.filter(function (n) { return n.indexOf(m[1]) >= 0; });
  return hit.length === 1 ? { customer: hit[0], what: m[2].trim() } : { customer: '', what: line };
}

function TL_guessType_(what) {
  var t = [[/少送|漏送|沒送到/, '漏送、少送'], [/送錯(客戶|店|家)/, '送錯客戶'], [/(晚|遲)到|延遲/, '延遲送達'],
    [/未採購|沒採購|漏採購|少採購|缺貨/, '採購問題（缺貨、叫錯貨）'], [/品質|黑心|過熟|有蟲|腐爛|發霉|壓傷/, TL.QUALITY],
    [/秤重|重量/, '秤重錯'], [/價格|報價|單價/, '價格、報價錯'], [/抄單|打錯|單子|貨單/, '單據或系統登打錯'], [/送成|誤出|拿錯/, '品項錯']];
  for (var i = 0; i < t.length; i++) if (t[i][0].test(what)) return t[i][1];
  return '';
}

// 補進疏失表（同一天已經有同樣內容的不重複加）。回傳加進去的列（欄位值）
function TL_addReplyRows_(ss, key, items) {
  var sh = ss.getSheetByName(TL.ERR), n = TL_ERR_COLS.length, added = [], lock = LockService.getScriptLock();
  var names = TL_apiInfo_(ss).customers.map(function (c) { return c.name; });
  var flat = function (x) { return String(x).replace(/[\s，,。.：:、]/g, ''); };
  if (!lock.tryLock(30000)) throw new Error('試算表忙碌中，下次再補');
  try {
    var have = TL_rows_(sh, n).filter(function (v) { return v[TL_E.WHAT] !== '' && TL_dayKey_(v[TL_E.DATE]) === key; })
      .map(function (v) { return flat(v[TL_E.CUST]) + '|' + flat(v[TL_E.WHAT]); });
    items.slice(0, 30).forEach(function (line) {
      var p = TL_splitReply_(line, names), k = flat(p.customer) + '|' + flat(p.what);
      if (have.indexOf(k) >= 0) return;
      have.push(k);
      var r = TL_apiAdd_(ss, { table: '疏失', date: key, customer: p.customer, what: p.what, type: TL_guessType_(p.what) });
      if (!r.ok) { console.error('回信有一件沒補進去：' + r.error); return; }
      added.push(sh.getRange(r.row, 1, 1, n).getValues()[0]);
    });
    if (added.length) TL_sortErr_(sh, false);
  } finally { lock.releaseLock(); }
  return added;
}

// 當天的提醒信已經寄過才補登的：只寄新增的那幾件給負責的人，擁有者收全部
function TL_sendAdded_(ss, key, rows) {
  var people = TL_people_(ss), me = Session.getEffectiveUser().getEmail(), by = {};
  if (!TL_ownerOff_()) by[me] = rows;
  rows.forEach(function (v) {
    TL_mailsOf_(people, v[TL_E.WHO]).forEach(function (m) {
      if (m.toLowerCase() !== me.toLowerCase()) (by[m] = by[m] || []).push(v);
    });
  });
  var md = Number(key.slice(5, 7)) + '/' + Number(key.slice(8));
  Object.keys(by).forEach(function (to) {
    var b = TL_mailBody_([{ title: '🟡 會計回信補登的疏失：' + by[to].length + ' 件', groups: TL_groupErr_(by[to]) },
      { title: '怎麼處理', items: ['處理完：到表格寫「改善做法」，「處理階段」選「結案」。',
        '不是你的：「處理階段」選「不是我的」，到最右邊填原因、應該給哪個部門，系統會轉過去。'] }],
      TL_errLink_(ss), { title: '📋 補登的疏失', sub: md + '｜' + by[to].length + ' 件', now: new Date() });
    try {
      MailApp.sendEmail({ to: to, subject: '【記錄表提醒】' + md + ' 補登的疏失 ' + by[to].length + ' 件', body: b.text, htmlBody: b.html, name: '記錄表提醒' });
    } catch (x) { console.error('補登的信有一封沒寄成功：' + x); }
  });
}

function TL_askClerk_(ss, now, times, last) {
  var to = TL_mailsOf_(TL_people_(ss), TL_deptOwners_(ss)['會計']);
  if (!to.length) { console.warn('會計沒有信箱可以寄'); return; }
  var md = Utilities.formatDate(now, TL.TZ, 'M/d');
  var b = TL_mailBody_([
    { title: '⚠️ 今天 ' + md + ' 到現在一筆疏失都沒有登記', items: ['請直接按「回覆」回這封信，系統會自動讀，不用再另外通知誰。'] },
    { title: '✏️ 有疏失：一行寫一件', items: ['例如：中山醫院，少送高麗菜 2 顆', '系統會幫你登記到疏失記錄表格，並寄給負責的人。已經自己登記到表格的，就不用回信。'] },
    { title: '⚪ 真的沒有：回「今天沒有疏失」', items: ['今天就不會再問。'] },
    { title: '⏱️ 回信後多久會處理', items: [
      '下午 4 點到晚上 10 點之間，大約 15 分鐘內會讀到；更晚回的，隔天早上 8 點處理。',
      '請回這一封，另外寫新的信系統讀不到。',
      last ? '這是今天最後一次提醒，' + (TL_ownerOff_(now) ? '老闆明天早上會看到今天沒有登記。' : '已經通知老闆今天沒有登記。') : '下一個整點還沒有登記也沒有回信，會再提醒一次（最晚到 18:00）。'] }
  ], TL_errLink_(ss), { title: '📋 今天真的沒有疏失嗎？', sub: md + '｜第 ' + times + ' 次提醒', now: now });
  MailApp.sendEmail({ to: to.join(','), subject: '【記錄表】' + md + ' 今天真的沒有疏失嗎？請確認' + (times > 1 ? '（第 ' + times + ' 次）' : ''),
    body: b.text, htmlBody: b.html, name: '記錄表提醒' });
}

// 週六寄給擁有者：這週每天幾點看到登記、問了會計幾次
function TL_weekLines_(log, now) {
  var out = [], missed = 0;
  for (var i = 5; i >= 0; i--) {
    var t = new Date(now.getTime() - i * 24 * 3600 * 1000), k = Utilities.formatDate(t, TL.TZ, 'yyyy/MM/dd'), d = log[k];
    var head = Utilities.formatDate(t, TL.TZ, 'M/d') + '（週' + '一二三四五六日'.charAt(Number(Utilities.formatDate(t, TL.TZ, 'u')) - 1) + '）：';
    if (d && d.done && !d.at && !d.none) missed++;
    out.push(head + (!d ? '沒有檢查紀錄' : d.at ? '🟢 ' + d.at + ' 已登記' : d.none ? '⚪ ' + d.none + ' 會計回信確認沒有疏失' : '🔴 到最後一次檢查都沒有登記') + (d && d.asked ? '，提醒會計 ' + d.asked + ' 次' : ''));
  }
  return { lines: out, missed: missed };
}

function TL_sendWeekLog_(log, now) {
  var w = TL_weekLines_(log, now), ss = SpreadsheetApp.openById(TL.SS_ID);
  var b = TL_mailBody_([{ title: '這週有 ' + w.missed + ' 天到下班都沒有登記', items: w.lines }], TL_errLink_(ss),
    { title: '📋 這週疏失登記情況', sub: Utilities.formatDate(now, TL.TZ, 'M/d') + '｜沒登記 ' + w.missed + ' 天', now: now });
  MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(), subject: '【記錄表】這週疏失登記情況：沒登記 ' + w.missed + ' 天', body: b.text, htmlBody: b.html, name: '記錄表提醒' });
}

// 測試用：只寄給自己（執行的人），沒有待處理也寄。會寄兩封：自己的提醒信、品質信（都是早上 8 點那封的樣子）
function TL_testMail() {
  var at8 = new Date(TL_today_().replace(/\//g, '-') + 'T08:00:00+08:00');
  TL_sendReminder_(true, at8);
  TL_sendQuality_(true, at8);
}

// 2026-12-26 擁有者決定：每天的信併進「幕僚長早報」，疏失提醒（早上、下午、補登）不再寄給擁有者，同事照舊。
// 週六的登記情況、測試信照寄。要恢復：把日期改成空字串 ''。
var TL_OWNER_OFF_FROM = '2026/12/27';
function TL_ownerOff_(now) {
  return !!TL_OWNER_OFF_FROM && Utilities.formatDate(now || new Date(), TL.TZ, 'yyyy/MM/dd') >= TL_OWNER_OFF_FROM;
}

function TL_errLink_(ss) {
  return 'https://docs.google.com/spreadsheets/d/' + TL.SS_ID + '/edit#gid=' + ss.getSheetByName(TL.ERR).getSheetId();
}

// 2026-12-17 擁有者要求：疏失改成直接指派後，每個人只收自己還沒結案的；擁有者收全部。
// 「一筆都沒有」的警示和客服交接照舊寄給全部人。都沒有的人就不寄。
function TL_sendReminder_(testOnlyMe, now, qualitySent) {
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  TL_migrateErrLayout_(ss);
  var me = Session.getEffectiveUser().getEmail();
  var mails = TL_buildReminders_({
    errRows: TL_rowsR_(ss.getSheetByName(TL.ERR), TL_ERR_COLS.length), photoOf: TL_photoGetter_(ss.getSheetByName(TL.ERR)),
    csRows: TL_rows_(ss.getSheetByName(TL.CS), TL_CS_COLS.length),
    people: TL_people_(ss), owners: TL_deptOwners_(ss), me: me, now: now || new Date(), link: TL_errLink_(ss),
    qualitySent: !!qualitySent, test: !!testOnlyMe, dayLog: TL_dayLog_()
  });
  if (testOnlyMe) mails = mails.filter(function (m) { return m.to === me; });
  else if (TL_ownerOff_(now)) mails = mails.filter(function (m) { return m.to.toLowerCase() !== me.toLowerCase(); });
  mails.forEach(function (m) {
    try {
      MailApp.sendEmail({ to: m.to, subject: m.subject + (testOnlyMe ? '（測試）' : ''), body: m.text, htmlBody: m.html, inlineImages: m.inline, name: '記錄表提醒' });
    } catch (x) { console.error('提醒信有一封沒寄成功：' + x); }
  });
}

// 組出每個人的信（不寄）：[{to, subject, text, html}]
function TL_buildReminders_(o) {
  var day = TL_workDay_(o.now);
  // 2026-12-14 擁有者要求：疏失每天都會有（週日固定休息除外）。
  // 下午那封查「今天」、早上那封查「昨天」；那天一筆疏失都沒有 → 一定寄信，最上面提醒「是真的沒有，還是還沒 key in」。
  var hour = Number(Utilities.formatDate(o.now, TL.TZ, 'H'));
  var checkDay = (hour >= 6 && hour < 12) ? new Date(day.getTime() - 24 * 3600 * 1000) : day;
  var checkKey = Utilities.formatDate(checkDay, TL.TZ, 'yyyy/MM/dd');
  var isSunday = Utilities.formatDate(checkDay, TL.TZ, 'u') === '7';

  var dayCount = 0, open = [], unassigned = [], noRecord = [];
  o.errRows.forEach(function (v) {
    if (v[TL_E.WHAT] === '') return;
    if (TL_dayKey_(v[TL_E.DATE]) === checkKey) dayCount++;
    if (TL_isClosed_(TL.ERR, v)) return;
    if (v[TL_E.STAGE] === '結案') noRecord.push(v);
    else if (v[TL_E.WHO] === '') unassigned.push(v);
    else open.push(v);
  });
  var confirmed = dayCount === 0 && ((o.dayLog || {})[checkKey] || {}).none; // 會計回信說那天真的沒有
  var noErrDay = dayCount === 0 && !isSunday && !confirmed;
  var csOpen = o.csRows.filter(function (v) {
    return v[5] !== '' && v[7] === '' && !TL_isClosed_(TL.CS, v);
  });

  var md = Utilities.formatDate(day, TL.TZ, 'M/d');
  var checkMd = Utilities.formatDate(checkDay, TL.TZ, 'M/d') + '（週' + '一二三四五六日'.charAt(Number(Utilities.formatDate(checkDay, TL.TZ, 'u')) - 1) + '）';
  var isToday = checkKey === Utilities.formatDate(day, TL.TZ, 'yyyy/MM/dd');
  var checkWhen = isToday ? '今天 ' + checkMd + '到現在' : '昨天 ' + checkMd;
  var csLine = function (v) {
    var s = v[5].toString().replace(/\s+/g, ' ');
    if (s.length > 45) s = s.slice(0, 45) + '…';
    return (v[3] ? '［' + v[3] + '］' : '') + (v[4] ? v[4] + '：' : '') + s;
  };
  var buyers = TL_names_(o.owners['採購']), registrars = TL_names_(o.owners['客服']);
  var out = [];

  o.people.forEach(function (p) {
    if (!p.receive) return;
    var isMe = p.mail.toLowerCase() === String(o.me).toLowerCase();
    var has = function (list) { return p.names.some(function (n) { return list.indexOf(n) >= 0; }); };
    var skipQuality = o.qualitySent && !isMe && has(buyers); // 品質的件已經在 08:00 的品質信裡
    var mine = function (v) {
      return isMe || (has(TL_names_(v[TL_E.WHO])) && !(skipQuality && v[TL_E.TYPE] === TL.QUALITY));
    };
    var myOpen = open.filter(mine), myNoRec = noRecord.filter(mine);
    var myUn = (isMe || has(registrars)) ? unassigned : []; // 沒選部門的：請登記的人補

    var sections = [], subj = [];
    if (noErrDay && (isMe || !isToday)) { // 下午那封：會計另外問過了，這裡只告訴擁有者
      sections.push({ title: '⚠️ ' + checkWhen + '一筆疏失紀錄都沒有', items: isToday ? ['16:00、17:00、18:00 都查過，已經寄信請會計確認。'] : [
        '疏失每天都會有（只有週日休息不算）。請負責登記的人確認：是真的沒有疏失，還是還沒 key in？',
        '還沒登記的，請馬上用記錄小幫手或直接填進疏失記錄表格。'] });
      subj.push('⚠️ ' + (isToday ? '今天' : '昨天 ' + Utilities.formatDate(checkDay, TL.TZ, 'M/d') + ' ') + '沒有疏失紀錄（是真的沒有，還是還沒 key in？）');
    }
    if (confirmed && isMe) {
      sections.push({ title: '⚪ ' + checkWhen + '：會計 ' + confirmed + ' 回信確認沒有疏失', items: ['不用處理。'] });
      subj.push('會計確認' + (isToday ? '今天' : '昨天') + '沒有疏失');
    }
    if (myUn.length) {
      sections.push({ title: '🔴 還沒指派：' + myUn.length + ' 件（看不出是哪個部門的，請到表格選「責任部門」，系統就會指派）', groups: TL_groupErr_(myUn) });
      subj.push('疏失還沒指派 ' + myUn.length + ' 件');
    }
    if (myOpen.length && isMe) {
      var by = {};
      myOpen.forEach(function (v) { (by[v[TL_E.WHO]] = by[v[TL_E.WHO]] || []).push(v); });
      Object.keys(by).sort(function (a, b) { return by[b].length - by[a].length; }).forEach(function (w) {
        sections.push({ title: '🟡 ' + w + ' 負責，還沒結案：' + by[w].length + ' 件', groups: TL_groupErr_(by[w]) });
      });
      subj.push('疏失還沒結案 ' + myOpen.length + ' 件');
    } else if (myOpen.length) {
      sections.push({ title: '🟡 你負責、還沒結案的疏失：' + myOpen.length + ' 件', groups: TL_groupErr_(myOpen) });
      sections.push({ title: '怎麼處理', items: [
        '處理完：到表格寫「改善做法」，「處理階段」選「結案」。',
        '不是你的：「處理階段」選「不是我的」，到最右邊填原因、應該給哪個部門，系統會轉過去。'] });
      subj.push('你負責的疏失還沒結案 ' + myOpen.length + ' 件');
    }
    if (myNoRec.length) {
      sections.push({ title: '⚠️ 按了結案但沒寫處理紀錄：' + myNoRec.length + ' 件', groups: TL_groupErr_(myNoRec) });
      subj.push('結案沒寫處理紀錄 ' + myNoRec.length + ' 件');
    }
    // 2026-12-17 擁有者要求：早上那封加「昨天結案的」，只有擁有者收得到，用來看過處理得好不好
    if (isMe && !isToday) {
      var closedY = o.errRows.filter(function (v) {
        return v[TL_E.WHAT] !== '' && TL_isClosed_(TL.ERR, v) && v[TL_E.CLOSED] !== '' && TL_dayKey_(v[TL_E.CLOSED]) === checkKey;
      });
      if (closedY.length) {
        sections.push({ title: '🟢 ' + checkWhen + ' 結案的：' + closedY.length + ' 件（處理得不好，就到表格把「處理階段」改成「退回重做」，在「開會意見」寫原因）',
          groups: TL_groupErr_(closedY, TL_closedBrief_) });
        subj.push('昨天結案 ' + closedY.length + ' 件');
      }
    }
    if (csOpen.length) {
      sections.push({ title: '🔴 客服・採購交接還沒人接：' + csOpen.length + ' 件（採購、報價、詢價、詢品等，請負責的人到表格接手）', items: csOpen.map(csLine) });
      subj.push('客服・採購交接還沒人接 ' + csOpen.length + ' 件');
    }
    if (!sections.length && !(o.test && isMe)) return; // 沒有要處理的事 → 不寄
    var b = TL_mailBody_(sections, o.link, { title: '📋 記錄表提醒', sub: md + (isToday ? ' 下午' : ' 早上') + '｜' + (subj.join('・') || '目前沒有待處理'), now: o.now, photoOf: o.photoOf });
    out.push({ to: p.mail, subject: '【記錄表提醒】' + md + ' ' + (subj.join('｜') || '目前沒有待處理'), text: b.text, html: b.html, inline: b.inline });
  });
  return out;
}

/* ================= 每天 08:00 品質彙整信 =================
 * 2026-12-17 擁有者要求：品質問題每天早上 8 點集中寄給採購的負責人（兩位），沒有也寄。
 * 列全部品質問題（含理貨負責的），標明誰負責。收件人＝「下拉選單設定」G 欄「採購」的負責人。 */
function TL_sendQuality_(testOnlyMe, now) {
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  var to = testOnlyMe ? [Session.getEffectiveUser().getEmail()] : TL_mailsOf_(TL_people_(ss), TL_deptOwners_(ss)['採購']);
  if (!to.length) { console.warn('品質信：採購負責人沒有信箱可以寄'); return false; }
  var m = TL_buildQuality_(TL_rows_(ss.getSheetByName(TL.ERR), TL_ERR_COLS.length), now || new Date(), TL_deptOwners_(ss)['採購'], TL_errLink_(ss));
  MailApp.sendEmail({ to: to.join(','), subject: m.subject + (testOnlyMe ? '（測試）' : ''), body: m.text, htmlBody: m.html, name: '記錄表提醒' });
  return true;
}

function TL_buildQuality_(errRows, now, buyers, link) {
  var y = new Date(now.getTime() - 24 * 3600 * 1000), yKey = Utilities.formatDate(y, TL.TZ, 'yyyy/MM/dd');
  var fresh = [], ours = [], others = [];
  errRows.forEach(function (v) {
    if (v[TL_E.WHAT] === '' || v[TL_E.TYPE] !== TL.QUALITY) return;
    if (TL_dayKey_(v[TL_E.DATE]) === yKey) { fresh.push(v); return; }
    if (TL_isClosed_(TL.ERR, v)) return;
    var isOurs = TL_names_(v[TL_E.WHO]).some(function (n) { return TL_names_(buyers).indexOf(n) >= 0; });
    (isOurs ? ours : others).push(v);
  });
  var brief = function (v) {
    return TL_errBrief_(v).replace('［' + TL.QUALITY + '］', '') + (v[TL_E.HANDLED] ? '（當下：' + String(v[TL_E.HANDLED]).replace(/\s+/g, ' ').slice(0, 30) + '）' : '') +
      '【' + (TL_isClosed_(TL.ERR, v) ? '已結案' : v[TL_E.WHO] ? v[TL_E.WHO] + ' 負責' : '還沒指派') + '】';
  };
  var sections = [fresh.length
    ? { title: '🆕 昨天新增的品質問題：' + fresh.length + ' 件', groups: TL_groupErr_(fresh, brief) }
    : { title: '✅ 昨天 ' + TL_dayHead_(yKey) + ' 沒有新的品質問題', items: [] }];
  if (ours.length) sections.push({ title: '🟡 還沒結案，請你們處理：' + ours.length + ' 件', groups: TL_groupErr_(ours, brief) });
  if (others.length) sections.push({ title: '👀 還沒結案，其他人負責（給你們參考）：' + others.length + ' 件', groups: TL_groupErr_(others, brief) });
  var b = TL_mailBody_(sections, link, { title: '🥬 品質問題彙整', now: now });
  return { subject: '【品質問題彙整】' + Utilities.formatDate(now, TL.TZ, 'M/d') + ' 昨天' + (fresh.length ? '新增 ' + fresh.length + ' 件' : '沒有新增') +
    (ours.length + others.length ? '｜之前還沒結案 ' + (ours.length + others.length) + ' 件' : ''), text: b.text, html: b.html };
}

/* ================= 原料問題（2026-12-20 擁有者交代） =================
 * 原料問題＝疏失類型「品質不良」、責任部門「採購」的件。收件人＝「下拉選單設定」G 欄「採購」的負責人（王董、阿佑）。
 *   1. 馬上通知：新登記（或之後改成採購）的原料問題，每 10 分鐘看一次，一件只寄一次（寄過的記在指令碼屬性 TL_RAW_SENT）。
 *   2. 原料問題清單：每天 08:00、16:00 各一封，沒有也寄。三段：🆕 新增、🟡 還沒解決（第幾天，舊的在前）、✅ 解決的。
 *   回覆方式：阿佑直接更新表格（為什麼會發生、改善做法、結案），信裡沒有按鈕。不加新欄位，信寫短，不給王董壓力。
 *   還沒切正式前：只有 TL_testRawMail 會寄（只寄給執行的人），排程照舊寄舊的品質彙整。 */
var TL_RAW_PROP = 'TL_RAW_SENT';

function TL_isRaw_(v) {
  return v[TL_E.WHAT] !== '' && v[TL_E.TYPE] === TL.QUALITY && String(v[TL_E.DEPT]).trim() === '採購';
}

// 認一件用的鍵：日期＋客戶＋問題（不用列號，排序後列號會變）
function TL_rawKey_(v) {
  return [TL_dayKey_(v[TL_E.DATE]), String(v[TL_E.CUST]).trim(), String(v[TL_E.WHAT]).replace(/\s+/g, '').slice(0, 30)].join('|');
}

// 「客戶反映大白菜有蟲洞和黑心」→「大白菜有蟲洞和黑心」
function TL_rawWhat_(v, n) {
  var s = String(v[TL_E.WHAT]).replace(/\s+/g, ' ').trim().replace(/^(客戶|客人)(反映|反應|說)[：:，,]?\s*/, '');
  n = n || 40;
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function TL_rawDays_(v, now) {
  var k = TL_dayKey_(v[TL_E.DATE]);
  if (!k) return 0;
  var d0 = new Date(k.replace(/\//g, '-') + 'T00:00:00+08:00').getTime();
  var d1 = new Date(Utilities.formatDate(now, TL.TZ, 'yyyy/MM/dd').replace(/\//g, '-') + 'T00:00:00+08:00').getTime();
  return Math.max(1, Math.round((d1 - d0) / 86400000));
}

function TL_cut_(x, n) {
  x = String(x || '').replace(/\s+/g, ' ').trim();
  return x.length > n ? x.slice(0, n) + '…' : x;
}

// 信的外框（跟主管週會信同一套樣式：綠色標題列、白底、色塊）
function TL_rawHtml_(title, sub, blocks, link) {
  return '<div style="background:#eef1f4;padding:16px 0;font-family:\'Microsoft JhengHei\',\'PingFang TC\',Arial,sans-serif;color:#1f2933;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:10px;">' +
    '<tr><td style="background:#2f6b3a;padding:16px 20px;color:#fff;border-radius:10px 10px 0 0;">' +
    '<div style="font-size:20px;font-weight:bold;">' + TL_esc_(title) + '</div>' +
    (sub ? '<div style="font-size:13px;margin-top:4px;opacity:.9;">' + TL_esc_(sub) + '</div>' : '') + '</td></tr>' +
    blocks.join('') +
    '<tr><td align="center" style="padding:8px 16px 18px;"><a href="' + link + '" style="display:inline-block;background:#2b6cb0;color:#fff;text-decoration:none;border-radius:6px;padding:10px 18px;font-size:14px;">📋 打開疏失表</a></td></tr>' +
    '</table></td></tr></table></div>';
}

function TL_rawBox_(title, color, bg, lines) {
  return '<tr><td style="padding:12px 16px 0;"><div style="background:' + bg + ';border-left:4px solid ' + color + ';border-radius:6px;padding:10px 14px;">' +
    '<div style="font-size:15px;font-weight:bold;margin-bottom:4px;">' + TL_esc_(title) + '</div>' +
    '<div style="font-size:14px;line-height:1.8;">' + lines.join('<br>') + '</div></div></td></tr>';
}

/* ---------- 1. 馬上通知（一件一封） ---------- */
function TL_buildRawNew_(v, link, photos) {
  photos = photos || [];
  var what = TL_rawWhat_(v, 30), cust = String(v[TL_E.CUST] || '').trim();
  var rows = [['📅 日期', TL_dayHead_(TL_dayKey_(v[TL_E.DATE]))], ['🏠 客戶', cust || '（沒寫）'], ['🥬 問題', TL_rawWhat_(v, 200)],
    ['🛠 當下處理', TL_cut_(v[TL_E.HANDLED], 120) || '（還沒寫）']];
  if (String(v[TL_E.PHOTO]).trim()) rows.push(['📷 照片', photos.length ? photos.length + ' 張，在下面' : '有，請到疏失表看']);
  var html = TL_rawHtml_('🥬 原料問題', '剛剛登記，請採購看一下', [
    '<tr><td style="padding:12px 16px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border:1px solid #e5e7eb;border-radius:8px;">' +
    rows.map(function (r) { return '<tr><td style="padding:8px 12px;width:110px;color:#6b7280;vertical-align:top;">' + r[0] + '</td><td style="padding:8px 12px;">' + TL_esc_(r[1]) + '</td></tr>'; }).join('') +
    '</table></td></tr>',
    photos.length ? '<tr><td style="padding:12px 16px 0;">' + photos.map(function (p, i) {
      return '<img src="cid:p' + i + '" alt="照片' + (i + 1) + '" style="display:block;width:100%;max-width:560px;border-radius:8px;margin-bottom:8px;">'; }).join('') + '</td></tr>' : '',
    '<tr><td style="padding:10px 16px 0;font-size:13px;color:#6b7280;">處理情形請更新在疏失表（為什麼會發生、改善做法、結案）。這件只會寄這一封，之後每天 08:00、16:00 的原料問題清單會列到解決為止。</td></tr>'], link);
  var text = rows.map(function (r) { return r[0] + '：' + r[1]; }).join('\n') +
    '\n\n處理情形請更新在疏失表（為什麼會發生、改善做法、結案）。這件只會寄這一封，之後每天 08:00、16:00 的原料問題清單會列到解決為止。\n疏失表：' + link;
  var inline = {};
  photos.forEach(function (p, i) { inline['p' + i] = p; });
  return { subject: '【原料問題】' + what + (cust ? '｜' + cust : ''), text: text, html: html, inline: inline };
}

// 照片欄的雲端硬碟連結 → 圖片（最多 4 張、合計 15 MB 以內；讀不到的跳過）
function TL_rawPhotos_(sh, r) {
  var out = [], total = 0;
  TL_photoLinksOf_(sh.getRange(r, TL_E.PHOTO + 1)).links.slice(0, 4).forEach(function (l) {
    var m = String(l.url).match(/\/d\/([\w-]{20,})|[?&]id=([\w-]{20,})/);
    if (!m) return;
    try {
      var b = DriveApp.getFileById(m[1] || m[2]).getBlob(), size = b.getBytes().length;
      if (!/^image\//.test(b.getContentType()) || total + size > 15 * 1024 * 1024) return;
      total += size; out.push(b);
    } catch (e) { console.warn('照片讀不到：' + e); }
  });
  return out;
}

// 每 10 分鐘：新的原料問題寄出去。testTo：只寄給這個人、不記「寄過」
function TL_rawNotify_(testTo) {
  var ss = SpreadsheetApp.openById(TL.SS_ID), props = PropertiesService.getScriptProperties();
  var sh = ss.getSheetByName(TL.ERR);
  var all = TL_rows_(sh, TL_ERR_COLS.length).map(function (v, i) { return { v: v, r: TL.FIRST + i }; });
  var rows = all.filter(function (x) { return TL_isRaw_(x.v); });
  if (testTo) rows.reverse();
  var raw = props.getProperty(TL_RAW_PROP), sent = raw ? JSON.parse(raw) : null, first = !sent;
  sent = sent || {};
  var link = TL_errLink_(ss), to = testTo ? [testTo] : TL_mailsOf_(TL_people_(ss), TL_deptOwners_(ss)['採購']);
  var n = 0;
  rows.forEach(function (x) {
    var v = x.v, k = TL_rawKey_(v);
    if (!testTo && sent[k]) return;
    if (TL_isClosed_(TL.ERR, v)) { if (!testTo) sent[k] = TL_today_(); return; } // 已經結案的不用通知
    if (first && !testTo) { sent[k] = TL_today_(); return; }                     // 第一次啟用：之前的件只記下來，不寄
    if (!to.length || (testTo && n)) return;                                       // 測試只寄最新的一件當樣本
    var pr = x.r;
    if (testTo && !String(v[TL_E.PHOTO]).trim()) { // 測試：這件沒有照片，借最近一件有照片的紀錄示範照片的樣子
      var withPhoto = all.filter(function (y) { return String(y.v[TL_E.PHOTO]).trim(); }).pop();
      if (withPhoto) { pr = withPhoto.r; v = v.slice(); v[TL_E.PHOTO] = withPhoto.v[TL_E.PHOTO]; }
    }
    var m = TL_buildRawNew_(v, link, TL_rawPhotos_(sh, pr));
    MailApp.sendEmail({ to: to.join(','), subject: m.subject + (testTo ? '（測試）' : ''), body: m.text, htmlBody: m.html, inlineImages: m.inline, name: '記錄表提醒' });
    if (!testTo) sent[k] = TL_today_();
    n++;
  });
  if (!testTo) {
    var cut = Utilities.formatDate(new Date(Date.now() - 90 * 86400000), TL.TZ, 'yyyy/MM/dd');
    Object.keys(sent).forEach(function (k) { if (sent[k] < cut) delete sent[k]; });
    props.setProperty(TL_RAW_PROP, JSON.stringify(sent));
  }
  return n;
}

/* ---------- 2. 原料問題清單（08:00、16:00） ---------- */
function TL_buildRawList_(errRows, now, link) {
  var am = Number(Utilities.formatDate(now, TL.TZ, 'H')) < 12;
  var day = am ? new Date(now.getTime() - 24 * 3600 * 1000) : now, key = Utilities.formatDate(day, TL.TZ, 'yyyy/MM/dd');
  var when = am ? '昨天' : '今天', fresh = [], open = [], solved = [];
  errRows.forEach(function (v) {
    if (!TL_isRaw_(v)) return;
    var closed = TL_isClosed_(TL.ERR, v);
    if (closed) { if (v[TL_E.CLOSED] !== '' && TL_dayKey_(v[TL_E.CLOSED]) === key) solved.push(v); return; }
    if (TL_dayKey_(v[TL_E.DATE]) === key) fresh.push(v); else open.push(v);
  });
  open.sort(function (a, b) { return TL_dayKey_(a[TL_E.DATE]) < TL_dayKey_(b[TL_E.DATE]) ? -1 : 1; });
  var line = function (v, extra) {
    var cust = String(v[TL_E.CUST] || '').trim();
    return { html: '<b>' + TL_esc_(TL_rawWhat_(v)) + '</b>' + (cust ? '｜' + TL_esc_(cust) : '') + (extra ? '<br><span style="color:#6b7280;font-size:13px;">' + TL_esc_(extra) + '</span>' : ''),
      text: '・' + TL_rawWhat_(v) + (cust ? '｜' + cust : '') + (extra ? '\n　' + extra : '') };
  };
  var dayTag = function (v) {
    var d = TL_rawDays_(v, now), c = d >= 7 ? '#c0392b' : d >= 3 ? '#e67e22' : '#f39c12';
    return '<span style="background:' + c + ';color:#fff;border-radius:10px;padding:1px 8px;font-size:12px;">第 ' + d + ' 天</span> ';
  };
  var secs = [];
  if (fresh.length) secs.push({ t: '🆕 ' + when + '新增：' + fresh.length + ' 件', c: '#2b6cb0', bg: '#eaf4ff', items: fresh.map(function (v) {
    return line(v, v[TL_E.HANDLED] ? '當下：' + TL_cut_(v[TL_E.HANDLED], 40) : ''); }) });
  if (open.length) secs.push({ t: '🟡 還沒解決：' + open.length + ' 件（舊的在前）', c: '#e67e22', bg: '#fff6e0', items: open.map(function (v) {
    var l = line(v, v[TL_E.IMPROVE] ? '改善：' + TL_cut_(v[TL_E.IMPROVE], 40) : v[TL_E.WHY] ? '原因：' + TL_cut_(v[TL_E.WHY], 40) : '還沒寫原因、改善');
    return { html: dayTag(v) + l.html, text: '・第 ' + TL_rawDays_(v, now) + ' 天 ' + l.text.slice(1) }; }) });
  if (solved.length) secs.push({ t: '✅ ' + when + '解決的：' + solved.length + ' 件', c: '#2f6b3a', bg: '#eaf6ec', items: solved.map(function (v) {
    return line(v, v[TL_E.IMPROVE] ? '改善：' + TL_cut_(v[TL_E.IMPROVE], 40) : ''); }) });
  var md = Utilities.formatDate(now, TL.TZ, 'M/d') + (am ? ' 早上' : ' 下午');
  var none = !secs.length;
  var html = TL_rawHtml_('🥬 原料問題清單', md + (none ? '' : '｜新增 ' + fresh.length + '・還沒解決 ' + open.length + '・解決 ' + solved.length),
    none ? ['<tr><td style="padding:16px;font-size:15px;">✅ 目前沒有原料問題。</td></tr>']
         : secs.map(function (s) { return TL_rawBox_(s.t, s.c, s.bg, s.items.map(function (i) { return i.html; })); })
           .concat(['<tr><td style="padding:10px 16px 0;font-size:13px;color:#6b7280;">處理情形請阿佑更新在疏失表；寫好改善做法、結案，就會移到「解決的」，隔天不再出現。</td></tr>']), link);
  var text = none ? '✅ 目前沒有原料問題。' : secs.map(function (s) { return s.t + '\n' + s.items.map(function (i) { return i.text; }).join('\n'); }).join('\n\n') +
    '\n\n處理情形請阿佑更新在疏失表；寫好改善做法、結案，就會移到「解決的」，隔天不再出現。';
  return { subject: '【原料問題清單】' + md + '｜' + (none ? '目前沒有原料問題' : '新增 ' + fresh.length + '・還沒解決 ' + open.length + '・解決 ' + solved.length),
    text: text + '\n疏失表：' + link, html: html, count: fresh.length + open.length + solved.length };
}

function TL_sendRawList_(testTo, now) {
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  var to = testTo ? [testTo] : TL_mailsOf_(TL_people_(ss), TL_deptOwners_(ss)['採購']);
  if (!to.length) { console.warn('原料問題清單：採購負責人沒有信箱可以寄'); return false; }
  var m = TL_buildRawList_(TL_rows_(ss.getSheetByName(TL.ERR), TL_ERR_COLS.length), now || new Date(), TL_errLink_(ss));
  MailApp.sendEmail({ to: to.join(','), subject: m.subject + (testTo ? '（測試）' : ''), body: m.text, htmlBody: m.html, name: '記錄表提醒' });
  return true;
}

// 測試：只寄給執行的人。會寄：每件還沒結案的原料問題各一封「馬上通知」的樣子＋早上 8 點、下午 4 點的清單各一封
function TL_testRawMail() {
  var me = Session.getEffectiveUser().getEmail(), today = TL_today_().replace(/\//g, '-');
  TL_rawNotify_(me);
  TL_sendRawList_(me, new Date(today + 'T08:00:00+08:00'));
  TL_sendRawList_(me, new Date(today + 'T16:00:00+08:00'));
}

// 段落 → 信的內容。段落：{title, items:[字]} 或 {title, groups:TL_groupErr_ 的結果}
// 2026-12-21 擁有者要求：信改成卡片、圖示排版（比照主管週會信），有照片就放進信裡，一眼看到所有問題。
// opt（可省略）：{title, sub, now, photoOf(v)→[圖片]}。回 {text, html, inline}（inline 給 MailApp 的 inlineImages）
var TL_MAIL_PHOTO_MAX = 6;
function TL_mailBody_(sections, link, opt) {
  opt = opt || {};
  var text = [], blocks = [], inline = {}, nPhoto = 0, morePhoto = false;
  var color = function (t) {
    var c = String(t).charAt(0);
    if (/^⚠|^🔴|^🙋/.test(t)) return ['#c0392b', '#fff4f2'];
    if (/^🟡|^🔁/.test(t)) return ['#e67e22', '#fff6e0'];
    if (/^🟢|^✅/.test(t)) return ['#2f6b3a', '#eaf6ec'];
    if (/^🆕/.test(t)) return ['#2b6cb0', '#eaf4ff'];
    return ['#9aa5b1', '#f8fafc'];
  };
  var tag = function (k) {
    if (!opt.now || !/^\d{4}\/\d{2}\/\d{2}$/.test(k)) return '';
    var d0 = new Date(k.replace(/\//g, '-') + 'T00:00:00+08:00').getTime();
    var d1 = new Date(Utilities.formatDate(opt.now, TL.TZ, 'yyyy/MM/dd').replace(/\//g, '-') + 'T00:00:00+08:00').getTime();
    var d = Math.max(0, Math.round((d1 - d0) / 86400000)), c = d >= 7 ? '#c0392b' : d >= 3 ? '#e67e22' : '#f39c12';
    return d ? ' <span style="background:' + c + ';color:#fff;border-radius:10px;padding:1px 8px;font-size:12px;font-weight:normal;">第 ' + d + ' 天</span>' : '';
  };
  var photos = function (vs) {
    if (!opt.photoOf) return '';
    var out = [];
    vs.forEach(function (v) {
      if (!String(v[TL_E.PHOTO]).trim()) return;
      if (nPhoto >= TL_MAIL_PHOTO_MAX) { morePhoto = true; return; }
      (opt.photoOf(v) || []).forEach(function (b) {
        if (nPhoto >= TL_MAIL_PHOTO_MAX) { morePhoto = true; return; }
        var id = 'ph' + nPhoto++;
        inline[id] = b;
        out.push('<img src="cid:' + id + '" alt="照片" style="width:48%;max-width:270px;border-radius:6px;margin:6px 4px 0 0;vertical-align:top;">');
      });
    });
    return out.length ? '<div>' + out.join('') + '</div>' : '';
  };
  sections.forEach(function (s) {
    text.push(s.title);
    var cc = color(s.title), inner = [];
    if (s.groups) {
      s.groups.forEach(function (g) {
        text.push(g.head);
        inner.push('<div style="font-size:13px;color:#6b7280;margin:10px 0 4px;">📅 ' + TL_esc_(g.head) + tag(g.key) + '</div>');
        g.items.forEach(function (it) {
          text.push('・' + it.cust + '：' + it.text);
          inner.push('<div style="background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:8px 12px;margin-bottom:6px;font-size:14px;line-height:1.7;">' +
            '<div style="font-weight:bold;">🏠 ' + TL_esc_(it.cust) + '</div>' +
            (it.briefs || [it.text]).map(function (b) { return '<div>・' + TL_esc_(b) + '</div>'; }).join('') +
            photos(it.vs || []) + '</div>');
        });
      });
    } else if (s.items.length) {
      s.items.forEach(function (it) { text.push('・' + it); inner.push('<div style="font-size:14px;line-height:1.8;">・' + TL_esc_(it) + '</div>'); });
    }
    text.push('');
    blocks.push('<tr><td style="padding:12px 16px 0;"><div style="background:' + cc[1] + ';border-left:4px solid ' + cc[0] + ';border-radius:6px;padding:10px 14px;">' +
      '<div style="font-size:15px;font-weight:bold;">' + TL_esc_(s.title) + '</div>' + inner.join('') + '</div></td></tr>');
  });
  if (morePhoto) blocks.push('<tr><td style="padding:8px 16px 0;font-size:13px;color:#6b7280;">📷 還有照片沒放進來（一封最多 ' + TL_MAIL_PHOTO_MAX + ' 張），請到表格看。</td></tr>');
  text.push('細節請看表格：' + link);
  return { text: text.join('\n'), html: TL_rawHtml_(opt.title || '📋 記錄表', opt.sub || '', blocks, link), inline: inline };
}

// 有列號的資料列（v.__r＝第幾列），給信裡找照片用
function TL_rowsR_(sh, n) {
  return TL_rows_(sh, n).map(function (v, i) { v.__r = TL.FIRST + i; return v; });
}

// 照片讀一次就好（同一件會出現在好幾個人的信裡）
function TL_photoGetter_(sh) {
  var cache = {};
  return function (v) {
    if (!v.__r) return [];
    if (!cache[v.__r]) cache[v.__r] = TL_rawPhotos_(sh, v.__r);
    return cache[v.__r];
  };
}

// 疏失清單分組：照日期（舊→新），同一天再照客戶排；同一天同一個客戶的問題併成一行
function TL_groupErr_(rows, brief) {
  var NO_CUST = '（沒有客戶）';
  var byDay = {};
  rows.forEach(function (v) {
    var k = TL_dayKey_(v[TL_E.DATE]) || '（沒有日期）';
    var c = String(v[TL_E.CUST] || '').trim() || NO_CUST;
    byDay[k] = byDay[k] || {};
    (byDay[k][c] = byDay[k][c] || []).push(v);
  });
  return Object.keys(byDay).sort().map(function (k) {
    var custs = Object.keys(byDay[k]).sort(function (a, b) {
      if (a === NO_CUST) return 1;
      if (b === NO_CUST) return -1;
      return a.localeCompare(b, 'zh-Hant');
    });
    return { head: TL_dayHead_(k), key: k, items: custs.map(function (c) {
      var b = byDay[k][c].map(brief || TL_errBrief_);
      return { cust: c, text: b.join('；'), briefs: b, vs: byDay[k][c] };
    }) };
  });
}

// 'yyyy/MM/dd' → '12/8（週一）'
function TL_dayHead_(k) {
  var m = String(k).match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!m) return String(k);
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number(m[2]) + '/' + Number(m[3]) + '（週' + '日一二三四五六'.charAt(d.getDay()) + '）';
}

// 已結案的一件：問題【誰】當下：…；改善：…
function TL_closedBrief_(v) {
  var cut = function (x) { x = String(x).replace(/\s+/g, ' ').trim(); return x.length > 60 ? x.slice(0, 60) + '…' : x; };
  return TL_errBrief_(v) + '【' + (v[TL_E.WHO] || '沒寫負責人') + (v[TL_E.STAGE] === '不用處理' ? '，不用處理' : '') + '】' +
    (v[TL_E.HANDLED] ? ' 當下：' + cut(v[TL_E.HANDLED]) : '') + (v[TL_E.IMPROVE] ? ' ／改善：' + cut(v[TL_E.IMPROVE]) : '');
}

function TL_errBrief_(v) {
  var s = v[TL_E.WHAT].toString().replace(/\s+/g, ' ').trim();
  if (s.length > 45) s = s.slice(0, 45) + '…';
  return s + (v[TL_E.TYPE] ? '［' + v[TL_E.TYPE] + '］' : '');
}

// 人員名單：[{mail, names:[姓名…], receive:有沒有勾收提醒信}]，同一個信箱併成一個
function TL_people_(ss) {
  var sh = ss.getSheetByName(TL.PEOPLE);
  if (!sh || sh.getLastRow() < 2) return [];
  var by = {}, out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (v) {
    var name = String(v[0]).trim(), mail = String(v[2]).trim(), k = mail.toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return;
    if (!by[k]) { by[k] = { mail: mail, names: [], receive: false }; out.push(by[k]); }
    if (name) by[k].names.push(name);
    if (v[3] === true) by[k].receive = true;
  });
  return out;
}

// 「某某、某某」→ 信箱
function TL_mailsOf_(people, who) {
  var names = TL_names_(who);
  return people.filter(function (p) { return p.names.some(function (n) { return names.indexOf(n) >= 0; }); })
    .map(function (p) { return p.mail; });
}

/* ================= 建表 ================= */

function TL_setupLists_(ss) {
  var sh = ss.getSheetByName(TL.LISTS) || ss.insertSheet(TL.LISTS);
  var heads = ['疏失類型（可以加）', '部門（可以加）', '疏失處理階段（不要改）', '客服類型（可以加）', '客服狀態（不要改）', '責任人選單（自動，不用改）',
    '部門負責人（跟 B 欄的部門同一列；兩個人用「、」隔開）', '負責人選單（自動，不用改）'];
  if (sh.getMaxColumns() < heads.length) sh.insertColumnsAfter(sh.getMaxColumns(), heads.length - sh.getMaxColumns());
  sh.getRange(1, 1, 1, heads.length).setValues([heads]).setFontWeight('bold').setBackground(TL.C_BANNER).setWrap(true);
  // 負責人選單＝部門負責人（含兩個人一組的）＋人員名單
  sh.getRange('H2').setFormula("=IFERROR(UNIQUE(FILTER({G2:G60;'" + TL.PEOPLE + "'!A2:A200},{G2:G60;'" + TL.PEOPLE + "'!A2:A200}<>\"\")),\"\")");
  var cols = [TL.ERR_TYPES, TL.DEPTS, TL.ERR_STAGES, TL.CS_TYPES, TL.CS_STAGES];
  cols.forEach(function (list, i) {
    var c = i + 1;
    // 「可以加」的欄位已經有內容就不覆蓋（保留大家加的）；「不要改」的每次重寫
    var keep = (c === 1 || c === 2 || c === 4) && sh.getRange(2, c).getValue() !== '';
    if (keep) return;
    sh.getRange(2, c, 60, 1).clearContent();
    sh.getRange(2, c, list.length, 1).setValues(list.map(function (x) { return [x]; }));
  });
  sh.setColumnWidths(1, 8, 170);
  sh.setFrozenRows(1);
  return {
    types: sh.getRange('A2:A60'),
    depts: sh.getRange('B2:B60'),
    errStages: sh.getRange('C2:C20'),
    csTypes: sh.getRange('D2:D60'),
    csStages: sh.getRange('E2:E20'),
    blame: sh.getRange('F2:F200'),
    owner: sh.getRange('H2:H200')
  };
}

// 責任人選單＝「待確認」＋人員名單（人員名單建好後才設，公式才不會指到不存在的分頁）
function TL_setBlameFormula_(ss) {
  ss.getSheetByName(TL.LISTS).getRange('F2').setFormula(
    "=IFERROR({\"待確認\";FILTER('" + TL.PEOPLE + "'!A2:A,'" + TL.PEOPLE + "'!A2:A<>\"\")},\"待確認\")");
}

function TL_setupPeople_(ss) {
  var sh = ss.getSheetByName(TL.PEOPLE);
  if (sh) return; // 已經有了就不動（裡面是大家維護的名單）
  sh = ss.insertSheet(TL.PEOPLE);
  var heads = ['姓名', '部門', '信箱', '收提醒信', '備註'];
  sh.getRange(1, 1, 1, heads.length).setValues([heads]).setFontWeight('bold').setBackground(TL.C_BANNER);
  sh.getRange('A1').setNote('疏失表、客服交接表的「負責人／接手人／責任人」下拉選單就是這一欄。\n新同事加在最下面；離職的整列刪掉。');
  sh.getRange('C1').setNote(TL_REMIND_NOTE);

  var rows = [], names = {};
  var line = ss.getSheetByName(TL.LINE_PEOPLE);
  if (line && line.getLastRow() >= 2) {
    line.getRange(2, 1, line.getLastRow() - 1, 6).getValues().forEach(function (v) {
      var name = String(v[1]).trim();
      if (v[0] !== true || !name || names[name]) return;
      names[name] = true;
      rows.push([name, TL_mapDept_(v[4]), '', true, '']);
    });
  }
  TL_EXTRA_PEOPLE.forEach(function (p) {
    if (!p[0]) return;
    if (names[p[0]]) { // 已經在名單裡：只補空白的部門、信箱
      rows.forEach(function (r) {
        if (r[0] !== p[0]) return;
        if (!r[1] && p[1]) r[1] = p[1];
        if (!r[2] && p[2]) r[2] = p[2];
      });
      return;
    }
    names[p[0]] = true;
    rows.push([p[0], p[1] || '', p[2] || '', true, '']);
  });
  if (rows.length) sh.getRange(2, 1, rows.length, 5).setValues(rows);
  sh.getRange('D2:D200').insertCheckboxes();
  if (rows.length) sh.getRange(2, 4, rows.length, 1).setValue(true);
  sh.getRange('B2:B200').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInRange(ss.getSheetByName(TL.LISTS).getRange('B2:B60'), true)
      .setAllowInvalid(true).build());
  sh.setColumnWidth(1, 100); sh.setColumnWidth(2, 120); sh.setColumnWidth(3, 240); sh.setColumnWidth(4, 80); sh.setColumnWidth(5, 200);
  sh.setFrozenRows(1);
}

function TL_mapDept_(role) {
  var first = String(role || '').split(/[\/、,，]/)[0].trim();
  var map = { '理貨': '生產（理貨）', '生產': '生產（理貨）' };
  if (map[first]) return map[first];
  return TL.DEPTS.indexOf(first) >= 0 ? first : '';
}

// 補人員名單（TL_EXTRA_PEOPLE）：已經有的名字只補空白的部門／信箱；只有信箱的用信箱比對
function TL_mergePeople_(ss) {
  if (!TL_EXTRA_PEOPLE.length) return;
  var sh = ss.getSheetByName(TL.PEOPLE);
  var n = Math.max(sh.getLastRow() - 1, 1);
  var rows = sh.getRange(2, 1, n, 5).getValues();
  TL_EXTRA_PEOPLE.forEach(function (p) {
    var name = String(p[0] || '').trim(), dept = p[1] || '', mail = String(p[2] || '').trim(), note = p[3] || '';
    var hit = -1;
    for (var i = 0; i < rows.length; i++) {
      var rn = String(rows[i][0]).trim(), rm = String(rows[i][2]).trim();
      if ((name && rn === name) || (mail && rm.toLowerCase() === mail.toLowerCase())) { hit = i; break; }
    }
    if (hit < 0) {
      for (var j = 0; j < rows.length; j++) if (rows[j][0] === '' && rows[j][2] === '') { hit = j; break; }
      if (hit < 0) { rows.push(['', '', '', false, '']); hit = rows.length - 1; }
      rows[hit] = [name, dept, mail, true, note];
      return;
    }
    var r = rows[hit];
    if (!r[0] && name) r[0] = name;
    if (!r[1] && dept) r[1] = dept;
    if (!r[2] && mail) r[2] = mail;
    if (!r[4] && note) r[4] = note;
  });
  // 整理舊備註：已經對到名字的「還不確定…」、已經有信箱的「信箱還沒拿到…」
  rows.forEach(function (r) {
    var nt = String(r[4] || '');
    if (r[0] && nt.indexOf('還不確定是名單上哪一位') >= 0) r[4] = nt.split('：')[0];
    if (r[2] && nt.indexOf('信箱還沒拿到') === 0) r[4] = '';
  });
  sh.getRange(2, 1, rows.length, 5).setValues(rows);
  sh.getRange(2, 4, rows.length, 1).insertCheckboxes();
}

/* ================= 客戶名單（自動跟著理貨表格更新） =================
 * 來源：每一批的「…理貨表格_yy/MM/dd …」試算表（馬可的訂單匯出），「客戶簡稱」欄。
 *   新客戶 → 自動加一列；每次叫貨更新「最後叫貨日」。
 *   超過 PAUSE_DAYS 天沒叫貨 → 狀態變「暫停」，不出現在下拉選單；又叫貨就自動恢復。
 *   「手動設定」選「停止合作」或「合作中」會蓋過自動判斷（醫院等不經理貨表格的客戶用「合作中」）。
 * 每小時自動跑一次（TL_syncCustomers），只看上次之後新建的理貨表格。
 */
var TL_CUST_HEAD = ['客戶名稱', '狀態（自動）', '最後叫貨日（自動）', '叫貨批次數（自動）', '手動設定', '備註', '', '下拉選單用（自動）'];

function TL_setupCustomers_(ss) {
  var sh = ss.getSheetByName(TL.CUST) || ss.insertSheet(TL.CUST);
  // 舊版只有「客戶名稱、備註」兩欄 → 備註搬到 F 欄
  if (sh.getRange('B1').getValue() === '備註') {
    var last = Math.max(sh.getLastRow(), 2);
    var notes = sh.getRange(1, 2, last, 1).getValues();
    sh.getRange(1, 2, last, 1).clearContent();
    sh.getRange(1, 6, last, 1).setValues(notes);
  }
  sh.getRange(1, 1, 1, TL_CUST_HEAD.length).setValues([TL_CUST_HEAD]).setFontWeight('bold').setBackground(TL.C_BANNER).setWrap(true);
  var P = TL.PAUSE_DAYS;
  sh.getRange('B1').setFormula(
    '={"狀態（自動）";ARRAYFORMULA(IF(A2:A="","",IF(E2:E="停止合作","⛔ 停止合作",IF(E2:E="合作中","合作中",' +
    'IF(C2:C="","暫停（理貨表格沒看到）",IF(TODAY()-C2:C>' + P + ',"暫停（' + P + '天以上沒叫貨）","合作中"))))))}');
  sh.getRange('H1').setFormula(
    '={"下拉選單用（自動）";IFERROR(SORT(FILTER(A2:A,B2:B="合作中"),FILTER(C2:C,B2:B="合作中"),FALSE),"")}');
  sh.getRange('A1').setNote('客戶名單會自動跟著每一批的理貨表格更新（每小時一次）：\n' +
    '・新客戶自動加進來\n・超過 ' + P + ' 天沒叫貨自動變「暫停」，不會出現在下拉選單；又叫貨就自動恢復\n' +
    '理貨表格看不到的客戶（例如醫院）可以自己加在最下面，「手動設定」選「合作中」。');
  sh.getRange('E1').setNote('留空＝自動判斷。\n停止合作：不再出現在下拉選單。\n合作中：一直出現（醫院等不經理貨表格的客戶）。');
  sh.getRange('H1').setNote('疏失表、客服交接表的「客戶」下拉選單讀這一欄（合作中的客戶，最近有叫貨的排前面）。不要改。');
  sh.getRange('E2:E3000').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['合作中', '停止合作'], true).setAllowInvalid(false).build());
  sh.getRange('C2:C3000').setNumberFormat('yyyy/mm/dd');
  [200, 170, 110, 90, 90, 260, 20, 200].forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  sh.setFrozenRows(1);

  // 先放進名單的客戶（理貨表格看不到的）
  if (TL_EXTRA_CUSTOMERS.length) {
    var data = TL_custRead_(sh);
    var add = [];
    TL_EXTRA_CUSTOMERS.forEach(function (c) {
      var name = String(c[0] || '').trim();
      if (!name || data.index[name] !== undefined) return;
      data.index[name] = -1;
      add.push(c);
    });
    if (add.length) {
      var r0 = data.rows.length + 2;
      sh.getRange(r0, 1, add.length, 1).setValues(add.map(function (c) { return [c[0]]; }));
      sh.getRange(r0, 5, add.length, 2).setValues(add.map(function (c) { return [c[1] || '', c[2] || '']; }));
    }
  }
}

// 觸發器（每小時）
function TL_syncCustomers() {
  TL_syncCustomers_(SpreadsheetApp.openById(TL.SS_ID), Date.now() + 4.5 * 60 * 1000);
}

// 讀客戶名單 A:D；日期一律轉成 'yyyy/MM/dd' 字串比較（避免時區差一天）
function TL_custRead_(sh) {
  var last = sh.getLastRow(), tz = sh.getParent().getSpreadsheetTimeZone();
  var rows = last >= 2 ? sh.getRange(2, 1, last - 1, 4).getValues() : [];
  rows.forEach(function (r) { if (r[2] instanceof Date) r[2] = Utilities.formatDate(r[2], tz, 'yyyy/MM/dd'); });
  var end = rows.length;
  while (end > 0 && rows[end - 1][0] === '') end--;
  rows = rows.slice(0, end);
  var index = {};
  rows.forEach(function (r, i) { var k = String(r[0]).trim(); if (k && index[k] === undefined) index[k] = i; });
  return { rows: rows, index: index };
}

function TL_syncCustomers_(ss, deadline) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { files: 0, added: 0, more: true };
  try {
    var props = PropertiesService.getScriptProperties();
    var cursor = props.getProperty('TL_CUST_CURSOR');
    var since = cursor ? new Date(cursor) : new Date(Date.now() - TL.BACKFILL_DAYS * 24 * 3600 * 1000);
    var settle = Date.now() - 30 * 60 * 1000; // 剛建好 30 分鐘內的先不看（可能還在寫入）
    var files = TL_findBatchFiles_(since, settle);

    var sh = ss.getSheetByName(TL.CUST);
    var data = TL_custRead_(sh), rows = data.rows, index = data.index;
    var added = [], done = 0, newCursor = cursor;
    for (var i = 0; i < files.length; i++) {
      if (Date.now() > deadline) break;
      var f2 = files[i];
      var day = TL_batchDay_(f2.title, f2.created);
      var names = TL_batchCustomers_(f2.id);
      if (names === null) { console.warn('讀不到：' + f2.title); }
      (names || []).forEach(function (name) {
        var k = index[name];
        if (k === undefined) {
          rows.push([name, '', day, 1]);
          k = index[name] = rows.length - 1;
          added.push(k);
        } else {
          var r = rows[k];
          if (!r[2] || String(r[2]) < day) r[2] = day;
          r[3] = (Number(r[3]) || 0) + 1;
        }
      });
      done++;
      newCursor = f2.created.toISOString();
    }
    if (rows.length) {
      // A 欄（名稱）、C:D 欄（日期、次數）分開寫，B 欄是公式不能蓋
      sh.getRange(2, 1, rows.length, 1).setValues(rows.map(function (r) { return [r[0]]; }));
      sh.getRange(2, 3, rows.length, 2).setValues(rows.map(function (r) { return [r[2], r[3]]; }));
      added.forEach(function (k) {
        if (sh.getRange(k + 2, 6).getValue() === '') sh.getRange(k + 2, 6).setValue('自動加入（' + TL_fmt_(rows[k][2]) + ' 理貨表格）');
      });
    }
    if (newCursor && newCursor !== cursor) props.setProperty('TL_CUST_CURSOR', newCursor);
    return { files: done, added: added.length, more: done < files.length };
  } finally {
    lock.releaseLock();
  }
}

// 找 since 之後建立的理貨表格（依建立時間排序）。
// 先走資料夾（共用雲端硬碟，不用搜尋語法）；找不到再用搜尋（2026-12-03 第一版用搜尋語法被拒：「下列引數無效：q」）。
function TL_findBatchFiles_(since, settle) {
  var files = [], seen = {};
  var take = function (it) {
    while (it.hasNext()) {
      var f = it.next(), title = f.getName();
      if (!/^\d{1,2}\/\d{1,2}第.+批理貨表格/.test(title) || /測試/.test(title)) continue;
      var id = f.getId();
      if (seen[id]) continue;
      var created = f.getDateCreated();
      if (created.getTime() > settle || created.getTime() <= since.getTime()) continue;
      seen[id] = true;
      files.push({ id: id, title: title, created: created });
    }
  };
  // 要看的月份資料夾（since 的前一個月到今天；12/1、12/2 的表格曾經放在「理貨表格11月」）
  var months = {}, d = new Date(since.getTime());
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  while (d.getTime() <= Date.now()) { months[d.getMonth() + 1] = true; d.setMonth(d.getMonth() + 1); }
  try {
    var root = DriveApp.getFolderById(TL.TALLY_ROOT);
    take(root.getFilesByType(MimeType.GOOGLE_SHEETS));
    var subs = root.getFolders();
    while (subs.hasNext()) {
      var sub = subs.next(), name = sub.getName();
      if (!/理貨表格/.test(name)) continue;
      var m = name.match(/(\d{1,2})月/);
      if (m && !months[Number(m[1])]) continue;
      take(sub.getFilesByType(MimeType.GOOGLE_SHEETS));
    }
  } catch (e) {
    console.warn('理貨表格資料夾讀不到：' + e);
  }
  if (!files.length) {
    var queries = ["title contains '理貨表格' and trashed = false", "name contains '理貨表格' and trashed = false"];
    for (var i = 0; i < queries.length && !files.length; i++) {
      try { take(DriveApp.searchFiles(queries[i])); } catch (e2) { console.warn('搜尋不行：' + queries[i] + '：' + e2); }
    }
  }
  files.sort(function (a, b) { return a.created - b.created; });
  return files;
}

// 批次日期（字串 yyyy/MM/dd）：檔名「…理貨表格_26/12/02 22:40:29」→ 2026/12/02；沒有就用建立日期
function TL_batchDay_(title, created) {
  var m = String(title).match(/_(\d{2})\/(\d{2})\/(\d{2})/);
  return m ? '20' + m[1] + '/' + m[2] + '/' + m[3] : Utilities.formatDate(created, TL.TZ, 'yyyy/MM/dd');
}

// 讀一個理貨表格裡的客戶簡稱（輸入表格；沒有就用總覽）
function TL_batchCustomers_(id) {
  try {
    var ss = SpreadsheetApp.openById(id);
    var sh = ss.getSheetByName('輸入表格') || ss.getSheetByName('總覽');
    if (!sh || sh.getLastRow() < 2) return [];
    var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    var c = head.indexOf('客戶簡稱');
    if (c < 0) return [];
    var vals = sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getValues();
    var seen = {}, out = [];
    vals.forEach(function (v) {
      var s = typeof v[0] === 'string' ? v[0].replace(/\s+/g, ' ').trim() : '';
      if (!s || s.charAt(0) === '#' || seen[s]) return;
      seen[s] = true; out.push(s);
    });
    return out;
  } catch (e) {
    return null;
  }
}

function TL_fmt_(d) {
  return String(d || '').slice(5);
}

/* ================= 整理分頁（只做一次） ================= */

// 刪掉不用的舊分頁（LINE 機器人那一套）、把平常不用看的分頁藏起來、主要分頁排前面
function TL_cleanupOnce_(ss) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('TL_CLEANUP_V1')) return;
  TL.OLD_SHEETS.forEach(function (n) {
    var sh = ss.getSheetByName(n);
    if (sh) { try { ss.deleteSheet(sh); } catch (x) { console.warn('刪不掉 ' + n + '：' + x); } }
  });
  TL_arrangeTabs_(ss);
  props.setProperty('TL_CLEANUP_V1', new Date().toISOString());
}

function TL_arrangeTabs_(ss) {
  try {
    TL.FRONT_TABS.forEach(function (n, i) {
      var sh = ss.getSheetByName(n);
      if (!sh) return;
      ss.setActiveSheet(sh);
      ss.moveActiveSheet(i + 1);
    });
    TL.HIDE_TABS.forEach(function (n) {
      var sh = ss.getSheetByName(n);
      if (!sh) return;
      ss.setActiveSheet(sh);
      ss.moveActiveSheet(ss.getSheets().length);
      sh.hideSheet();
    });
    var first = ss.getSheetByName(TL.ERR);
    if (first) ss.setActiveSheet(first);
  } catch (x) { console.warn('分頁排序沒成功：' + x); }
}

function TL_prepareLogSheet_(ss, name, cols, banner) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  var a2 = sh.getRange('A2').getValue();
  if (a2 !== '' && a2 !== cols[0].h) throw new Error('「' + name + '」第 2 列已經有別的內容，為了不蓋掉資料，先停下來。');
  var n = cols.length;
  if (sh.getMaxRows() < TL.ROWS) sh.insertRowsAfter(sh.getMaxRows(), TL.ROWS - sh.getMaxRows());
  if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
  if (sh.getMaxColumns() > n) {
    var extra = sh.getRange(1, n + 1, sh.getMaxRows(), sh.getMaxColumns() - n).getValues();
    var empty = extra.every(function (row) { return row.every(function (x) { return x === ''; }); });
    if (empty) sh.deleteColumns(n + 1, sh.getMaxColumns() - n); // 多出來的空白欄才刪
  }

  // 第 1 列：A1 勾選框＋說明
  var top = sh.getRange(1, 2, 1, n - 1);
  top.breakApart();
  top.merge().setValue(banner).setWrap(true).setVerticalAlignment('middle').setBackground(TL.C_BANNER).setFontSize(11);
  sh.getRange('A1').insertCheckboxes().setBackground(TL.C_BANNER).setHorizontalAlignment('center')
    .setNote('打勾＝顯示全部（包含已結案的）\n取消勾＝只看還沒處理完的');
  sh.setRowHeight(1, 100);

  // 第 2 列：標題
  var colors = { 'in': TL.C_IN, 'do': TL.C_DO, 'auto': TL.C_AUTO, 'meet': TL.C_MEET };
  cols.forEach(function (c, i) {
    var cell = sh.getRange(2, i + 1);
    if (i !== 1) cell.setValue(c.h); // B2 是公式
    cell.setBackground(colors[c.who]).setNote(c.note || '');
    sh.setColumnWidth(i + 1, c.w);
    var body = sh.getRange(TL.FIRST, i + 1, TL.ROWS - TL.FIRST + 1, 1);
    body.setWrap(!!c.wrap);
    if (c.date) body.setNumberFormat('yyyy/mm/dd');
  });
  sh.getRange(2, 1, 1, n).setFontWeight('bold').setWrap(true).setVerticalAlignment('middle').setHorizontalAlignment('center');
  sh.setRowHeight(2, 44);
  sh.getRange(TL.FIRST, 1, TL.ROWS - TL.FIRST + 1, n).setVerticalAlignment('top');
  sh.setFrozenRows(2);
  sh.setFrozenColumns(0);

  // 自動欄加「警告」保護（可以改，但會先跳提醒）
  sh.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(function (p) {
    if (String(p.getDescription()).indexOf('記錄表自動欄') === 0) p.remove();
  });
  cols.forEach(function (c, i) {
    if (c.who !== 'auto') return;
    sh.getRange(2, i + 1, TL.ROWS - 1, 1).protect().setDescription('記錄表自動欄：' + c.h).setWarningOnly(true);
  });
  return sh;
}

function TL_dv_(range, showDropdown, allowInvalid, help) {
  return SpreadsheetApp.newDataValidation().requireValueInRange(range, showDropdown)
    .setAllowInvalid(allowInvalid).setHelpText(help).build();
}

function TL_dvDate_() {
  return SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false)
    .setHelpText('請填日期，例如 2026/12/03；點兩下可以選日期。').build();
}

function TL_setColor_(sh, n, rules) {
  var range = sh.getRange(TL.FIRST, 1, TL.ROWS - TL.FIRST + 1, n);
  var out = rules.map(function (r) {
    var b = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=REGEXMATCH($B' + TL.FIRST + ',"' + r[0] + '")')
      .setBackground(r[1]);
    if (r[2]) b.setFontColor(r[2]);
    return b.setRanges([range]).build();
  });
  sh.setConditionalFormatRules(out);
}

function TL_setupErr_(ss, lists) {
  var banner =
    '⬅️ 勾左邊方格＝顯示全部（含已結案）；取消勾＝只看還沒處理完的。\n' +
    '【登記的人】往下找第一個空白列，填藍色欄：發生什麼事、圖片、客戶、類型、當下怎麼處理（含成本損失）（日期會自動填；類型不知道就留空）。\n' +
    '【系統】照責任部門直接指派「負責人」。部門空白＝還沒指派，選了部門就會指派。\n' +
    '【負責人】處理 → 寫原因、責任人、改善做法 → 「處理階段」選「結案」，這列會自動收起來。不是你的：選「不是我的」，到最右邊填原因、該給哪個部門。\n' +
    '灰色欄自動產生，不用填。紫色欄開會時填。滑鼠移到標題上可以看填寫範例。';
  var sh = TL_prepareLogSheet_(ss, TL.ERR, TL_ERR_COLS, banner);
  var last = TL.ROWS;
  sh.getRange('B2').setFormula(
    '={"進度（自動）";ARRAYFORMULA(IF((A3:A="")*(C3:C=""),"",' +
    'IF(I3:I="不用處理","⚪ 不用處理",' +
    'IF(I3:I="結案",IF((G3:G="")+(M3:M=""),"⚠️ 結案但沒寫處理紀錄","🟢 已結案（"&H3:H&"）"),' +
    'IF(I3:I="不是我的","🙋 "&H3:H&" 說不是他的（要填原因、部門）",' +
    'IF(H3:H="","🔴 還沒指派",' +
    'IF(I3:I="退回重做","🔁 "&H3:H&" 退回重做","🟡 "&H3:H&" 處理中")))))))}');

  var cust = ss.getSheetByName(TL.CUST).getRange('H2:H3000');
  sh.getRange(TL.FIRST, 1, last - TL.FIRST + 1, TL_ERR_COLS.length).clearDataValidations(); // 欄位搬過的話，舊的下拉選單先清掉
  sh.getRange('A3:A' + last).setDataValidation(TL_dvDate_());
  sh.getRange('E3:E' + last).setDataValidation(TL_dv_(cust, true, true, '可以打字搜尋；沒有的客戶直接打名字。'));
  sh.getRange('F3:F' + last).setDataValidation(TL_dv_(lists.types, true, false, '請從選單選；要新類型請加到「下拉選單設定」分頁。'));
  sh.getRange('H3:H' + last).setDataValidation(TL_dv_(lists.owner, true, true, '照責任部門自動指派；要換人也可以直接選。'));
  sh.getRange('I3:I' + last).setDataValidation(TL_dv_(lists.errStages, true, false, '處理中／結案／不是我的／退回重做／不用處理'));
  sh.getRange('Q3:Q' + last).setDataValidation(TL_dv_(lists.depts, true, false, '選應該處理這件的部門。'));
  sh.getRange('K3:K' + last).setDataValidation(TL_dv_(lists.depts, true, false, '請從選單選；不確定選「待確認」。'));
  sh.getRange('L3:L' + last).setDataValidation(TL_dv_(lists.blame, true, true, '不確定選「待確認」。'));

  TL_setColor_(sh, TL_ERR_COLS.length, [
    ['沒寫', '#ea9999'],
    ['還沒指派', '#f4cccc'],
    ['說不是他的', '#fce5cd'],
    ['退回重做', '#fce5cd'],
    ['處理中', '#fff2cc'],
    ['已結案|不用處理', '#f3f3f3', '#999999']
  ]);
  TL_applyHide_(sh);
}

function TL_setupCs_(ss, lists) {
  var banner =
    '⬅️ 勾左邊方格＝顯示全部（含已完成）；取消勾＝只看還沒處理完的。\n' +
    '【客服】遇到採購、報價、詢價、詢品：往下找第一個空白列，填藍色欄：登記的客服、類型、客戶、客人要什麼、圖片（日期會自動填）。\n' +
    '【接手的人】在「接手人」選自己名字 → 處理完寫「處理結果／回覆內容」→「狀態」選「已完成（已回覆客人）」，這列會自動收起來。\n' +
    '灰色欄自動產生，不用填。滑鼠移到標題上可以看填寫範例。';
  var sh = TL_prepareLogSheet_(ss, TL.CS, TL_CS_COLS, banner);
  var last = TL.ROWS;
  sh.getRange('B2').setFormula(
    '={"進度（自動）";ARRAYFORMULA(IF((A3:A="")*(F3:F=""),"",' +
    'IF(I3:I="' + TL.CS_DONE + '",IF(J3:J="","⚠️ 完成但沒寫結果","🟢 已完成（"&H3:H&"）"),' +
    'IF(H3:H="","🔴 還沒人接",' +
    'IF(I3:I="等客人或廠商回覆","🔵 "&H3:H&" 等回覆","🟡 "&H3:H&" 處理中")))))}');

  var people = ss.getSheetByName(TL.PEOPLE).getRange('A2:A200');
  var cust = ss.getSheetByName(TL.CUST).getRange('H2:H3000');
  sh.getRange('A3:A' + last).setDataValidation(TL_dvDate_());
  sh.getRange('C3:C' + last).setDataValidation(TL_dv_(people, true, true, '選自己的名字。'));
  sh.getRange('D3:D' + last).setDataValidation(TL_dv_(lists.csTypes, true, false, '採購／報價／詢價／詢品／其他'));
  sh.getRange('E3:E' + last).setDataValidation(TL_dv_(cust, true, true, '可以打字搜尋；沒有的客戶直接打名字。'));
  sh.getRange('H3:H' + last).setDataValidation(TL_dv_(people, true, true, '選自己的名字。'));
  sh.getRange('I3:I' + last).setDataValidation(TL_dv_(lists.csStages, true, false, '處理中／等客人或廠商回覆／已完成（已回覆客人）'));

  TL_setColor_(sh, TL_CS_COLS.length, [
    ['沒寫', '#ea9999'],
    ['還沒人接', '#f4cccc'],
    ['等回覆', '#cfe2f3'],
    ['處理中', '#fff2cc'],
    ['已完成', '#f3f3f3', '#999999']
  ]);
  TL_applyHide_(sh);
}

function TL_setupWeek_(ss) {
  var sh = ss.getSheetByName(TL.WEEK);
  var title = '每週盤點（全部自動產生，不用填）';
  if (sh) {
    var a1 = sh.getRange('A1').getValue();
    if (a1 !== '' && a1 !== title) throw new Error('已經有一個叫「' + TL.WEEK + '」的分頁而且有別的內容，先停下來。');
    sh.clear();
    sh.clearConditionalFormatRules();
  } else {
    var cs = ss.getSheetByName(TL.CS);
    sh = ss.insertSheet(TL.WEEK, cs ? cs.getIndex() : ss.getNumSheets());
  }
  if (sh.getMaxRows() < 200) sh.insertRowsAfter(sh.getMaxRows(), 200 - sh.getMaxRows());

  var E = "'" + TL.ERR + "'!", C = "'" + TL.CS + "'!";
  var widths = [95, 160, 260, 220, 220, 120, 110, 110];
  widths.forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });

  sh.getRange('A1').setValue(title).setFontSize(16).setFontWeight('bold');
  sh.getRange('A2').setValue('從這天起算：').setFontWeight('bold').setHorizontalAlignment('right');
  sh.getRange('B2').setFormula('=TODAY()-6').setNumberFormat('yyyy/mm/dd').setBackground(TL.C_BANNER).setFontWeight('bold')
    .setNote('預設是最近 7 天。想看別的區間（例如上週一），直接在這格打日期；要恢復就打 =TODAY()-6');
  sh.getRange('C2').setValue('← 預設最近 7 天，可以直接改這格日期');

  // 數字
  var heads = ['新登記疏失', '已結案', '還沒結案（全部）', '還沒指派', '結案但沒寫紀錄', '客服新登記', '客服還沒人接', '客服已完成'];
  var nums = [
    '=COUNTIFS(' + E + 'A3:A,">="&$B$2,' + E + 'C3:C,"<>")',
    '=COUNTIFS(' + E + 'N3:N,">="&$B$2)',
    '=COUNTIF(' + E + 'C3:C,"<>")-COUNTIF(' + E + 'B3:B,"*已結案*")-COUNTIF(' + E + 'B3:B,"*不用處理*")',
    '=COUNTIF(' + E + 'B3:B,"*還沒指派*")',
    '=COUNTIF(' + E + 'B3:B,"*沒寫*")',
    '=COUNTIFS(' + C + 'A3:A,">="&$B$2,' + C + 'F3:F,"<>")',
    '=COUNTIF(' + C + 'B3:B,"*還沒人接*")',
    '=COUNTIFS(' + C + 'K3:K,">="&$B$2)'
  ];
  sh.getRange(4, 1, 1, 8).setValues([heads]).setFontWeight('bold').setBackground(TL.C_AUTO).setWrap(true)
    .setHorizontalAlignment('center').setVerticalAlignment('middle');
  sh.getRange(5, 1, 1, 8).setFormulas([nums]).setFontSize(18).setFontWeight('bold').setHorizontalAlignment('center');

  var block = function (row, titleText, headers, formula, dateCols, dayCol, rowsReserved) {
    sh.getRange(row, 1).setValue(titleText).setFontWeight('bold').setFontSize(12);
    sh.getRange(row, 1, 1, 8).setBackground('#d0e0e3');
    sh.getRange(row + 1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground(TL.C_AUTO);
    sh.getRange(row + 2, 1).setFormula(formula);
    var body = sh.getRange(row + 2, 1, rowsReserved, headers.length);
    body.setWrap(true).setVerticalAlignment('top');
    (dateCols || []).forEach(function (c) { sh.getRange(row + 2, c, rowsReserved, 1).setNumberFormat('yyyy/mm/dd'); });
    if (dayCol) sh.getRange(row + 2, dayCol, rowsReserved, 1).setNumberFormat('0" 天"');
  };

  // ① 這段期間發生了哪些問題
  block(7, '① 這段期間發生了哪些問題（新的在上面）',
    ['日期', '進度', '發生什麼事', '客戶', '類型', '責任部門'],
    '=IFERROR(ARRAY_CONSTRAIN(SORT(FILTER({' + E + 'A3:A,' + E + 'B3:B,' + E + 'C3:C,' + E + 'E3:E,' + E + 'F3:F,' + E + 'K3:K},' +
    E + 'A3:A>=$B$2,' + E + 'C3:C<>""),1,FALSE),30,6),"（這段期間沒有新的疏失）")',
    [1], 0, 30);

  // ② 這段期間結案的
  block(40, '② 這段期間結案的：看處理得對不對、改善做法要不要調整（不對就回原表把「處理階段」改成「退回重做」，在「開會意見」寫原因）',
    ['結案日期', '負責人', '發生什麼事', '當下怎麼處理', '改善做法', '責任部門', '類型'],
    '=IFERROR(ARRAY_CONSTRAIN(SORT(FILTER({' + E + 'N3:N,' + E + 'H3:H,' + E + 'C3:C,' + E + 'G3:G,' + E + 'M3:M,' + E + 'K3:K,' + E + 'F3:F},' +
    E + 'N3:N>=$B$2,' + E + 'I3:I="結案"),1,FALSE),30,7),"（這段期間沒有結案的）")',
    [1], 0, 30);

  // ③ 還卡著的
  block(73, '③ 還卡著的疏失（還沒結案，最久的在上面）',
    ['登記日期', '進度', '發生什麼事', '客戶', '已經幾天', '類型'],
    '=ARRAYFORMULA(IFERROR(ARRAY_CONSTRAIN(SORT(FILTER({' + E + 'A3:A,' + E + 'B3:B,' + E + 'C3:C,' + E + 'E3:E,TODAY()-' + E + 'A3:A,' + E + 'F3:F},' +
    E + 'C3:C<>"",NOT(REGEXMATCH(' + E + 'B3:B,"已結案|不用處理"))),1,TRUE),30,6),"（目前沒有卡著的）"))',
    [1], 5, 30);

  // ④ 統計
  var r4 = 106;
  sh.getRange(r4, 1).setValue('④ 統計：哪種錯最多、哪個部門最多').setFontWeight('bold').setFontSize(12);
  sh.getRange(r4, 1, 1, 8).setBackground('#d0e0e3');
  var q = function (col, label, withDate) {
    var where = 'Col2 is not null' + (withDate ? " and Col3 >= date '\"&TEXT($B$2,\"yyyy-mm-dd\")&\"'" : '');
    return '=IFERROR(QUERY({' + E + col + '3:' + col + ',' + E + 'C3:C,' + E + 'A3:A},"select Col1, count(Col2) where ' + where +
      ' group by Col1 order by count(Col2) desc label Col1 \'' + label + '\', count(Col2) \'件數\'",0),"（沒有資料）")';
  };
  sh.getRange(r4 + 1, 3).setValue('這段期間－依類型').setFontWeight('bold');
  sh.getRange(r4 + 2, 3).setFormula(q('F', '類型', true));
  sh.getRange(r4 + 1, 5).setValue('這段期間－依責任部門').setFontWeight('bold');
  sh.getRange(r4 + 2, 5).setFormula(q('K', '責任部門', true));
  sh.getRange(r4 + 16, 3).setValue('全部累積－依類型').setFontWeight('bold');
  sh.getRange(r4 + 17, 3).setFormula(q('F', '類型', false));
  sh.getRange(r4 + 16, 5).setValue('全部累積－依責任部門').setFontWeight('bold');
  sh.getRange(r4 + 17, 5).setFormula(q('K', '責任部門', false));

  // ⑤ 客服交接還沒處理完
  block(137, '⑤ 客服交接：還沒處理完的（最久的在上面）',
    ['日期', '進度', '客人要什麼', '客戶', '已經幾天', '類型'],
    '=ARRAYFORMULA(IFERROR(ARRAY_CONSTRAIN(SORT(FILTER({' + C + 'A3:A,' + C + 'B3:B,' + C + 'F3:F,' + C + 'E3:E,TODAY()-' + C + 'A3:A,' + C + 'D3:D},' +
    C + 'F3:F<>"",NOT(REGEXMATCH(' + C + 'B3:B,"已完成"))),1,TRUE),40,6),"（目前沒有）"))',
    [1], 5, 40);

  sh.setFrozenRows(5);
  // 整頁只看不改：加警告保護
  try {
    sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach(function (p) { p.remove(); });
    sh.protect().setDescription('每週盤點：自動產生').setWarningOnly(true).setUnprotectedRanges([sh.getRange('B2')]);
  } catch (x) { console.warn('每週盤點保護沒設成功：' + x); }
}

function TL_setupTriggers_(ss) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'TL_onEdit' || f === 'TL_remind' || f === 'TL_replyTick' || f === 'TL_syncCustomers') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('TL_syncCustomers').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('TL_onEdit').forSpreadsheet(ss).onEdit().create();
  TL_makeRemindTriggers_();
}

var TL_REMIND_NOTE = '每天 08:00 和下午（16:00～18:00，有今天的疏失就寄、一天一封）的提醒信，寄給「收提醒信」有打勾、且有填信箱的人（有事要處理才寄）。';

// 提醒信排程：每天 08:00、16:00、17:00、18:00（2026-12-25 擁有者要求；下午有寄過就不會再寄，見 TL_afternoon_）
function TL_makeRemindTriggers_() {
  [8, 16, 17, 18].forEach(function (h) {
    ScriptApp.newTrigger('TL_remind').timeBased().atHour(h).nearMinute(0).everyDays(1).inTimezone(TL.TZ).create();
  });
  ScriptApp.newTrigger('TL_replyTick').timeBased().everyMinutes(15).create(); // 讀會計回信
}

// 在編輯器手動執行：只重建提醒信排程＋更新人員名單 C1 的說明（不動其他設定、不寄信）
function TL_resetReminderTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (/^TL_(remind|replyTick)$/.test(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
  TL_makeRemindTriggers_();
  var sh = SpreadsheetApp.openById(TL.SS_ID).getSheetByName(TL.PEOPLE);
  if (sh) sh.getRange('C1').setNote(TL_REMIND_NOTE);
  var n = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'TL_remind'; }).length;
  GmailApp.search('subject:今天真的沒有疏失嗎', 0, 1); // 確認看得到信箱（沒授權會在這裡停）
  Logger.log('提醒信排程已重建：08:00、16:00、17:00、18:00（共 ' + n + ' 個）；讀會計回信每 15 分鐘一次');
}

/* ================= 記錄小幫手（ChatGPT 自訂 GPT）收件口 =================
 * ChatGPT 只是「一支筆」：行政在 ChatGPT 講事情 → AI 整理、跟客戶名單對好、本人確認 →
 * 呼叫這裡寫進疏失表或客服交接表的下一列。資料只存在試算表。
 * 部署：部署 → 新增部署 → 網頁應用程式（執行身分：我；誰可以存取：所有人）。之後改程式要
 *      「管理部署作業 → 編輯 → 新版本」，不要新增部署（網址會變，GPT 的設定要跟著改）。
 * 介面：
 *   GET  ?action=info&key=…   → {ok, customers:[{name,status}], errTypes, csTypes, depts（責任部門）}
 *   GET  ?action=row&key=…&table=疏失|客服&row=N → {ok, table, row, date, customer, type, what, handled, photos}
 *        （補照片前先拿這列給本人確認是不是這筆）
 *   POST {key, table:'疏失'|'客服', date?, customer, type, what, handled?, openaiFileIdRefs?, dry?}
 *        → {ok, table, row, link, photos, missing:[…還沒填的欄位]}
 *        handled＝當下怎麼處理（含成本損失），只有疏失表有（2026-12-14 加）
 *        dept＝責任部門，只有疏失表有（2026-12-17 加）：填了就直接指派負責人，回傳 dept、owner；沒給就用類型判斷
 *   POST {key, items:[上面那種一筆一筆…], dry?} → {ok, count, results:[每筆的結果]}（一次寫好幾筆）
 *   POST {key, action:'photo', table, row, openaiFileIdRefs} → {ok, table, row, photos(這列總共幾張)}（補照片）
 *   dry:true ＝ 試跑：只檢查、回傳會寫到哪一列，不寫入、不存照片（測試用）
 * 照片：GPT 附上的檔案（openaiFileIdRefs 的 download_link）存到「疏失表照片（記錄小幫手）」資料夾，
 *      表格那格放「📷 照片」連結（點開是原尺寸）。資料夾分享給試算表的編輯者（只能看）。
 */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!TL_apiKeyOk_(p.key)) return TL_json_({ ok: false, error: '密碼不對' });
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  if ((p.action || 'info') === 'info') return TL_json_(TL_apiInfo_(ss));
  if (p.action === 'row') { TL_migrateErrLayout_(ss); return TL_json_(TL_apiRow_(ss, p.table, p.row)); }
  return TL_json_({ ok: false, error: '不認得的 action' });
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { body = {}; }
  var p = (e && e.parameter) || {};
  if (!TL_apiKeyOk_(body.key || p.key)) return TL_json_({ ok: false, error: '密碼不對' });
  var ss = SpreadsheetApp.openById(TL.SS_ID);
  TL_migrateErrLayout_(ss); // 鎖之前先做（裡面自己會鎖）
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return TL_json_({ ok: false, error: '試算表忙碌中，請再送一次' });
  try {
    if (body.action === 'photo') return TL_json_(TL_apiPhoto_(ss, body));
    if (body.items && body.items.length) {
      var results = body.items.slice(0, 30).map(function (it) {
        it = it || {};
        if (body.dry) it.dry = true;
        try { return TL_apiAdd_(ss, it); } catch (x) { return { ok: false, error: String(x && x.message || x) }; }
      });
      TL_sortAfterApi_(ss, results);
      var good = results.filter(function (r) { return r.ok; }).length;
      return TL_json_({ ok: good === results.length, count: good, results: results, dry: !!body.dry });
    }
    var one = TL_apiAdd_(ss, body);
    TL_sortAfterApi_(ss, [one]);
    return TL_json_(one);
  } catch (err) {
    console.error(err);
    return TL_json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

// 產生寫入密碼（存在指令碼屬性，記錄裡會顯示一次，貼到 GPT 的設定）
function TL_makeApiKey() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('TL_API_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('TL_API_KEY', key);
  }
  Logger.log('記錄小幫手密碼：' + key);
}

function TL_apiKeyOk_(k) {
  var key = TL_API_KEY || PropertiesService.getScriptProperties().getProperty('TL_API_KEY');
  return !!key && String(k || '') === key;
}

function TL_json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function TL_listCol_(ss, col) {
  var sh = ss.getSheetByName(TL.LISTS);
  if (!sh) return [];
  return sh.getRange(2, col, 59, 1).getValues().map(function (v) { return String(v[0]).trim(); })
    .filter(function (x) { return x; });
}

function TL_apiInfo_(ss) {
  var cust = [];
  var sh = ss.getSheetByName(TL.CUST);
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (v) {
      var n = String(v[0]).trim();
      if (n) cust.push({ name: n, status: String(v[1] || '') });
    });
  }
  return { ok: true, customers: cust, errTypes: TL_listCol_(ss, 1), csTypes: TL_listCol_(ss, 4),
    depts: TL_listCol_(ss, 2) };
}

function TL_apiAdd_(ss, b) {
  var isErr = /疏失/.test(String(b.table || ''));
  var isCs = /客服/.test(String(b.table || ''));
  if (!isErr && !isCs) return { ok: false, error: 'table 要是「疏失」或「客服」' };
  var what = String(b.what || '').trim();
  if (!what) return { ok: false, error: '沒有內容（what）' };
  var customer = String(b.customer || '').trim();
  var date = /^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(String(b.date || '')) ? String(b.date).replace(/-/g, '/') : TL_today_();
  var types = TL_listCol_(ss, isErr ? 1 : 4);
  var type = types.indexOf(String(b.type || '').trim()) >= 0 ? String(b.type).trim() : '';

  var handled = isErr ? String(b.handled || '').trim() : '';
  var sh = ss.getSheetByName(isErr ? TL.ERR : TL.CS);
  var n = isErr ? TL_ERR_COLS.length : TL_CS_COLS.length;
  var row = TL_firstEmptyRow_(sh, n, isErr);
  var tableName = isErr ? '疏失記錄表格' : '客服交接記錄表格';
  // 還沒填的欄位（照樣寫入，回傳給小幫手提醒本人之後到表格補）
  var missing = [];
  if (!customer) missing.push('客戶');
  if (!type) missing.push(isErr ? '疏失類型' : '類型');
  if (isErr && !handled) missing.push('當下怎麼處理');
  var dept = '', owner = '';
  if (isErr) {
    dept = String(b.dept || '').trim();
    // 2026-12-23 擁有者要求：小幫手送「待確認」不能直接算到擁有者頭上。改用類型、內容判斷
    if (dept === TL.UNSURE || TL_listCol_(ss, 2).indexOf(dept) < 0) dept = TL_guessDept_(type, what);
    dept = TL_fixDept_(dept, type, what);
    owner = TL_deptOwners_(ss)[dept] || '';
    if (!dept) missing.push('責任部門');
  }
  var refs = (b.openaiFileIdRefs || []).filter(function (r) { return r; });
  if (b.dry) return { ok: true, dry: true, table: tableName, row: row, photos: refs.length, missing: missing,
    typeIgnored: !!(b.type && !type), dept: dept, owner: owner };
  var photos = TL_savePhotos_(ss, refs, date, customer);

  if (isErr) {
    // A 日期、C 發生什麼事、D 圖片、E 客戶、F 疏失類型、G 當下怎麼處理
    sh.getRange(row, TL_E.DATE + 1).setValue(date);
    sh.getRange(row, TL_E.WHAT + 1).setValue(what);
    sh.getRange(row, TL_E.CUST + 1).setValue(customer);
    sh.getRange(row, TL_E.TYPE + 1).setValue(type);
    if (handled) sh.getRange(row, TL_E.HANDLED + 1).setValue(handled);
    if (dept) sh.getRange(row, TL_E.DEPT + 1).setValue(dept);
    if (owner) {
      sh.getRange(row, TL_E.WHO + 1).setValue(owner);
      sh.getRange(row, TL_E.STAGE + 1).setValue('處理中');
    }
    if (photos.length) TL_setPhotoLinks_(sh.getRange(row, TL_E.PHOTO + 1), photos);
  } else {
    // A 日期、D 類型、E 客戶、F 客人要什麼、G 圖片／附件（C 登記的客服不填：使用者 2026-12-03 說不需要）
    sh.getRange(row, 1).setValue(date);
    sh.getRange(row, 4).setValue(type);
    sh.getRange(row, 5).setValue(customer);
    sh.getRange(row, 6).setValue(what);
    if (photos.length) TL_setPhotoLinks_(sh.getRange(row, 7), photos);
  }
  SpreadsheetApp.flush();
  var link = 'https://docs.google.com/spreadsheets/d/' + TL.SS_ID + '/edit#gid=' + sh.getSheetId() + '&range=A' + row;
  return { ok: true, table: tableName, row: row, link: link, photos: photos.length, photosFailed: refs.length - photos.length,
    missing: missing, typeIgnored: !!(b.type && !type), dept: dept, owner: owner };
}

// 讀一列給本人確認（補照片前用）
function TL_apiRow_(ss, table, row) {
  var isErr = /疏失/.test(String(table || '')), isCs = /客服/.test(String(table || ''));
  if (!isErr && !isCs) return { ok: false, error: 'table 要是「疏失」或「客服」' };
  var sh = ss.getSheetByName(isErr ? TL.ERR : TL.CS);
  row = Number(row);
  if (!(row >= TL.FIRST) || row > sh.getLastRow()) return { ok: false, error: '沒有第 ' + row + ' 列' };
  var n = isErr ? TL_ERR_COLS.length : TL_CS_COLS.length;
  var v = sh.getRange(row, 1, 1, n).getDisplayValues()[0];
  var pc = isErr ? TL_E.PHOTO + 1 : 7;
  var what = isErr ? v[TL_E.WHAT] : v[5];
  if (!what) return { ok: false, error: '第 ' + row + ' 列是空白的' };
  return { ok: true, table: isErr ? '疏失記錄表格' : '客服交接記錄表格', row: row, date: v[0],
    customer: v[4], type: isErr ? v[TL_E.TYPE] : v[3], what: what, handled: isErr ? v[TL_E.HANDLED] : '',
    photos: TL_photoLinksOf_(sh.getRange(row, pc)).links.length };
}

// 補照片：加在那一列「圖片」格原本的照片後面
function TL_apiPhoto_(ss, b) {
  var info = TL_apiRow_(ss, b.table, b.row);
  if (!info.ok) return info;
  var isErr = /疏失/.test(String(b.table));
  var sh = ss.getSheetByName(isErr ? TL.ERR : TL.CS);
  var cell = sh.getRange(info.row, isErr ? TL_E.PHOTO + 1 : 7);
  var old = TL_photoLinksOf_(cell);
  if (!old.ok) return { ok: false, error: '第 ' + info.row + ' 列的圖片格已經有別的東西（例如直接插入的圖片），請直接到表格補照片' };
  var refs = (b.openaiFileIdRefs || []).filter(function (r) { return r; });
  if (!refs.length) return { ok: false, error: '沒有收到照片' };
  if (b.dry) return { ok: true, dry: true, table: info.table, row: info.row, photos: old.links.length + refs.length };
  var day = String(info.date || TL_today_()).replace(/[^\d\/]/g, '') || TL_today_();
  var added = TL_savePhotos_(ss, refs, day, info.customer, old.links.length);
  if (!added.length) return { ok: false, error: '照片存不了，請再傳一次或到表格補' };
  TL_setPhotoLinks_(cell, old.links.concat(added));
  SpreadsheetApp.flush();
  return { ok: true, table: info.table, row: info.row, added: added.length, photos: old.links.length + added.length,
    link: 'https://docs.google.com/spreadsheets/d/' + TL.SS_ID + '/edit#gid=' + sh.getSheetId() + '&range=A' + info.row };
}

// 讀圖片格裡的照片連結；格子有連結以外的東西（插入的圖片、打的字）→ ok:false
function TL_photoLinksOf_(cell) {
  var val = cell.getValue();
  if (val === '' || val === null) return { ok: true, links: [] };
  if (typeof val !== 'string') return { ok: false, links: [] };
  var rt = cell.getRichTextValue();
  var links = [], other = false;
  (rt ? rt.getRuns() : []).forEach(function (run) {
    var url = run.getLinkUrl(), t = run.getText();
    if (url) links.push({ name: t, url: url });
    else if (t.trim()) other = true;
  });
  return { ok: !other && links.length > 0, links: links };
}

// 第一個「輸入欄都空白」的列
function TL_firstEmptyRow_(sh, n, isErr) {
  var last = Math.max(sh.getLastRow(), TL.FIRST);
  var vals = sh.getRange(TL.FIRST, 1, last - TL.FIRST + 1, n).getValues();
  var cols = isErr ? [TL_E.DATE, TL_E.WHAT, TL_E.PHOTO, TL_E.CUST, TL_E.TYPE, TL_E.HANDLED, TL_E.WHO] : [0, 2, 3, 4, 5, 6, 7];
  for (var i = 0; i < vals.length; i++) {
    var empty = cols.every(function (c) { return vals[i][c] === ''; });
    if (empty) return TL.FIRST + i;
  }
  if (last >= sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
  return last + 1;
}

// 存照片：回傳 [{name, url}]
function TL_savePhotos_(ss, refs, date, customer, startNo) {
  if (!refs || !refs.length) return [];
  var folder = TL_photoFolder_(ss);
  var out = [];
  refs.slice(0, 10).forEach(function (ref, i) {
    try {
      var url = ref && (ref.download_link || ref.downloadLink || ref.url);
      if (!url) return;
      var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      if (res.getResponseCode() !== 200) { console.warn('照片下載失敗 ' + res.getResponseCode()); return; }
      var name = String(date).replace(/\//g, '') + '_' + (customer || '未填客戶') + '_' + ((startNo || 0) + i + 1) +
        (String(ref.name || '').match(/\.[A-Za-z0-9]{2,5}$/) || ['.jpg'])[0];
      var file = folder.createFile(res.getBlob().setName(name));
      out.push({ name: name, url: file.getUrl() });
    } catch (x) { console.warn('照片存不了：' + x); }
  });
  return out;
}

function TL_photoFolder_(ss) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('TL_PHOTO_FOLDER'), folder = null;
  if (id) { try { folder = DriveApp.getFolderById(id); } catch (x) { folder = null; } }
  if (!folder) {
    folder = DriveApp.createFolder('疏失表照片（記錄小幫手）');
    props.setProperty('TL_PHOTO_FOLDER', folder.getId());
  }
  // 試算表的編輯者都能看照片（每次補一下新加入的人）
  try {
    var have = {};
    folder.getViewers().concat(folder.getEditors()).forEach(function (u) { have[u.getEmail()] = true; });
    var me = Session.getEffectiveUser().getEmail();
    ss.getEditors().forEach(function (u) {
      var m = u.getEmail();
      if (m && m !== me && !have[m]) folder.addViewer(m);
    });
  } catch (x) { console.warn('照片資料夾分享沒成功：' + x); }
  return folder;
}

function TL_setPhotoLinks_(range, photos) {
  var parts = photos.map(function (p, i) { return photos.length === 1 ? '📷 看照片' : '📷 照片' + (i + 1); });
  var text = parts.join('  ');
  var b = SpreadsheetApp.newRichTextValue().setText(text), pos = 0;
  parts.forEach(function (t, i) { b.setLinkUrl(pos, pos + t.length, photos[i].url); pos += t.length + 2; });
  range.setRichTextValue(b.build());
}

/* ================= 小工具 ================= */

function TL_rows_(sh, n) {
  if (!sh || sh.getLastRow() < TL.FIRST) return [];
  return sh.getRange(TL.FIRST, 1, sh.getLastRow() - TL.FIRST + 1, n).getValues();
}

// 今天（台灣時間，只取日期）
function TL_today_() {
  return Utilities.formatDate(new Date(), TL.TZ, 'yyyy/MM/dd');
}

// 作業日：凌晨 0～6 點算前一天（00:00 那封信講的是「前一天」）
function TL_workDay_(now) {
  now = now || new Date();
  var h = Number(Utilities.formatDate(now, TL.TZ, 'H'));
  return h < 6 ? new Date(now.getTime() - 24 * 3600 * 1000) : now;
}

// 日期格（Date 或 'yyyy/MM/dd' 字串）→ 'yyyy/MM/dd'
function TL_dayKey_(x) {
  if (Object.prototype.toString.call(x) === '[object Date]') return Utilities.formatDate(x, TL.TZ, 'yyyy/MM/dd');
  var m = String(x).trim().match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  return m ? m[1] + '/' + ('0' + m[2]).slice(-2) + '/' + ('0' + m[3]).slice(-2) : String(x);
}

function TL_esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

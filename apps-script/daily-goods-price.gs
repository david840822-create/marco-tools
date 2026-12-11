/* Add this file to the existing 每日報價自動備份 Apps Script project. */
var DAILY_GOODS_STATE = 'DAILY_GOODS_PRICE_STATE';
var DAILY_GOODS_ZONE = 'Asia/Taipei';
var DAILY_GOODS_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function dailyGoodsPriceRequest_(request) {
  var properties = PropertiesService.getScriptProperties();
  var key = properties.getProperty('PRICE_KEY');
  if (!key || request.key !== key) return { ok: false, badKey: true, error: '價格密碼不正確' };
  var day = Utilities.formatDate(new Date(), DAILY_GOODS_ZONE, 'yyyy-MM-dd');
  if (request.day !== day) throw new Error('日期已變更，請重新開啟馬可小幫手');
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var state = dailyGoodsState_(properties, day);
    if (request.action === 'status') return { ok: true, phase: state.phase };
    if (request.action === 'start') {
      if (state.phase === 'done') return { ok: true, phase: 'done' };
      if (state.phase === 'uploading') {
        throw new Error('上次價格匯入結果未確認，請在馬可後台核對後處理');
      }
      if (state.attempt && Date.now() - state.touched < 300000) {
        throw new Error('另一個視窗可能正在執行，請稍後再試');
      }
      state.phase = state.phase === 'imported' ? 'imported' : 'preparing';
      state.attempt = Utilities.getUuid();
      dailyGoodsSave_(properties, state);
      return { ok: true, phase: state.phase, attempt: state.attempt };
    }
    if (!state.attempt || state.attempt !== request.attempt) throw new Error('本次操作已失效');
    if (request.action !== 'export') {
      var allowed = {
        preparing: ['uploading'],
        uploading: ['imported'],
        imported: ['done']
      };
      if (request.action === 'release') {
        delete state.attempt;
      } else {
        if (!(allowed[state.phase] || []).includes(request.action)) throw new Error('作業順序不正確');
        state.phase = request.action;
        if (state.phase === 'done') delete state.attempt;
      }
      dailyGoodsSave_(properties, state);
      return { ok: true, phase: state.phase };
    }
    if (state.phase !== 'preparing') throw new Error('目前無法再次匯出');
  } finally {
    lock.releaseLock();
  }
  return dailyGoodsExport_(properties, day);
}

function dailyGoodsState_(properties, day) {
  var state = JSON.parse(properties.getProperty(DAILY_GOODS_STATE) || '{}');
  return state.day === day ? state : { day: day, phase: 'waiting' };
}

function dailyGoodsSave_(properties, state) {
  state.touched = Date.now();
  properties.setProperty(DAILY_GOODS_STATE, JSON.stringify(state));
}

function dailyGoodsPriceRows_(sheet) {
  if (!sheet || sheet.getLastRow() < 2 || sheet.getMaxColumns() < 31) throw new Error('找不到完整的定價資料');
  var rows = sheet.getRange(1, 1, sheet.getLastRow(), 31).getValues();
  while (rows.length > 1 && rows[rows.length - 1].every(function (v) { return v === ''; })) rows.pop();
  if (rows.length < 2 || rows[0][0] !== '商品ID' || rows[0][8] !== '分組價-一般價' ||
      rows.some(function (row) {
        return row.slice(0, 13).some(function (v) {
          return typeof v === 'string' && /^#(?:REF!|N\/A|VALUE!|ERROR!|DIV\/0!|NAME\?|NUM!|NULL!|SPILL!)$/.test(v);
        });
      })) throw new Error('定價表表頭不符或有公式錯誤');
  return JSON.stringify(rows);
}

function dailyGoodsExport_(properties, day) {
  var sourceId = properties.getProperty('DAILY_GOODS_SOURCE_ID');
  var adminId = properties.getProperty('DAILY_GOODS_ADMIN_ID');
  if (!sourceId || !adminId) throw new Error('每日商品價格來源尚未設定');
  var source = SpreadsheetApp.openById(sourceId).getSheetByName('分組價');
  var admin = SpreadsheetApp.openById(adminId).getSheetByName('定價');
  var latest = dailyGoodsPriceRows_(source);
  if (dailyGoodsPriceRows_(admin) !== latest) {
    throw new Error('行政版的定價還沒同步，請稍後再按一次');
  }
  var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(adminId) +
    '/export?mimeType=' + encodeURIComponent(DAILY_GOODS_MIME);
  var response = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  var bytes = response.getContent();
  if (bytes.length < 4 || bytes[0] !== 80 || bytes[1] !== 75) throw new Error('Google 未傳回有效的 Excel');
  if (dailyGoodsPriceRows_(source) !== latest || dailyGoodsPriceRows_(admin) !== latest) {
    throw new Error('匯出期間價格有變動，請重新執行');
  }
  return {
    ok: true,
    name: '商品分組價(行政每日更新價格) ' + Number(day.slice(5, 7)) + day.slice(8) + '.xlsx',
    base64: Utilities.base64Encode(bytes)
  };
}

function checkDailyGoodsPriceReminder() {
  var now = new Date();
  var hour = Utilities.formatDate(now, DAILY_GOODS_ZONE, 'HH:mm');
  if (hour < '15:30') return;
  var day = Utilities.formatDate(now, DAILY_GOODS_ZONE, 'yyyy-MM-dd');
  var properties = PropertiesService.getScriptProperties();
  var settings = dailyGoodsRecipients_(properties);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var state = dailyGoodsState_(properties, day);
    if (state.phase === 'done') return;
    var status = {
      waiting: '今天還沒按「菜價已經改好了」。',
      preparing: '已按「菜價已經改好了」，但價格尚未匯入。',
      uploading: '後台的價格匯入結果未確認，請先核對價格。隔天的到貨日尚未由小幫手開放。',
      imported: '價格已匯入，但隔天的到貨日尚未確認開放。'
    }[state.phase];
    if (!state.reminded) {
      MailApp.sendEmail({
        to: settings.to, cc: settings.cc,
        subject: '【蔬鄉】' + day + ' 菜價與到貨日更新尚未完成',
        body: status + '\n\n請開啟馬可供應商後台，在馬可小幫手查看「菜價已經改好了」的處理結果。'
      });
      state.reminded = now.toISOString();
      properties.setProperty(DAILY_GOODS_STATE, JSON.stringify(state));
    }
    if (hour >= '16:00' && !state.escalated && now.getTime() - Date.parse(state.reminded) >= 5 * 60000) {
      MailApp.sendEmail({
        to: settings.escalation,
        subject: '【蔬鄉】' + day + ' 菜價與到貨日仍待處理',
        body: status + '\n\n下午的提醒寄出後，小幫手仍未收到完成紀錄，請協助追蹤。'
      });
      state.escalated = now.toISOString();
      properties.setProperty(DAILY_GOODS_STATE, JSON.stringify(state));
    }
  } finally {
    lock.releaseLock();
  }
}

function dailyGoodsRecipients_(properties) {
  var to = properties.getProperty('DAILY_GOODS_EMAIL_TO');
  var cc = properties.getProperty('DAILY_GOODS_EMAIL_CC');
  var escalation = properties.getProperty('DAILY_GOODS_EMAIL_ESCALATION');
  var valid = function (value) {
    return value && value.split(',').every(function (address) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.trim()); });
  };
  if (!valid(to) || !valid(cc) || !valid(escalation)) throw new Error('每日菜價提醒的收件人尚未設定');
  return { to: to, cc: cc, escalation: escalation };
}

function setupDailyGoodsPriceReminder() {
  dailyGoodsRecipients_(PropertiesService.getScriptProperties());
  if (ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'checkDailyGoodsPriceReminder';
  })) return;
  ScriptApp.newTrigger('checkDailyGoodsPriceReminder').timeBased().everyMinutes(5).create();
}

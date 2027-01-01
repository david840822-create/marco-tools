/* 每日商品分組價：備份實際匯入的 Excel，再解除隔天的特殊休市。 */
(async function () {
  if (location.hostname !== 'supply-admin.super-marco.com') return;
  if (document.getElementById('mk-daily-goods-price')) return;

  const api = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const taipeiClock = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  });
  function taipeiNow() {
    const { year, month, day, hour } = Object.fromEntries(taipeiClock.formatToParts(new Date()).map(({ type, value }) => [type, value]));
    return { day: [year, month, day].join('-'), hour: Number(hour) };
  }
  const day = taipeiNow().day;
  const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86400000);
  const defaultDelivery = tomorrow.toISOString().slice(0, 10);
  const deliveryUrl = '/setting/delivery';
  const goodsUrl = '/goods/list';

  function requireSameDay() {
    if (taipeiNow().day !== day) throw new Error('日期已變更，請重新開啟馬可小幫手。');
  }

  const box = document.createElement('section');
  box.id = 'mk-daily-goods-price';
  box.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;width:360px;max-width:90vw;background:white;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 30px #0004;padding:14px;font:14px/1.6 "Microsoft JhengHei",sans-serif;color:#222';
  box.innerHTML = '<b>確認匯入價格與開放到貨</b>' +
    '<p>匯入今日分組價格並備份原始 Excel，成功後開放下列到貨日。</p>' +
    '<label>到貨日 <input type="date" required></label> <button type="button">使用隔天</button>' +
    '<p data-early hidden>目前是上午，請確認是否要提前開放到貨。</p>' +
    '<p role="status" aria-live="polite"></p>' +
    '<button type="button">確認匯入、備份並開放</button> <button type="button">取消</button>';
  document.body.appendChild(box);
  const status = box.querySelector('[role=status]');
  const selectedDate = box.querySelector('input[type=date]');
  selectedDate.min = defaultDelivery;
  selectedDate.value = defaultDelivery;
  box.querySelector('[data-early]').hidden = taipeiNow().hour >= 12;
  const [resetDate, submit, close] = box.querySelectorAll('button');
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-12000px;top:0;width:1360px;height:950px;';
  let key, attempt, busy, importNote = '';
  close.onclick = () => { if (!busy) box.remove(); };
  // 測試用：只讀馬可、不匯入（在後台注入這個檔以後呼叫）
  window.__MK_DGP_TEST = { verifyImported: buffer => verifyImported(buffer), comparePrices, groupPrices, unzipSheets };
  resetDate.onclick = () => { selectedDate.value = defaultDelivery; };
  submit.onclick = () => run(submit.dataset.restart ? 'restart' : 'start');

  function findText(doc, selector, value) {
    return Array.from(doc.querySelectorAll(selector)).find(el => el.textContent.trim() === value);
  }

  async function waitFor(read, description, timeout = 30000) {
    const deadline = Date.now() + timeout;
    do {
      const result = read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 200));
    } while (Date.now() < deadline);
    throw new Error(description);
  }

  async function request(action) {
    const response = await fetch(api, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ action, key, day, attempt }), signal: AbortSignal.timeout(65000)
    });
    if (!response.ok) throw new Error('無法連線到每日菜價服務，請稍後再試');
    const result = await response.json();
    if (result.badKey) localStorage.removeItem('mk-price-key');
    if (!result.ok) throw new Error(result.error || '每日菜價服務未回覆');
    return result;
  }

  async function page(path, ready) {
    frame.src = path;
    if (!frame.isConnected) document.body.appendChild(frame);
    await waitFor(() => frame.contentWindow.location.pathname === path && ready(), '馬可後台頁面載入逾時');
    return frame.contentDocument;
  }

  function feedback(doc) {
    const selector = '[role=alert], [role=alertdialog], [role=dialog], .MuiSnackbar-root, .MuiAlert-message, .Toastify__toast, .ant-message, .ant-notification';
    return Array.from(doc.querySelectorAll(selector), el => (el.innerText || '').trim()).filter(Boolean).join('｜');
  }

  function importResult(message) {
    if (/匯入失敗|更新失敗|格式錯誤|部分(?:成功|失敗)|失敗\s*[:：]?\s*[1-9]|成功\s*[:：]?\s*0\s*筆/.test(message)) return 'uncertain';
    if (/匯入成功|成功匯入/.test(message)) return 'success';
    return '';
  }

  /* ---------- 讀回核對（2027-01-01）----------
   * 起因：12/16、12/28、12/30、12/31 價格送出後沒等到馬可的「匯入成功」，當天就整天鎖住。
   * 現在：沒等到成功訊息（或馬可說失敗）時，把馬可現在的分組價格整批匯出（只讀、不存到電腦），
   *   跟剛才送出去的價格檔逐項比。全部一樣 → 當成匯入成功，接著備份、開到貨日；有不一樣 → 跟以前一樣停下來。
   * 實測（2027-01-01）：馬可的分組價存成整數（263.33 → 263）；價格檔是 0 或負數的，馬可是空白。 */
  async function unzipSheets(buffer) {
    const view = new DataView(buffer), bytes = new Uint8Array(buffer), files = {};
    let end = buffer.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('不是有效的 Excel');
    const count = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    for (let index = 0; index < count; index++) {
      if (view.getUint32(offset, true) !== 0x02014b50) throw new Error('Excel 檔結構不正確');
      const method = view.getUint16(offset + 10, true), size = view.getUint32(offset + 20, true);
      const nameLength = view.getUint16(offset + 28, true), extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
      const local = view.getUint32(offset + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      if (/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^\/]+\.xml)$/.test(name)) {
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        let data = bytes.subarray(start, start + size);
        if (method === 8) {
          data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
        } else if (method !== 0) throw new Error('Excel 檔用了不支援的壓縮方式');
        files[name] = new TextDecoder().decode(data);
      }
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return files;
  }

  function xmlText(value) {
    return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }

  /* 每個商品ID 的四種分組價：Map(商品ID → {分組價-一般價: '33', …})。照表頭的字找欄位，不看欄位順序 */
  function groupPrices(files) {
    const shared = [], prices = new Map();
    const sharedRe = /<si>([\s\S]*?)<\/si>/g, textRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
    for (let item; (item = sharedRe.exec(files['xl/sharedStrings.xml'] || ''));) {
      let text = '';
      textRe.lastIndex = 0;
      for (let part; (part = textRe.exec(item[1]));) text += part[1];
      shared.push(xmlText(text));
    }
    const rels = (files['xl/_rels/workbook.xml.rels'] || '').match(/<Relationship\b[^>]*>/g) || [];
    for (const tag of (files['xl/workbook.xml'] || '').match(/<sheet\b[^>]*>/g) || []) {
      const relId = (/\br:id="([^"]*)"/.exec(tag) || [])[1];
      const rel = rels.find(value => value.includes('Id="' + relId + '"'));
      const target = rel && (/\bTarget="([^"]*)"/.exec(rel) || [])[1];
      const xml = target && files['xl/' + target.replace(/^\/?xl\//, '')];
      if (!xml) continue;
      let head = null;
      const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g, cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      for (let rowMatch; (rowMatch = rowRe.exec(xml));) {
        const row = {};
        cellRe.lastIndex = 0;
        for (let cell; (cell = cellRe.exec(rowMatch[1]));) {
          const column = (/\br="([A-Z]+)\d+"/.exec(cell[1]) || [])[1];
          if (!column || (head && !head.columns[column])) continue;
          const type = (/\bt="([^"]+)"/.exec(cell[1]) || [])[1], body = cell[2] || '';
          const raw = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
          let value = '';
          if (type === 's') value = raw != null ? shared[+raw] : '';
          else if (type === 'inlineStr') value = xmlText((/<t[^>]*>([\s\S]*?)<\/t>/.exec(body) || [])[1] || '');
          else if (raw != null) value = xmlText(raw);
          row[column] = String(value == null ? '' : value).trim();
        }
        if (!head) {
          head = { columns: {}, tiers: {} };
          for (const column of Object.keys(row)) {
            if (row[column] === '商品ID') { head.id = column; head.columns[column] = true; }
            else if (/^分組價-/.test(row[column])) { head.tiers[row[column]] = column; head.columns[column] = true; }
          }
          continue;
        }
        const id = head.id && row[head.id];
        if (!id || prices.has(id)) continue;
        const price = {};
        for (const tier of Object.keys(head.tiers)) price[tier] = row[head.tiers[tier]] == null ? '' : row[head.tiers[tier]];
        prices.set(id, price);
      }
    }
    return prices;
  }

  function comparePrices(file, marco) {
    const result = { ids: file.size, same: 0, missing: 0, noColumn: 0, diff: [] };
    file.forEach((price, id) => {
      const current = marco.get(id);
      if (!current) { result.missing++; return; }
      for (const tier of Object.keys(price)) {
        if (!(tier in current)) { result.noColumn++; continue; }   // 馬可匯出的檔少了這一種分組價：不能算核對過
        if (price[tier] === '' || !Number.isFinite(Number(price[tier]))) continue;
        const want = Number(price[tier]), got = current[tier] === '' ? NaN : Number(current[tier]);
        const match = want <= 0 ? (Number.isNaN(got) || got === 0) : Math.abs(want - got) <= 0.5001;
        if (want > 0 && match) result.same++;
        if (!match) result.diff.push('商品ID ' + id + ' ' + tier.replace('分組價-', '') + '：價格檔 ' + price[tier] + '、馬可 ' + (current[tier] === '' ? '空白' : current[tier]));
      }
    });
    // 馬可讀回來的要夠完整（沒被篩選條件縮小），而且每一項都一樣，才算數
    result.ok = result.same >= 100 && result.missing <= result.ids * 0.05 && !result.noColumn && !result.diff.length;
    return result;
  }

  /* 馬可現在的分組價格：商品列表「匯出 → 分組價格」，檔案攔下來不存到電腦。
   * 匯出會照商品列表的篩選條件，所以先把使用者存的篩選拿開，讀完一定放回去。 */
  const goodsFilterKeys = ['macro_goods_filter', 'macro_goods_filter_str', 'macro_goods_search_form'];
  const goodsFilterBackup = 'mk-daily-goods-filter-backup';
  function restoreGoodsFilter() {
    const backup = localStorage.getItem(goodsFilterBackup);
    if (backup === null) return;
    try {
      JSON.parse(backup).forEach((value, index) => {
        if (value === null) localStorage.removeItem(goodsFilterKeys[index]);
        else localStorage.setItem(goodsFilterKeys[index], value);
      });
    } catch (error) { /* 備份壞了就不還原 */ }
    localStorage.removeItem(goodsFilterBackup);
  }
  restoreGoodsFilter();   // 上次核對到一半分頁被關掉：把那時候拿開的篩選放回去

  async function marcoPrices() {
    // 先留一份備份再拿開；已經有備份（上一輪還沒放回去）就不蓋掉
    if (localStorage.getItem(goodsFilterBackup) === null) {
      localStorage.setItem(goodsFilterBackup, JSON.stringify(goodsFilterKeys.map(name => localStorage.getItem(name))));
    }
    const view = document.createElement('iframe');
    view.style.cssText = frame.style.cssText;
    try {
      goodsFilterKeys.forEach(name => localStorage.removeItem(name));
      view.src = goodsUrl;
      document.body.appendChild(view);
      const doc = await waitFor(() => {
        const current = view.contentDocument;
        return current && view.contentWindow.location.pathname === goodsUrl && current.querySelector('tbody tr') &&
          findText(current, 'button', '匯出') && current;
      }, '馬可商品列表載入逾時');
      const w = view.contentWindow;
      let captured = null;
      const createUrl = w.URL.createObjectURL;
      w.URL.createObjectURL = function (value) {
        if (value && value.size && /sheet|excel|octet|zip/i.test(value.type || 'octet')) captured = value;
        return createUrl.apply(this, arguments);
      };
      const anchor = w.HTMLAnchorElement.prototype, anchorClick = anchor.click, anchorDispatch = anchor.dispatchEvent;
      anchor.click = function () {
        if (this.download || /^blob:/.test(this.href)) return;
        return anchorClick.apply(this, arguments);
      };
      anchor.dispatchEvent = function (event) {
        if (event && event.type === 'click' && (this.download || /^blob:/.test(this.href))) return true;
        return anchorDispatch.apply(this, arguments);
      };
      doc.addEventListener('click', event => {
        const link = event.target && event.target.closest && event.target.closest('a[download], a[href^="blob:"]');
        if (link) event.preventDefault();
      }, true);
      findText(doc, 'button', '匯出').click();
      const group = await waitFor(() => findText(doc, '[role=dialog] label', '分組價格'), '找不到匯出的「分組價格」選項');
      group.click();
      await waitFor(() => group.querySelector('input[type=radio]:checked'), '無法確認已選到匯出的「分組價格」', 3000);
      const exportButton = findText(doc, '[role=dialog] button', '匯出');
      if (!exportButton) throw new Error('找不到分組價格匯出按鈕');
      exportButton.click();
      const blob = await waitFor(() => captured, '馬可匯出分組價格逾時', 120000);
      // 要在這個隱藏視窗還在的時候讀完，視窗關掉以後檔案就讀不到了
      return groupPrices(await unzipSheets(await blob.arrayBuffer()));
    } finally {
      view.remove();
      restoreGoodsFilter();
    }
  }

  /* 馬可可能還在處理：最多讀 3 次，中間各等 20 秒 */
  async function verifyImported(buffer) {
    const file = groupPrices(await unzipSheets(buffer));
    let check;
    for (let round = 0; round < 3; round++) {
      if (round) await new Promise(resolve => setTimeout(resolve, 20000));
      check = comparePrices(file, await marcoPrices());
      if (check.ok) break;
    }
    return check;
  }

  /* 每次匯入的經過留在這台電腦（最近 10 次），出問題時看得到馬可當時回了什麼 */
  function remember(entry) {
    try {
      const log = JSON.parse(localStorage.getItem('mk-daily-goods-log') || '[]');
      log.push(Object.assign({ at: new Date().toISOString() }, entry));
      localStorage.setItem('mk-daily-goods-log', JSON.stringify(log.slice(-10)));
    } catch (error) { /* 記不下來不影響匯入 */ }
  }

  async function importPrice(file) {
    const doc = await page(goodsUrl, () => findText(frame.contentDocument, 'button', '匯入'));
    findText(doc, 'button', '匯入').click();
    const group = await waitFor(() => findText(doc, '[role=dialog] label', '分組價格'), '找不到「分組價格」選項');
    group.click();
    await waitFor(() => group.querySelector('input[type=radio]:checked'), '無法確認已選到「分組價格」', 3000);
    const importButton = findText(doc, '[role=dialog] button', '匯入');
    if (!importButton) throw new Error('找不到分組價格匯入按鈕');
    const previousInputs = new Set(doc.querySelectorAll('input[type=file]'));
    const w = frame.contentWindow;
    const click = w.HTMLInputElement.prototype.click;
    try {
      w.HTMLInputElement.prototype.click = function () {
        if (this.type !== 'file') click.call(this);
      };
      importButton.click();
    } finally {
      w.HTMLInputElement.prototype.click = click;
    }
    const input = await waitFor(() => [...doc.querySelectorAll('input[type=file][accept=".xlsx"]')]
      .find(el => !previousInputs.has(el)), '找不到 Excel 上傳欄位');
    const bytes = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0));
    const transfer = new w.DataTransfer();
    transfer.items.add(new w.File([bytes], file.name, { type: mime }));
    const before = feedback(doc);
    await request('uploading');
    input.files = transfer.files;
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    const sent = Date.now(), noAnswer = '馬可後台沒有回報明確的匯入成功結果';
    const result = await waitFor(() => {
      const message = feedback(doc);
      return message !== before && importResult(message);
    }, noAnswer, 90000).catch(error => {
      if (error.message !== noAnswer) throw error;
      return '';
    });
    const seen = feedback(doc).slice(0, 200);
    if (result !== 'success') {
      const why = result ? '馬可後台回報匯入失敗或部分失敗' : noAnswer;
      status.textContent = why + '。正在把馬可現在的價格讀回來，跟價格檔逐項核對（通常 1 分鐘內，馬可慢的時候要好幾分鐘；請不要關掉這個分頁）…';
      let check = null, checkError = '';
      try {
        check = await verifyImported(bytes.buffer);
      } catch (error) {
        checkError = error.message;
      }
      remember({ waited: Date.now() - sent, result: result || 'none', seen, same: check && check.same, diff: check && check.diff.length, missing: check && check.missing, checkError });
      if (!check || !check.ok) {
        throw new Error(why + '，請先核對分組價格。讀回核對：' +
          (check ? (check.diff.length ? '有 ' + check.diff.length + ' 項跟價格檔不一樣（' + check.diff.slice(0, 3).join('；') + '）' : '馬可讀回來的商品或價格欄不完整，沒辦法確認') : '沒有讀成（' + checkError + '）') +
          '。馬可當時顯示：「' + (seen || '沒有訊息') + '」');
      }
      importNote = '（馬可沒有顯示匯入成功，小幫手把馬可的價格讀回來核對，' + check.same + ' 項都跟價格檔一樣。）';
    } else {
      remember({ waited: Date.now() - sent, result: 'success' });
    }
    await request('imported');
  }

  function deliveryInput(doc) {
    const label = findText(doc, 'label', '特殊休市');
    const input = label && doc.getElementById(label.htmlFor);
    // The saved delivery slot appears when the settings data has loaded.
    const loaded = [...doc.querySelectorAll('button')].some(button => /^\d{2}:\d{2}\s*-\s*\d{2}:\d{2}$/.test(button.textContent.trim()));
    return loaded && input;
  }

  function closedDates(input) {
    return new Set(input.value.match(/\b\d{4}\/\d{2}\/\d{2}\b/g) || []);
  }

  async function openDelivery(deliveryDay, target) {
    const doc = await page(deliveryUrl, () => deliveryInput(frame.contentDocument));
    const input = deliveryInput(doc);
    const previous = closedDates(input);
    if (!previous.has(deliveryDay)) return;
    input.focus();
    if (!doc.querySelector('[role=dialog] .rmdp-calendar')) input.click();
    const popup = await waitFor(() => doc.querySelector('[role=dialog] .rmdp-calendar'), '找不到特殊休市月曆');
    const monthFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
    const monthKey = date => monthFormatter.format(date) + ',' + date.getUTCFullYear();
    const shownMonth = () => popup.querySelector('.rmdp-header-values')?.textContent.trim();
    const targetMonth = monthKey(target);
    const calendarMonths = (target.getUTCFullYear() - Number(day.slice(0, 4))) * 12 + target.getUTCMonth() - (Number(day.slice(5, 7)) - 1);
    for (let month = 0; shownMonth() !== targetMonth && month < calendarMonths; month++) {
      const previousMonth = shownMonth();
      const next = popup.querySelector('.rmdp-arrow-container.rmdp-right:not(.disabled)');
      if (!next) throw new Error('找不到所選到貨日的月份');
      next.click();
      await waitFor(() => shownMonth() && shownMonth() !== previousMonth, '無法確認月曆月份', 3000);
    }
    if (shownMonth() !== targetMonth) throw new Error('無法確認所選到貨日的月份');
    const date = findText(doc, '[role=dialog] .rmdp-day-picker .rmdp-day.rmdp-selected:not(.rmdp-deactive):not(.rmdp-disabled) > span', String(target.getUTCDate()));
    if (!date) throw new Error('找不到已關閉的到貨日期');
    date.click();
    previous.delete(deliveryDay);
    const matches = () => {
      const current = closedDates(input);
      return current.size === previous.size && Array.from(previous).every(value => current.has(value));
    };
    await waitFor(matches, '變更日期與預期不符', 3000);
    findText(doc, 'h6, h5, h4, h3, h2, h1', '配送設置').click();
    const save = findText(doc, 'button', '儲存');
    if (!save || save.disabled) throw new Error('找不到可用的儲存按鈕');
    requireSameDay();
    save.click();
    // Reopen in a separate iframe so the check reads persisted values, not form state.
    const check = document.createElement('iframe');
    check.style.cssText = frame.style.cssText;
    try {
      await waitFor(() => {
        const message = feedback(doc);
        if (/儲存失敗|保存失敗|發生錯誤/.test(message)) throw new Error('馬可後台回報配送設定儲存失敗');
        return /(?:儲存|保存|更新|修改)成功/.test(message) || doc.location.pathname !== deliveryUrl;
      }, '後台未確認配送設定已儲存', 25000).catch(error => {
        if (error.message !== '後台未確認配送設定已儲存') throw error;
      });
      check.src = deliveryUrl;
      document.body.appendChild(check);
      await waitFor(() => {
        const currentDoc = check.contentDocument;
        if (currentDoc.location.pathname !== deliveryUrl) return false;
        const persistedInput = deliveryInput(currentDoc);
        if (!persistedInput) return false;
        const dates = closedDates(persistedInput);
        return dates.size === previous.size && [...previous].every(value => dates.has(value));
      }, '重新讀取後，無法確認所選的到貨日已開放');
    } finally {
      check.remove();
    }
  }

  async function run(action = 'start') {
    if (busy) return;
    try {
      requireSameDay();
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    if (!selectedDate.reportValidity()) return;
    const chosenDate = selectedDate.value;
    const target = new Date(chosenDate + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chosenDate) || !Number.isFinite(target.getTime()) ||
        target.toISOString().slice(0, 10) !== chosenDate || chosenDate < defaultDelivery) {
      status.textContent = '請選擇隔天或之後的有效到貨日期。';
      return;
    }
    const deliveryDay = chosenDate.replaceAll('-', '/');
    busy = true;
    for (const control of [selectedDate, resetDate, submit, close]) control.disabled = true;
    attempt = '';
    importNote = '';
    let step = '讀取每日更新紀錄';
    try {
      status.textContent = step + '…';
      key = localStorage.getItem('mk-price-key') || window.prompt('請輸入馬可小幫手的價格密碼');
      if (!key) throw new Error('請輸入價格密碼後再試');
      // 先把「確認重新匯入」的記號拿掉再問伺服器：這一次沒問成，下一次就重新核對，不會直接重新匯入
      const reimport = submit.dataset.reimport;
      delete submit.dataset.reimport;
      const state = await request(action);
      delete submit.dataset.restart;
      localStorage.setItem('mk-price-key', key);
      attempt = state.attempt;
      let phase = state.phase;
      if (phase === 'uploading') {
        // 上次送出價格後沒有確認結果（伺服器 2027-01-01 起不再擋到隔天，改成發新的 attempt 讓這裡核對）
        if (reimport) {
          await request('preparing');
          phase = 'preparing';
        } else {
          step = '核對上次送出的價格';
          status.textContent = '上次送出價格後沒有確認結果，正在把馬可現在的價格讀回來核對（通常 1 分鐘內，馬可慢的時候要好幾分鐘；請不要關掉這個分頁）…';
          const draft = await request('draft');
          const check = await verifyImported(Uint8Array.from(atob(draft.base64), char => char.charCodeAt(0)).buffer);
          remember({ result: 'recheck', same: check.same, diff: check.diff.length, missing: check.missing });
          if (!check.ok) {
            if (!check.diff.length) throw new Error('馬可讀回來的商品或價格欄不完整，沒辦法確認。請到馬可後台核對價格；看不出來請跟老闆說');
            const error = new Error('馬可現在的價格跟上次送出去的不一樣，有 ' + check.diff.length + ' 項（' + check.diff.slice(0, 3).join('；') +
              '）。可能是上次沒有匯進去、馬可還在處理，或是之後有人在馬可改過價格。要用現在的價格表重新匯入，請按「確認重新匯入」：會把馬可的分組價整批換成價格表的價格。剛剛才送出的，可以先按「取消」，等幾分鐘重新打開再核對一次。');
            error.reimport = true;
            throw error;
          }
          await request('imported');
          importNote = '（這次沒有重送：上次送出的價格，小幫手把馬可的價格讀回來核對，' + check.same + ' 項都跟那一份價格檔一樣。價格表後來又改過的話，請再按一次「確認重新匯入、備份並開放」。）';
          phase = 'imported';
        }
      }
      if (phase !== 'done') {
        if (phase === 'preparing') {
          step = '匯入分組價格';
          status.textContent = '正在確認試算表同步，準備 Excel 匯入及備份…';
          await importPrice(await request('export'));
        }
        if (phase !== 'archived') {
          step = '備份實際匯入的 Excel';
          status.textContent = '分組價格已匯入，正在歸檔原始 Excel…';
          await request('archived');
        }
        step = '開放所選到貨日';
        status.textContent = '分組價格已匯入、Excel 已備份，正在開放 ' + deliveryDay + ' 到貨…';
        await openDelivery(deliveryDay, target);
        await request('done');
        attempt = '';
        status.textContent = '分組價格已匯入、原始 Excel 已備份，' + deliveryDay + ' 到貨日已開放。' + importNote;
      } else {
        await page(deliveryUrl, () => deliveryInput(frame.contentDocument));
        status.textContent = closedDates(deliveryInput(frame.contentDocument)).has(deliveryDay)
          ? '今日已有匯入及備份紀錄，' + deliveryDay + ' 目前休市。如要開放，請重新確認匯入及開放。'
          : '今日已有匯入及備份紀錄，' + deliveryDay + ' 到貨日已開放。';
      }
      submit.textContent = '確認重新匯入、備份並開放';
      submit.dataset.restart = 'true';
      close.textContent = '關閉';
    } catch (error) {
      status.textContent = step + '：' + error.message;
      if (error.reimport) {
        submit.dataset.reimport = 'true';
        submit.textContent = '確認重新匯入';
      } else if (!submit.dataset.restart) submit.textContent = '確認重試';
    } finally {
      frame.remove();
      if (attempt) await request('release').catch(() => {});
      for (const control of [selectedDate, resetDate, submit, close]) control.disabled = false;
      busy = false;
    }
  }
})();

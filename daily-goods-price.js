/* 每日商品分組價：備份實際匯入的 Excel，再解除隔天的特殊休市。 */
(async function () {
  if (location.hostname !== 'supply-admin.super-marco.com') return;
  if (document.getElementById('mk-daily-goods-price')) return;

  const api = 'https://script.google.com/macros/s/AKfycbwkph6A7dMEcndMv1WhczRhX0O0EIbZ3XPCgC4DUuAjybAHYP9zRkVJ9c_BN6jWUexW/exec';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const part = name => dateParts.find(entry => entry.type === name).value;
  const day = [part('year'), part('month'), part('day')].join('-');
  const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86400000);
  const deliveryDay = tomorrow.toISOString().slice(0, 10).replaceAll('-', '/');
  const deliveryUrl = '/setting/delivery';
  const taipeiClock = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  });

  function requireAfternoon() {
    const now = Object.fromEntries(taipeiClock.formatToParts(new Date()).map(({ type, value }) => [type, value]));
    if ([now.year, now.month, now.day].join('-') !== day) throw new Error('日期已變更，請重新開啟馬可小幫手。');
    if (Number(now.hour) < 12) throw new Error('請於台灣時間中午 12:00 後更新菜價及開放隔天到貨。');
  }

  const box = document.createElement('section');
  box.id = 'mk-daily-goods-price';
  box.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;width:360px;max-width:90vw;background:white;border:2px solid #2e7d4f;border-radius:10px;box-shadow:0 8px 30px #0004;padding:14px;font:14px/1.6 "Microsoft JhengHei",sans-serif;color:#222';
  box.innerHTML = '<b>菜價已經改好了</b><p role="status" aria-live="polite"></p><button type="button" hidden>重試</button> <button type="button">關閉</button>';
  document.body.appendChild(box);
  const status = box.querySelector('p');
  const [retry, close] = box.querySelectorAll('button');
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-12000px;top:0;width:1360px;height:950px;';
  let key, attempt, busy;
  close.onclick = () => { if (!busy) box.remove(); };
  retry.onclick = () => {
    run(retry.dataset.restart ? 'restart' : 'start');
  };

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

  async function importPrice(file) {
    const goodsUrl = '/goods/list';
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
    const result = await waitFor(() => {
      const message = feedback(doc);
      return message !== before && importResult(message);
    }, '馬可後台沒有回報明確的匯入成功結果，請先核對分組價格', 90000);
    if (result !== 'success') throw new Error('馬可後台回報匯入失敗或部分失敗，請先核對分組價格');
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

  async function openDelivery() {
    const doc = await page(deliveryUrl, () => deliveryInput(frame.contentDocument));
    const input = deliveryInput(doc);
    const previous = closedDates(input);
    if (!previous.has(deliveryDay)) return;
    input.focus();
    if (!doc.querySelector('[role=dialog] .rmdp-calendar')) input.click();
    const popup = await waitFor(() => doc.querySelector('[role=dialog] .rmdp-calendar'), '找不到特殊休市月曆');
    const month = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(tomorrow);
    const onMonth = () => popup.querySelector('.rmdp-header-values')?.textContent.trim() === month + ',' + tomorrow.getUTCFullYear();
    if (!onMonth()) {
      const next = popup.querySelector('.rmdp-arrow-container.rmdp-right:not(.disabled)');
      if (!next) throw new Error('找不到隔天的月份');
      next.click();
      await waitFor(onMonth, '無法確認月曆月份', 3000);
    }
    const date = findText(doc, '[role=dialog] .rmdp-day-picker .rmdp-day.rmdp-selected:not(.rmdp-deactive):not(.rmdp-disabled) > span', String(tomorrow.getUTCDate()));
    if (!date) throw new Error('找不到已關閉的隔天日期');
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
    requireAfternoon();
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
      }, '重新讀取後，無法確認隔天的到貨日已開放');
    } finally {
      check.remove();
    }
  }

  async function run(action = 'start') {
    if (busy) return;
    try {
      requireAfternoon();
    } catch (error) {
      status.textContent = error.message;
      retry.hidden = false;
      return;
    }
    const updateLabel = action === 'restart' ? '重新匯入' : '匯入';
    if (!window.confirm('確認' + updateLabel + '今日分組價格、備份 Excel，並開放 ' + deliveryDay + ' 到貨？')) {
      status.textContent = '已取消。要繼續時請重新確認。';
      retry.hidden = false;
      return;
    }
    busy = true;
    retry.hidden = true;
    retry.textContent = '重試';
    delete retry.dataset.restart;
    close.disabled = true;
    attempt = '';
    let step = '讀取每日更新紀錄';
    try {
      status.textContent = step + '…';
      key = localStorage.getItem('mk-price-key') || window.prompt('請輸入馬可小幫手的價格密碼');
      if (!key) throw new Error('請輸入價格密碼後再試');
      const state = await request(action);
      localStorage.setItem('mk-price-key', key);
      attempt = state.attempt;
      if (state.phase !== 'done') {
        if (state.phase === 'preparing') {
          step = '匯入分組價格';
          status.textContent = '正在確認試算表同步，準備 Excel 匯入及備份…';
          await importPrice(await request('export'));
        }
        if (state.phase !== 'archived') {
          step = '備份實際匯入的 Excel';
          status.textContent = '分組價格已匯入，正在歸檔原始 Excel…';
          await request('archived');
        }
        step = '開放隔天到貨';
        status.textContent = '分組價格已匯入、Excel 已備份，正在開放 ' + deliveryDay + ' 到貨…';
        await openDelivery();
        await request('done');
        attempt = '';
        status.textContent = '分組價格已匯入、原始 Excel 已備份，' + deliveryDay + ' 到貨日已開放。';
      } else {
        await page(deliveryUrl, () => deliveryInput(frame.contentDocument));
        status.textContent = closedDates(deliveryInput(frame.contentDocument)).has(deliveryDay)
          ? '今日已有匯入及備份紀錄，' + deliveryDay + ' 目前休市。如要開放，請選「重新匯入今日價格」。'
          : '今日已有匯入及備份紀錄，' + deliveryDay + ' 到貨日已開放。';
      }
      retry.textContent = '重新匯入今日價格';
      retry.dataset.restart = 'true';
      retry.hidden = false;
    } catch (error) {
      status.textContent = step + '：' + error.message;
      retry.hidden = false;
    } finally {
      frame.remove();
      if (attempt) await request('release').catch(() => {});
      close.disabled = false;
      busy = false;
    }
  }

  await run();
})();

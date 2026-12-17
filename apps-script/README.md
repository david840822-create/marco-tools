# 常態 OK 清單 Apps Script

`ok-list.gs` 是試算表綁定的 Apps Script 備份。修改與部署方式見根目錄 README 第四節。

## 重量沒匯入的通知信

把 `weight-alert.gs` 加到「每日報價自動備份」專案（獨立一個檔，不用重新部署網路應用程式）。設定指令碼屬性 `PRODUCTION_EMAIL`、`ACCOUNT_EMAIL`、`TALLY_URL`，再執行一次 `setupWeightAlerts`。規則見根目錄 README「重量沒匯入的通知信」。

## 每日商品分組價格

把 `daily-goods-price.gs` 加到「每日報價自動備份」專案，並把 `price-feed.gs` 中的 `doPost` 路由與新版價格檔讀取邏輯合併到現有網路應用程式。使用原部署網址建立新版本，先核對正式版本和目前編輯器之間的其他差異。

在指令碼屬性設定 `DAILY_GOODS_SOURCE_ID`（採購改菜價表）、`DAILY_GOODS_ADMIN_ID`（行政每日更新價格表）、`DAILY_GOODS_EMAIL_TO`、`DAILY_GOODS_EMAIL_CC`（多個用逗號分隔）和 `DAILY_GOODS_EMAIL_ESCALATION`。沿用現有的 `PRICE_KEY`。部署帳號需要讀取兩份表與匯出 Excel 的權限。

匯出時先把 Excel 原檔暫存在當月報價資料夾，小幫手讀取同一份檔案上傳。後台確認匯入成功後，依台灣日期與時間歸檔，然後開放隔天到貨。每天可以備份多份成功匯入的 Excel，既有歷史檔可繼續讀取。

用正式流程驗證分組價格的成功訊息、備份檔能讀取，以及隔天到貨設定的讀回結果後，執行一次 `finishDailyGoodsPriceCutover`。它會查核同日的完成紀錄與備份檔，建立提醒排程，停用原有的固定備份與其重試排程。提醒每五分鐘檢查台灣時間，15:30 起首次提醒，16:00 起發送仍未完成的追蹤信。

如果正式匯入途中斷線，先在馬可後台核對這次匯入。確認完全沒有匯入時，可以把 `DAILY_GOODS_PRICE_STATE` 的 `phase` 改為 `preparing` 並移除 `attempt`，以新版 Excel 重試。若確認已成功匯入，把 `phase` 改為 `imported` 並補填 `backupName`，使用 `商品分組價(行政每日更新價格) Mdd HHmmss.xlsx` 格式，再移除 `attempt` 後重新開啟小幫手，接著完成歸檔與配送。保留 `backupId` 和同日的提醒紀錄。

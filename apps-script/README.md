# 常態 OK 清單 Apps Script

`ok-list.gs` 是試算表綁定的 Apps Script 備份。修改與部署方式見根目錄 README 第四節。

## 每日商品分組價格

把 `daily-goods-price.gs` 加到「每日報價自動備份」專案，並把 `price-feed.gs` 中的 `doPost` 路由合併到同一個網路應用程式。使用原部署網址建立新版本。原本的 17:00 備份仍照既有排程執行。

在指令碼屬性設定 `DAILY_GOODS_SOURCE_ID`（採購改菜價表）、`DAILY_GOODS_ADMIN_ID`（行政每日更新價格表）、`DAILY_GOODS_EMAIL_TO`、`DAILY_GOODS_EMAIL_CC`（多個用逗號分隔）和 `DAILY_GOODS_EMAIL_ESCALATION`。沿用現有的 `PRICE_KEY`。部署帳號需要讀取兩份表與匯出 Excel 的權限。

執行一次 `setupDailyGoodsPriceReminder` 啟用排程。排程每五分鐘檢查台灣時間，15:30 起首次提醒，16:00 起發送仍未完成的追蹤信。實際寄送時間取決於 Apps Script 的檢查週期。

部署後先用測試環境驗證「分組價格」全數匯入成功的訊息及隔天日期儲存後的讀回結果。如果正式匯入途中斷線，先到馬可後台人工核對匯入結果。確認完全沒有匯入時，才可清除 `DAILY_GOODS_PRICE_STATE` 讓使用者重跑。已成功匯入時，可把紀錄的 `phase` 設為 `imported` 並移除 `attempt`，讓小幫手只補做配送。保留同日的提醒紀錄可防止重複寄信。

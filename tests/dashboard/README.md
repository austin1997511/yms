# YMS 後台自動檢查

`Dashboard regression checks` 會在後台前端、通知檔案或測試有變更時執行，也可在 Actions 手動執行。例行只更新舊站資料區的同步不會觸發。

測試以桌機與手機寬度執行；Google、Meta、Metricool、Gemini 都由假資料取代，不需帳密、不會傳私訊、發文或寫入正式資料。這是前端回歸檢查，不代表真實服務已連通或實測速度。

在此目錄執行：

```sh
npm ci
npx playwright install chromium
npm test
```

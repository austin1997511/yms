# yms

## Dashboard 貼文排程

`apps-script/PostScheduler.gs` 要部署成獨立的 Google Apps Script Web App，由貼文素材資料夾的擁有者執行。Dashboard 使用現有 Google 登入，服務端再確認 OAuth 用戶端和已驗證的電子郵件。部署前在 Script Properties 中設定以下值。

| 名稱 | 用途 |
| --- | --- |
| `YMS_GOOGLE_CLIENT_ID` | Dashboard 現有 `stockClientId` |
| `YMS_ALLOWED_EMAILS` | 可排程的 Google 帳號，以逗號分隔 |
| `YMS_MEDIA_FOLDER_ID` | 專用貼文素材資料夾 |
| `YMS_MAKE_WEBHOOK_URL` | 此品牌專用 Make Custom webhook URL |
| `YMS_MAKE_WEBHOOK_KEY` | Make Custom webhook 的 API key |

Webhook 使用 `x-make-apikey` 驗證，收到 `requestId`、`caption`、`scheduledAt`（含台灣時區偏移）、`networks`（`instagram`／`threads`）、依序排列的 `imageUrls`，以及由後端產生的 JSON 字串 `info`。在 Make 接上已驗證的品牌 Metricool 連線，呼叫 CreateScheduledPost。將 `date` 映射到 `scheduledAt`，將 `info` 直接映射到 `info`，品牌固定為 YEEMIAN SELECT。Webhook Response 的狀態設為 `200`，Body 選 MCP Client 的 `Result`，讓 Metricool 的 JSON 回應原樣送回 Apps Script。後端會核對 `data.id`、文案、台灣時間、平台與圖片數量，並確認是自動發布的排程。Make 預設的 Accepted 回應不算排程成功。

素材以 Drive 的知道連結者可檢視方式提供。Metricool 的帳號須已連結 Google Drive，才能處理這些網址。請使用專用資料夾，並保留素材到 Metricool 取得圖片後。Dashboard 每次最多送出 10 張 JPG／PNG，總容量 12 MB。

確認 Apps Script 已可從 Dashboard 網址呼叫、Make 已設定成 webhook 觸發，並驗證 Metricool 的排程回應後，把 Apps Script 的 `/exec` 網址填進 `index.html` 的 `postScheduleEndpoint`，再部署 Dashboard。Webhook URL 和 API key 留在 Script Properties。

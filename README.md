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

確認 Apps Script 已可從 Dashboard 網址呼叫、Make 已設定成 webhook 觸發，並驗證 Metricool 的排程回應後，把 Apps Script 的 `/exec` 網址填進 `preview-v2.html` 的 `livePostEndpoint`，再部署 Dashboard。舊入口仍在過渡期；同一部署若換了網址，亦須維持舊版 `postScheduleEndpoint` 相容至退役。Webhook URL 和 API key 留在 Script Properties。


### 已排程貼文清單

重新部署新版 `PostScheduler.gs` 後，已授權的使用者會共用此版本記錄的 Dashboard 排程。若要即時顯示 Metricool Planner 內未來 90 天的 Instagram 和 Threads 排程，另建一條唯讀的 Make 流程。

1. 建立有 API key 驗證的獨立 **Custom webhook**。收到三個欄位 `fromDate`、`toDate`、`timezone`。
2. 接上 **MCP Client → GetScheduledPosts**，選既有 YEEMIAN SELECT 連線，設定品牌與上述三個欄位。Webhook response 的 Body 選 MCP 的 `Result`，保留原始 `{"data":[...]}`。
3. 確認觸發方式為即時，將該 webhook 網址填入 Apps Script 的 `YMS_MAKE_LIST_WEBHOOK_URL`，如用不同 API key，另填 `YMS_MAKE_LIST_WEBHOOK_KEY`。既有發文 webhook 維持原設定。

使用此唯讀流程時，清單只顯示尚未到期且處於等待排程的貼文。未接唯讀流程時，清單不會同步在 Planner 手動修改或取消的排程。

### 訂單 → 會員待核對

先把 `integrations/YmsAI.gs` 更新至既有受 Google 驗證的 Apps Script 部署，再部署前端。需要兩個伺服器端 Script Properties：

- `YMS_MEMBER_REVIEW_BOOK`：既有私人會員主檔 Google Sheet，須維持目前限制的讀取對象與表頭。
- `YMS_MEMBER_REVIEW_FILE`：品牌帳號擁有、不與其他人或群組共享的獨立 Drive 文字檔，建議檔名 `YMS 訂單會員人工核對.json`，初始內容：`{"version":1,"links":{}}`。不要使用訂單快照、Drive 共用資料夾或公開 GitHub 作為儲存。

只寫入訂單號碼及顧客 ID；服務端在明確確認後，各自核實現有訂單和私人會員名單，不覆寫已確認連結。人工確認與 Gmail 自動比對維持獨立，後台檢視會優先採用已人工確認的連結。不改變自動同步、試算表 ACL 或 SHOPLINE 設定。上線前須檢查部署者為私人確認檔的擁有者，且既有登入及 `ALLOWED_EMAILS` 使用公司授權帳號。

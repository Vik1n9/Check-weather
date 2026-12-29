# Check-weather

農工中心氣象、新街橋水位與雷達回波整合頁面。

## 線上瀏覽

👉 **https://vik1n9.github.io/Check-weather/**

頁面為純靜態網站，資料由 GitHub Actions 預抓。排程設定為每小時，但 GitHub 為盡力而為，
2026-12（當時設定為每 2 小時）實測間隔約 5–9 小時。**電視看板請用下節的本機模式**，線上版僅適合遠端查看。

## 電視看板（Windows 主機）

1. 安裝 [Node.js](https://nodejs.org/) 20 以上，並把本 repo 下載到主機。
2. 執行 `start-dashboard.bat`：啟動本機伺服器，並以 Edge 全螢幕（kiosk）開啟看板。
   要開機自動啟動，把它的捷徑放進 `shell:startup`。
3. 結束：看板按 `Alt+F4`，再關閉「Check-weather server」視窗。

本機伺服器每小時直接抓取各來源，寫入 `.live/`（不進版控）；頁面每 5 分鐘檢查一次新資料，圖片每小時重抓。
間隔為 `server.js` 的 `REFRESH_MS`。警報因此最多延遲約 1 小時才會反映。
版面以 1920×1080 設計並隨視窗等比縮放，Windows 顯示比例不影響排版；直向視窗（手機）改為單欄捲動。

### 警示規則

| 底色 | 條件 |
|---|---|
| 霓虹漸變 | 中壢區有豪雨以上特報、大雷雨即時訊息、陸上強風特報（任一燈號）、颱風強風告警，或氣象署發布颱風警報 |
| 紅 | 未來 3 小時內任一預報時段降雨機率 > 80% |
| 黃 | 未來 5 小時內任一預報時段降雨機率 > 80% |
| 灰 | 降雨預報無法涵蓋未來 5 小時，無法判斷 |
| 淺綠 | 以上皆無 |

- 由上而下優先。大雨特報、濃霧特報等只列文字，不改底色。
- 漸變不閃爍：各色 OKLCH 亮度相同，只有色相以 90 秒週期平移；系統關閉動畫時為靜態漸層。
- 門檻與時數在 `docs/alert.js`，警報分級在 `scripts/sources.mjs` 的 `parseWarnings`。
- 網址加 `?alert=normal|yellow|red|severe|unknown` 可預覽各狀態。

## 資料內容

- **中央氣象署農業氣象站 M024（農工中心）**：以「今日最低／最高溫」為主要大字顯示，其次才是目前溫度；
  並抓取農工中心今日降雨機率（逐三小時預報模組的 12 小時 PoP，取當日最大值）顯示在最低／最高溫旁。
- **桃園市水情資訊網 — 新街橋**：從地圖 POI 來源（`proxy.ashx?op=GetAlertInfoPOI&type=WStation`）
  讀取新街橋即時水位、河岸高度、觀測時間與「官方測站即時影像」。該影像是純 `<img>`，
  不受地圖頁 `X-Frame-Options` 限制，因此直接內嵌在頁面顯示；
  影像離線時顯示提示文字。即時水位另以 `Default.aspx` 取得溪流名稱與備援水位。
- **新街橋水位圖（剖面圖）**：水情網「詳細資訊」彈窗的剖面圖由
  `TYSAMOBILE/DataReview/D3_reservior_mountain.aspx?no=<測站編號>` 提供（新街橋編號
  `20160519140201`，取自 `water.aspx` 本局列管水位站清單的「詳細資訊」連結）。該頁把海拔高、
  左右岸高度、黃／紅警戒水位、封橋警戒線、目前水位與三小時水位／雨量歷線都以行內 JS 變數內嵌，
  預抓時直接解析。頁面以行內 SVG 重繪此剖面圖，顯示在即時水位影像旁。
- **備援來源 — 桃園市政府開放資料**：`winfo.tycg.gov.tw` 自 2026-10-28 起無法從 GitHub Actions 連線，
  因此同時讀取[「桃園市政府自建水位站」](https://data.gov.tw/dataset/178962)（同一測站編號，含水位、
  黃／紅警戒值、觀測時間與影像網址），補上水情網未回傳的欄位。該資料集沒有兩岸高度與海拔高，
  剖面圖改用 `TARGET_STATION_SURVEY` 的固定值（海拔高 = 123.893 m + 水位）；測站若重新測量需手動更新。
- **累積水位圖**：每次預抓把水位讀值累加到 `water-history.json`（保留 30 天），頁面顯示近 7 天。
- **中央氣象署雷達回波與衛星雲圖**：瀏覽器直接載入氣象署固定檔名的最新圖；雷達失敗時退回預抓的 `radar.png`。
- **中央氣象署警特報**：`Warning_Content.js`（內容與有效時間）與 `Warning_68.js`（桃園市各區）。

## 架構

```
GitHub Actions（每小時／可手動），或本機 server.js（每小時，寫入 .live/）
  └─ scripts/prefetch.mjs
       ├─ 氣象署 .js → 今日最高/最低溫              → docs/data/summary.json
       ├─ 氣象署 3hr 模組 → 今日降雨機率(PoP)        → docs/data/summary.json
       ├─ 雷達 .js + 下載圖                          → docs/data/radar.png
       ├─ 氣象署警特報 .js → 中壢區生效中的警報      → docs/data/summary.json
       ├─ 水位讀值累加                               → docs/data/water-history.json
       └─ 桃園 POI/Default.aspx → 新街橋水位+即時影像          → docs/data/summary.json
       └─ 桃園 D3_reservior_mountain.aspx → 新街橋剖面圖資料   → docs/data/summary.json
       └─ 桃園開放資料 XML → 上述水位來源失效時的備援        → docs/data/summary.json
  └─ commit docs/data/* 回 repo
GitHub Pages（main /docs）→ 顯示靜態頁面（讀 ./data/summary.json）
  └─ 水位圖以行內 SVG 重繪剖面圖（海拔高／左右岸／黃紅警戒／目前水位）
  └─ 測站即時影像直接內嵌（純 <img>），離線時顯示提示文字
```

- `docs/` — 靜態站台（`index.html` / `app.js` / `styles.css`）與預抓產物 `docs/data/`
- `scripts/sources.mjs` — 共用的資料抓取與解析邏輯
- `scripts/prefetch.mjs` — 預抓腳本（唯一寫入 `docs/data/` 的程式）；`server.js` 共用其 `refresh()`
- `.github/workflows/prefetch.yml` — 定時排程與部署
- `server.js` — 本機伺服器：電視看板與本地開發共用

## 首次啟用需在 GitHub 上設定（一次性）

1. **Settings → Pages → Build and deployment → Source =「Deploy from a branch」**，
   branch 選 `main`、資料夾選 `/docs`。
2. **Settings → Actions → General → Workflow permissions =「Read and write permissions」**
   （Action 需要把更新後的 `docs/data/` commit 回 repo）。
3. 到 **Actions** 分頁手動執行一次「Prefetch dashboard data」（workflow_dispatch），
   產生第一份資料後網站即可顯示。

> 排程 cron 為 UTC（`23 * * * *`，每小時一次）；GitHub 排程為盡力而為，可能略有延遲。

## 本地開發

```bash
npm run prefetch                  # 抓資料寫進 docs/data/（需可連外，無第三方相依套件）
npm start                         # 開 http://localhost:4173，並自動抓即時資料到 .live/
npm test                          # 解析邏輯單元測試
```

若無法連外，`docs/data/` 已附一份範例資料，可直接 `npm start` 預覽版面。

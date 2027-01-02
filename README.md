# Check-weather

農工中心氣象、新街橋水位、雷達回波、台電負載、石門水庫與大江路口監控的整合看板。
左半是資料，右半是兩支路口監控。

## 線上瀏覽

| 站台 | 資料更新 | 用途 |
|---|---|---|
| **https://dashboard.voriens.dev/**（Cloudflare Workers） | Cron Trigger：氣象每小時；新街溪、警特報、台電每 10 分鐘；地震每 5 分鐘 | **電視看板** |
| [GitHub Pages](https://vik1n9.github.io/Check-weather/) | GitHub Actions，設定每小時，但可能延遲數小時 | 過渡／備用 |

GitHub 排程為盡力而為：2026-12 設定為每 2 小時，實測間隔約 5–9 小時，不適合用來判斷 3 小時內的警示。

## 部署到 Cloudflare（一次性設定）

1. Cloudflare 主控台 → **Workers & Pages → Create application → GitHub**，選擇本 repo。
   名稱須為 `check-weather`（與 `wrangler.jsonc` 一致），部署指令 `npx wrangler deploy`，不需要建置指令。
   KV 儲存空間會在首次部署時自動建立。之後 push 到 `main` 即自動部署。
   須使用代管 `voriens.dev` 的同一個 Cloudflare 帳號，網域 `dashboard.voriens.dev` 才能自動綁定（設定在 `wrangler.jsonc` 的 `routes`）。
2. 開啟 https://dashboard.voriens.dev/ 。憑證簽發可能需要幾分鐘；首次先顯示 repo 內的舊資料，約 5 分鐘內換成最新資料。

電視端以 Edge 全螢幕開啟（`Alt+F4` 結束）：

```
msedge --kiosk https://dashboard.voriens.dev/ --edge-kiosk-type=fullscreen
```

頁面開啟後不需手動重新整理：每分鐘檢查一次新資料，雲圖與雷達每 10 分鐘、測站照片每小時重抓，部署新版程式後約 5 分鐘內自動重新載入。
若程式未能啟動（例如部署期間檔案尚未到齊），每 30 秒自動重試，直到恢復。
網路或網站中斷時保留最後畫面，恢復後自動接續。版面以 1920×1080 設計並隨視窗等比縮放，
Windows 顯示比例不影響排版；直向視窗（手機）改為單欄捲動。
更新間隔在 `wrangler.jsonc` 的 `crons`；新街溪、警特報與台電每 10 分鐘抓一次，地震每 5 分鐘，氣象每小時。
來源發布後，警報約 10 分鐘內反映；降雨機率隨氣象每小時更新。氣象排在 30 分是因為氣象署約在 21 分才發布當小時的整點觀測：2026-06 至 12 月的 1,099 次抓取中，
20 分前從未取得，23–29 分取得率 94%，30–36 分 98%。半點觀測（約 51 分發布）9 月中以後時有時無，不予採用。

### 警示規則

| 底色 | 條件 |
|---|---|
| 霓虹漸變 | 中壢區有豪雨以上特報、大雷雨即時訊息、陸上強風特報（任一燈號）、颱風強風告警，氣象署發布颱風警報，或中壢震度達 2 級、桃園市最大震度達 3 級的地震 |
| 紅 | 中壢區有大雨特報，未來 3 小時內任一預報時段降雨機率達 70% 以上，新街溪水位達紅色警戒（2.88 m），或台電今日尖峰備轉容量 90 萬瓩以下（紅燈、黑燈） |
| 黃 | 未來 5 小時內任一預報時段降雨機率達 70% 以上，新街溪水位達黃色警戒（2.38 m），或台電今日尖峰備轉容量率低於 10%（黃燈、橘燈） |
| 灰 | 降雨預報無法涵蓋未來 5 小時，或超過 3 小時沒有更新，無法判斷 |
| 淺綠 | 以上皆無 |

- 由上而下優先。濃霧特報等其他特報只列文字，不改底色。
- **氣象停止更新**：預報超過 3 小時沒有更新時，不再顯示「目前無警示」；舊預報若已達紅、黃門檻，警示保留並註明「預報未更新」。
  觀測或預報超過 3 小時，左上角標示「氣象停止更新」；觀測過舊時卡片時間轉紅。
- **特報停止更新**：特報超過 40 分鐘沒有成功檢查時，左上角標示「特報停止更新」，定時回報也列為資料不足。底色照常判斷。
- 漸變不閃爍：各色 OKLCH 亮度相同，只有色相以 90 秒週期平移；系統關閉動畫時為靜態漸層。
- 水位警戒值取自官方資料，不寫死在程式中。一律依最後一筆讀值判斷，不論多舊；讀值超過 2 小時時，
  卡片的觀測時間轉紅並標示幾小時前。只有完全沒有水位或警戒值時才顯示「水位資料不足」，不改底色。
- **電力**：依[台電燈號](https://www.taipower.com.tw/2289/2363/2367/2368/10265/normalPost)判斷，用的是**今日尖峰預估**，不是目前負載：
  黃燈為備轉容量率 6%–10%，橘燈 6% 以下，紅燈為備轉容量 90 萬瓩以下，黑燈 50 萬瓩以下。
  因此儀表仍是綠色時，警報也可能已亮。資料超過 3 小時或缺漏時不警示。
- **石門水庫**只顯示，不觸發警報。
- **地震**：跳框顯示氣象署地震報告圖，2 小時內有數起時先顯示最強的一起（先比中壢或桃園市較高震度，
  再比中壢震度，最後比時間）；其他地震在框內以「最新一起」提示。
  自偵測到起 2 小時後自動關閉，也可按「關閉」、Enter 或 Esc；關閉後背景一併恢復，畫面上已關閉的地震不再跳出，
  之後的新地震會再跳出。測站與震度門檻是 `scripts/sources.mjs` 的
  `QUAKE_STATION`、`QUAKE_MIN_INTENSITY`、`QUAKE_MIN_COUNTY_INTENSITY`。
  報告未列出中壢（無感或測站故障）時，只看全市最大震度。
  來源依序為 `www.cwa.gov.tw`、`scweb.cwa.gov.tw`、`alerts.ncdr.nat.gov.tw`：前一個失敗或報告讀不到時才用下一個。
  NCDR 只有縣市最大震度與有編號的報告，沒有中壢測站震度，只在桃園市達 3 級時新增或保留，不會移除已儲存的地震。
  `quake-backups.json` 記錄備援來源上次嘗試與成功時間，每 55 分鐘檢查一次。
  這是震後報告，不是地震預警。只有 Cloudflare 版支援，GitHub Pages 版會顯示「地震偵測中斷」。
- **定時回報**：每日台北時間 09:00、12:00、15:00、17:00 起顯示 5 分鐘全寬橫幅，分為正常、警報、資料不足三種色調。
  警報只列會改變底色的項目；濃霧特報等其他特報不列入，仍顯示在左上角。
  可按「關閉」或 Esc 關閉，同一時段重新整理後不再顯示；地震跳框優先於定時回報。規則在 `docs/notice.js`。
- **警報橫幅**：有新警報出現或警報變嚴重時，立即顯示 10 分鐘全寬橫幅，列出目前所有警報；
  同一警報持續期間不重複跳出。可按「關閉」或 Esc 關閉，關閉後同一警報不再顯示，但新警報或更嚴重的警報會再顯示。
  警報離開超過 1 小時後再出現視為新警報，1 小時內回來則不重複顯示。
  優先順序為地震跳框最高、警報橫幅其次、定時回報最低；地震跳框顯示期間會保留警報橫幅的 10 分鐘，跳框關閉後重新計時。
  規則在 `docs/notice.js`。
- 降雨門檻 70% 的依據（2026-12-30）：6 月 17 日至 12 月 30 日的 197 天抓取紀錄中，時雨量達 5 mm 且有雨前預報的 15 天，
  雨前當日最高降雨機率超過 80% 的只有 5 天，達 70% 的有 10 天；會警示的天數由 15 天增為 32 天。
  樣本少，且以當日最高值估計，並非 3／5 小時時段。午後雷雨可能沒有高機率預報，仍須靠特報。
- **降雨門檻複查（預定）**：2027 年 3 月初，用累積約兩個月的 `rainSlots` 與 `warnings` 紀錄重算。
  1. 從 git 歷史逐筆讀取 `docs/data/summary.json`，以 `maxRainWithin` 算出當時 3／5 小時的最高降雨機率。
  2. 比較 60%、70%、80%、90%：時雨量達 5 mm 的降雨前 1–5 小時是否已警示、警示天數、警示但沒測到雨的天數，以及特報發布前是否已警示。
  3. 降雨少於 10 次時視為資料不足，不調整門檻。1、2 月少有午後雷雨，9 月初須再查一次。
- 門檻與時數在 `docs/alert.js`，警報分級在 `scripts/sources.mjs` 的 `parseWarnings`。
- 各種警報狀態可用標題旁的「測試」按鈕檢查，見下方「測試頁面（DEMO／DEBUG）」。

## 資料內容

- **中央氣象署農業氣象站 M024（農工中心）**：以「今日最低／最高溫」為主要大字顯示，其次才是目前溫度；
  並抓取農工中心今日降雨機率（逐三小時預報模組的 12 小時 PoP，取當日最大值）顯示在最低／最高溫旁。
  **備援**：農工中心抓取失敗、沒有氣溫，或觀測超過 3 小時沒更新時，改用氣象署**中壢區**的現況與逐三小時預報
  （`Town/MOD/3hr/6800200`、`TableData_GT_T_68.js`，格式相同），卡片標題改為「中壢區氣象」並註明「備援資料」。
  中壢區資料也過舊時不採用；農工中心恢復後，下一輪自動換回。兩者同屬氣象署網站，**整站故障時沒有備援**。
  三個溫度大字與體感溫度依溫度漸變：13°C 以下深藍、21.5°C 黃、30°C 以上紅（`docs/temp-color.js`）。
- **備援來源：桃園市水情資訊網 — 新街橋**：開放資料沒有水位時才使用。從地圖 POI 來源（`proxy.ashx?op=GetAlertInfoPOI&type=WStation`）
  讀取新街橋即時水位、河岸高度、觀測時間與「官方測站即時影像」。該影像是純 `<img>`，
  不受地圖頁 `X-Frame-Options` 限制，因此可由瀏覽器直接載入；
  頁面每小時載入一次並標示時間，失敗時顯示提示文字，每分鐘重試。不經 Worker，因為影像主機不回應 Cloudflare
  （2026-12-30 每小時的截圖都逾時，台灣的瀏覽器則正常）。即時水位另以 `Default.aspx` 取得溪流名稱與備援水位。
- **新街橋水位圖（剖面圖）**：水情網「詳細資訊」彈窗的剖面圖由
  `TYSAMOBILE/DataReview/D3_reservior_mountain.aspx?no=<測站編號>` 提供（新街橋編號
  `20160519140201`，取自 `water.aspx` 本局列管水位站清單的「詳細資訊」連結）。該頁把海拔高、
  左右岸高度、黃／紅警戒水位、封橋警戒線、目前水位與三小時水位／雨量歷線都以行內 JS 變數內嵌，
  預抓時直接解析。頁面以行內 SVG 重繪此剖面圖，顯示在即時水位影像旁。
- **主要來源 — 桃園市政府開放資料**：`winfo.tycg.gov.tw` 自 2026-10-28 起無法從 GitHub Actions 連線，
  2026-12-30 從 Cloudflare 也連續逾時，且地圖頁 317 KB，解析費時，因此優先讀取[「桃園市政府自建水位站」](https://data.gov.tw/dataset/178962)（同一測站編號，含水位、
  黃／紅警戒值、觀測時間與影像網址）。該資料集沒有兩岸高度與海拔高，
  剖面圖改用 `TARGET_STATION_SURVEY` 的固定值（海拔高 = 123.893 m + 水位）；測站若重新測量需手動更新。
- **水位紀錄**：每小時把水位讀值累加到 `water-history.json`（保留 30 天；不隨 10 分鐘更新寫入，以節省 KV 寫入次數）。頁面已不顯示累積水位圖。
- **台電負載**：[台電開放資料](https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json)，每 10 分鐘更新，
  約在標示時間後 4 分鐘上線；Worker 在每小時 5、15、…、55 分抓取，
  與地震資料合併寫入 `quakes.json`。舊的 `power.json` 不再寫入，只在 `quakes.json` 還沒有電力資料時讀取。
  儀表顏色依使用率漸變：80% 以下綠、91% 黃、95% 以上紅（`docs/gauge-color.js`）。
- **石門水庫**：[水利署水庫水情](https://data.gov.tw/dataset/45501)，來源每小時一筆、約延遲 1.5 小時；水位變動緩慢，故每 6 小時抓一次。
  由**頁面直接向水利署讀取**並存在瀏覽器，失敗時保留上一筆，15 分鐘後再試。不經 Worker，因為來源常拒絕或中斷
  Cloudflare 與 GitHub 的連線（2026-12-30：Cloudflare 8 次成功 1 次；台灣的瀏覽器 8 次全部成功）。
- **路口監控**：桃園市政府交通局的公開串流，由瀏覽器直接播放，不經 Worker（`docs/cameras.js`）。
  上方南側路口為 `camera355`（T217470，內定七街，往北拍），下方北側路口為 `camera356`（T217330，往南拍）。
  畫面停住 30 秒會標示中斷並自動重連。播放程式 hls.js 1.7.5 放在 `docs/vendor/`，不依賴外部網站。
  更新版本時從 npm 套件取 `dist/hls.light.min.js`，並更新測試中的雜湊值。
- **中央氣象署雷達回波與衛星雲圖**：瀏覽器每 10 分鐘直接向氣象署載入固定檔名的最新圖，不經 Worker。
  載入失敗時保留舊圖、每分鐘重試，超過 30 分鐘在圖上標示幾分鐘前；完全沒有圖時顯示說明。雷達在 GitHub Pages 版會先退回預抓的 `radar.png`。
- **中央氣象署警特報**：`Warning_Content.js`（內容與有效時間）與 `Warning_68.js`（桃園市各區）。
  抓取失敗時，改查民生示警公開資料平台（NCDR，`alerts.ncdr.nat.gov.tw`）的生效中清單，再逐一讀取大雨、強風、雷雨、颱風的內容，警示說明會註明「特報為備援資料」。
  NCDR 可能漏資料，所以清單沒有警報不代表沒有特報：尚未到期的舊特報會保留，超過 40 分鐘仍顯示「特報停止更新」。
  濃霧特報與颱風強風告警沒有備援。

### Cloudflare 免費方案用量（估算，一台電視）

| 項目 | 每天 | 上限 |
|---|---|---|
| KV 寫入 | 約 432 次：地震＋台電 144、新街溪 144、警特報 72、氣象 24、水位紀錄 24、備援檢查約 24 | [1,000](https://developers.cloudflare.com/kv/platform/limits/) |
| KV 讀取 | 約 5,100 次 | 100,000 |
| Worker 請求 | 約 4,350 次 | [100,000](https://developers.cloudflare.com/workers/platform/limits/) |

上限以整個 Cloudflare 帳號計。縮短更新間隔前先重算 KV 寫入次數。
所有寫入都經過 `worker/kv.js` 的 `putIfChanged`：內容（不含檢查時間）沒變就不寫。看板以 `checkedAt` 判斷是否停止更新，
所以沒變時地震仍每 15 分鐘、水位與警特報每 20 分鐘寫一次；這兩個間隔要短於 `docs/app.js` 的過期門檻。
免費方案每次執行的運算時間上限為 [10 毫秒](https://developers.cloudflare.com/workers/platform/limits/)，整個帳號最多 5 個排程。
2026-12-30 紀錄：一次抓完所有來源需 13–34 毫秒，所以分開抓：氣象在 30 分，新街溪在個位數 2 分，警特報在個位數 4 分。
全部寫在同一個 cron 式子，只算一個排程（`worker/index.js` 的 `stepAt`）。新增來源時放進最輕的一次，並查 log 的 `cpuTimeMs`。

## 架構

```
Cloudflare Cron（氣象每小時；新街溪、警特報、台電每 10 分鐘；地震每 5 分鐘）→ worker/index.js → 寫入 KV → 回應 /data/*.json
GitHub Actions（每小時／可手動）→ scripts/prefetch.mjs → docs/data/（以下路徑）
  └─ 兩者共用 scripts/collect.mjs
       ├─ 氣象署 GT .js → 目前溫度                  → docs/data/summary.json
       ├─ 氣象署 3hr 模組 → 今日最高/最低溫、降雨機率 → docs/data/summary.json
       ├─ 雷達 .js + 下載圖                          → docs/data/radar.png
       ├─ 氣象署警特報 .js → 中壢區生效中的警報      → docs/data/summary.json
       ├─ 水位讀值累加                               → docs/data/water-history.json
       ├─ 台電開放資料 → 目前負載與尖峰備轉容量      → docs/data/summary.json
       └─ 桃園開放資料 XML → 新街橋水位+剖面圖+即時影像      → docs/data/summary.json
       └─ 桃園 POI/Default.aspx/D3 頁 → 開放資料失效時的備援   → docs/data/summary.json
  └─ commit docs/data/* 回 repo
GitHub Pages（main /docs）→ 顯示靜態頁面（讀 ./data/summary.json）
  └─ 水位圖以行內 SVG 重繪剖面圖（海拔高／左右岸／黃紅警戒／目前水位）
  └─ 石門水庫由頁面直接讀取水利署開放資料（docs/reservoir.js）
  └─ 測站影像由瀏覽器直接載入（純 <img>），失敗則顯示提示文字
```

- `docs/` — 靜態站台（`index.html` / `app.js` / `styles.css`）與預抓產物 `docs/data/`
- `scripts/sources.mjs` — 共用的資料抓取與解析邏輯
- `scripts/collect.mjs` — 彙整所有來源，不含平台相關程式
- `scripts/prefetch.mjs` — 預抓腳本（唯一寫入 `docs/data/` 的程式）
- `worker/index.js`、`wrangler.jsonc` — Cloudflare Worker 與其設定
- `.github/workflows/prefetch.yml` — 定時排程與部署
- `server.js` — **僅供本地開發**的靜態伺服器
- `docs/demo/`、`scripts/build-demo.mjs`、`tests/demo.test.js` — 測試頁面（暫時，見「測試頁面」一章）

## GitHub Pages 設定（一次性）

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
npm start                         # 開 http://localhost:4173
npx wrangler dev                  # 在本機執行 Worker（http://localhost:8787）
npm test                          # 解析邏輯單元測試
```

若無法連外，`docs/data/` 已附一份範例資料，可直接 `npm start` 預覽版面。

## 測試頁面（DEMO／DEBUG）

正式看板標題旁有一個「測試」按鈕，按下後進入獨立的測試頁面 `/demo/`，用模擬資料檢查各種警報狀態。
**這是暫時的功能：正式版運行正常後就會移除**，步驟見下方「移除測試按鈕」。

- 網址：https://dashboard.voriens.dev/demo/ ；本機為 `npm start` 後開啟 http://localhost:4173/demo/ 。
- 假警報只會出現在測試頁面。正式看板只有一個連結，沒有任何模擬功能，按鈕也不會改變正式資料。
- 測試頁面使用正式版的畫面與判斷程式（`app.js`、`alert.js`、`styles.css`），只把資料換成瀏覽器內的模擬值。
  資料抓取與特報解析（`scripts/sources.mjs`）不在測試範圍內。
- 頁面頂端固定顯示「測試頁面・非實際警報」。閒置 10 分鐘會自動返回正式看板，避免電視停在假警報。
- 測試選單可按「測試」按鈕開關，點選單以外的任何地方也會關閉。

| 分類 | 可測狀態 |
|---|---|
| 降雨 | 無雨、5 小時內、3 小時內、預報不足 |
| 水位 | 正常、黃色警戒、紅色警戒、讀值過舊、無資料 |
| 電力 | 正常、黃燈、橘燈、紅燈、黑燈、資料過舊 |
| 石門水庫 | 滿水位、50%、10%、無資料 |
| 地震 | 無、中壢 2 級、桃園 3 級、中壢 5 弱、連續 2 起、強震後餘震 |
| 特報 | 無、大雨、豪雨、大雷雨、陸上強風、颱風、多項同時 |
| 系統 | 正常、資料過舊、氣象停止更新、氣象改用備援資料、特報停止更新、特報改用備援資料、地震偵測中斷 |

各分類可同時選擇，並記在網址中，例如 `/demo/?rain=red&water=yellow`。地震按「關閉」後，再點同一選項會重新跳出。
「強震後餘震」會顯示 20 分鐘前的 5 弱，並提示最新的 2 級。
測試頁面的「顯示定時回報」按鈕可立即開啟 5 分鐘的定時回報，不受時段限制，關閉後也能再次顯示。
點選會產生警報的狀態時，也會重新顯示警報橫幅。

`docs/demo/index.html` 由 `docs/index.html` 產生。修改 `docs/index.html` 後須執行 `npm run demo:build`，否則測試不會通過。

### 移除測試按鈕（預定）

**移除條件**：正式看板運行正常，且上表七個分類都已在正式網站的測試頁面確認過。

1. 刪除測試專用檔案：`git rm -r docs/demo scripts/build-demo.mjs tests/demo.test.js`
2. 刪除共用檔案中的測試內容。`git grep -n DEMO-ONLY` 會列出程式中的位置：
   - `docs/index.html`：標有 `DEMO-ONLY` 的「測試」按鈕一行。
   - `docs/styles.css`：`DEMO-ONLY start` 到 `DEMO-ONLY end` 之間的內容。
   - `docs/app.js`：最後的 `DEMO-ONLY` 註解、`export { load };` 與 `showNoticeNow`、`demoSlot`、`forgetAlarms`。
   - `package.json`：`demo:build` 指令。
   - `server.js`：檔案開頭關於測試頁面的說明。
   - `README.md`：本章、「警示規則」中提到「測試」按鈕的一行、「架構」中的測試頁面一行。
3. 確認已清乾淨：`npm test` 全部通過，且 `git grep -nE "DEMO-ONLY|demo-link|build-demo|/demo/"` 沒有任何輸出。
4. commit 後 push 到 GitHub 的 `main`，即自動部署。看板約 5 分鐘內自動重新載入，按鈕隨之消失。

移除不影響警報判斷、資料抓取與看板的其他畫面。日後若要再測試，可從 git 歷史取回。

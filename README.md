# Check-weather

農工中心氣象、新街橋水位與雷達回波整合頁面。

## 線上瀏覽

| 站台 | 資料更新 | 用途 |
|---|---|---|
| **https://dashboard.voriens.dev/**（Cloudflare Workers） | Cron Trigger 每小時 30 分 | **電視看板** |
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

頁面開啟後不需手動重新整理：每分鐘檢查一次新資料，圖片每小時重抓，部署新版程式後約 5 分鐘內自動重新載入。
若程式未能啟動（例如部署期間檔案尚未到齊），每 30 秒自動重試，直到恢復。
網路或網站中斷時保留最後畫面，恢復後自動接續。版面以 1920×1080 設計並隨視窗等比縮放，
Windows 顯示比例不影響排版；直向視窗（手機）改為單欄捲動。
更新間隔在 `wrangler.jsonc` 的 `crons`；警報最多延遲約 1 小時才會反映，地震則另外每 5 分鐘檢查一次。
排在 30 分是因為氣象署約在 21 分才發布當小時的整點觀測：2026-06 至 12 月的 1,099 次抓取中，
20 分前從未取得，23–29 分取得率 94%，30–36 分 98%。半點觀測（約 51 分發布）9 月中以後時有時無，不予採用。

### 警示規則

| 底色 | 條件 |
|---|---|
| 霓虹漸變 | 中壢區有豪雨以上特報、大雷雨即時訊息、陸上強風特報（任一燈號）、颱風強風告警，氣象署發布颱風警報，或中壢震度達 2 級、桃園市最大震度達 3 級的地震 |
| 紅 | 未來 3 小時內任一預報時段降雨機率 > 80%，或新街溪水位達紅色警戒（2.88 m） |
| 黃 | 未來 5 小時內任一預報時段降雨機率 > 80%，或新街溪水位達黃色警戒（2.38 m） |
| 灰 | 降雨預報無法涵蓋未來 5 小時，無法判斷 |
| 淺綠 | 以上皆無 |

- 由上而下優先。大雨特報、濃霧特報等只列文字，不改底色。
- 漸變不閃爍：各色 OKLCH 亮度相同，只有色相以 90 秒週期平移；系統關閉動畫時為靜態漸層。
- 水位警戒值取自官方資料，不寫死在程式中。無水位或讀值超過 3 小時時加註「水位資料不足」，不改底色；
  但已達警戒的舊讀值會持續警示，避免測站在淹水時中斷而誤顯示為正常。
- **地震**：跳框顯示氣象署地震報告圖，自偵測到起 2 小時後自動關閉，也可按「關閉」、Enter 或 Esc；
  關閉後背景一併恢復，同一起地震在該螢幕不再跳出。測站與震度門檻是 `scripts/sources.mjs` 的
  `QUAKE_STATION`、`QUAKE_MIN_INTENSITY`、`QUAKE_MIN_COUNTY_INTENSITY`。
  報告未列出中壢（無感或測站故障）時，只看全市最大震度。
  這是震後報告，不是地震預警。只有 Cloudflare 版支援，GitHub Pages 版會顯示「地震偵測中斷」。
- 門檻與時數在 `docs/alert.js`，警報分級在 `scripts/sources.mjs` 的 `parseWarnings`。
- 正式看板沒有測試或預覽控制；各種警報狀態請見下方「測試頁面（DEMO／DEBUG）」。

## 資料內容

- **中央氣象署農業氣象站 M024（農工中心）**：以「今日最低／最高溫」為主要大字顯示，其次才是目前溫度；
  並抓取農工中心今日降雨機率（逐三小時預報模組的 12 小時 PoP，取當日最大值）顯示在最低／最高溫旁。
  三個溫度大字與體感溫度依溫度漸變：13°C 以下深藍、21.5°C 黃、30°C 以上紅（`docs/temp-color.js`）。
- **桃園市水情資訊網 — 新街橋**：從地圖 POI 來源（`proxy.ashx?op=GetAlertInfoPOI&type=WStation`）
  讀取新街橋即時水位、河岸高度、觀測時間與「官方測站即時影像」。該影像是純 `<img>`，
  不受地圖頁 `X-Frame-Options` 限制，因此可由瀏覽器直接載入；
  Worker 每次排程會存一張截圖（`/data/camera.jpg`）並標示時間；抓不到時才由瀏覽器直接載入，再失敗則顯示提示文字。即時水位另以 `Default.aspx` 取得溪流名稱與備援水位。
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
- **中央氣象署雷達回波與衛星雲圖**：瀏覽器直接載入氣象署固定檔名的最新圖；雷達失敗時，GitHub Pages 版退回預抓的 `radar.png`。
- **中央氣象署警特報**：`Warning_Content.js`（內容與有效時間）與 `Warning_68.js`（桃園市各區）。

## 架構

```
Cloudflare Cron（每小時 30 分；地震每 5 分鐘）→ worker/index.js → 寫入 KV → 回應 /data/*.json
GitHub Actions（每小時／可手動）→ scripts/prefetch.mjs → docs/data/（以下路徑）
  └─ 兩者共用 scripts/collect.mjs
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
  └─ 測站影像顯示排程截圖；沒有截圖時直接載入（純 <img>），再失敗則顯示提示文字
```

- `docs/` — 靜態站台（`index.html` / `app.js` / `styles.css`）與預抓產物 `docs/data/`
- `scripts/sources.mjs` — 共用的資料抓取與解析邏輯
- `scripts/collect.mjs` — 彙整所有來源，不含平台相關程式
- `scripts/prefetch.mjs` — 預抓腳本（唯一寫入 `docs/data/` 的程式）
- `worker/index.js`、`wrangler.jsonc` — Cloudflare Worker 與其設定
- `.github/workflows/prefetch.yml` — 定時排程與部署
- `server.js` — **僅供本地開發**的靜態伺服器（可用 `SITE_DIR` 指定資料夾）
- `demo/scenarios.js` — 測試用分類選項與模擬資料（純 JavaScript，可在 Node.js 執行）
- `demo/demo.js` — 測試頁面的控制面板與瀏覽器端資料攔截
- `demo/demo.css` — 測試頁面的橫幅、面板與按鈕樣式
- `scripts/build-demo.mjs` — 將正式檔案與測試檔案建置到 `out/demo/`
- `wrangler.demo.jsonc` — 測試站台獨立的 Cloudflare 設定（選用部署）
- `tests/demo.test.js` — 測試頁面的模擬資料與設定測試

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

用來在不影響正式看板的情況下，以模擬資料檢查各種警報狀態與版面，避免測試時誤報或誤操作。
測試頁面共用正式版的 `index.html`、`app.js`、`alert.js`、`temp-color.js` 與 `styles.css`，
只額外加入模擬資料與控制面板；正式站台沒有任何測試控制，也不會載入測試檔案。

```bash
npm run demo
```

建置到 `out/demo/` 後開啟 <http://localhost:4174>。頁面頂端固定顯示「測試頁面・模擬資料，非實際警報」，
可切換五個分類：

- **降雨**：無雨、5 小時內、3 小時內、預報不足
- **水位**：正常、黃色警戒、紅色警戒、讀值過舊、無資料
- **地震**：無、中壢 2 級、桃園 3 級、中壢 5 弱、連續 2 起
- **特報**：無、大雨、豪雨、大雷雨、陸上強風、颱風、多項同時
- **系統**：正常、資料過舊、地震偵測中斷

選擇會同步記在網址，例如 `?rain=red&water=yellow`；重新整理後仍保留。地震選項會重新開始計時，
按「關閉」後再選地震可再次跳出。所有資料都是瀏覽器內產生的模擬資料，不會連線讀取正式資料。

選用部署（使用獨立名稱的靜態站台，無法讀寫正式資料）：

```bash
npm run demo:build && npx wrangler deploy -c wrangler.demo.jsonc
```

### 移除測試頁面（預定）

測試頁面是**暫時的**：正式版部署上線並測試正常後，就會移除「測試」按鈕與整個測試頁面。
測試程式刻意與正式版分開，因此移除時不影響警報判斷、資料抓取與正式看板的畫面。

**移除條件**：正式看板 https://dashboard.voriens.dev/ 部署後運作正常，且上列五個分類都已測試過。

**移除步驟**

1. 若曾部署測試站台，先刪除它。這一步要在刪除設定檔之前做：
   `npx wrangler delete -c wrangler.demo.jsonc`（只會刪除 `check-weather-demo`，不是正式的 `check-weather`）。
2. 刪除測試專用檔案：
   `git rm -r demo scripts/build-demo.mjs tests/demo.test.js wrangler.demo.jsonc`，並刪除本機的 `out/`。
3. 還原共用檔案中的測試專用內容。程式碼內以 `DEMO-ONLY` 標示，可用 `git grep -n DEMO-ONLY` 找出：
   - `docs/app.js`：刪除最後的 `DEMO-ONLY` 註解與 `export { load };`。
   - `server.js`：`publicDir` 改回 `path.join(__dirname, "docs")`，並刪除檔案開頭的 `SITE_DIR` 說明。
   - `package.json`：刪除 `demo:build` 與 `demo` 兩個指令。
   - `.gitignore`：刪除 `out/`。
   - `README.md`：刪除本章、「警示規則」中指向本章的一行，以及「架構」中的測試檔案與 `SITE_DIR` 說明。
4. 確認已清乾淨：`npm test` 全部通過，且
   `git grep -nE "DEMO-ONLY|SITE_DIR|demoPanel|build-demo|wrangler\.demo"` 沒有任何輸出。
5. commit 後 push 到 GitHub 的 `main`，即自動部署。看板約 5 分鐘內會自動重新載入一次。

舊的 `?alert=` 預覽網址不需要恢復：它會讓正式看板顯示假警報，已在加入測試頁面時移除。
日後若要再次測試，可從 git 歷史取回 `demo/`。

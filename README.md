# PLAYGROUND — 遊戲設計工作室

Web Programming 課程專題，學號 112321008。
目標是做一個輔助遊戲設計師工作的工具網站；使用原生 HTML、CSS、JavaScript 與 FastAPI。

## W11 移除卡牌交易，改為設計工作室（2026-11-11）

網站的重點改為「輔助遊戲設計師工作」，因此移除 W05／W06 的卡牌交易功能，原交易所頁面改成 **設計工作室**（`studio.html`）。

- **已移除**：交易市場、出售／交換刊登、購買與交換申請、收藏、Scryfall 卡牌資料庫、未登入時的瀏覽器示範身分（`X-Demo-Session`），以及 `trade_api.py`、`trade-api.js`、`trading.js`、`trading.css` 與相關測試。
- **新的核心資料：設計專案**。每個專案有名稱、類型（卡牌遊戲／桌上遊戲／電子遊戲）、進度（構想／原型／試玩測試／完成）與只有自己看得到的簡介。登入後才能建立、編輯、刪除，寫入都要 CSRF Token。
- **W07 改用專案資料**：側欄分類導覽與總覽卡片都來自 `api/root`（依類型統計），點選後以 `api/root/co/{cid}` 取得前四個欄位。
- **舊網址**：`trading.html` 只剩轉址，會把舊連結（例如 `trading.html#auth`）帶到設計工作室的對應畫面。
- **資料庫**：預設改為 `data/playground.sqlite3`。舊的 `data/trade.sqlite3` 沒有被刪除；確認不需要後可自行刪除。改用新資料庫後，原本的登入狀態需要重新登入。
- **外部 API**：Scryfall 卡牌查詢已一起移除；目前串接的外部服務只剩 Google 登入（OAuth）。
- [W11 移除交易的紀錄與課程對照](docs/W11-移除交易改為設計工作室.md)

### 設計專案 API

| 方法 | 路徑 | 用途 | 條件 |
| --- | --- | --- | --- |
| GET | `api/root` | 各類型的專案數（W07） | 公開 |
| GET | `api/root/co/{cid}` | 某類型的專案：`name`、`genre`、`stage`、`updated_at` 四欄 | 公開 |
| GET | `api/member/menu` | 會員選單：我的專案（數量）、帳號與隱私 | 登入 |
| GET | `api/member/projects` | 我的專案（含簡介） | 登入 |
| POST | `api/projects` | 建立專案 | 登入 + CSRF |
| PATCH | `api/projects/{id}` | 只修改送出的欄位，例如 `{"stage": "playtest"}` | 登入 + CSRF，限本人 |
| DELETE | `api/projects/{id}` | 刪除專案 | 登入 + CSRF，限本人 |

別人的專案一律回 404，不透露是誰的。每個帳號最多 50 個專案。示範登入建立的專案會在登出或 Session 過期時，連同示範身分一起刪除；刪除帳號時也會刪除自己的專案。

## W09／W10 登入、Session 與版面重排（2026-11-10）

依 `web10.md`（已包含 W01–W10）完成 W09、W10，並依 W04 的 Page Layout 重排兩個頁面：全寬 Header（右上角登入）、Sidebar + Main、全寬 Footer，手機版優先。

- **W09 登入**：設計工作室側欄「W09 登入與 Token」。Google OAuth 2.0 + OpenID Connect（state、nonce、PKCE，Client Secret 只放 `.env`），以及不保存 Email／密碼的課程示範登入。
- **Session Cookie**：`s112321008_playground_session`，HttpOnly、Secure、SameSite=Lax、Path 限定本站路徑、不設 Domain；登出時伺服器刪除 Session。設計工具箱首頁與設計工作室共用登入狀態。
- **右上角選單**：個人設定、登出（POST、`credentials: "same-origin"`、確認視窗）。
- **會員功能**：`api/member/*` 未登入回 401，側欄會員區保持空白；登入後有「我的專案」「帳號與隱私」（個資法第 3 條查詢、更正、刪除，第 8 條告知）。
- **Token 實驗**：簽發 5 分鐘 JWT（HS256），比較 200、401（缺少或竄改）、403（權限不足），並觀察登出後 JWT 仍有效到過期。
- **W10 Cookie 實驗室**：LocalStorage／SessionStorage／Cookie 比較、FastAPI Set-Cookie 測試 API、CSRF Token 403 與 200 比較、DevTools 步驟、公用電腦登入提醒。
- [W09／W10 實作紀錄、個資法與 CSRF 分析](docs/W09-W10-實作紀錄.md)

### 設定 `.env`（Google 登入與部署）

複製 `.env.example` 成 `.env`。沒有 Google 憑證時可直接用示範登入；要啟用 Google 登入，填入 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`。部署到課程主機時務必設定：

```text
PLAYGROUND_PUBLIC_URL=https://demo.wke.csie.ncnu.edu.tw/s112321008/
```

它決定 Google Redirect URI、Cookie Path（`/s112321008/`）與 Origin 檢查。`.env` 已在 `.gitignore`，不要 commit。

## W07 / W08

開啟 `studio.html` 的「專案總覽」與「W08 表單驗證」。依 `web07+08.md` 實作 API 導覽、統計卡片、四欄分類列表，以及前後端表單驗證與安全文字輸出。會員表單只驗證、不建立帳號、不儲存密碼。

- `GET api/root`：`items` 陣列，每筆 `cid`、`name`、`n`；分類 1 全部專案、2 卡牌遊戲、3 桌上遊戲、4 電子遊戲。
- `GET api/root/co/{cid}`：`items` 陣列，依序為 `name`、`genre`、`stage`、`updated_at` 四欄；頁面用字典把代碼轉成中文。
- `POST api/forms/registration-check`：接收 `username`、`email`、`password`；成功回傳 `username`、`message`、`account_created:false`，不回傳密碼。
- HTTP 422 回傳 `detail` 與 `errors` 欄位訊息，不包含提交的原始輸入。
- 表單驗證由後端 Pydantic 模型執行；瀏覽器端驗證只改善操作體驗，不能取代伺服器驗證。
- 動態文字使用 `textContent` 或經 `esc()` HTML 編碼後再放入受控範本；不可將使用者輸入直接插入 HTML。
- 所有回應都附加 CSP 與安全標頭：腳本僅允許同源、禁止物件嵌入，並限制表單、連線與 iframe 來源。Google Fonts、Google 頭像及本站裝置預覽 iframe 依需求列入允許來源。CSP 是縱深防禦，不能取代伺服器驗證與安全輸出。

驗收操作與心得提綱：[W07–W08 實作紀錄](docs/W07-W08-實作紀錄.md)（寫於交易功能移除前，當時的分類是刊登）。

## 啟動

先安裝 Python 依賴（首次執行）：

```powershell
python -m pip install -r requirements.txt
```

在專案目錄執行：

```powershell
npm run dev
```

或直接使用：

```powershell
python -m uvicorn server:app --host 127.0.0.1 --port 7777
```

開啟 http://localhost:7777/ ，設計工作室在 http://localhost:7777/studio.html 。部署到課程的區域網路環境時，可將 host 改為 0.0.0.0。

## 設計工具箱首頁

網站專注於輔助遊戲設計，已移除社群論壇（發文、留言、投票）與「分享至論壇」等交流功能；舊的 `#forum` 網址會轉到靈感畫布，舊瀏覽器資料中的文章會在載入時清除。

- 遊戲篩選：A／B／C 遊戲切換與搜尋，套用在畫布、卡牌與牌組。
- 卡牌：新增、編輯、刪除，設定領域、類型、費用。
- 牌組：新增、命名、刪除與卡牌數量調整；只可加入相同遊戲領域卡牌。
- 靈感畫布：多畫布管理、概念節點、便利貼、文字編輯、拖曳、方向鍵移動、節點連線、刪除、PNG 匯出。
- 手機優先的響應式介面，支援手機、平板與桌機；按 `/` 聚焦搜尋。
- 右上角可切換淺色／深色模式，選擇會保存在本機瀏覽器；首次開啟時跟隨系統設定。

畫布操作：點選起點節點後按「連線」，再點選終點；拖曳節點頂部移動。選取節點後可使用方向鍵移動。

工具箱的資料使用 localStorage 保存在同一瀏覽器、同一來源，重新整理後仍會保留。預設提供示範卡牌、牌組與畫布。右上角會顯示 W09 的登入狀態，但工具箱內容只存在此瀏覽器，沒有跨裝置同步。清除網站儲存資料後會回復示範資料。畫布是自製的類 Canva 概念圖編輯器，沒有串接 Canva 服務。

## 檔案

- `web目錄/index.html`：設計工具箱首頁結構；`web目錄/js/app.js`：工具箱的互動、示範資料與本機保存。
- `web目錄/css/style.css`：工具箱首頁的視覺與響應式樣式；`web目錄/css/w04.css`：第四週的設計變數、手機優先版面、深色模式與全寬 Header。
- `web目錄/preview.html`、`web目錄/css/preview.css`、`web目錄/js/preview.js`：手機版預覽（兩個頁面 Header 的「手機預覽」會在新分頁開啟）；用 iframe 以裝置實際寬度載入真實頁面，可切換頁面、裝置（iPhone SE／iPhone 15／Android／iPad mini／筆電）、橫向，或手機、平板、筆電三種並排；設定會寫進網址，方便分享同一個預覽。
- `web目錄/studio.html`、`web目錄/css/studio.css`、`web目錄/js/studio.js`：設計工作室的版面、畫面切換與 W05 互動；`web目錄/trading.html`：舊網址轉址。
- `web目錄/js/projects.js`：我的專案（建立、編輯、刪除）；`web目錄/js/course-progress.js`：W07 專案總覽與 W08 表單。
- `web目錄/js/api.js`：所有 API 請求共用的逾時、錯誤與 JSON 處理；`web目錄/js/theme.js`：色彩模式切換與偏好保存。
- `web目錄/css/account.css`、`web目錄/js/account-menu.js`：兩頁共用的右上角登入／帳號選單。
- `web目錄/js/auth.js`：讀取 `api/auth/me` 的登入狀態、CSRF Token、登入登出。
- `web目錄/js/w09-auth.js`：W09 登入頁與 JWT 實驗；`web目錄/js/member.js`：會員導覽、帳號與隱私。
- `web目錄/js/w10-cookie-lab.js`：W10 Cookie 實驗室；`web目錄/js/lab-tools.js`：共用 DOM 工具；`web目錄/css/labs.css`：W09／W10 元件樣式。
- `project_api.py`：設計專案與會員 API（SQLite）；`course_api.py`：W07 統計與 W08 表單檢查。
- `auth_api.py`：登入、Session、CSRF、Google OAuth、JWT；`cookie_lab_api.py`：W10 Set-Cookie 測試 API。
- `server.py`：讀取 `.env`、註冊 API，並提供靜態網站，支援子路徑部署的相對資源路徑。

語法檢查：`npm run check`。

## 測試

瀏覽器測試預設使用已安裝的 Google Chrome（headless），在獨立瀏覽器環境中執行，不會更動你的日常瀏覽器資料。若使用 Edge，可設定 `$env:BROWSER_CHANNEL='msedge'`。

```powershell
npm install --no-save --package-lock=false playwright
npm run check
# API 測試（25 個）
npm test
# 設計工作室：舊網址轉址、W05 互動、W07 總覽、W08 表單、專案建立／編輯／刪除、手機版；自行啟動 17878 埠與獨立測試資料庫
npm run test:studio
# W09／W10 登入、Cookie 與版面；自行啟動 17879 埠與獨立測試資料庫，不受個人 .env 影響
npm run test:auth
# 設計工具箱首頁：先在另一個終端執行 npm run dev
node tests/prototype.cjs
```

工具箱首頁測試涵蓋論壇功能已移除、舊資料清除、搜尋分類、卡牌／牌組管理、畫布拖曳連線、PNG 下載、本機保存與手機版溢位檢查。截圖與結果會寫入 `test-results/`。

`PLAYGROUND_DB` 環境變數可指定不同 SQLite 檔案；測試自動使用暫存檔，避免混入實際資料。

## 過去的進度紀錄

- W05／W06 曾實作卡牌交易所（刊登、申請、收藏、Scryfall 查詢），已於 W11 移除；當時的紀錄保留在 [W05／W06 卡牌交易實作紀錄](docs/W05-W06-卡牌交易實作紀錄.md)。

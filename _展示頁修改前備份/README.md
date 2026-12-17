# PLAYGROUND — 遊戲設計工作室

輔助遊戲設計工作的 Web 專案；使用原生 HTML、CSS、JavaScript 與 FastAPI。

## 核心功能

設計工作室（`studio.html`）提供設計專案管理、個人資料與瀏覽器儲存設定。

- **設計專案**：登入後建立、編輯與刪除專案；每個專案有名稱、類型、進度與私人簡介，支援構想、原型、試玩測試、製作及完成五階段。
- **階段工作流**：各階段可設定最多 20 項完成準則並記錄切換歷程；未完成準則仍可提前切換，但必須填寫原因。
- **專案任務**：待辦獨立存入 SQLite，可按階段分類、設定到期日、更新狀態或刪除；每個專案最多 100 項。
- **並行編輯保護**：工作區、靈感畫布與牌組寫入皆檢查 `updated_at`；資料已被其他分頁更新時回傳 HTTP 409，不覆蓋新資料。
- **專案總覽**：公開顯示各類型統計與專案摘要。
- **帳號與隱私**：更正或刪除帳號資料；個人資料頁整合 LocalStorage、SessionStorage 與 Cookie 操作。
- **登入**：支援 Google OAuth 與不儲存輸入內容的示範登入。
- **已移除**：卡牌交易市場、收藏、外部卡牌資料庫及瀏覽器示範身分（`X-Demo-Session`）。
- 專案包含類型（卡牌遊戲／桌上遊戲／電子遊戲）、進度（構想／原型／試玩測試／製作／完成）與只有擁有者看得到的簡介；寫入要求 CSRF Token。
- **舊網址**：`trading.html` 只剩轉址，會把舊連結（例如 `trading.html#auth`）帶到設計工作室的對應畫面。
- **資料庫**：預設改為 `data/playground.sqlite3`。舊的 `data/trade.sqlite3` 沒有被刪除；確認不需要後可自行刪除。改用新資料庫後，原本的登入狀態需要重新登入。
- **外部服務**：目前只有 Google 登入（OAuth）。

### 設計專案 API

| 方法 | 路徑 | 用途 | 條件 |
| --- | --- | --- | --- |
| GET | `api/root` | 各類型的專案數 | 公開 |
| GET | `api/root/co/{cid}` | 某類型的專案：`name`、`genre`、`stage`、`updated_at` 四欄 | 公開 |
| GET | `api/member/menu` | 會員選單：我的專案（數量）、帳號與隱私 | 登入 |
| GET | `api/member/projects` | 我的專案（含簡介） | 登入 |
| POST | `api/projects` | 建立專案 | 登入 + CSRF |
| PATCH | `api/projects/{id}` | 修改送出的欄位；切換階段須附目前 `updated_at`，未完成準則時另附原因 | 登入 + CSRF，限本人 |
| DELETE | `api/projects/{id}` | 刪除專案 | 登入 + CSRF，限本人 |
| GET | `api/projects/{id}/workspace` | 讀取 GDD／想法工作區及 `updated_at` | 登入，限本人 |
| PUT | `api/projects/{id}/workspace` | 儲存工作區；須送出讀取時取得的 `updated_at`，版本過期回 409 | 登入 + CSRF，限本人 |
| GET | `api/projects/{id}/workflow` | 讀取階段、準則與階段歷程 | 登入，限本人 |
| PUT | `api/projects/{id}/criteria/{stage}` | 設定該階段的完成準則與勾選狀態 | 登入 + CSRF，限本人 |
| PATCH | `api/projects/{id}/stage` | 切換階段；需帶目前 `updated_at`，提前切換需填原因 | 登入 + CSRF，限本人 |
| GET／POST | `api/projects/{id}/tasks` | 列出／新增階段任務（含可選到期日） | 登入；寫入另需 CSRF |
| PATCH／DELETE | `api/projects/{id}/tasks/{task_id}` | 更新／刪除任務；寫入須附最新專案 `updated_at` | 登入 + CSRF，限本人 |

別人的專案一律回 404，不透露是誰的。每個帳號最多 50 個專案。示範登入建立的專案會在登出或 Session 過期時，連同示範身分一起刪除；刪除帳號時也會刪除自己的專案與相關任務、準則及歷程。既有資料庫會自動擴充 `production` 階段，並將舊工作區 JSON 任務搬到 `project_tasks`。

## 登入與會員功能

- 使用 Google OAuth 2.0 + OpenID Connect 登入（state、nonce、PKCE；Client Secret 僅放 `.env`），也可使用不保存輸入 Email／密碼的示範登入。
- 登入狀態使用伺服器端 Session 與 HttpOnly、Secure、SameSite=Lax Cookie；登出時伺服器會刪除 Session。設計工具箱首頁與設計工作室共用登入狀態。
- 右上角帳號選單提供個人設定與登出；會員 API 未登入時回傳 401。
- 會員可管理自己的設計專案，並在「帳號與隱私」查詢、更正或刪除資料。
- 登入頁另有純前端 JavaScript 模擬登入示範；產生的假 Token 不會連接伺服器、不是 JWT，也不會改變網站實際登入狀態。

### 設定 `.env`（Google 登入與部署）

複製 `.env.example` 成 `.env`。沒有 Google 憑證時可直接用示範登入；要啟用 Google 登入，填入 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`。部署到公開環境時設定：

```text
PLAYGROUND_PUBLIC_URL=https://demo.wke.csie.ncnu.edu.tw/s112321008/
```

它決定 Google Redirect URI、Cookie Path（`/s112321008/`）與 Origin 檢查。`.env` 已在 `.gitignore`，不要 commit。

## 專案總覽與表單檢查

設計工作室提供「專案總覽」與表單欄位檢查。專案總覽顯示公開統計與分類列表；登入頁內含欄位檢查。會員表單只驗證、不建立帳號、不儲存密碼。

- `GET api/root`：`items` 陣列，每筆 `cid`、`name`、`n`；分類 1 全部專案、2 卡牌遊戲、3 桌上遊戲、4 電子遊戲。
- `GET api/root/co/{cid}`：`items` 陣列，依序為 `name`、`genre`、`stage`、`updated_at` 四欄；頁面用字典把代碼轉成中文。
- `POST api/forms/registration-check`：接收 `username`、`email`、`password`；成功回傳 `username`、`message`、`account_created:false`，不回傳密碼。
- HTTP 422 回傳 `detail` 與 `errors` 欄位訊息，不包含提交的原始輸入。
- 表單驗證由後端 Pydantic 模型執行；瀏覽器端驗證只改善操作體驗，不能取代伺服器驗證。
- 動態文字使用 `textContent` 或經 `esc()` HTML 編碼後再放入受控範本；不可將使用者輸入直接插入 HTML。
- 所有回應都附加 CSP 與安全標頭：腳本僅允許同源、禁止物件嵌入，並限制表單、連線與 iframe 來源。Google Fonts、Google 頭像及本站裝置預覽 iframe 依需求列入允許來源。CSP 是縱深防禦，不能取代伺服器驗證與安全輸出。

## 安全與部署

- `.env` 不納入版本控制；從 `.env.example` 建立本機設定檔。Google Client Secret 僅由伺服器讀取。
- 示範登入與 Google 登入啟動端點各有每個用戶端 IP 每 60 秒 10 次的記憶體限流，超過時回傳 HTTP 429 與 `Retry-After`。
- 專案 API 寫入每個帳號每分鐘最多 60 次，超過時回傳 HTTP 429 與 `Retry-After`；計數同樣只存在單一 Python 程序的記憶體。
- 限流狀態僅存在單一 Python 程序記憶體，程序重啟會重置；多 worker 或多台部署不會共用計數，正式環境應改用共享儲存（例如 Redis）。目前只使用 TCP 連線的來源 IP，不信任用戶端自行提供的 `X-Forwarded-For`。
- Session Cookie 為 host-only，使用 HttpOnly、Secure、SameSite=Lax；資料異動另外要求 CSRF Token 與 Origin 檢查。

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

開啟 http://localhost:7777/ ，設計工作室在 http://localhost:7777/studio.html 。若需讓其他裝置連線，可將 host 改為 0.0.0.0。

## 設計工具箱首頁

網站專注於輔助遊戲設計，已移除社群論壇（發文、留言、投票）與「分享至論壇」等交流功能；舊的 `#forum` 網址會轉到靈感畫布，舊瀏覽器資料中的文章會在載入時清除。

- 遊戲篩選：A／B／C 遊戲切換與搜尋，套用在畫布、卡牌與牌組。
- 卡牌：新增、編輯、刪除，設定領域、類型、費用。
- 牌組：新增、命名、刪除與卡牌數量調整；只可加入相同遊戲領域卡牌。
- 靈感畫布：多畫布管理、概念節點、便利貼、文字編輯、拖曳、方向鍵移動、節點連線、刪除、PNG 匯出。
- 手機優先的響應式介面，支援手機、平板與桌機；按 `/` 聚焦搜尋。
- 右上角可切換淺色／深色模式，選擇會保存在本機瀏覽器；首次開啟時跟隨系統設定。

畫布操作：點選起點節點後按「連線」，再點選終點；拖曳節點頂部移動。選取節點後可使用方向鍵移動。

工具箱作品透過 API 儲存在 SQLite，登入後可在同一伺服器的不同裝置管理；公開示範作品由伺服器提供。畫布與牌組儲存使用 `updated_at` 防止舊分頁覆蓋新資料。示範帳號的作品會在登出或 Session 過期時一併刪除。瀏覽器本機儲存僅用於介面偏好，不保存作品。畫布是自製的概念圖編輯器，沒有串接 Canva 服務。

## 檔案

- `web目錄/index.html`：設計工具箱首頁結構；`web目錄/js/app.js`：工具箱互動與 API 串接。
- `web目錄/css/style.css`：工具箱首頁的視覺與響應式樣式；`web目錄/css/w04.css`：版面變數、手機優先樣式、深色模式與全寬 Header。
- `web目錄/preview.html`、`web目錄/css/preview.css`、`web目錄/js/preview.js`：手機版預覽（兩個頁面 Header 的「手機預覽」會在新分頁開啟）；用 iframe 以裝置實際寬度載入真實頁面，可切換頁面、裝置（iPhone SE／iPhone 15／Android／iPad mini／筆電）、橫向，或手機、平板、筆電三種並排；設定會寫進網址，方便分享同一個預覽。
- `web目錄/studio.html`、`web目錄/css/studio.css`、`web目錄/js/studio.js`：設計工作室的版面與畫面切換；`web目錄/trading.html`：舊網址轉址。
- `web目錄/js/projects.js`：我的專案（建立、編輯、刪除）；`web目錄/js/project-detail.js`：階段準則、歷程與任務工作流；`web目錄/js/course-progress.js`：專案總覽與表單檢查。
- `web目錄/js/api.js`：所有 API 請求共用的逾時、錯誤與 JSON 處理；`web目錄/js/theme.js`：色彩模式切換與偏好保存。
- `web目錄/css/account.css`、`web目錄/js/account-menu.js`：兩頁共用的右上角登入／帳號選單。
- `web目錄/js/auth.js`：讀取 `api/auth/me` 的登入狀態、CSRF Token、登入登出；`web目錄/js/login.js`：登入畫面。
- `web目錄/js/member.js`：會員導覽、帳號與隱私；`web目錄/js/dom.js`：共用 DOM 工具。
- `web目錄/css/labs.css`：表單與帳號資訊元件樣式。
- `project_api.py`：設計專案與會員 API（SQLite）；`course_api.py`：公開統計、表單檢查與 Cookie API。
- `auth_api.py`：登入、Session、CSRF 與 Google OAuth。
- `server.py`：讀取 `.env`、註冊 API，並提供靜態網站，支援子路徑部署的相對資源路徑。

語法檢查：`npm run check`。

## 測試

瀏覽器測試預設使用已安裝的 Google Chrome（headless），在獨立瀏覽器環境中執行，不會更動你的日常瀏覽器資料。若使用 Edge，可設定 `$env:BROWSER_CHANNEL='msedge'`。

```powershell
npm install --no-save --package-lock=false playwright
npm run check
# API 與資料庫整合測試
npm test
# 設計工作室：舊網址轉址、專案 CRUD、階段準則／歷程、階段任務、手機版；自行啟動 17878 埠與獨立測試資料庫
npm run test:studio
# 登入、會員功能與個人資料操作；自行啟動 17879 埠與獨立測試資料庫，不受個人 .env 影響
npm run test:auth
# 設計工具箱首頁：自動啟動 17880 埠與獨立暫存資料庫
node tests/prototype.cjs
```

工具箱首頁測試涵蓋公開作品載入、登入、畫布與節點保存、卡牌／牌組管理、SQLite 讀回及手機版溢位檢查。截圖與結果會寫入 `test-results/`。

`PLAYGROUND_DB` 環境變數可指定不同 SQLite 檔案；測試自動使用暫存檔，避免混入實際資料。

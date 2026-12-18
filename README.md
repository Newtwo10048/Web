# PLAYGROUND — 遊戲設計工作室

輔助遊戲設計工作的 Web 專案；使用原生 HTML、CSS、JavaScript 與 FastAPI。

## 核心功能

設計工作室（`studio.html`）提供設計專案管理、個人資料與瀏覽器儲存設定；設計者展示頁（`showcase.html`）像頻道頁一樣，展示每位設計者自己公開的內容。網站分成三塊：自己的工作室（主）、自己的展示頁（主）、瀏覽他人的展示頁（輔）。

- **設計專案**：登入後建立、編輯與刪除專案；每個專案有名稱、類型、進度與私人簡介，支援構想、原型、試玩測試、製作及完成五階段。專案預設不公開，可在卡片上一鍵「設為公開」。
- **設計者展示頁**：每位會員有一個展示頁（`showcase.html?u=隨機代號`），只顯示自己設為公開的專案（名稱、類型、進度、一句話介紹與各階段日期）和工具箱作品，另可寫一段自我介紹；簡介、任務與 GDD 都不會公開。工作室的「設計者展示頁」列出已公開內容的設計者。
- **登入後自動打開工作室**：登入成功直接進入「我的專案」；從展示頁按「登入」則會在登入後回到原頁。
- **專案工作區**（`project.html`）：建立專案後直接打開。左側欄最上面是「總功能」（我的專案、我的展示頁、專案總覽），下面是「這個專案」：想法與 GDD、看板、試玩紀錄、版本控制四個分頁，五個階段（點一下即可自由切換，不需完成準則、不需填原因），以及靈感畫布、卡牌與牌組的入口（打開工具箱時直接篩選到這個專案）。右上角「匯出專案」可下載整個專案。主畫面只留專案名稱、類型與階段，不放英文小標、說明文字、摘要卡片或階段切換紀錄；切換歷程仍存在伺服器，展示頁的時間軸會用到。切換階段後，主畫面上方會出現一張提醒卡：這個階段常做的事（參考用，不強制），以及上一階段還沒完成的任務，可以選「帶到新階段」或「留在原階段」；切到「完成」時會列出所有未完成的任務，可以一鍵「回到上一階段」。
- **自動儲存**：GDD 與倉庫設定沒有儲存按鈕，停止輸入約 0.8 秒、離開欄位或切換分頁時自動儲存；倉庫網址還沒打完時先不送出，只提示格式。其他分頁先存過時，自動儲存會暫停，讓使用者選「載入最新版」或「保留這裡的內容」。畫面上不顯示一般的儲存狀態，只在網址格式不對、儲存失敗或衝突時提示。
- **專案任務**：待辦獨立存入 SQLite，可按階段分類、設定到期日、更新狀態或刪除；每個專案最多 100 項。刪除後畫面下方會出現「復原」，幾秒內按下就會用同樣的名稱、欄位、階段和到期日建回來（描述、參考網址、附件也一起回來）。
- **任務細節**：每個任務可以寫描述（最多 2000 字）、加參考網址（最多 10 個，只接受 `http://`／`https://`），以及上傳附件（PNG、JPEG、GIF、WebP 圖片或 PDF，每個最多 5 MB；每個專案最多 100 個，每個帳號共 100 MB，示範身分 20 MB）。第一張圖片會當成卡片的縮圖，網址和 PDF 以小標籤列在卡片上。附件只有擁有者看得到，檔案類型由伺服器檢查檔頭判斷，不相信副檔名。
- **試玩紀錄**：記下日期、人數、時間、規則版本、結果、觀察和「決定要改的事」（一行一件）。每一行可以按「轉成任務」，或按「全部轉成任務」一次轉完；轉出的任務會標示「來自 MM/DD 的試玩」。
- **匯出專案**：工作區右上角「匯出專案」可以下載 ZIP（`project.json`、可直接閱讀的 `README.md` 與 `attachments/` 附件）、Markdown 或 JSON，內容包含專案資料、GDD、任務（含網址與附件清單）、階段紀錄、試玩紀錄，以及這個專案的畫布、卡牌和牌組。
- **並行編輯保護**：工作區、靈感畫布與牌組寫入皆檢查 `updated_at`；資料已被其他分頁更新時回傳 HTTP 409，不覆蓋新資料。
- **專案總覽**：只統計擁有者設為公開的專案與摘要；示範登入的公開專案不列入。
- **公開專案時一起公開作品**：把專案設為公開後，如果這個專案還有私人的畫布、卡牌或牌組，會問要不要一起公開（先公開卡牌，再公開畫布和牌組）。
- **側欄寬度**：桌機版的左側欄可以拖拉右邊緣調整寬度（200–480px），也可以用鍵盤（← → 調整、Home／End 最窄／最寬、Enter 或按兩下還原），寬度記在這台瀏覽器，工具箱、工作室和工作區共用。
- **一致的外觀**：工作室、工作區、展示頁和手機預覽都改用工具箱的配色（紫色重點色、橘色 pg 標誌），深色模式也一樣。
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
| GET | `api/root` | 各類型的公開專案數 | 公開 |
| GET | `api/root/co/{cid}` | 某類型的公開專案：`name`、`genre`、`stage`、`updated_at` 四欄 | 公開 |
| GET | `api/member/menu` | 會員選單：我的專案（數量）、帳號與隱私 | 登入 |
| GET | `api/member/projects` | 我的專案（含簡介、`is_public`、`tagline`） | 登入 |
| POST | `api/projects` | 建立專案；可附 `is_public`（預設 `false`）與 `tagline`（一句話介紹，最多 80 字） | 登入 + CSRF |
| PATCH | `api/projects/{id}` | 修改送出的欄位；切換階段須附目前 `updated_at`；只改 `is_public`／`tagline` 不會改變 `updated_at` | 登入 + CSRF，限本人 |
| DELETE | `api/projects/{id}` | 刪除專案 | 登入 + CSRF，限本人 |
| GET | `api/projects/{id}/workspace` | 讀取 GDD／想法工作區及 `updated_at` | 登入，限本人 |
| PUT | `api/projects/{id}/workspace` | 儲存工作區；須送出讀取時取得的 `updated_at`，版本過期回 409 | 登入 + CSRF，限本人 |
| GET | `api/projects/{id}/workflow` | 讀取目前階段、`updated_at` 與階段歷程 | 登入，限本人 |
| PATCH | `api/projects/{id}/stage` | 切換到任一階段；需帶目前 `updated_at`，版本過期回 409（`reason` 欄位仍可選填，但介面已不再詢問） | 登入 + CSRF，限本人 |
| GET／POST | `api/projects/{id}/tasks` | 列出／新增階段任務（含可選到期日） | 登入；寫入另需 CSRF |
| PATCH／DELETE | `api/projects/{id}/tasks/{task_id}` | 更新／刪除任務；寫入須附最新專案 `updated_at`。新增與更新都可帶 `description`（描述）與 `links`（`[{title, url}]`）；新增可帶 `playtest_id`，記下任務來自哪場試玩 | 登入 + CSRF，限本人 |
| GET | `api/projects/{id}/files` | 這個專案的附件清單 | 登入，限本人 |
| POST | `api/projects/{id}/files?task={task_id}&name={檔名}` | 上傳附件：請求本體就是檔案內容（不用 multipart）；類型不符回 415、超過 5 MB 回 413、超過數量或容量回 409 | 登入 + CSRF，限本人 |
| GET／DELETE | `api/projects/{id}/files/{file_id}` | 下載（圖片直接顯示、PDF 下載，回應帶 `sandbox` CSP）／刪除附件 | 登入（刪除另需 CSRF），限本人 |
| GET／POST | `api/projects/{id}/playtests` | 列出（含每場轉出的任務數）／新增試玩紀錄；每個專案最多 100 場 | 登入；寫入另需 CSRF |
| PATCH／DELETE | `api/projects/{id}/playtests/{playtest_id}` | 更新（須附該紀錄的 `updated_at`，過期回 409）／刪除；刪除後任務保留，只拿掉來源標示 | 登入 + CSRF，限本人 |
| GET | `api/projects/{id}/export?format=zip|md|json` | 匯出整個專案（預設 ZIP） | 登入，限本人 |
| GET | `api/showcases` | 設計者列表：已公開內容的展示頁，最近更新在前（不含示範身分） | 公開 |
| GET | `api/showcases/{public_id}` | 一位設計者的展示頁：只有公開的專案與作品；沒有公開內容或代號不存在回 404 | 公開 |
| GET | `api/showcases/me` | 自己的展示頁（第一次使用時產生隨機代號），含未公開提示 | 登入 |
| PATCH | `api/showcases/me` | 更新自我介紹 `bio`（最多 160 字） | 登入 + CSRF |

公開設定存在 `project_publications`，與專案本身分開，切換公開不會讓其他分頁的版本檢查失效。展示頁代號是隨機產生的 10 碼，與使用者 ID、`owner_key` 無關；展示頁 API 只在伺服器端挑出公開欄位，專案 ID 只給擁有者本人。示範登入的公開專案只出現在自己的展示頁（可用連結分享），不列入專案總覽與設計者列表；示範資料另有三個固定展示頁（`playground`、`night-library`、`pixel-town`）。

別人的專案一律回 404，不透露是誰的。每個帳號最多 50 個專案。示範登入建立的專案會在登出或 Session 過期時，連同示範身分一起刪除；刪除帳號時也會刪除自己的專案與相關任務、歷程、試玩紀錄和附件。刪除專案時，附件一起刪除，專案裡的畫布、卡牌和牌組會留下來，變成「未分類」。

附件存在資料庫旁邊的 `data/uploads/`（檔名是隨機 ID，原始檔名記在資料庫），備份時要和 `data/playground.sqlite3` 一起備份。任務刪除後，附件先留著讓「復原」用，伺服器下次啟動時才清掉沒有任務的附件。既有資料庫會自動擴充 `production` 階段，並將舊工作區 JSON 任務搬到 `project_tasks`。完成準則功能已移除：舊資料庫裡的 `project_stage_criteria` 資料表保留不刪，但不再讀寫，也不會擋住階段切換。

## 登入與會員功能

- 使用 Google OAuth 2.0 + OpenID Connect 登入（state、nonce、PKCE；Client Secret 僅放 `.env`），也可使用不保存輸入 Email／密碼的示範登入。
- 登入狀態使用伺服器端 Session 與 HttpOnly、Secure、SameSite=Lax Cookie；登出時伺服器會刪除 Session。設計工具箱首頁與設計工作室共用登入狀態。
- 右上角帳號選單提供我的工作室、我的展示頁、個人設定與登出；會員 API 未登入時回傳 401。
- 示範身分登出前會先提醒：這個身分建立的專案、任務、畫布、卡牌、牌組和展示頁都會刪除，並提供「下載我的資料」；帳號選單也標示「示範身分：登出後資料會刪除」。
- 「帳號與隱私」可以「下載我的資料（JSON）」：專案、GDD、任務、階段紀錄、自己的畫布／卡牌／牌組和展示頁自我介紹存成一個檔案（只用現有的讀取 API，在瀏覽器裡組成，不含 CSRF Token）。
- 登入成功後打開「我的專案」；從其他頁面登入時以 `studio.html?next=…#auth` 帶回原頁（Google 登入時暫存在 SessionStorage）。訪客在工具箱按「＋ 新建畫布」會先去登入，登入後回到工具箱並自動打開建立表單（`index.html?new=canvas`）。`next` 只接受本站的頁面檔名（例如 `showcase.html?u=…`），含網址、路徑或協定的值一律忽略，不會把人導到其他網站。
- 會員可管理自己的設計專案，並在「帳號與隱私」查詢、更正或刪除資料。
- 登入頁另有純前端 JavaScript 模擬登入示範；產生的假 Token 不會連接伺服器、不是 JWT，也不會改變網站實際登入狀態。
- 課程練習（模擬登入、表單欄位檢查、瀏覽器儲存、Cookie 安全屬性）收在登入頁和帳號頁下方可展開的「課程練習」區塊，預設收合，頁面上只看得到真正的登入；介面文字不再出現 API 路徑。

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
- 專案工作區頁面是 `project.html`（原本叫 `+project.html`）：課程主機前面的 IIS 會擋下路徑裡含 `+` 的網址，直接回 404，請求根本不會到 FastAPI。新增頁面時檔名只用英數字、`-`、`_`。
- 頁面、JavaScript 與 CSS 回應帶 `Cache-Control: no-cache`：瀏覽器每次載入都用 ETag 確認版本（沒變就回 304），更新部署後不會混用舊模組與新模組。API 若已自帶 `Cache-Control`（例如登入相關的 `no-store`）則保留原值。修改 `server.py` 後要重新啟動伺服器才會生效。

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

開啟 http://localhost:7777/ ，設計工作室在 http://localhost:7777/studio.html 。部署到課程主機時要將 host 改為 0.0.0.0，IIS 才連得進來；`.env` 設了 `PLAYGROUND_PUBLIC_URL` 後，伺服器只回應 IIS（`163.22.22.45`）和這台電腦，其他人直接連 7777 會得到 403（見 `.env.example` 的 `PLAYGROUND_PROXY_IPS`）。

## 設計工具箱首頁

網站專注於輔助遊戲設計，已移除社群論壇（發文、留言、投票）與「分享至論壇」等交流功能；舊的 `#forum` 網址會轉到靈感畫布，舊瀏覽器資料中的文章會在載入時清除。

- 我的專案：登入後，工具箱最上面列出自己的專案卡片（全部作品、每個專案、不屬於任何專案的「未分類」），點一下就只看那個專案的畫布、卡牌和牌組，網址會記成 `?project=專案ID`；「管理專案 ↗」到工作室。作品不再分成 A／B／C 遊戲，而是屬於某個專案（也可以不屬於任何專案）；新作品預設放進正在看的專案，畫布標題旁可以改所屬專案。訪客照舊看到公開分類。
- 卡牌：新增、編輯、刪除，設定所屬專案、類型（可自訂，最多 20 字；角色、法術、道具、事件、資源、地點只是建議）、費用、效果文字（最多 500 字，可換行）和屬性（例如攻擊 3、陣營 月面；最多 12 個，可一鍵加入常用屬性）。
- 牌組：新增、命名、刪除與卡牌數量調整。編輯器先列出同一個專案的自己的卡（牌組不屬於任何專案時列出自己所有的卡），勾選「也顯示其他專案的卡和別人的公開卡」才會列出其他卡。張數可以直接輸入或按 − ＋，改完按一次「儲存牌組卡牌」只送一次請求；有未儲存的變更時，關閉視窗前會先詢問。
- 登入後的「卡牌與牌組」頁預設只顯示自己的卡牌和牌組，勾選「也顯示別人的公開範例」才會列出示範作品；訪客照常看到公開範例。
- 靈感畫布：多畫布管理、概念節點、便利貼、文字編輯、拖曳、方向鍵移動、節點連線、刪除、PNG 匯出。新節點放在畫面上第一個空位，不會疊在別的節點上；節點會跟著文字長高（字多時把正下方的節點往下推），文字不會被截斷；畫布至少 690 × 430，放不下時自動變大（API 接受 0–10000 的座標）。刪除節點後可以按「復原」或 Ctrl+Z 把節點和它的連線放回來。
- 手機優先的響應式介面，支援手機、平板與桌機；按 `/` 聚焦搜尋。
- 首頁不放宣傳橫幅與宣傳卡片，直接顯示公開分類與畫布；訪客也看得到「＋ 新建畫布」（會先帶去登入）。
- 右上角可切換淺色／深色模式，選擇會保存在本機瀏覽器；首次開啟時跟隨系統設定。每頁 `<head>` 先載入不延遲的 `js/theme-boot.js`，在第一次繪製前套用主題，切換頁面時不會先閃一下白色（CSP 只允許同源腳本，所以不用行內 script）。

畫布操作：點選起點節點後按「連線」，再點選終點；拖曳節點頂部移動（拖到畫框左右邊緣會跟著捲動）。選取節點後可使用方向鍵移動，按 Delete 刪除；在文字框裡按 Esc 會回到節點本身。

工具箱作品透過 API 儲存在 SQLite，登入後可在同一伺服器的不同裝置管理；公開示範作品由伺服器提供。畫布與牌組儲存使用 `updated_at` 防止舊分頁覆蓋新資料。示範帳號的作品會在登出或 Session 過期時一併刪除。瀏覽器本機儲存僅用於介面偏好，不保存作品。畫布是自製的概念圖編輯器，沒有串接 Canva 服務。

## 檔案

- `web目錄/index.html`：設計工具箱首頁結構；`web目錄/js/app.js`：工具箱互動與 API 串接。
- `web目錄/css/style.css`：工具箱首頁的視覺與響應式樣式；`web目錄/css/w04.css`：版面變數、手機優先樣式、深色模式與全寬 Header。
- `web目錄/preview.html`、`web目錄/css/preview.css`、`web目錄/js/preview.js`：手機版預覽（兩個頁面 Header 的「手機預覽」會在新分頁開啟）；用 iframe 以裝置實際寬度載入真實頁面，可切換頁面、裝置（iPhone SE／iPhone 15／Android／iPad mini／筆電）、橫向，或手機、平板、筆電三種並排；設定會寫進網址，方便分享同一個預覽。頁面清單包含工具箱、設計工作室（總覽、我的專案、設計者展示頁、登入、帳號）、專案工作區（登入後列出最近的 5 個專案）和展示頁（我的展示頁、示範工作室）；只會載入清單裡的頁面。
- `web目錄/studio.html`、`web目錄/css/studio.css`、`web目錄/js/studio.js`：設計工作室的版面與畫面切換；`web目錄/trading.html`：舊網址轉址。
- `web目錄/showcase.html`、`web目錄/css/showcase.css`、`web目錄/js/showcase.js`：設計者展示頁（總覽／專案／作品分頁、自我介紹）；`web目錄/js/designers.js`：工作室裡的設計者列表。
- `web目錄/js/projects.js`：我的專案（建立、編輯、刪除）；`web目錄/js/project-detail.js`：專案工作區（左側欄、一鍵切換階段、歷程與任務看板）；`web目錄/js/course-progress.js`：專案總覽與表單檢查。
- `web目錄/js/api.js`：所有 API 請求共用的逾時、錯誤與 JSON 處理；`web目錄/js/theme.js`：色彩模式切換與偏好保存。
- `web目錄/css/account.css`、`web目錄/js/account-menu.js`：兩頁共用的右上角登入／帳號選單。
- `web目錄/js/auth.js`：讀取 `api/auth/me` 的登入狀態、CSRF Token、登入登出；`web目錄/js/login.js`：登入畫面。
- `web目錄/js/member.js`：會員導覽、帳號與隱私；`web目錄/js/dom.js`：共用 DOM 工具。
- `web目錄/js/toast.js`：工作區共用的底部訊息（可附「復原」按鈕）；`web目錄/js/export-data.js`：「下載我的資料」，從現有讀取 API 組成 JSON 檔（含試玩紀錄；附件只列名稱，檔案本身在「匯出專案」的 ZIP 裡）。
- `web目錄/js/sidebar-resize.js`：拖拉調整左側欄寬度（工具箱、工作室、工作區共用）；`web目錄/js/theme-boot.js` 在第一次繪製前套用記住的寬度。
- `web目錄/css/labs.css`：表單與帳號資訊元件樣式。
- `project_api.py`：設計專案與會員 API（SQLite）；`course_api.py`：公開統計、表單檢查與 Cookie API；`showcase_api.py`：設計者展示頁 API。
- `files_api.py`：任務附件（上傳、下載、刪除）；`playtest_api.py`：試玩紀錄；`export_api.py`：匯出專案（ZIP／Markdown／JSON）；`work_api.py`：畫布、卡牌與牌組。
- 舊資料庫會在啟動時自動升級：任務加上描述、網址與試玩來源欄位，作品加上所屬專案，卡牌資料表改成可自訂類型並加上效果與屬性（原本的卡牌和牌組內容都保留）。
- `db.py`：所有 API 共用的資料庫連線（`open_database`）與版本時間（`now_iso`）。
- `project_models.py`（請求格式與欄位規則）、`project_schema.py`（資料表、升級、示範資料）、`project_store.py`（查詢與寫入）：`project_api.py` 拆出來的部分；`work_schema.py`：畫布、卡牌、牌組的資料表與示範作品。
- `auth_api.py`：登入、Session、CSRF 與 Google OAuth。
- 正式網站不提供 `/docs`、`/redoc`、`/openapi.json`；從 `http://` 開啟課程網站時，`js/theme-boot.js` 會轉到 `https://`（localhost 不受影響）。
- `server.py`：讀取 `.env`、註冊 API，並提供靜態網站，支援子路徑部署的相對資源路徑。

語法檢查：`npm run check`。

## 測試

瀏覽器測試預設使用已安裝的 Google Chrome（headless），在獨立瀏覽器環境中執行，不會更動你的日常瀏覽器資料。若使用 Edge，可設定 `$env:BROWSER_CHANNEL='msedge'`。

```powershell
npm install --no-save --package-lock=false playwright
npm run check
# API 與資料庫整合測試
npm test
# 設計工作室：舊網址轉址、專案 CRUD（建立後直接進工作區）、公開與展示頁、登入後導向、工作區側欄／一鍵切換階段／歷程、自動儲存與衝突選擇、階段任務、手機版；自行啟動 17878 埠與獨立測試資料庫
npm run test:studio
# 登入、會員功能與個人資料操作；自行啟動 17879 埠與獨立測試資料庫，不受個人 .env 影響
npm run test:auth
# 設計工具箱首頁：自動啟動 17880 埠與獨立暫存資料庫
node tests/prototype.cjs
```

工具箱首頁測試涵蓋公開作品載入、登入、專案卡片與篩選、畫布與節點保存（新節點不重疊、刪除後復原）、卡牌（自訂類型、效果、屬性）／牌組管理（預設只列同專案的卡、輸入張數後一次儲存）、SQLite 讀回及手機版溢位檢查。`tests/test_project_extras.py` 檢查任務描述與網址、附件（類型、大小、權限、復原、刪除專案與示範登出時清除）、試玩紀錄與轉成任務、作品所屬專案與卡牌細節、三種匯出格式，以及舊資料庫升級。設計工作室測試另外檢查切換階段的提醒（帶過去、留著、回到上一階段）和刪除任務後復原；登入測試檢查收合的課程練習、示範身分登出提醒與資料下載。截圖與結果會寫入 `test-results/`。

`PLAYGROUND_DB` 環境變數可指定不同 SQLite 檔案；測試自動使用暫存檔，避免混入實際資料。

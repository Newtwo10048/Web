# Web Programming實作教學

> **課程定位**：Web Programming · 12週漸進式實作
> **教學理念**：讓AI輔助你【學會了】，不是【學廢了】
> **完成後你會有**：一個公開網址上跑得起來的Web App，一個乾淨的GitHub repo，以及一套「用AI協作開發前端」的完整流程經驗。

---


## 環境準備（若PC Room測試成功，可略過）

* 以下項目需要**管理員權限**，請在課程開始前完成。學生端的所有步驟都在Users權限下可完成。
* 建議學生準備好Win11或Ubuntu，可用電腦教室遠端桌面連線，課程掌控度更高。

### 電腦教室預裝軟體

| 軟體 | 版本 | 安裝方式 | 備註 |
|---|---|---|---|
| VSCode | 最新 | System Installer | 需admin |
| Git for Windows | 2.4x | 預設安裝 | 含Git Credential Manager |
| Node.js LTS | 22.x | MSI，選「Add to PATH」 | 需admin |
| Google Chrome / Edge | 最新 | — | 用於開發者工具 |

> **若無法預裝Node.js**：學生可用Users權限自行安裝（見「Plan B」），但會多花15分鐘。建議還是預裝。

# W01 — 環境與Git

## 架構說明

在寫任何一行程式碼之前，先理解你即將使用的三個工具各自負責什麼：

```
┌────────────┐   寫程式    ┌────────────┐   版本記錄   ┌────────────┐
│  VSCode    │ ─────────> │   專案資料夾 │ ─────────> │    Git     │
│  (編輯器)   │            │  (你的電腦)  │            │  (本機歷史) │
└────────────┘            └─────┬──────┘            └─────┬──────┘
                                │                          │ push
                          ┌─────▼──────┐            ┌─────▼──────┐
                          │  Node.js   │            │   GitHub   │
                          │ (執行環境)  │            │  (雲端備份) │
                          └────────────┘            └────────────┘
```

| 工具 | 它做什麼 | 沒有它會怎樣 |
|---|---|---|
| VSCode | 寫程式、看錯誤、跑終端機 | 用記事本寫也行，但你會很痛苦 |
| Node.js | 讓JavaScript能在瀏覽器外執行 | 無法使用Vite、npm等現代工具 |
| Git | 記錄每次修改，可以回到過去 | 改壞了就回不去了 |
| GitHub | 把Git歷史備份到雲端 | 電腦壞了作業就沒了 |

## 動手做

### 1.1 確認環境

開啟VSCode → 上方選單 `Terminal` → `New Terminal`（或按 `` Ctrl+` ``）

終端機視窗會出現在下方。輸入：

```powershell
node --version
npm --version
git --version
```

**預期輸出**（版本號可能略有不同）：
```
v22.14.0
10.9.2
git version 2.47.1.windows.1
```

三個都有版本號 → 直接跳到 1.3
有任何一個顯示「不是內部或外部命令」 → 看 1.2

### 1.2 Plan B：Users權限自行安裝Node.js

如果`node --version`失敗，用這個方法在**不需要管理員權限**的情況下安裝：

```powershell
# 1. 建立個人工具資料夾
mkdir "$env:LOCALAPPDATA\tools"
cd "$env:LOCALAPPDATA\tools"

# 2. 下載Node.js的zip版（不是msi，msi要admin）
$url = "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip"
Invoke-WebRequest -Uri $url -OutFile node.zip

# 3. 解壓縮
Expand-Archive node.zip -DestinationPath .
Rename-Item node-v22.14.0-win-x64 node

# 4. 加入「使用者」層級的PATH（不影響其他人，不需admin）
$nodePath = "$env:LOCALAPPDATA\tools\node"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
[Environment]::SetEnvironmentVariable("Path", "$userPath;$nodePath", "User")
```

**關掉VSCode再重開**（PATH變更要重開才生效），然後重新測試`node --version`。

> **教學重點**：為什麼zip可以、msi不行？
> msi安裝程式預設寫入`C:\Program Files`，那是系統目錄，Users權限碰不得。
> zip解壓到你自己的`AppData\Local`，那是你的個人空間，完全不需要特殊權限。
> **理解權限邊界在哪，比記住指令更重要。**

### 1.3 設定Git身分

```powershell
git config --global user.name "你的姓名"
git config --global user.email "你的email@school.edu.tw"

# 確認設定成功
git config --global --list
```

> Git用這組資料標記「是誰做了這次修改」，跟GitHub帳號無關但建議一致。

### 1.4 建立專案資料夾

```powershell
# 建在你的個人文件夾（Users權限完全沒問題）
mkdir "$env:USERPROFILE\code\webui-lab"
cd "$env:USERPROFILE\code\webui-lab"
code -r .
```

> `code -r .` 的意思是「在目前視窗開啟這個資料夾」。

### 1.5 初始化Git

```powershell
git init
git branch -M main
```

### 1.6 先寫`.gitignore`（順序很重要）

在VSCode左側檔案列表按「新增檔案」圖示，建立`.gitignore`：

```gitignore
# 依賴套件 —— 這個資料夾會有上萬個檔案，絕不能進git
node_modules/

# 建置產物
dist/
build/

# 環境變數與密鑰
.env
.env.local
.env.*.local

# 編輯器與系統
.vscode/
.DS_Store
Thumbs.db

# 日誌
*.log
npm-debug.log*
```

> **⚠️ 為什麼要先寫`.gitignore`再寫程式？**
>
> `node_modules`動輒上萬個檔案、數百MB。一旦不小心commit進去，
> 它**永遠留在git歷史裡**——就算之後刪掉，repo體積也回不去了。
>
> **規則：`.gitignore`永遠是專案的第一個檔案。**

### 1.7 建立README.md

```markdown
# WebUI Lab

Web Programming課程實作專案。

## 學號
B11012345
```

### 建立index.html

VSCode: ! + TAB 就會產生HTML框架程式碼

Ctrl + ~ 在VSCode叫出terminal (default: powershell)

```powershell
# y同意安裝http-server
npx.cmd http-server . -p 7777 -a 0.0.0.0
```

http://127.0.0.1:7777/

http://<ip>:7777/

### 1.8 第一次commit

```powershell
git add .gitignore README.md index.html
git commit -m "0: initialize project"
```
#### git add all files 
```powershell
git add .
```

### 1.9 推上GitHub

1. 到 [github.com](https://github.com) 註冊/登入
2. 右上角 `+` → `New repository`
3. Repository name填 `webui-lab`
4. **選Public**（之後要用GitHub Pages當備援部署）
5. **不要**勾選任何初始化選項（README、gitignore、license都不要勾）
6. 建立後複製指令：

```powershell
git remote add origin https://github.com/你的帳號/webui-lab.git
git push -u origin main
```

第一次push會跳出瀏覽器要你登入GitHub授權（Git Credential Manager處理，不需要admin）。

## ✅ W01檢查點

- [ ] `node --version`、`npm --version`、`git --version`都有輸出
- [ ] 專案資料夾建在`code`下，VSCode能開啟
- [ ] `.gitignore`是第一個建立的檔案
- [ ] `git log --oneline`看得到你的第一個commit
- [ ] GitHub上看得到你的repo與README

## 🎯 延伸練習

1. 用`git log --oneline --graph`觀察歷史
2. 故意修改README，用`git diff`看差異，再commit
3. 查一下：`git add .` 跟 `git add -A` 有什麼差別？

## 🤝 這週怎麼問AI

```
❌ 「幫我裝Node.js」
✅ 「我在Windows 11只有Users權限，無法執行需要admin的安裝程式。
    我想安裝Node.js，請說明zip版與msi版的差異，
    以及為什麼zip版不需要管理員權限。」
```

**差別在哪**：第二種問法你會學到「權限模型」這個概念，第一種你只會拿到一串複製貼上的指令。

## 心得
- 了解github開發環境與社群運作概念
- AI coding建立基礎專案：create a basic web ui repo so that I can push to github later. start from index.html and README.md with .gitignore for web app.
- 不須強記git commands，AI可協助： commit "W01: Basic Web UI" and push to https://github.com/<user>/webui.git

---

# W02 — Web UI and HTML

根據專案需求思考畫面設計 ()

> Prompt: 
> Use open webui style (like chatgpt) to redesign my web framework. Use the simplest HTML and CSS so that I can understand easily.
> 
> Prompt: 
> Split css from html and store in ./css so that I can keep each code file concise.

## Topics: semantic HTML tags
> 了解以下tags用法

### index.html 使用的語意化標籤

| 標籤 | 位置 | 初學者理解 |
|---|---|---|
| `<aside>` | [index.html](index.html#L11) | 主要內容旁邊的輔助內容，例如側邊欄。 |
| `<main>` | [index.html](index.html#L31) | 頁面的主要內容，一個頁面通常只使用一次。 |
| `<header>` | [index.html](index.html#L32) | 頁面或區塊的頂部內容，例如標題或選單。 |
| `<section>` | [index.html](index.html#L38) | 一個有主題的內容區塊，這裡是聊天區域。 |
| `<h1>` | [index.html](index.html#L40) | 頁面最重要的標題。 |
| `<p>` | [index.html](index.html#L41) | 一段文字或說明。 |
| `<form>` | [index.html](index.html#L61) | 使用者輸入資料的表單。 |
| `<textarea>` | [index.html](index.html#L62) | 可以輸入多行文字的欄位。 |
| `<button>` | [index.html](index.html#L13) | 可以操作的按鈕，例如新增聊天或送出訊息。 |
| `<a>` | [index.html](index.html#L21-L23) | 超連結，用來前往其他位置或頁面。 |
| `<strong>` | [index.html](index.html#L27) | 表示重要文字，通常會以粗體顯示。 |
| `<small>` | [index.html](index.html#L27) | 表示較次要或補充性的文字。 |

### 沒有特殊語意的標籤

- `<div>`：通用區塊容器，本身沒有特殊含義。
- `<span>`：行內容器，本身沒有特殊含義。

目前頁面沒有使用 `<nav>`。如果要明確表示側邊欄是網站導覽，可以將導覽按鈕放進 `<nav>` 裡。

### 為什麼要使用語意化標籤？

語意化標籤可以讓瀏覽器、搜尋引擎和螢幕閱讀器理解每個區域的用途。

例如：
- `<main>` 表示主要內容。
- `<aside>` 表示側邊內容。
- `<nav>` 表示導覽。
- `<form>` 表示表單。
- `<footer>`

即使不看 CSS，也能大致理解 HTML 的結構。

### Project Milestone

#### Problem
我要解決什麼問題？

#### Target Users
誰會使用？

#### Core Features
- 
- 
- 

#### Data
需要哪些資料？

#### External API
是否需要API？

#### Security / Privacy
可能有哪些風險？

#### MVP
如果只剩4週，我最少要完成哪些功能？

## W02 Learning Log


### AI Concept Question

```text
為什麼不應該整個網站全部用<div>？
請比較：
<div>
<section>
<article>
<nav>
<main>

用實際網頁例子解釋。
```

---

# W03 — 從本機開發到公開部署

> **階段**：學生已完成網站demo，「**讓作品上線、公開存取**」
> **目標**：支援https，以便公開服務，或支援Line bot

---

## 📋 大綱

| 階段 | 內容 | 時間估計 |
|------|------|----------|
| Part 1 | ASGI 概念 & uvicorn 啟動靜態網站 | ~25 min |
| Part 2 | IIS URL Rewrite 反向代理設定 | ~20 min |
| Part 3 | 學生實作 & 驗收 | ~15 min |

---

## Part 1：用 uvicorn 啟動你的靜態網站

### 1.1 什麼是 ASGI？

| 比較項目 | WSGI (傳統) | ASGI (新一代) |
|----------|-------------|---------------|
| 全稱 | Web Server Gateway Interface | **Asynchronous** Server Gateway Interface |
| 特性 | 同步、一個請求佔一個 thread | 非同步、支援高併發 |
| 支援協定 | HTTP only | HTTP + **WebSocket** |
| 代表框架 | Flask, Django (傳統) | FastAPI, Starlette, Django 4+ |

> 💡 **白話說**：ASGI 就是 Python Web 應用程式與伺服器之間的「溝通規格」，uvicorn 是實作這個規格的高效能伺服器。

### 1.2 為什麼選 uvicorn？

- ⚡ 基於 `uvloop` + `httptools`，效能極佳
- 🔄 支援 `--reload` 熱重載，開發超方便
- 📦 安裝簡單，一行指令搞定
- 🎯 搭配 FastAPI / Starlette 的 `StaticFiles`，直接服務 HTML/CSS/JS

### 1.3 環境安裝

```bash
# 建議使用 pip（學生機已有 Python 3.10+）
pip install fastapi uvicorn aiofiles
```

### 1.4 專案目錄結構

假設學生的網站雛形放在 `site/` 資料夾中：

```
my_project/
├── server.py # 進入點（啟動用）
└── site/ # ← 學生的網站雛形（HTML5 + CSS3 + JS）
├── index.html
├── css/
│ └── style.css
├── js/
│ └── app.js
└── images/
└── ...
```

### 1.5 撰寫 `server.py`（最精簡版本）

```python
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

app = FastAPI()

# 關鍵：html=True 讓它自動找 index.html
app.mount("/", StaticFiles(directory="site", html=True), name="site")
```

> ✅ `html=True` 的效果：
> - 訪問 `/` → 自動回傳 `site/index.html`
> - 訪問 `/about` → 自動回傳 `site/about.html`
> - 不用為每個頁面手動寫路由！

### 1.6 啟動伺服器

```bash
# 開發模式（含熱重載）
uvicorn server:app --reload --host 0.0.0.0 --port 7777
```

| 參數 | 說明 |
|------|------|
| `server:app` | `server.py` 檔案中的 `app` 物件 |
| `--reload` | 程式碼修改後自動重啟（開發用） |
| `--host 0.0.0.0` | ⚠️ 綁定所有網路介面，讓外部可連入 |
| `--port 7777` | 指定 port 為 **7777** |

### 1.7 驗證

啟動後，學生可以在瀏覽器打開：

```
http://localhost:7777/
```

看到自己的網站就代表成功 🎉

> ⚠️ 此時其他人可以透過 `http://<你的IP>:7777/` 存取，但這是 **HTTP** 且 port 不標準，不適合公開展示。

---

## Part 2：IIS URL Rewrite — 反向代理讓作品公開上線

### 2.1 目標架構

```
┌──────────────────────────────────┐
│ IIS (Windows Server) │
使用者瀏覽器 │ HTTPS :443 (SSL 憑證) │
│ │ │
│ HTTPS 請求 │ URL Rewrite Rules: │
▼ │ │
https://demo…/A11234567 │ /A11234567/* → http://IP:7777/ │
│ /B22345678/* → http://IP:7777/ │
│ /C33456789/* → http://IP:7777/ │
│ ... │
└──────────┬───────────────────────┘
│ HTTP (內部反向代理)
▼
┌──────────────────────┐
│ 學生的 uvicorn :7777 │
│ (各自的電腦/VM) │
└──────────────────────┘
```

**效果**：
- 對外：`https://demo…/<student_no>` （HTTPS、好記、專業）
- 對內：`http://<student_IP>:7777/` （uvicorn 原始服務）

### 2.2 IIS 必要模組（老師已在伺服器安裝）

| 模組 | 用途 |
|------|------|
| **URL Rewrite Module 2.0+** | URL 規則比對與重寫 |
| **Application Request Routing (ARR) 3.0+** | 反向代理轉發能力 |
| **SSL 憑證** | 提供 HTTPS 加密連線 |

### 2.3 啟用 ARR Proxy（伺服器層級，只需做一次。老師已在伺服器安裝）

1. 開啟 **IIS Manager**
2. 點擊最上層 **Server 節點**
3. 雙擊 **Application Request Routing Cache**
4. 右側 Actions → **Server Proxy Settings**
5. ✅ 勾選 **Enable proxy**
6. 套用 (Apply)

### 2.4 URL Rewrite 規則設定

在 IIS 網站根目錄的 `web.config` 中加入規則：參考 `web03_iis_url_rewrite_uvicorn.md`

### 2.5 批次產生規則（Python 輔助腳本）

如果學生人數多，可用腳本自動產生：

```python
# generate_rules.py
students = {
"A11234567": "192.168.x.101",
"B22345678": "192.168.x.102",
"C33456789": "192.168.x.103",
# ... 從名單匯入
}

for sid, ip in students.items():
print(f'''
<rule name="Student_{sid}" stopProcessing="true">
<match url="^{sid}(/.*)?$" />
<action type="Rewrite" url="http://{ip}:7777/{{R:1}}" />
</rule>''')
```

```bash
python generate_rules.py > rules_fragment.xml
# 再貼入 web.config 的 <rules> 區塊內
```

### 2.6 HTTPS (SSL Offloading)

```
瀏覽器 ←── HTTPS (加密) ──→ IIS ←── HTTP (明文) ──→ uvicorn
```

- IIS 負責 SSL 終結（SSL Offloading / SSL Termination）
- 內部轉發到 uvicorn 用 HTTP 即可，**不需要**學生自己處理憑證
- 學生的作品自動享有 HTTPS 🔒

---

## Part 3：學生實作步驟 Checklist
- 有修DBS課程學生，在上課使用FastAPI建立好Web Homepage和API服務，可以略過以下步驟。
- 只有修Web Programming課程學生，可以直接執行：
```powershell
npx.cmd http-server . -p 7777 -a 0.0.0.0
```

### 若要用FastAPI架站，學生需要做的事（約 15 分鐘）

- [ ] **Step 1**：確認 Python 環境，安裝套件
```bash
pip install fastapi uvicorn aiofiles
```

- [ ] **Step 2**：在專案根目錄建立 `server.py`
```python
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

app = FastAPI()
app.mount("/", StaticFiles(directory="web目錄", html=True), name="site")
```

- [ ] **Step 3**：啟動 uvicorn
```bash
uvicorn server:app --host 0.0.0.0 --port 7777
```

- [ ] **Step 4**：本機測試 → 開瀏覽器訪問 `http://localhost:7777/`

- [ ] **Step 5**：回報 IP 給老師（老師設定 IIS 規則）

- [ ] **Step 6**：公開測試 → 訪問 `https://demo…/<你的學號>`，確認作品上線 🎉

### 老師需要做的事

- [ ] 收集學生 IP 對照表（學號 ↔ IP）
- [ ] 更新 IIS `web.config` 中的 Rewrite Rules
- [ ] 確認 ARR Proxy 已啟用
- [ ] 逐一或抽樣測試 `https://demo…/<student_no>`

---

## 🔧 常見問題排除

### Q1：瀏覽器顯示 502 / 503 錯誤
- ✅ 確認學生的 uvicorn 正在執行中
- ✅ 確認 port 是 **7777** 沒打錯
- ✅ 確認 `--host 0.0.0.0`（不是預設的 127.0.0.1）
- ✅ 確認 Windows 防火牆允許 port 7777 的 inbound 連線

### Q2：CSS / JS / 圖片載入失敗 (404)
- ✅ 檢查 HTML 中的路徑是否為**相對路徑**
```html
<!-- ✅ 正確：相對路徑 -->
<link rel="stylesheet" href="css/style.css">
<script src="js/app.js"></script>

<!-- ❌ 錯誤：絕對路徑會跑到根目錄 -->
<link rel="stylesheet" href="/css/style.css">
```
- 💡 因為透過子目錄（`/<student_no>/`）存取，絕對路徑 `/css/...` 會指向 IIS 根目錄而非學生的 uvicorn

### Q3：uvicorn 啟動後終端機關掉就斷了
- 先不管，課堂上保持終端機開著即可
- 進階：可用 `nohup` (Linux) 或 Windows 背景執行，但不在本節範圍

### Q4：多個學生同一台電腦？
- 各自使用不同 port（7777, 7778, 7779...）
- IIS 規則也對應到各自的 port

---

## 📖 觀念小結

| 你學到了什麼 | 對應的業界實務 |
|-------------|---------------|
| uvicorn 啟動靜態網站 | ASGI 伺服器部署 |
| `--host 0.0.0.0` | 伺服器綁定與網路存取 |
| IIS URL Rewrite | 反向代理 (Reverse Proxy) |
| HTTPS via IIS | SSL Termination / Offloading |
| 學號對應子路徑 | 多租戶架構 (Multi-tenancy) 概念 |

> 🎓 **這就是你第一次把自己寫的網站「部署上線」的完整流程！**
> 未來你可能會用 Nginx、Cloudflare、Docker、Kubernetes 做類似的事，但核心觀念都一樣：
> **「寫好的東西 → 用伺服器跑起來 → 透過反向代理讓全世界看到」**

---

## 📚 延伸閱讀（有興趣自行探索）

- [Uvicorn 官方文件](https://www.uvicorn.org/)
- [FastAPI 靜態檔案](https://fastapi.tiangolo.com/tutorial/static-files/)
- [IIS URL Rewrite Module](https://www.iis.net/downloads/microsoft/url-rewrite)
- [Application Request Routing (ARR)](https://www.iis.net/downloads/microsoft/application-request-routing)


# W04 — CSS版面與RWD

> **課程定位**:Web Programming · 第4週 · 前端進化起點
> **前情提要**:W01建好環境與Git,W02做出靜態頁面,W03部署上線
> **本週完成後你會有**:一個在手機、平板、桌機都不跑版的UI,以及一套可重用的設計系統。但請遵循**mobile first**設計原則。

---

## This Week at a Glance

| Phase | Content | Use case & scenario |
|------|---------|--------------------|
| Part 1 | Box model, Flexbox, and Grid responsibilities | A product dashboard with a sidebar, top bar, and content cards; you need to decide which layout system controls each layer |
| Part 2 | CSS variables design system + dark mode | A SaaS landing page or admin panel that must keep branding consistent across buttons, cards, backgrounds, and theme switching |
| Part 3 | RWD breakpoints and responsive validation | A web app used on phone, tablet, and desktop, where the layout must adapt without breaking reading flow or interaction |

---

## Page Layout

```text
┌────────────────────────────────────────────────────────────────────────┐
│ Header (full width, top layer)                                         │
├────────────────────────────────────────────────────────────────────────┤
│ ┌────────────────────┐ ┌──────────────────────────────────────────────┐│
│ │ Sidebar            │ │ Main content area                            ││
│ │ (navigation)       │ │ - content                                    ││
│ │                    │ │ - cards                                      ││
│ │                    │ │ - layout                                     ││
│ └────────────────────┘ └──────────────────────────────────────────────┘│
├────────────────────────────────────────────────────────────────────────┤
│ Footer                                                                 │
└────────────────────────────────────────────────────────────────────────┘
```

| Scenario | Use | Why |
|---|---|---|
| Page structure (sidebar + main area) | **Grid** | Two-dimensional layout with fixed columns; `grid-template-columns: 260px 1fr` solves it in one line |
| A row of buttons, icons, and text | **Flex** | One-dimensional arrangement; alignment and spacing are very intuitive |
| Card list wrapping automatically | **Grid** with `auto-fill` + `minmax()` | Adapts without writing multiple media queries |
| Fine-tuning element position | `gap` / `position` | ⚠️ Avoid forcing layouts with `margin` |

---

## AI Coding
> 遵循**mobile first**設計原則，手機、平板、桌機都不跑版。
> 根據以上page layout與CSS學習項目，修改index與css，盡量結構清楚。例如可以多個 .css files負責不同區塊呈現。click互動行為可以規畫於./js/app.js或其他適合名稱的.js files。盡量保持index.html結構清楚簡單易懂。
> Header (WKE教務系統，登入靠右)；Sidebar (讀取json\teacher_ops.json)；Main先設計模擬卡片對應Sidebar預設的dashboard內容，請於json/產生 .json file對應card呈現。原來open webui sample內容都可以清除。
> 不須執行npx，我已經用fastapi架站，於 `https://demo.wke.csie.ncnu.edu.tw/s115999999/`可以測試

### 問題
> Sidebar由items對應功能列表並未出現。預設選在Sidebar::dashboard也沒有顯示內容範例於Main。後續都不須run npx，我已經用fastapi架站。

使用 <base href="/s115999999/"> 正確組合 FastAPI 路徑：
/s115999999/json/teacher_ops.json
/s115999999/json/dashboard_cards.json

### FastAPI
```
app.mount(
    "/",
    HtmlCssOnlyStaticFiles(directory=public_directory, html=True),
    name="public",
)
```
> 擴大允許 ./js/*, ./json/*, *.svg

```
class HtmlCssOnlyStaticFiles(StaticFiles):
    """只提供允許的前端靜態資源，拒絕其他公開檔案類型。

    目錄本身仍會交給 Starlette 處理，這樣根目錄可以透過 html=True
    找到 index.html；實際檔案則必須符合副檔名或目錄白名單。
    """

    allowed_extensions = {".css", ".html", ".svg"}
    allowed_directories = {"js", "json"}

```

## 學習心得
- 

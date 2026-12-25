# Flower Knight Girl Desktop

フラワーナイトガール（DMM 版 `flower-x`）的獨立桌面視窗，以 Electron 製作。

在瀏覽器裡玩的時候，只要切到別的分頁、把視窗縮小或被其他視窗蓋住，遊戲就會被降速甚至停住。這個程式把遊戲放進專用視窗，並關掉 Chromium 的背景節流，**一邊看其他網頁、一邊掛著遊戲也不會凍結**。

## 主要功能

### 🖥️ 使用其他網頁時不會凍結畫面

瀏覽器為了省電，會對「看不到」的分頁降低計時器頻率、停止繪製；Windows 的視窗遮蔽偵測也會讓被蓋住的視窗停止繪圖。對需要持續運作的遊戲來說，結果就是戰鬥卡住、BGM 中斷、切回來時畫面凍結。

本程式把這些機制全部關掉：

- 遊戲視窗設定 `backgroundThrottling: false`，Page Visibility 一直維持 `visible`，遊戲不會察覺自己在背景。
- 啟動參數 `disable-renderer-backgrounding`、`disable-background-timer-throttling`、`disable-backgrounding-occluded-windows`，並停用 `CalculateNativeWinOcclusion`、`IntensiveWakeUpThrottling`。
- 視窗**被其他視窗蓋住、最小化**時，遊戲仍持續運作與繪製，可以放心切去瀏覽器查資料、看影片。
- 顯示卡忙碌（例如同時開其他遊戲）導致 GPU 程序重啟時，不會被降級成軟體繪製或被封鎖 WebGL，畫面通常會自行恢復。
- 遊戲本身出錯造成黑畫面或畫面停住時，工具列會出現橘色提示「遊戲畫面已停止，請按 F5 重新整理」，點一下即可恢復。

### 📖 一鍵查詢 wiki

在遊戲中按工具列的 **wiki** 按鈕或 **Ctrl+I**，會用預設瀏覽器開啟「フラワーナイトガール攻略まとめwiki」：

- 在**角色詳細資料頁、圖鑑頁、角色列表**（右側顯示的角色）時，直接開啟**該角色的圖鑑頁**。
- **服裝版本也會對應**，例如 `アサガオ(クリスマス)`、`サボテン（フォスの花嫁）`。
- wiki 頁名的全形／半形括號不一致，程式會從 wiki 的「図鑑」頁自動建立頁名索引（快取 7 天），比對時把全形／半形、空白視為相同；遇到新角色找不到時會自動重新下載索引。
- 不在上述畫面時開啟 wiki 首頁。

### 🌏 改 Cookie 繞過 DMM 鎖區（海外使用者用）

在日本以外地區連線時，DMM 會把頁面導到 `special.fanza.jp/not-available-in-your-region` 鎖區頁。

開啟選單 **登入 → 繞過 DMM 鎖區（海外使用者用）** 後，一旦被導到鎖區頁，程式會：

1. 把 `.dmm.co.jp` 的 `ckcy_remedied_check` Cookie 改成 DMM 視為「已通過地區檢查」的值（有效 30 天），並立即寫入硬碟。
2. 自動回到遊戲頁。

不需要另外安裝瀏覽器擴充功能，功能已內建在程式中。

為避免無限迴圈，改完 Cookie 後 60 秒內又被擋下時，會停止重試並跳出提示，代表 DMM 可能已更改檢查方式。

> [!WARNING]
> - 此功能**預設關閉**，在日本境內不需要開啟。
> - 只改 Cookie、不改 IP，只處理網頁層的鎖區，不保證遊戲伺服器不會另外阻擋。
> - 繞過地區限制可能違反 DMM 的使用條款，帳號有被處置的風險，請自行判斷。

## 其他功能

- **只顯示遊戲區域**（預設開啟，Ctrl+G）：隱藏 DMM 頁首、廣告、TIPS，遊戲自動縮放填滿視窗；Ctrl+1 把視窗調整成遊戲原始大小。
- **上方工具列**：回首頁、重新整理、靜音、獨立音量條、wiki、視窗置頂。
- **記住 DMM 帳密**並在登入頁自動填入（以 Windows 帳戶加密存放在本機）。
- **右鍵選單**：複製／另存圖片、複製／另存遊戲畫面截圖（只截遊戲區塊）、上一頁／下一頁等。
- **更新提醒**：啟動時會在背景比對本 repo 的最新 Release，有新版本才跳出提醒，不會強制更新；勾選「不再提醒這個版本」後，同一版本就不會再出現，有更新的版本時才會再提醒。可在選單「關於 → 啟動時自動檢查更新」關閉，也可以隨時用「關於 → 檢查更新…」手動檢查。

## 快捷鍵

| 按鍵 | 功能 |
| --- | --- |
| F5 / Ctrl+F5 | 重新整理 / 強制重新整理 |
| Ctrl+I | 查詢 wiki |
| Ctrl+G | 只顯示遊戲區域 |
| Ctrl+1 | 視窗調整為遊戲原始大小 |
| Ctrl+↑ / Ctrl+↓ | 音量 ±5% |
| Ctrl+M | 靜音 |
| Ctrl+T | 視窗置頂 |
| Ctrl+B | 顯示／隱藏工具列 |
| Ctrl+滾輪、Ctrl+= / Ctrl+- / Ctrl+0 | 縮放 / 回到 100% |
| F11 / F12 | 全螢幕 / 開發者工具 |

## 安裝與使用

### 使用打包好的版本

1. 從 [Releases](https://github.com/GornBear/flower-knight-desktop/releases) 下載壓縮檔，解壓縮到固定的位置。
2. 雙擊 `Flower Knight Girl.exe`，第一次開啟時在視窗中登入 DMM（**建議用 DMM 帳號密碼登入**，原因見[登入方式](#登入方式)）。
3.（選用）雙擊 `建立桌面捷徑.vbs` 在桌面建立捷徑。

第一次執行時 Windows 可能跳出 SmartScreen 警告（程式沒有數位簽章），請按「其他資訊 → 仍要執行」。

### 從原始碼執行

需要 [Node.js](https://nodejs.org/)。

```powershell
npm install
npm start
```

或在安裝完相依套件後雙擊 `start.vbs`（不會出現主控台視窗）。

### 打包

```powershell
npm run pack
```

產出 `dist/Flower Knight Girl Desktop/`；若有安裝 WinRAR，會另外壓成 `dist/Flower-Knight-Girl-Desktop-v<版本>.rar`。

推送修改與發佈新 Release 的完整步驟請看 [RELEASING.md](RELEASING.md)。

## 登入方式

> [!TIP]
> **建議使用 DMM 帳號（email）＋密碼登入**，並保持勾選「ログインしたままにする」（保持登入）。這樣關掉程式再開也會維持登入狀態（約一年），程式也能記住帳密並自動填入。

### 用 Google / X / LINE 登入：每次重開都要重新登入

程式支援用 Google、X（Twitter）、LINE 帳號登入 DMM，但**關掉程式後登入狀態不會保留**，下次開啟會回到 DMM 登入頁，需要重新登入一次。原因如下：

1. **DMM 不給社群帳號登入「保持登入」。** 登入頁的「ログインしたままにする」只屬於帳號密碼表單；用 Google 等社群帳號登入時，DMM 給的登入 Cookie（`login_session_id`、`INT_SESID`）是關掉瀏覽器就失效的工作階段 Cookie。在程式端延長這些 Cookie 也沒用，重開後 DMM 伺服器會直接刪掉整組登入資料。從 Chrome 搬 Cookie 過來也是一樣的結果。
2. **為了安全，程式會清除 Google / X 等網站的 Cookie。** Google 的登入 Cookie 等於**整個 Google 帳號**（Gmail、雲端硬碟、相簿…）的通行證，外洩時不需要密碼和兩步驟驗證就能登入。DMM 登入完成後就用不到它，所以程式會在回到 DMM 頁面時、以及每次啟動時，自動清除 Google、X、Apple、Facebook、LINE、Yahoo 的 Cookie 與登入資料（DMM 本身的 Cookie 不受影響）。

結果就是：每次重開程式，DMM 都會要你重新登入；而 Google 的 Cookie 已被清除，所以也要重新輸入 Google 帳密（可能還要兩步驟驗證）。

> 在 Chrome 裡感覺不到這個問題，是因為 Chrome 會一直留著 Google 的登入 Cookie（DMM 導過去就自動通過），或開啟了「繼續瀏覽上次的網頁」把工作階段 Cookie 一起還原。

### 改用 DMM 帳號密碼登入

如果你的 DMM 帳號原本只用 Google / X 登入、沒有設過密碼：

1. 在 DMM 登入頁點忘記密碼的連結（パスワード再設定），輸入 DMM 帳號註冊的 email（通常就是你 Google 帳號的 email）。
2. 依照收到的信件設定一組 DMM 密碼。
3. 回到程式，用 email＋密碼登入，並保持勾選「ログインしたままにする」。程式會詢問是否記住帳密（以 Windows 帳戶加密存放在本機），之後登入頁會自動填入。

設定密碼後，原本的 Google / X 登入仍可繼續使用，不影響帳號綁定。改用帳號密碼後，本機只會留下 DMM 的登入資料，就算外洩，影響也只限於 DMM 帳號，不會牽連 Google 帳號。

### 為了讓 Google 登入能用而做的處理

Google 會擋下內嵌在應用程式中的瀏覽器（顯示「目前無法登入帳戶 / 這個瀏覽器或應用程式可能有安全疑慮」）。程式只在 `accounts.google.com` 上偽裝成 Firefox（User-Agent、移除 `Sec-CH-UA` 標頭、隱藏 `navigator.userAgentData`）來通過這項檢查；Google 日後若更改偵測方式，Google 登入可能再次失效，這也是建議改用 DMM 帳號密碼的原因之一。

另外，Google、X 等登入頁一開啟就會自動要求通行金鑰（passkey），在 Electron 中會變成跳出「Windows 安全性：請將安全性金鑰插入 USB 連接埠」。程式會擋下這個自動要求；若你要用通行金鑰登入，在登入頁主動選擇即可。

## 資料存放位置

登入狀態、設定、加密的帳密、wiki 頁名索引、錯誤記錄（`error-log.txt`）都存在 `%APPDATA%\flower-knight-girl-desktop`。

## 注意事項

- DMM 同一帳號在不同地方（Chrome、DMM GAME PLAYER、本程式、其他電腦）登入時，會把先前的位置登出，這是 DMM 伺服器的規則。
- 本專案為非官方的個人工具，與 DMM、フラワーナイトガール官方無關。

## 授權

本專案的程式碼以 [MIT License](LICENSE) 授權。

DMM、フラワーナイトガール等名稱、商標與遊戲內容的權利屬於各自的權利人，不在本授權範圍內。

# 推送與發佈流程

這份文件說明怎麼把修改推送到 GitHub、打包並發佈新的 Release。指令都在專案根目錄的 PowerShell 執行。

## 事前準備（只需一次）

- [Node.js](https://nodejs.org/)，並在專案資料夾執行過 `npm install`
- [WinRAR](https://www.win-rar.com/)：`npm run pack` 用它壓縮 rar，沒裝的話只會產生資料夾
- [GitHub CLI](https://cli.github.com/)，並用 `gh auth login` 登入有這個 repo 權限的帳號

## 一般修改：commit 並推送

只是修改程式或文件、還不發佈新版時：

```powershell
git status
git add <修改的檔案>
git commit -m "說明這次改了什麼"
git push
```

- `dist/`、`node_modules/`、捷徑檔，以及 `.gitignore` 裡列出的本機檔案（`start-debug.vbs` 等）都不會被加入。
- 推送到 `main` 不會影響使用者，要發佈 Release 之後，使用者的程式才會提醒有新版本。

## 發佈新版本

### 1. 決定版本號

版本號格式是 `主版本.次版本.修訂`：

| 這次的修改 | 要改的數字 | 例子 |
| --- | --- | --- |
| 修正問題、小調整 | 修訂 | 1.1.3 → 1.1.4 |
| 新增功能 | 次版本 | 1.1.3 → 1.2.0 |
| 大幅改版、設定不相容 | 主版本 | 1.1.3 → 2.0.0 |

> [!IMPORTANT]
> 程式的「檢查更新」是拿 Release 的 tag（例如 `v1.1.4`）和程式內的版本號（`package.json` 的 `version`）比大小。
> 兩者必須一致，而且新版本號一定要比上一版大，否則使用者不會收到提醒。

### 2. 確認修改都已 commit

```powershell
git status
```

應該顯示 `nothing to commit, working tree clean`。

### 3. 改版本號並 commit

```powershell
npm version 1.1.4 --no-git-tag-version
git add package.json package-lock.json
git commit -m "版本 1.1.4"
```

`--no-git-tag-version` 讓 npm 只改版本號，tag 留到第 6 步再打。

### 4. 打包

```powershell
npm run pack
```

完成後會產生：

- `dist\Flower Knight Girl Desktop\`：可攜式程式資料夾，可以先雙擊裡面的 `Flower Knight Girl.exe` 試跑一下
- `dist\Flower Knight Girl Desktop.rar`：要上傳的壓縮檔

### 5. 把 rar 改成發佈用的檔名

GitHub 會把附檔檔名裡的空格換成點，所以改成連字號並加上版本號：

```powershell
Copy-Item "dist\Flower Knight Girl Desktop.rar" "dist\Flower-Knight-Girl-Desktop-v1.1.4.rar"
```

### 6. 推送 commit 與 tag

```powershell
git push
git tag v1.1.4
git push origin v1.1.4
```

### 7. 撰寫 Release 說明

在 `dist\release-notes.md` 寫好說明（`dist\` 不會被加入 git）。照之前的格式，分成「這次的變更」和「更新方式」兩段：

```markdown
## 修正

- **問題的簡短標題**：原本發生什麼狀況，現在改成怎樣。

## 更新方式

1. 關閉程式。
2. 下載 `Flower-Knight-Girl-Desktop-v1.1.4.rar`，解壓縮後覆蓋原本的資料夾（或解壓縮到新位置）。
3. 登入狀態與設定存在 `%APPDATA%\flower-knight-girl-desktop`，更新後不需要重新登入。

※ 如果解壓縮到新位置，請再執行一次「建立桌面捷徑.vbs」。
```

新增功能時把「修正」換成「新功能」；兩種都有就各寫一段。

### 8. 建立 Release 並上傳 rar

```powershell
gh release create v1.1.4 "dist\Flower-Knight-Girl-Desktop-v1.1.4.rar" --verify-tag --title "v1.1.4" --notes-file "dist\release-notes.md"
```

`--verify-tag` 會先確認第 6 步的 tag 已經在 GitHub 上，避免 GitHub 自己從別的 commit 建 tag。rar 約 120 MB，上傳要等一下。

### 9. 確認

```powershell
gh release view v1.1.4
gh api repos/GornBear/flower-knight-desktop/releases/latest --jq .tag_name
```

- 附檔應該是 `Flower-Knight-Girl-Desktop-v1.1.4.rar`
- 第二個指令應該顯示 `v1.1.4`，代表使用者的程式會收到這個版本的提醒

## 發佈後發現問題

- **說明寫錯**：`gh release edit v1.1.4 --notes-file "dist\release-notes.md"` 重新上傳說明即可。
- **rar 打包錯了**：修正後重新打包，用 `gh release upload v1.1.4 "dist\Flower-Knight-Girl-Desktop-v1.1.4.rar" --clobber` 覆蓋附檔。
- **程式有 bug**：不要改已發佈的 tag，修好後照上面的流程發佈下一個版本（例如 1.1.5）。已經下載舊版的使用者會收到新版提醒。

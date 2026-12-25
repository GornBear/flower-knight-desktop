const {
  app, BrowserWindow, WebContentsView, Menu, ipcMain, powerSaveBlocker, session, shell,
  safeStorage, dialog, clipboard, ClipboardItem, screen, net,
} = require('electron');
const path = require('path');
const fs = require('fs');

// 開發測試用（正常使用不需要）：FKG_DEV='{"startUrl":..,"loginOrigin":..,"saveAnswer":0}'
let DEV = {};
try { DEV = JSON.parse(process.env.FKG_DEV || '{}'); } catch {}
if (DEV.userData) app.setPath('userData', DEV.userData);

const GAME_URL = 'https://play.games.dmm.co.jp/game/flower-x';
const START_URL = DEV.startUrl || GAME_URL;
// DMM 官方登出：伺服器端登出後跳回遊戲頁（未登入會再被導向登入頁）
const LOGOUT_URL = DEV.logoutUrl ||
  'https://accounts.dmm.co.jp/service/logout/=/path=' + encodeURIComponent(GAME_URL);
const LOGIN_ORIGINS = ['https://accounts.dmm.co.jp', DEV.loginOrigin].filter(Boolean);
const PARTITION = 'persist:dmm'; // 持久化 Cookie，登入狀態會保留
const TOOLBAR_H = 36;
const ICON = path.join(__dirname, 'icon', 'app.ico');

// 讓工作列把本程式當成獨立的 App（不與其他 Electron 程式合併、使用自己的圖示）
app.setAppUserModelId('local.flower-knight-girl-desktop');

// ---- 關閉 Chromium 的背景節流 / 遮蔽偵測 ----
// 視窗被其他視窗蓋住時，Windows 的遮蔽偵測會讓 Chromium 停止繪製，這裡全部關掉。
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch(
  'disable-features',
  'CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,BackForwardCache'
);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---- 顯示卡忙碌（例如同時開其他遊戲）時不要放棄 GPU ----
// Chromium 預設：GPU 工作卡太久 → watchdog 結束 GPU 程序；重啟約 3~4 次後改用軟體繪製（不支援 WebGL），
// 且 GPU 重設後會封鎖該網站使用 WebGL，重新整理也無效。這三項都關掉，讓 GPU 程序永遠可以重啟、遊戲自行恢復。
app.commandLine.appendSwitch('disable-gpu-watchdog');
app.commandLine.appendSwitch('disable-gpu-process-crash-limit');
app.disableDomainBlockingFor3DAPIs();

// ---- 設定（視窗位置、音量等）----
const DEFAULTS = {
  width: 1200, height: 760 + TOOLBAR_H, maximized: false,
  alwaysOnTop: false, muted: false, volume: 100, showToolbar: true,
  loginAutofill: true, loginKeepAlive: true, loginNeverAsk: false,
  gameOnly: true,
  regionBypass: false,
  updateCheckOnStart: true, // 啟動時自動檢查更新
  updateSkipVersion: '', // 使用者勾選「不再提醒」的版本
};
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
let state = { ...DEFAULTS };
function loadState() {
  try {
    state = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) };
  } catch {
    state = { ...DEFAULTS };
  }
}
let saveTimer;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(stateFile(), JSON.stringify(state)); } catch {}
  }, 300);
}

let mainWin = null;
let game = null; // 遊戲的 webContents
const gain = () => state.volume / 100;

// 去掉 UA 裡的 Electron / app 名稱，看起來就是一般 Chrome
function chromeUserAgent(ua) {
  return ua.replace(/\s?Electron\/\S+/, '').replace(/\s?flower-knight-girl-desktop\/\S+/, '');
}

// Google 登入會擋「內嵌瀏覽器」（看 Sec-CH-UA 品牌、navigator.userAgentData 等），
// 只改 UA 字串不夠。在 Google 帳號頁偽裝成 Firefox（Firefox 不送 Client Hints，比較不會露餡）。
// Firefox 版號與 Chrome 大致同步，用內建 Chromium 版號推算，避免版本太舊被當成過時瀏覽器。
const GOOGLE_LOGIN_HOSTS = ['accounts.google.com'];
const isGoogleLoginHost = (host) => GOOGLE_LOGIN_HOSTS.includes(host);
const FIREFOX_VER = (parseInt(process.versions.chrome, 10) || 140) + 2;
const FIREFOX_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${FIREFOX_VER}.0) Gecko/20100101 Firefox/${FIREFOX_VER}.0`;

function setupGoogleLoginSpoof(ses) {
  ses.webRequest.onBeforeSendHeaders(
    { urls: GOOGLE_LOGIN_HOSTS.map((h) => `https://${h}/*`) },
    (details, callback) => {
      const headers = {};
      for (const [k, v] of Object.entries(details.requestHeaders)) {
        if (/^sec-ch-ua/i.test(k)) continue; // Firefox 不送 Client Hints
        headers[k] = v;
      }
      for (const k of Object.keys(headers)) if (/^user-agent$/i.test(k)) delete headers[k];
      headers['User-Agent'] = FIREFOX_UA;
      callback({ requestHeaders: headers });
    }
  );
}
// preload 在 Google 帳號頁同步取得要偽裝的 UA
ipcMain.on('fkg:google-ua', (e) => { e.returnValue = FIREFOX_UA; });

const gamePreferences = {
  partition: PARTITION,
  backgroundThrottling: false, // 關鍵：背景不節流，Page Visibility 維持 visible
  preload: path.join(__dirname, 'preload.js'),
  nodeIntegrationInSubFrames: true, // 讓 preload 也注入到遊戲 iframe
  contextIsolation: true,
  sandbox: true,
};

function setupGameContents(wc) {
  wc.setBackgroundThrottling(false);
  wc.setUserAgent(chromeUserAgent(wc.getUserAgent()));
  // 頁面用 beforeunload 阻止離開時，Electron 預設會「默默取消」重新整理/回首頁；
  // 這裡的重新整理都是使用者自己按的，直接放行
  wc.on('will-prevent-unload', (e) => e.preventDefault());

  // DMM 登入等彈出視窗：在同一個 session 內開新視窗，同樣不節流
  wc.setWindowOpenHandler(({ url }) => {
    if (!/^https?:/i.test(url)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 1120, height: 800, autoHideMenuBar: true, icon: ICON, webPreferences: gamePreferences,
      },
    };
  });
  wc.on('did-create-window', (child) => setupGameContents(child.webContents));
  wc.on('did-navigate', (_e, url) => onLoginNavigate(wc, url));
  wc.on('did-navigate', (_e, url) => onThirdPartyNavigate(url));
  wc.on('did-navigate', (_e, url) => onRegionNavigate(wc, url));
  wc.on('context-menu', (_e, params) => showContextMenu(wc, params));
}

// ---- 右鍵選單 ----
const pad2 = (n) => String(n).padStart(2, '0');
function timestampName(prefix) {
  const d = new Date();
  return `${prefix}_${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
    + `_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.png`;
}

// ---- 找出遊戲畫面（跨越多層 iframe 找到遊戲的 canvas）----
// 在每一層 frame 內執行：列出游標下的元素與依可見面積排序的候選 canvas / iframe。
// 實際頁面中，遊戲旁邊常有比遊戲還大的 iframe（新聞、橫幅），所以要逐一嘗試、找不到遊戲就換下一個。
function probeFrame(p) {
  const TAG = /^(CANVAS|IFRAME|FRAME)$/;
  const all = [...document.querySelectorAll('canvas, iframe, frame')];
  const info = (el) => {
    const b = el.getBoundingClientRect();
    const area =
      Math.max(0, Math.min(b.right, innerWidth) - Math.max(b.left, 0)) *
      Math.max(0, Math.min(b.bottom, innerHeight) - Math.max(b.top, 0));
    if (el.tagName === 'CANVAS') {
      return { n: all.indexOf(el), kind: 'canvas', x: b.left, y: b.top, w: b.width, h: b.height, area };
    }
    let index = -1;
    for (let i = 0; i < window.length; i++) {
      if (window[i] === el.contentWindow) { index = i; break; }
    }
    const cs = getComputedStyle(el);
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    return {
      n: all.indexOf(el), kind: 'iframe', index, area,
      x: b.left + el.clientLeft + pl,
      y: b.top + el.clientTop + pt,
      w: el.clientWidth - pl - (parseFloat(cs.paddingRight) || 0),
      h: el.clientHeight - pt - (parseFloat(cs.paddingBottom) || 0),
    };
  };
  const ok = (c) => c.area > 0 && (c.kind === 'canvas' ? c.w >= 300 && c.h >= 200 : c.index >= 0);
  let hit = null;
  if (p) {
    const el = document.elementsFromPoint(p.x, p.y).find((e) => TAG.test(e.tagName));
    if (el) { const c = info(el); if (ok(c)) hit = c; }
  }
  const cands = all.map(info).filter(ok).sort((a, b) => b.area - a.area).slice(0, 5);
  return { hit, cands };
}

// 標記遊戲元素；是 canvas 時往上找「跟 canvas 一樣大的外層容器」（保留遊戲自己的 DOM 疊層）
function markFrame(n) {
  const all = [...document.querySelectorAll('canvas, iframe, frame')];
  const el = all[n];
  if (!el) return false;
  let target = el;
  if (el.tagName === 'CANVAS') {
    const cb = el.getBoundingClientRect();
    const same = (b) =>
      Math.abs(b.left - cb.left) < 2 && Math.abs(b.top - cb.top) < 2 &&
      Math.abs(b.width - cb.width) < 2 && Math.abs(b.height - cb.height) < 2;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      if (same(a.getBoundingClientRect())) target = a; else break;
    }
  }
  for (const e of document.querySelectorAll('[data-fkg-game]')) {
    if (e !== target) e.removeAttribute('data-fkg-game');
  }
  target.setAttribute('data-fkg-game', '');
  return true;
}

// 在指定 frame 執行腳本，加上逾時（載入中的 frame 可能永遠不回應）
function execIn(frame, code, ms = 2000) {
  let timer;
  return Promise.race([
    frame.executeJavaScript(code),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// ---------- 查詢 wiki 圖鑑 ----------
const WIKI_URL = 'https://xn--eckq7fg8cygsa1a1je.xn--wiki-4i9hs14f.com/index.php';

// 在遊戲 frame 內執行：從 PIXI 舞台找出目前顯示的角色，回傳 { game: true, chara: { name, dress } | null }
// 1. 角色詳細頁（優先）：同一層有 Name、DressName（服裝名，例如「[クリスマス]」）、SkillsRate
// 2. 圖鑑頁：characterNameText＋dressNameText（沒有服裝時顯示「-」）
// 3. 角色列表右側的資訊面板：同一層有 SkillName，名稱在 Name（一行）或 Name2Line＋DressName（有服裝時兩行）
function findCharaName() {
  const GM = window.game && window.game.GameMain;
  if (!GM || !GM.getSharedInstance) return { game: false }; // 不是遊戲 frame
  let stage;
  try { stage = GM.getSharedInstance().getStage(); } catch { return { game: true, chara: null }; }
  const shown = (n) => n && n.visible !== false && n.worldAlpha !== 0 && n.renderable !== false;
  const txt = (n) => (n && typeof n.text === 'string' ? n.text.trim() : '');
  const child = (kids, name) => kids.find((c) => c.name === name && shown(c) && txt(c));
  let detail = null;
  let panel = null;
  const walk = (n) => {
    if (detail || !shown(n)) return;
    const kids = n.children || [];
    const has = (name) => kids.some((c) => c.name === name);
    if (has('SkillsRate') && has('DressName')) {
      const name = child(kids, 'Name');
      if (name) {
        const dress = child(kids, 'DressName');
        detail = { name: txt(name), dress: dress ? txt(dress) : '' };
        return;
      }
    }
    const zukan = child(kids, 'characterNameText');
    if (zukan) {
      const d = txt(child(kids, 'dressNameText'));
      detail = { name: txt(zukan), dress: /^[-－ー—―]*$/.test(d) ? '' : d };
      return;
    }
    if (!panel && has('SkillName')) {
      const two = child(kids, 'Name2Line');
      const one = child(kids, 'Name');
      const dress = child(kids, 'DressName');
      if (two && dress) panel = { name: txt(two), dress: txt(dress) };
      else if (one) panel = { name: txt(one), dress: '' };
      else if (two) panel = { name: txt(two), dress: '' };
    }
    // 後加入的子物件畫在上層：從上往下找，優先取最上面那個
    for (let i = kids.length - 1; i >= 0; i--) walk(kids[i]);
  };
  walk(stage);
  return { game: true, chara: detail || panel };
}

// wiki 頁名大多是「名稱(服裝)」半形括號，但少數用全形括號（例如 サボテン（フォスの花嫁））。
// 從 wiki 的「図鑑」頁取得所有實際頁名做成索引（存在本機 7 天），比對時全形/半形、空白視為相同。
const WIKI_INDEX_URL = WIKI_URL + '?' + encodeURIComponent('図鑑');
const WIKI_INDEX_DAYS = 7;
const wikiNorm = (s) => s.normalize('NFKC').replace(/\s+/g, '');
let wikiIndex = null; // { time, map: Map(正規化頁名 → 實際頁名) }
let wikiIndexLoading = null;

function wikiIndexFile() { return path.join(app.getPath('userData'), 'wiki-index.json'); }
function buildWikiIndex(time, pages) {
  return { time, map: new Map(pages.map((p) => [wikiNorm(p), p])) };
}
async function downloadWikiIndex() {
  const res = await net.fetch(WIKI_INDEX_URL, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = await res.text();
  const pages = new Set();
  for (const m of html.matchAll(/href="[^"]*index\.php\?([^"&#=]+)"/g)) {
    try { pages.add(decodeURIComponent(m[1])); } catch {}
  }
  if (pages.size < 100) throw new Error('index too small: ' + pages.size);
  const time = Date.now();
  try { fs.writeFileSync(wikiIndexFile(), JSON.stringify({ time, pages: [...pages] })); } catch {}
  return buildWikiIndex(time, [...pages]);
}
// force：索引裡找不到時重新下載（新角色），但距離上次下載至少 1 小時
async function getWikiIndex(force = false) {
  if (!wikiIndex) {
    try {
      const j = JSON.parse(fs.readFileSync(wikiIndexFile(), 'utf8'));
      wikiIndex = buildWikiIndex(j.time, j.pages);
    } catch {}
  }
  const age = wikiIndex ? Date.now() - wikiIndex.time : Infinity;
  const stale = age > WIKI_INDEX_DAYS * 864e5 || (force && age > 3600e3);
  if (!stale) return wikiIndex;
  if (!wikiIndexLoading) {
    wikiIndexLoading = downloadWikiIndex()
      .then((idx) => (wikiIndex = idx))
      .catch((e) => { console.log('[wiki] index download failed:', e.message); return wikiIndex; })
      .finally(() => { wikiIndexLoading = null; });
  }
  return wikiIndexLoading;
}

const wikiPageUrl = (page) =>
  WIKI_URL + '?' + encodeURIComponent(page).replace(/\(/g, '%28').replace(/\)/g, '%29');

// 遊戲內名稱與 wiki 頁名不同的角色
const WIKI_ALIAS = { '団長補佐ナズナ': 'ナズナさん' };

async function wikiUrlFor(c) {
  if (!c || !c.name) return WIKI_URL;
  // 去掉包住整個服裝名的括號（「[クリスマス]」→「クリスマス」），「式典の礼装(専用)」這種保留
  const dress = (c.dress || '').trim().replace(/^[\[［【(（]\s*(.*?)\s*[\]］】)）]$/, '$1');
  const page = c.name + (dress ? `(${dress})` : '');
  // 依序嘗試：名稱(服裝) → 名稱(服裝去掉結尾括號，例如「式典の礼装(専用)」) → 名稱 → 特殊對照
  const plain = dress.replace(/\s*[(（][^()（）]*[)）]$/, '');
  const cands = [page];
  if (plain && plain !== dress) cands.push(`${c.name}(${plain})`);
  if (dress) cands.push(c.name);
  if (WIKI_ALIAS[c.name]) cands.push(WIKI_ALIAS[c.name]);
  const find = (idx) => {
    for (const p of cands) { const hit = idx && idx.map.get(wikiNorm(p)); if (hit) return hit; }
    return null;
  };
  let hit = find(await getWikiIndex());
  if (!hit) hit = find(await getWikiIndex(true)); // 新角色：重新下載索引（最多每小時一次）
  return wikiPageUrl(hit || page);
}

async function openWiki() {
  let chara = null;
  for (const f of game.mainFrame.framesInSubtree) {
    let r;
    try { r = await execIn(f, `(${findCharaName})()`, 1500); } catch { continue; }
    if (!r || !r.game) continue; // 不是遊戲 frame（undefined 經過 IPC 會變成 null，所以用明確的旗標）
    chara = r.chara;
    break;
  }
  const url = await wikiUrlFor(chara);
  console.log('[wiki]', JSON.stringify(chara), url);
  if (!DEV.wikiLog) shell.openExternal(url);
}

// ---------- 偵測遊戲畫面停止更新 + 錯誤記錄檔 ----------
// 遊戲自己的程式在某一幀拋出錯誤時，PIXI 的計時器不會再排下一幀，畫面就永遠停住（JS 仍在執行）。
// 定期檢查：計時器 started 但沒有排下一幀、且超過 3 秒沒更新 → 判定停住，工具列提示按 F5。
// 遊戲 frame 中未捕捉的錯誤（preload 收集）一併寫入 userData/error-log.txt。
const errorLogFile = () => path.join(app.getPath('userData'), 'error-log.txt');
const ERROR_LOG_MAX = 512 * 1024;

function gameHealth(id, after) {
  const GM = window.game && window.game.GameMain;
  if (!GM || !GM.getSharedInstance) return { game: false };
  const errors = window.__fkgErrors ? window.__fkgErrors(id, after) : { id: null, list: [] };
  let stalled = false;
  let scene = null;
  try {
    const gm = GM.getSharedInstance();
    scene = gm._nowSceneIndex;
    const t = gm._pixiApp && gm._pixiApp.ticker;
    // 欄位名稱若隨遊戲更新而改變，就視為正常（不誤報）
    if (t && t.started === true && t._requestId === null && typeof t.lastTime === 'number') {
      stalled = performance.now() - t.lastTime > 3000;
    }
  } catch {}
  return { game: true, stalled, scene, errors };
}

const two = (n, w = 2) => String(n).padStart(w, '0');
function fmtTime(ms, withMs = false) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
    + (withMs ? '.' + two(d.getMilliseconds(), 3) : '');
}
function appendErrorLog(text) {
  try {
    const file = errorLogFile();
    let size = 0;
    try { size = fs.statSync(file).size; } catch {}
    if (size > ERROR_LOG_MAX) { // 太大時只保留後半
      const buf = fs.readFileSync(file);
      const rest = buf.subarray(buf.length - ERROR_LOG_MAX / 2).toString('utf8');
      fs.writeFileSync(file, '（較舊的記錄已刪除）\n' + rest.slice(rest.indexOf('\n') + 1));
    }
    fs.appendFileSync(file, text);
  } catch {}
}
const loggedCount = new Map(); // 同一筆錯誤（以發生時間＋訊息辨識）已記錄的次數，重複時只補記增加的次數
function fmtError(e) {
  const key = e.t + '\n' + e.msg;
  const prev = loggedCount.get(key) || 0;
  loggedCount.set(key, e.count);
  if (loggedCount.size > 100) loggedCount.delete(loggedCount.keys().next().value);
  if (prev) return `[${fmtTime(e.lastT, true)}] 同上錯誤又重複 ${e.count - prev} 次：${e.msg}\n`;
  const times = e.count > 1 ? `（重複 ${e.count} 次，最後一次 ${fmtTime(e.lastT, true).slice(11)}）` : '';
  const head = e.msg.replace(/^Uncaught\s+/, '').trim(); // 堆疊第一行通常就是訊息本身，略過
  const stack = e.stack.split('\n').filter((l) => l.trim() && l.trim() !== head && l.trim() !== e.msg.trim()).slice(0, 12)
    .map((l) => '    ' + l.trim()).join('\n');
  return `[${fmtTime(e.t, true)}] ${e.msg}${times}\n${stack}\n`;
}

let healthFrame = null; // 上次找到遊戲的 frame
let errorPage = null; // 上次讀取錯誤的頁面 id
let errorSeq = 0;
let gameStalled = false;
let healthBusy = false;
function setStalled(v, scene) {
  if (v === gameStalled) return;
  gameStalled = v;
  if (v) {
    appendErrorLog(`[${fmtTime(Date.now())}] ★ 遊戲畫面停止更新（場景 ${scene ?? '?'}）\n`);
    if (mainWin && !mainWin.isDestroyed() && !mainWin.isFocused()) mainWin.flashFrame(true);
  }
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('fkg:stalled', v);
}
async function checkGameHealth() {
  if (healthBusy || !game || game.isDestroyed()) return;
  healthBusy = true;
  try {
    const frames = game.mainFrame.framesInSubtree;
    const order = healthFrame && frames.includes(healthFrame)
      ? [healthFrame, ...frames.filter((f) => f !== healthFrame)] : frames;
    let r = null;
    for (const f of order) {
      let x;
      try { x = await execIn(f, `(${gameHealth})(${JSON.stringify(errorPage)}, ${errorSeq})`, 1500); } catch { continue; }
      if (!x || !x.game) continue;
      healthFrame = f; r = x; break;
    }
    if (!r) { setStalled(false); return; } // 遊戲還沒載入 / 重新整理中
    const { id, list } = r.errors;
    if (id !== errorPage) { errorPage = id; errorSeq = 0; }
    if (list.length) {
      errorSeq = Math.max(...list.map((e) => e.seq));
      appendErrorLog(list.map(fmtError).join(''));
    }
    setStalled(r.stalled, r.scene);
  } finally {
    healthBusy = false;
  }
}

// 回傳從最外層到遊戲 canvas 的每一層 { frame, r }；point 為 webContents 座標（null = 自動找）
async function locateGame(wc, point) {
  const zf = wc.getZoomFactor();
  const search = async (frame, p, depth) => {
    if (!frame || depth > 8) return null;
    let res = null;
    try { res = await execIn(frame, `(${probeFrame})(${JSON.stringify(p)})`); } catch {}
    if (!res) return null;
    const order = [];
    if (res.hit) order.push({ c: res.hit, viaPoint: true });
    for (const c of res.cands) if (!res.hit || c.n !== res.hit.n) order.push({ c, viaPoint: false });
    for (const { c, viaPoint } of order) {
      if (c.kind === 'canvas') return [{ frame, r: c }];
      const child = frame.frames[c.index];
      if (!child) continue;
      const np = viaPoint && p ? { x: p.x - c.x, y: p.y - c.y } : null;
      const rest = await search(child, np, depth + 1);
      if (rest) return [{ frame, r: c }, ...rest];
    }
    return null;
  };
  return search(wc.mainFrame, point ? { x: point.x / zf, y: point.y / zf } : null, 0);
}

// 遊戲 canvas 在 webContents 中的位置（DIP），已裁切到每一層可見範圍
function gameRectFromLevels(wc, levels) {
  const zf = wc.getZoomFactor();
  const [vw, vh] = gameView ? [gameView.getBounds().width, gameView.getBounds().height] : [1e5, 1e5];
  let clip = { l: 0, t: 0, r: vw / zf, b: vh / zf };
  let ox = 0;
  let oy = 0;
  for (const { r } of levels) {
    const l = ox + r.x;
    const t = oy + r.y;
    clip = {
      l: Math.max(clip.l, l), t: Math.max(clip.t, t),
      r: Math.min(clip.r, l + r.w), b: Math.min(clip.b, t + r.h),
    };
    ox = l;
    oy = t;
  }
  if (clip.r - clip.l < 10 || clip.b - clip.t < 10) return null;
  return {
    x: Math.round(clip.l * zf), y: Math.round(clip.t * zf),
    width: Math.round((clip.r - clip.l) * zf), height: Math.round((clip.b - clip.t) * zf),
  };
}

// 截取遊戲畫面（只有遊戲 canvas）；找不到遊戲時截整個頁面
// x, y：優先找游標下的遊戲（右鍵選單用）；省略時自動找
async function captureAt(wc, x, y) {
  let levels = x == null ? null : await locateGame(wc, { x, y });
  if (!levels) levels = await locateGame(wc, null);
  const rect = levels && gameRectFromLevels(wc, levels);
  return rect ? wc.capturePage(rect) : wc.capturePage();
}

// ---- 只顯示遊戲區域 ----
// 每一層 frame：遊戲元素固定在左上角並設成遊戲大小，其餘元素以 visibility 隱藏（不刪除、不影響遊戲運作）。
// place = null：不移動遊戲元素（最內層 canvas 保持原位，讓遊戲疊在上面的輸入框維持對齊）
// outer = true（最外層的 DMM 頁面）：開啟中的 <dialog>（購買華靈石的「購入確認」等）照常顯示在遊戲上方，
// 內部元素沿用網頁自己的顯示狀態；關閉後 open 屬性消失，自動恢復只有遊戲
// showAll = true（遊戲所在的最內層 frame，且外面還有 iframe）：不隱藏任何元素。
//   遊戲的公告內文、活動說明圖等是疊在 canvas 上的 HTML 元素（不在 canvas 容器裡），隱藏會只剩外框；
//   canvas 以外的頁面內容改由上一層的 clip（clip-path 裁掉 iframe 左上多出的部分）擋掉
function gameOnlyCss(place, { inner = false, outer = false, showAll = false, clip = null } = {}) {
  const keepDialog = outer ? ':not(dialog[open]):not(dialog[open] *)' : '';
  const hide = showAll ? '' : `body *:not([data-fkg-game]):not([data-fkg-game] *)${keepDialog} { visibility: hidden !important; }
${outer ? 'dialog[open] { visibility: visible; }\n' : ''}${inner ? `/* 遊戲的文字輸入框是疊在 canvas 上的 HTML 元素：隱藏會無法取得焦點、無法輸入 */
body :is(input, textarea, select, [contenteditable]):not([type=hidden]) { visibility: visible !important; }
` : ''}`;
  return `
html, body { overflow: hidden !important; background: #000 !important; }
${hide}[data-fkg-game] { visibility: visible !important; }
${place ? `[data-fkg-game] {
  position: fixed !important; left: ${place.l}px !important; top: ${place.t}px !important;
  width: ${place.w}px !important; height: ${place.h}px !important; margin: 0 !important;
}` : ''}
${clip ? `[data-fkg-game] { clip-path: inset(${clip.t}px 0 0 ${clip.l}px) !important; }` : ''}
iframe[data-fkg-game], frame[data-fkg-game] { border: 0 !important; padding: 0 !important; }`;
}
const SET_STYLE = (css) => `(() => {
  let s = document.getElementById('fkg-gameonly');
  if (!s) { s = document.createElement('style'); s.id = 'fkg-gameonly'; (document.head || document.documentElement).appendChild(s); }
  const css = ${JSON.stringify(css)};
  if (s.textContent !== css) s.textContent = css;
})()`;
const CLEAR_STYLE = `(() => {
  document.getElementById('fkg-gameonly')?.remove();
  for (const e of document.querySelectorAll('[data-fkg-game]')) e.removeAttribute('data-fkg-game');
})()`;

let gameSize = null; // 遊戲原始大小（CSS px）
let gameOnlyBusy = false;
async function applyGameOnly() {
  if (!state.gameOnly || !game || game.isDestroyed() || gameOnlyBusy) return;
  gameOnlyBusy = true;
  try {
    const levels = await locateGame(game, null);
    if (!levels) return;
    const last = levels[levels.length - 1].r;
    const w = Math.round(last.w);
    const h = Math.round(last.h);
    gameSize = { w, h };

    // 最外層：縮放讓遊戲填滿視窗並置中
    const { width: vw, height: vh } = gameView.getBounds();
    const zf = Math.max(0.25, Math.min(5, Math.min(vw / w, vh / h)));
    if (Math.abs(game.getZoomFactor() - zf) > 0.001) game.setZoomFactor(zf);
    const cx = Math.max(0, Math.floor((vw / zf - w) / 2));
    const cy = Math.max(0, Math.floor((vh / zf - h) / 2));

    // 最內層的 canvas 不移動（遊戲的輸入框是依 canvas 原本的位置擺放的，移動 canvas 會讓輸入框偏移），
    // 改由上一層把 iframe 往左上平移 canvas 的原始位移，並加大尺寸讓 canvas 剛好填滿。
    const n = levels.length;
    const ox = n > 1 ? Math.max(0, last.x) : 0;
    const oy = n > 1 ? Math.max(0, last.y) : 0;
    const placeOf = (i) => {
      if (i === n - 1 && n > 1) return null;
      const base = i === 0 ? { l: cx, t: cy } : { l: 0, t: 0 };
      if (i === n - 2) return { l: base.l - ox, t: base.t - oy, w: w + ox, h: h + oy };
      return { ...base, w, h };
    };
    await Promise.all(levels.map(({ frame, r }, i) =>
      execIn(frame, `(${markFrame})(${r.n})`)
        .then(() => execIn(frame, SET_STYLE(gameOnlyCss(placeOf(i), {
          inner: i === n - 1, outer: i === 0,
          showAll: n > 1 && i === n - 1,
          clip: n > 1 && i === n - 2 ? { l: ox, t: oy } : null,
        }))))
        .catch(() => {})
    ));
  } finally {
    gameOnlyBusy = false;
  }
}
// DMM 的 osapi 頁面每次收到遊戲的訊息（getHost 等 API 呼叫）都會 adjustHeight()，依目前版面自動重算外框高度。
// 只顯示遊戲區域時遊戲 iframe 是 position: fixed（不佔版面），算出來的高度偏小；
// 回到整頁模式後要重算一次，否則外框維持錯的高度，遊戲底部和下方的公告/橫幅會被切掉
const REFIT_HEIGHT = `(() => {
  try { if (window.gadgets && gadgets.window && gadgets.window.adjustHeight) gadgets.window.adjustHeight(); } catch {}
})()`;
async function clearGameOnly() {
  if (!game || game.isDestroyed()) return;
  const frames = game.mainFrame.framesInSubtree;
  await Promise.all(frames.map((f) => execIn(f, CLEAR_STYLE).catch(() => {})));
  game.setZoomLevel(0);
  await Promise.all(frames.map((f) => execIn(f, REFIT_HEIGHT).catch(() => {})));
}
function setGameOnly(b) {
  state.gameOnly = !!b;
  saveState();
  buildMenu();
  if (state.gameOnly) applyGameOnly(); else clearGameOnly();
}
// 調整視窗，讓遊戲以指定倍率顯示（預設 100%），並保持在螢幕範圍內
function fitWindowToGame(scale = 1) {
  if (!gameSize || !mainWin || mainWin.isFullScreen()) return false;
  const top = state.showToolbar ? TOOLBAR_H : 0;
  const cw = Math.round(gameSize.w * scale);
  const ch = Math.round(gameSize.h * scale) + top;
  const [ww, wh] = mainWin.getSize();
  const [ow, oh] = mainWin.getContentSize();
  const fw = ww - ow; // 標題列、選單、邊框
  const fh = wh - oh;
  const { workArea: wa } = screen.getDisplayMatching(mainWin.getBounds());
  if (cw + fw > wa.width || ch + fh > wa.height) return false; // 超出螢幕就不放大
  if (mainWin.isMaximized()) mainWin.unmaximize();
  const b = mainWin.getBounds();
  const x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - (cw + fw));
  const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - (ch + fh));
  mainWin.setBounds({ x, y, width: cw + fw, height: ch + fh });
  return true;
}

// 縮放：只顯示遊戲區域時改變視窗大小（遊戲跟著縮放）；一般模式下是網頁縮放
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
function zoomStep(dir) {
  if (!game || game.isDestroyed()) return;
  if (state.gameOnly && gameSize) {
    const cur = game.getZoomFactor();
    const list = dir > 0 ? ZOOM_STEPS : [...ZOOM_STEPS].reverse();
    for (const s of list) {
      if (dir > 0 ? s > cur + 0.01 : s < cur - 0.01) {
        fitWindowToGame(s);
        return;
      }
    }
    return;
  }
  game.setZoomLevel(Math.max(-3.5, Math.min(5, game.getZoomLevel() + dir * 0.5)));
}
function zoomReset() {
  if (state.gameOnly && gameSize) fitWindowToGame(1);
  else if (game) game.setZoomLevel(0);
}

// 新版 Electron 的剪貼簿 API 是 clipboard.write([ClipboardItem])；舊版用 writeImage
async function copyImage(img) {
  if (typeof clipboard.writeImage === 'function') return clipboard.writeImage(img);
  const blob = new Blob([img.toPNG()], { type: 'image/png' });
  return clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

async function saveImage(img, name) {
  let filePath = DEV.saveDir ? path.join(DEV.saveDir, name) : null;
  if (!filePath) {
    const r = await dialog.showSaveDialog(mainWin, {
      title: '另存圖片',
      defaultPath: path.join(app.getPath('pictures'), name),
      filters: [{ name: 'PNG 圖片', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return false;
    filePath = r.filePath;
  }
  fs.writeFileSync(filePath, img.toPNG());
  return true;
}

// ---- 關於：GitHub 頁面 / 檢查更新 ----
// GitHub 專案（格式 'owner/repo'），用於「GitHub 頁面」與「檢查更新」
const GITHUB_REPO = 'GornBear/flower-knight-desktop';
const GITHUB_URL = GITHUB_REPO ? `https://github.com/${GITHUB_REPO}` : '';

// 比較版本號（忽略開頭的 v），a > b 回傳正數
function compareVersion(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// silent：啟動時的自動檢查。只在有新版、且使用者沒有對該版本勾選「不再提醒」時才跳出視窗，
// 其他情況（已是最新、沒有網路等）都不打擾。手動檢查則一律顯示結果。
let checkingUpdate = false;
async function checkForUpdates({ silent = false } = {}) {
  if (checkingUpdate) return;
  checkingUpdate = true;
  const cur = app.getVersion();
  const info = (message, detail, type = 'info') => {
    if (silent) { console.log('[update]', message, detail); return; }
    return dialog.showMessageBox(mainWin, { type, title: '檢查更新', message, detail, buttons: ['確定'], noLink: true });
  };
  try {
    if (!GITHUB_REPO) {
      await info('尚未設定更新來源。', `目前版本：${cur}`);
      return;
    }
    const api = DEV.updateApi || `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
    const res = await net.fetch(api, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) {
      await info('目前還沒有發布任何版本。', `目前版本：${cur}`);
      return;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const rel = await res.json();
    const latest = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
    if (!latest || compareVersion(latest, cur) <= 0) {
      await info('已經是最新版本。', `目前版本：${cur}`);
      return;
    }
    if (silent && state.updateSkipVersion === latest) {
      console.log('[update] skipped by user:', latest);
      return;
    }
    if (!mainWin || mainWin.isDestroyed()) return;
    const ans = DEV.updateAnswer || await dialog.showMessageBox(mainWin, {
      type: 'info', title: '有新版本',
      message: `有新版本 ${latest} 可以下載。`,
      detail: `目前版本：${cur}\n\n可以繼續使用目前的版本，想更新時再到下載頁面下載即可。`,
      buttons: ['前往下載頁面', '稍後'], defaultId: 0, cancelId: 1, noLink: true,
      checkboxLabel: '不再提醒這個版本',
      checkboxChecked: state.updateSkipVersion === latest,
    });
    console.log('[update] new version', latest, 'answer', JSON.stringify(ans));
    // 勾選 → 記住這個版本，啟動時不再提醒；之後有更新的版本才會再提醒
    const skip = ans.checkboxChecked ? latest : (state.updateSkipVersion === latest ? '' : state.updateSkipVersion);
    if (skip !== state.updateSkipVersion) { state.updateSkipVersion = skip; saveState(); }
    if (ans.response === 0 && !DEV.updateAnswer) shell.openExternal(rel.html_url || `${GITHUB_URL}/releases/latest`);
  } catch (e) {
    await info('無法檢查更新。', `請確認網路連線後再試一次。\n\n${e.message}`, 'warning');
  } finally {
    checkingUpdate = false;
  }
}

function showContextMenu(wc, p) {
  const items = [];
  const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
  const ef = p.editFlags || {};

  if (p.isEditable) {
    items.push(
      { label: '剪下', accelerator: 'Ctrl+X', enabled: ef.canCut, click: () => wc.cut() },
      { label: '複製', accelerator: 'Ctrl+C', enabled: ef.canCopy, click: () => wc.copy() },
      { label: '貼上', accelerator: 'Ctrl+V', enabled: ef.canPaste, click: () => wc.paste() },
      { type: 'separator' },
      { label: '全選', accelerator: 'Ctrl+A', enabled: ef.canSelectAll, click: () => wc.selectAll() },
    );
  } else if (p.selectionText && p.selectionText.trim()) {
    items.push({ label: '複製', accelerator: 'Ctrl+C', click: () => wc.copy() });
  }

  if (p.mediaType === 'image' && p.srcURL) {
    sep();
    items.push(
      { label: '複製圖片', click: () => wc.copyImageAt(p.x, p.y) },
      { label: '另存圖片…', click: () => wc.downloadURL(p.srcURL) },
      { label: '複製圖片網址', click: () => clipboard.writeText(p.srcURL) },
    );
  }

  if (!p.isEditable) {
    sep();
    items.push(
      {
        label: '複製遊戲畫面截圖',
        click: async () => copyImage(await captureAt(wc, p.x, p.y)).catch((e) => console.warn(e)),
      },
      {
        label: '另存遊戲畫面截圖…',
        click: async () => saveImage(await captureAt(wc, p.x, p.y), timestampName('FKG')),
      },
      { type: 'separator' },
      {
        label: '上一頁', enabled: wc.navigationHistory.canGoBack(),
        click: () => wc.navigationHistory.goBack(),
      },
      {
        label: '下一頁', enabled: wc.navigationHistory.canGoForward(),
        click: () => wc.navigationHistory.goForward(),
      },
      { label: '重新整理', accelerator: 'F5', click: () => wc.reload() },
    );
  }

  // 測試用：不跳出選單，直接依序執行指定項目
  if (Array.isArray(DEV.menuClicks)) {
    const want = DEV.menuClicks.shift();
    console.log('[ctx]', items.map((i) => i.label).filter(Boolean).join(' | '), '->', want);
    const it = items.find((i) => i.label === want);
    if (it && it.click) it.click();
    return;
  }

  Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || mainWin });
}

// ---- 記住 DMM 登入資料（以 Windows 帳戶加密存放在本機）----
const credFile = () => path.join(app.getPath('userData'), 'login.dat');
const urlOrigin = (u) => { try { return new URL(u).origin; } catch { return ''; } };
const isLoginFrame = (frame) => !!frame && LOGIN_ORIGINS.includes(urlOrigin(frame.url));
const isLoginPage = (u) =>
  LOGIN_ORIGINS.includes(urlOrigin(u)) && new URL(u).pathname.startsWith('/service/login');

function loadCreds() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(credFile())));
  } catch {
    return null;
  }
}
function saveCreds(c) {
  if (!safeStorage.isEncryptionAvailable()) return false;
  fs.writeFileSync(credFile(), safeStorage.encryptString(JSON.stringify({ id: c.id, pw: c.pw })));
  return true;
}
function clearCreds() {
  try { fs.unlinkSync(credFile()); } catch {}
}

let pendingLogin = null; // { cred, wc, time }

async function onLoginNavigate(wc, url) {
  const p = pendingLogin;
  if (!p || p.wc !== wc) return;
  if (Date.now() - p.time > 5 * 60 * 1000) { pendingLogin = null; return; }
  if (isLoginPage(url)) return; // 還在登入頁（例如密碼錯誤），繼續等
  pendingLogin = null;
  // 登入成功：立刻把 Cookie 寫入硬碟（避免程式異常結束時遺失登入狀態）
  session.fromPartition(PARTITION).cookies.flushStore().catch(() => {});

  const saved = loadCreds();
  if (saved && saved.id === p.cred.id && saved.pw === p.cred.pw) return;
  if (state.loginNeverAsk) return;

  const response = typeof DEV.saveAnswer === 'number'
    ? DEV.saveAnswer
    : (await dialog.showMessageBox(mainWin, {
        type: 'question',
        title: '記住登入資料',
        message: saved ? '要更新已儲存的 DMM 登入資料嗎？' : '要記住這組 DMM 登入資料嗎？',
        detail: `帳號：${p.cred.id}\n\n密碼會以你的 Windows 帳戶加密存放在本機，只會在 DMM 登入頁自動填入。`,
        buttons: ['記住', '這次不要', '永不詢問'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })).response;

  if (response === 0) {
    if (saveCreds(p.cred)) buildMenu();
  } else if (response === 2) {
    state.loginNeverAsk = true;
    saveState();
    buildMenu();
  }
}

// ---- DMM 登入後清除第三方登入網站（Google、X 等）的 Cookie ----
// 用 Google / X 登入 DMM 時，這些網站的登入 Cookie 會留在本機；DMM 登入完成後就用不到了，
// 為了降低 Cookie 外洩的風險，回到 DMM 一般頁面時（代表登入流程已結束）以及每次啟動時清掉。
// DMM 本身的 Cookie 不受影響；代價是下次用 Google / X 登入 DMM 時要重新輸入帳密。
const THIRD_PARTY_LOGIN_DOMAINS = [
  /(^|\.)google\.[a-z.]+$/, /(^|\.)youtube\.com$/,
  /(^|\.)x\.com$/, /(^|\.)twitter\.com$/,
  /(^|\.)apple\.com$/, /(^|\.)icloud\.com$/,
  /(^|\.)facebook\.com$/, /(^|\.)line\.me$/, /(^|\.)yahoo\.co\.jp$/,
];
const THIRD_PARTY_LOGIN_ORIGINS = [
  'https://accounts.google.com', 'https://x.com', 'https://twitter.com', 'https://api.x.com',
  'https://appleid.apple.com', 'https://www.facebook.com', 'https://access.line.me', 'https://login.yahoo.co.jp',
];
const isThirdPartyLoginHost = (host) => THIRD_PARTY_LOGIN_DOMAINS.some((re) => re.test(host));
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
// DMM 一般頁面（不是 accounts.* 登入相關頁面）
const isDmmContentHost = (host) =>
  /(^|\.)dmm\.(co\.jp|com)$/.test(host) && !/^accounts\./.test(host);

let thirdPartyVisited = false;
let clearingThirdParty = null;

function clearThirdPartyLogin(reason) {
  if (clearingThirdParty) return clearingThirdParty;
  clearingThirdParty = (async () => {
    const ses = session.fromPartition(PARTITION);
    let removed = 0;
    for (const c of await ses.cookies.get({})) {
      const domain = (c.domain || '').replace(/^\./, '');
      if (!isThirdPartyLoginHost(domain)) continue;
      const url = `${c.secure ? 'https' : 'http'}://${domain}${c.path || '/'}`;
      try { await ses.cookies.remove(url, c.name); removed++; } catch {}
    }
    for (const origin of THIRD_PARTY_LOGIN_ORIGINS) {
      await ses.clearStorageData({
        origin,
        storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'websql', 'filesystem'],
      }).catch(() => {});
    }
    await ses.cookies.flushStore().catch(() => {});
    if (removed) console.log(`[thirdPartyLogin] ${reason}: removed ${removed} cookies`);
  })().finally(() => { clearingThirdParty = null; });
  return clearingThirdParty;
}

function onThirdPartyNavigate(url) {
  const host = hostOf(url);
  if (isThirdPartyLoginHost(host)) { thirdPartyVisited = true; return; }
  if (thirdPartyVisited && isDmmContentHost(host)) {
    thirdPartyVisited = false;
    clearThirdPartyLogin('after DMM login');
  }
}

// ---- 繞過 DMM 鎖區（海外使用者用，預設關閉）----
// 被導到鎖區頁時，把 dmm.co.jp 的 ckcy_remedied_check Cookie 改成 DMM 視為「已通過地區檢查」的值，
// 再回到遊戲頁。只改 Cookie，不改 IP；DMM 隨時可能更改這個機制。
const REGION_COOKIE = {
  url: 'https://dmm.co.jp', name: 'ckcy_remedied_check', value: 'ec_mrnhbtk',
  domain: '.dmm.co.jp', path: '/',
};
const REGION_RETRY_MS = 60 * 1000; // 這段時間內又被擋 → 視為無效，不再重試（避免無限迴圈）
let regionRetryAt = 0;
let regionFailShown = false;

function isRegionBlockPage(u) {
  try {
    const x = new URL(u);
    return x.hostname === 'special.fanza.jp' && x.pathname.startsWith('/not-available-in-your-region');
  } catch {
    return false;
  }
}

async function setRegionCookie() {
  const ses = session.fromPartition(PARTITION);
  const old = (await ses.cookies.get({ url: REGION_COOKIE.url, name: REGION_COOKIE.name }))[0];
  await ses.cookies.set({
    ...REGION_COOKIE,
    secure: old ? old.secure : false,
    httpOnly: old ? old.httpOnly : false,
    expirationDate: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
  });
  await ses.cookies.flushStore();
}

async function onRegionNavigate(wc, url) {
  if (!state.regionBypass || !isRegionBlockPage(url)) return;
  if (Date.now() - regionRetryAt < REGION_RETRY_MS) {
    appendErrorLog(`[${fmtTime(Date.now())}] 繞過鎖區：修改 Cookie 後仍被導到鎖區頁\n`);
    if (regionFailShown) return;
    regionFailShown = true;
    dialog.showMessageBox(mainWin, {
      type: 'warning', title: '繞過鎖區失敗',
      message: '已修改 Cookie，但 DMM 仍然顯示鎖區頁面。',
      detail: 'DMM 可能已經更改了地區檢查的方式，這個方法暫時無效。',
      buttons: ['確定'], noLink: true,
    });
    return;
  }
  regionRetryAt = Date.now();
  try {
    await setRegionCookie();
  } catch (e) {
    appendErrorLog(`[${fmtTime(Date.now())}] 繞過鎖區：無法寫入 Cookie：${e && e.message || e}\n`);
    return;
  }
  if (!wc.isDestroyed()) wc.loadURL(GAME_URL);
}

async function setRegionBypass(b) {
  if (b) {
    const { response } = await dialog.showMessageBox(mainWin, {
      type: 'warning', title: '繞過 DMM 鎖區',
      message: '要啟用「繞過 DMM 鎖區」嗎？',
      detail: '給在日本以外地區、被 DMM 擋下的人使用：被導到鎖區頁時會自動修改 Cookie 並回到遊戲。\n\n'
        + '・在日本境內不需要開啟。\n'
        + '・只處理網頁的鎖區，不保證遊戲伺服器不會另外阻擋。\n'
        + '・繞過地區限制可能違反 DMM 的使用條款，帳號有被處置的風險，請自行判斷。',
      buttons: ['啟用', '取消'], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (response !== 0) { buildMenu(); return; }
  }
  state.regionBypass = b;
  saveState();
  buildMenu();
  regionRetryAt = 0;
  regionFailShown = false;
  // 目前正停在鎖區頁 → 立刻處理
  if (b && game && isRegionBlockPage(game.getURL())) onRegionNavigate(game, game.getURL());
}

ipcMain.on('fkg:login-frame', (e) => {
  e.returnValue = isLoginFrame(e.senderFrame) ? { keepLogin: state.loginKeepAlive } : null;
});
ipcMain.handle('fkg:login-get', (e) =>
  isLoginFrame(e.senderFrame) && state.loginAutofill ? loadCreds() : null
);
ipcMain.on('fkg:login-submitted', (e, cred) => {
  if (!isLoginFrame(e.senderFrame)) return;
  if (!cred || typeof cred.id !== 'string' || typeof cred.pw !== 'string') return;
  pendingLogin = { cred: { id: cred.id, pw: cred.pw }, wc: e.sender, time: Date.now() };
});

// ---- 音量 / 狀態同步 ----
function applyVolume() {
  if (!game || game.isDestroyed()) return;
  const code = `window.__fkgAudio && window.__fkgAudio(${gain()})`;
  for (const f of game.mainFrame.framesInSubtree) {
    f.executeJavaScript(code).catch(() => {});
  }
}
function pushState() {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('fkg:state', {
      volume: state.volume, muted: state.muted, alwaysOnTop: state.alwaysOnTop,
    });
  }
}
function setVolume(v) {
  state.volume = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  if (state.muted && state.volume > 0) setMuted(false, false);
  applyVolume();
  saveState();
  pushState();
}
function setMuted(m, push = true) {
  state.muted = !!m;
  game.setAudioMuted(state.muted);
  saveState();
  buildMenu();
  if (push) pushState();
}
function setOnTop(b) {
  state.alwaysOnTop = !!b;
  mainWin.setAlwaysOnTop(state.alwaysOnTop);
  saveState();
  buildMenu();
  pushState();
}
function setShowToolbar(b) {
  state.showToolbar = !!b;
  saveState();
  layout();
  buildMenu();
}

ipcMain.on('fkg:get-gain', (e) => { e.returnValue = gain(); });
ipcMain.handle('fkg:state', () => ({
  volume: state.volume, muted: state.muted, alwaysOnTop: state.alwaysOnTop,
}));
ipcMain.on('fkg:volume', (_e, v) => setVolume(v));
ipcMain.on('fkg:muted', (_e, m) => setMuted(m));
ipcMain.on('fkg:ontop', (_e, b) => setOnTop(b));
ipcMain.on('fkg:reload', () => game.reload());
ipcMain.on('fkg:home', () => game.loadURL(GAME_URL));
ipcMain.on('fkg:focus-game', () => game.focus());
ipcMain.on('fkg:wiki', () => openWiki());
// 工具列截圖按鈕：回傳是否成功（取消另存也算 false）
ipcMain.handle('fkg:shot-copy', async () => {
  try { await copyImage(await captureAt(game)); return true; } catch (e) { console.warn(e); return false; }
});
ipcMain.handle('fkg:shot-save', async () => {
  try { return await saveImage(await captureAt(game), timestampName('FKG')); } catch (e) { console.warn(e); return false; }
});
// Ctrl+滑鼠滾輪（由 preload 在每一層頁面攔截後送來）
ipcMain.on('fkg:zoom-wheel', (e, dir) => {
  if (game && e.sender === game && (dir === 1 || dir === -1)) zoomStep(dir);
});

// ---- 版面：上方工具列 + 下方遊戲 ----
let gameView = null;
function layout() {
  if (!mainWin || !gameView) return;
  const [w, h] = mainWin.getContentSize();
  const top = state.showToolbar && !mainWin.isFullScreen() ? TOOLBAR_H : 0;
  gameView.setBounds({ x: 0, y: top, width: w, height: Math.max(0, h - top) });
  applyGameOnly();
}

function buildMenu() {
  if (!game) return;
  const template = [
    {
      label: '遊戲',
      submenu: [
        { label: '回到遊戲首頁', click: () => game.loadURL(GAME_URL) },
        { label: '重新整理', accelerator: 'F5', click: () => game.reload() },
        { label: '強制重新整理(忽略快取)', accelerator: 'Ctrl+F5', click: () => game.reloadIgnoringCache() },
        { type: 'separator' },
        { label: '在 wiki 查詢目前角色', accelerator: 'Ctrl+I', click: () => openWiki() },
        { type: 'separator' },
        { label: '結束', role: 'quit' },
      ],
    },
    {
      label: '音量',
      submenu: [
        { label: '音量 +5%', accelerator: 'Ctrl+Up', click: () => setVolume(state.volume + 5) },
        { label: '音量 -5%', accelerator: 'Ctrl+Down', click: () => setVolume(state.volume - 5) },
        {
          label: '靜音', type: 'checkbox', accelerator: 'Ctrl+M', checked: state.muted,
          click: (item) => setMuted(item.checked),
        },
      ],
    },
    {
      label: '登入',
      submenu: (() => {
        const saved = loadCreds();
        return [
          {
            label: '登出 DMM',
            click: () => game.loadURL(LOGOUT_URL),
          },
          { type: 'separator' },
          { label: saved ? `已儲存：${saved.id}` : '尚未儲存登入資料', enabled: false },
          { type: 'separator' },
          {
            label: '在登入頁自動填入帳密', type: 'checkbox', checked: state.loginAutofill,
            click: (item) => { state.loginAutofill = item.checked; saveState(); },
          },
          {
            label: '自動勾選「保持登入」', type: 'checkbox', checked: state.loginKeepAlive,
            click: (item) => { state.loginKeepAlive = item.checked; saveState(); },
          },
          {
            label: '登入成功後詢問是否記住', type: 'checkbox', checked: !state.loginNeverAsk,
            click: (item) => { state.loginNeverAsk = !item.checked; saveState(); },
          },
          { type: 'separator' },
          {
            label: '繞過 DMM 鎖區（海外使用者用）', type: 'checkbox', checked: state.regionBypass,
            click: (item) => setRegionBypass(item.checked),
          },
          { type: 'separator' },
          {
            label: '刪除已儲存的登入資料', enabled: !!saved,
            click: async () => {
              const { response } = await dialog.showMessageBox(mainWin, {
                type: 'warning', title: '刪除登入資料',
                message: `要刪除已儲存的帳號「${saved.id}」嗎？`,
                buttons: ['刪除', '取消'], defaultId: 1, cancelId: 1, noLink: true,
              });
              if (response === 0) { clearCreds(); buildMenu(); }
            },
          },
        ];
      })(),
    },
    {
      label: '檢視',
      submenu: [
        {
          label: '顯示工具列', type: 'checkbox', accelerator: 'Ctrl+B', checked: state.showToolbar,
          click: (item) => setShowToolbar(item.checked),
        },
        {
          label: '視窗置頂', type: 'checkbox', accelerator: 'Ctrl+T', checked: state.alwaysOnTop,
          click: (item) => setOnTop(item.checked),
        },
        { type: 'separator' },
        {
          label: '只顯示遊戲區域', type: 'checkbox', accelerator: 'Ctrl+G', checked: state.gameOnly,
          click: (item) => setGameOnly(item.checked),
        },
        {
          label: '視窗調整為遊戲原始大小', accelerator: 'Ctrl+1', enabled: state.gameOnly,
          click: () => fitWindowToGame(),
        },
        { type: 'separator' },
        // 也可用 Ctrl+滑鼠滾輪；只顯示遊戲區域時會改變視窗大小
        { label: '放大（Ctrl+滾輪↑）', accelerator: 'Ctrl+=', click: () => zoomStep(1) },
        { label: '縮小（Ctrl+滾輪↓）', accelerator: 'Ctrl+-', click: () => zoomStep(-1) },
        { label: '原始大小', accelerator: 'Ctrl+0', click: () => zoomReset() },
        { type: 'separator' },
        { label: '全螢幕', accelerator: 'F11', click: () => mainWin.setFullScreen(!mainWin.isFullScreen()) },
        { label: '開發者工具', accelerator: 'F12', click: () => game.toggleDevTools() },
        { type: 'separator' },
        {
          label: '清除網站資料（Cookie／快取）並重新載入',
          click: async () => {
            const { response } = await dialog.showMessageBox(mainWin, {
              type: 'warning', title: '清除網站資料',
              message: '要清除這個 App 的所有網站資料嗎？',
              detail: '會刪除 Cookie、快取與遊戲存在本機的資料（例如遊戲內設定、已下載的素材），'
                + '並且會變成未登入。\n已儲存的 DMM 帳密不受影響。\n\n通常只在遊戲異常、一直載入失敗時才需要。',
              buttons: ['清除並重新載入', '取消'], defaultId: 1, cancelId: 1, noLink: true,
            });
            if (response !== 0) return;
            const ses = session.fromPartition(PARTITION);
            await ses.clearStorageData();
            await ses.clearCache();
            game.loadURL(GAME_URL);
          },
        },
        { label: '開啟設定資料夾', click: () => shell.openPath(app.getPath('userData')) },
        {
          label: '開啟錯誤記錄',
          click: () => {
            if (!fs.existsSync(errorLogFile())) appendErrorLog('（遊戲發生的錯誤會記錄在這裡）\n');
            shell.openPath(errorLogFile());
          },
        },
      ],
    },
    {
      label: '關於',
      submenu: [
        {
          label: GITHUB_URL ? 'GitHub 頁面' : 'GitHub 頁面（尚未設定）', enabled: !!GITHUB_URL,
          click: () => shell.openExternal(GITHUB_URL),
        },
        { label: '檢查更新…', click: () => checkForUpdates() },
        {
          label: '啟動時自動檢查更新', type: 'checkbox', checked: state.updateCheckOnStart,
          click: (mi) => { state.updateCheckOnStart = mi.checked; saveState(); },
        },
        { type: 'separator' },
        { label: `版本 ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  loadState();
  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    title: 'Flower Knight Girl',
    icon: ICON,
    backgroundColor: '#1c1c22',
    alwaysOnTop: state.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'toolbar-preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  mainWin = win;
  win.loadFile(path.join(__dirname, 'toolbar.html'));

  gameView = new WebContentsView({ webPreferences: gamePreferences });
  gameView.setBackgroundColor('#000000');
  win.contentView.addChildView(gameView);
  game = gameView.webContents;
  setupGameContents(game);

  // 「另存圖片」：預設存到「圖片」資料夾
  session.fromPartition(PARTITION).on('will-download', (_e, item) => {
    const target = path.join(DEV.saveDir || app.getPath('pictures'), item.getFilename());
    if (DEV.saveDir) item.setSavePath(target);
    else item.setSaveDialogOptions({ title: '另存圖片', defaultPath: target });
  });
  game.setAudioMuted(state.muted);
  // 頁面每次載入完都再套用一次音量（保險）
  game.on('did-frame-finish-load', applyVolume);
  // 只顯示遊戲區域：遊戲是分段載入的，定期檢查並套用（已套用時幾乎不耗資源）
  game.on('did-frame-finish-load', () => applyGameOnly());
  setInterval(() => applyGameOnly(), 1000);
  // 偵測遊戲畫面停止更新；重新整理（主頁面換頁）時先收起提示
  setInterval(() => checkGameHealth(), 3000);
  game.on('did-navigate', () => setStalled(false));

  if (state.maximized) win.maximize();
  layout();
  win.show(); // 不論啟動方式為何都強制顯示視窗
  buildMenu();

  win.on('page-title-updated', (e) => e.preventDefault());
  const remember = () => {
    if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) {
      Object.assign(state, win.getBounds());
    }
    state.maximized = win.isMaximized();
    saveState();
  };
  ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach((ev) =>
    win.on(ev, () => { layout(); remember(); })
  );
  win.on('move', remember);
  win.on('close', () => {
    remember();
    clearTimeout(saveTimer);
    try { fs.writeFileSync(stateFile(), JSON.stringify(state)); } catch {}
  });
  win.on('closed', () => {
    if (game && !game.isDestroyed()) game.close();
    mainWin = null;
  });

  game.loadURL(START_URL);
  game.focus();
  return win;
}

// 單一實例：重複開啟時把既有視窗叫到前面
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWin) return;
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
  });

  // GPU 程序結束後：遊戲的 WebGL 通常會自行恢復，沒恢復時手動重新整理即可（不自動重新整理，避免中斷進行中的關卡）。
  // 萬一還是被降級成軟體繪製（WebGL 不能用，重新整理也無效），詢問是否重新啟動程式。
  let askedRelaunch = false;
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU') return;
    console.log('[gpu] process gone:', d.reason, d.exitCode);
    setTimeout(async () => {
      const webgl = String(app.getGPUFeatureStatus().webgl || '');
      if (webgl.startsWith('enabled') || askedRelaunch || !mainWin || mainWin.isDestroyed()) return;
      askedRelaunch = true;
      const { response } = await dialog.showMessageBox(mainWin, {
        type: 'warning',
        title: 'Flower Knight Girl',
        message: '顯示卡加速已失效，遊戲畫面無法繪製。',
        detail: `重新啟動程式即可恢復（WebGL 狀態：${webgl}）。`,
        buttons: ['重新啟動', '稍後'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) { app.relaunch(); app.exit(0); } else askedRelaunch = false;
    }, 5000);
  });

  app.whenReady().then(() => {
    // 所有新視窗（含登入彈出視窗的第一個請求）預設就用不含 Electron 的 UA
    app.userAgentFallback = chromeUserAgent(app.userAgentFallback);
    setupGoogleLoginSpoof(session.fromPartition(PARTITION));
    // 上次可能在第三方登入途中關掉程式，或是更新前就留下的 Cookie：啟動時先清掉
    clearThirdPartyLogin('startup');
    // 防止 Windows 把整個程式掛起
    powerSaveBlocker.start('prevent-app-suspension');
    createMainWindow();
    // 先在背景準備 wiki 頁名索引（過期才下載），按 wiki 按鈕時就不用等
    setTimeout(() => getWikiIndex().catch(() => {}), 15000);
    // 啟動後稍等一下再檢查更新，不和遊戲載入搶網路
    if (state.updateCheckOnStart && GITHUB_REPO) {
      setTimeout(() => checkForUpdates({ silent: true }), DEV.updateDelay ?? 10000);
    }
  });

  app.on('window-all-closed', () => app.quit());
}

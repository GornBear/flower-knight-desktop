// 注入到主頁面與所有 iframe（含遊戲 iframe）：
// 1. 讓頁面永遠認為自己「可見且有焦點」，避免遊戲偵測到失焦/隱藏就自行暫停。
// 2. 攔截 Web Audio 與 <audio>/<video>，加上一個可由工具列控制的總音量。
// 3. 在 DMM 登入頁記住 / 自動填入帳密。
const { contextBridge, ipcRenderer, webFrame } = require('electron');

function install(initialGain) {
  // ---------- 保持可見 / 有焦點 ----------
  try {
    const def = (obj, prop, value) =>
      Object.defineProperty(obj, prop, { get: () => value, configurable: true });
    def(Document.prototype, 'hidden', false);
    def(Document.prototype, 'webkitHidden', false);
    def(Document.prototype, 'visibilityState', 'visible');
    def(Document.prototype, 'webkitVisibilityState', 'visible');
    Document.prototype.hasFocus = function () { return true; };

    const block = (e) => e.stopImmediatePropagation();
    ['visibilitychange', 'webkitvisibilitychange'].forEach((t) =>
      document.addEventListener(t, block, true)
    );
    window.addEventListener('blur', (e) => { if (e.target === window) block(e); }, true);
    window.addEventListener('pagehide', block, true);
  } catch (e) {
    console.warn('[keepAlive] failed', e);
  }

  // ---------- 收集未捕捉的錯誤（主程序定期讀取，寫入錯誤記錄檔）----------
  try {
    const errs = [];
    let seq = 0;
    const pageId = Math.random().toString(36).slice(2);
    // 主程序傳入上次讀到的 (頁面 id, 序號)，回傳之後的新錯誤；頁面重新載入後 id 不同，全部回傳
    Object.defineProperty(window, '__fkgErrors', {
      configurable: false, enumerable: false,
      value: (id, after) => ({ id: pageId, list: errs.filter((e) => id !== pageId || e.seq > after) }),
    });
    window.addEventListener('error', (e) => {
      if (!(e instanceof ErrorEvent)) return; // 圖片等資源載入失敗也會觸發 error，略過
      const stack = e.error && e.error.stack ? String(e.error.stack) : `at ${e.filename}:${e.lineno}:${e.colno}`;
      const msg = String(e.message || e.error || 'Error');
      const last = errs[errs.length - 1];
      if (last && last.msg === msg && last.stack === stack) { last.count++; last.seq = ++seq; last.lastT = Date.now(); return; }
      errs.push({ seq: ++seq, t: Date.now(), lastT: Date.now(), count: 1, msg, stack: stack.slice(0, 3000) });
      if (errs.length > 30) errs.shift();
    }, true);
  } catch (e) {
    console.warn('[errors] failed', e);
  }

  // ---------- 總音量 ----------
  try {
    let master = typeof initialGain === 'number' ? initialGain : 1;

    // Web Audio：所有接到 destination 的節點改接到每個 AudioContext 專屬的總音量 GainNode
    const AC = window.AudioContext;
    const origConnect = AudioNode.prototype.connect;
    const origDisconnect = AudioNode.prototype.disconnect;
    const masterOf = new WeakMap();
    const masterGains = new Set();

    const getMaster = (ctx) => {
      let g = masterOf.get(ctx);
      if (!g) {
        g = ctx.createGain();
        g.gain.value = master;
        origConnect.call(g, ctx.destination);
        masterOf.set(ctx, g);
        masterGains.add(new WeakRef(g));
      }
      return g;
    };
    const isLiveDestination = (n) =>
      n instanceof AudioDestinationNode && AC && n.context instanceof AC;

    AudioNode.prototype.connect = function (...args) {
      if (args.length && isLiveDestination(args[0])) args[0] = getMaster(args[0].context);
      return origConnect.apply(this, args);
    };
    AudioNode.prototype.disconnect = function (...args) {
      if (args.length && isLiveDestination(args[0]) && masterOf.has(args[0].context)) {
        args[0] = masterOf.get(args[0].context);
      }
      return origDisconnect.apply(this, args);
    };

    // <audio>/<video>：記住頁面想要的音量，實際音量 = 頁面音量 × 總音量
    const vdesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
    const desired = new WeakMap();
    const viaWebAudio = new WeakSet(); // 已接進 Web Audio 的元素由 GainNode 處理，避免重複縮放
    const tracked = new WeakSet();
    const medias = new Set();

    const applyMedia = (el) => {
      const want = desired.has(el) ? desired.get(el) : 1;
      vdesc.set.call(el, viaWebAudio.has(el) ? want : want * master);
    };
    const track = (el) => {
      if (!tracked.has(el)) {
        tracked.add(el);
        medias.add(new WeakRef(el));
      }
      applyMedia(el);
    };

    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      enumerable: vdesc.enumerable,
      get() { return desired.has(this) ? desired.get(this) : vdesc.get.call(this); },
      set(v) {
        vdesc.set.call(this, v); // 讓瀏覽器做範圍檢查（超出 0~1 會丟錯）
        desired.set(this, v);
        track(this);
      },
    });
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      track(this);
      return origPlay.apply(this, args);
    };
    if (AC) {
      const origCMES = AC.prototype.createMediaElementSource;
      AC.prototype.createMediaElementSource = function (el) {
        viaWebAudio.add(el);
        if (tracked.has(el)) applyMedia(el);
        return origCMES.call(this, el);
      };
    }

    Object.defineProperty(window, '__fkgAudio', {
      configurable: false,
      enumerable: false,
      value: (g) => {
        master = Math.max(0, Math.min(1, Number(g) || 0));
        for (const ref of masterGains) {
          const n = ref.deref();
          if (!n) { masterGains.delete(ref); continue; }
          try { n.gain.value = master; } catch {}
        }
        for (const ref of medias) {
          const el = ref.deref();
          if (!el) { medias.delete(ref); continue; }
          try { applyMedia(el); } catch {}
        }
      },
    });
  } catch (e) {
    console.warn('[volume] failed', e);
  }
}

// ---------- DMM 登入頁：記住 / 自動填入帳密 ----------
// 主程序只會對 DMM 登入頁的 frame 回傳設定，其他網頁拿不到帳密。
function setupLoginHelper() {
  let cfg = null;
  try { cfg = ipcRenderer.sendSync('fkg:login-frame'); } catch {}
  if (!cfg) return;

  const $ = (sel) => document.querySelector(sel);
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const setVal = (el, v) => {
    nativeValue.call(el, v); // 繞過 React 的值追蹤，讓頁面收到 onChange
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  let filled = false;
  const tryFill = async () => {
    const id = $('#login_id');
    const pw = $('#password');
    if (!id || !pw) return false;
    if (filled) return true;
    filled = true;
    if (cfg.keepLogin) {
      const keep = $('#use_auto_login');
      if (keep && !keep.checked) keep.click();
    }
    if (id.value || pw.value) return true; // 使用者已經在輸入，不覆蓋
    const cred = await ipcRenderer.invoke('fkg:login-get');
    if (cred && !id.value && !pw.value) {
      setVal(id, cred.id);
      setVal(pw, cred.pw);
    }
    return true;
  };

  const start = () => {
    tryFill().then((done) => {
      if (done) return;
      const mo = new MutationObserver(() => {
        tryFill().then((ok) => { if (ok) mo.disconnect(); });
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => mo.disconnect(), 30000);
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  // 送出時把帳密交給主程序暫存；登入成功後主程序才會詢問是否記住
  let lastSent = '';
  const capture = () => {
    const id = $('#login_id');
    const pw = $('#password');
    if (!id || !pw || !id.value || !pw.value) return;
    const key = id.value + '\n' + pw.value;
    if (key === lastSent) return;
    lastSent = key;
    ipcRenderer.send('fkg:login-submitted', { id: id.value, pw: pw.value });
  };
  document.addEventListener('submit', capture, true);
  document.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('button[type=submit]')) capture();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) capture();
  }, true);
}
try { setupLoginHelper(); } catch (e) { console.warn('[login] failed', e); }

// ---------- Ctrl+滑鼠滾輪縮放 ----------
// 攔截後交給主程序處理（只顯示遊戲區域時改變視窗大小，否則縮放網頁），不讓遊戲收到
try {
  let acc = 0;
  let last = 0;
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    acc += e.deltaY;
    const now = Date.now();
    // 觸控板會送出大量細小事件：累積到一格（100）且間隔 120ms 以上才縮放一次
    if (Math.abs(acc) >= 100 || (Math.abs(acc) >= 1 && now - last > 400)) {
      if (now - last < 120) return;
      ipcRenderer.send('fkg:zoom-wheel', acc < 0 ? 1 : -1);
      acc = 0;
      last = now;
    }
  }, { capture: true, passive: false });
} catch (e) { console.warn('[zoom] failed', e); }

// Google 帳號頁：讓頁面 JS 看到的也是 Firefox（與 main.js 改的請求標頭一致），避免被判定為內嵌瀏覽器
function spoofFirefox(ua) {
  try {
    const nav = Navigator.prototype;
    const def = (prop, value) =>
      Object.defineProperty(nav, prop, { get: () => value, configurable: true, enumerable: true });
    def('userAgent', ua);
    def('appVersion', '5.0 (Windows)');
    def('platform', 'Win32');
    def('vendor', '');
    def('productSub', '20100101');
    def('oscpu', 'Windows NT 10.0; Win64; x64');
    def('buildID', '20181001000000');
    delete nav.userAgentData; // Firefox 沒有 User-Agent Client Hints
  } catch (e) {
    console.warn('[googleLogin] failed', e);
  }
}

// Google、X 等登入頁一開頁就送出「conditional」通行金鑰請求（Chrome 會放在帳號欄的自動完成裡），
// Electron 不支援這種模式，會直接跳出 Windows 安全性對話框要求插入安全金鑰。
// 這裡讓 conditional 請求永遠等待（像使用者沒選），使用者主動選通行金鑰時仍可正常使用。
function blockConditionalPasskey() {
  try {
    if (window.PublicKeyCredential) {
      PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
    }
    const cc = window.CredentialsContainer && CredentialsContainer.prototype;
    if (cc) {
      const origGet = cc.get;
      cc.get = function (options) {
        if (options && options.mediation === 'conditional') {
          return new Promise((_resolve, reject) => {
            const sig = options.signal;
            if (sig) sig.addEventListener('abort', () => reject(sig.reason || new DOMException('Aborted', 'AbortError')), { once: true });
          });
        }
        return origGet.apply(this, arguments);
      };
    }
  } catch (e) {
    console.warn('[passkey] failed', e);
  }
}
if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: blockConditionalPasskey });
else webFrame.executeJavaScript(`(${blockConditionalPasskey.toString()})()`);

if (location.hostname === 'accounts.google.com') {
  let ua = '';
  try { ua = ipcRenderer.sendSync('fkg:google-ua'); } catch {}
  if (ua) {
    if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: spoofFirefox, args: [ua] });
    else webFrame.executeJavaScript(`(${spoofFirefox.toString()})(${JSON.stringify(ua)})`);
  }
}

let gain = 1;
try { gain = ipcRenderer.sendSync('fkg:get-gain'); } catch {}

if (contextBridge.executeInMainWorld) {
  // Electron 35+：同步在主世界執行，保證比頁面腳本早
  contextBridge.executeInMainWorld({ func: install, args: [gain] });
} else {
  webFrame.executeJavaScript(`(${install.toString()})(${JSON.stringify(gain)})`);
}

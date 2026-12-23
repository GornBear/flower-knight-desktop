const $ = (id) => document.getElementById(id);
const vol = $('vol');
const pct = $('pct');
const mute = $('mute');
const topBtn = $('top');
let state = { volume: 100, muted: false, alwaysOnTop: false };

const ICON_ON =
  '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
const ICON_OFF =
  '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M22 9l-6 6"/><path d="M16 9l6 6"/></svg>';

let dragging = false;

function render(s) {
  if (!dragging) vol.value = s.volume;
  vol.style.setProperty('--p', vol.value + '%');
  vol.classList.toggle('dim', s.muted);
  pct.textContent = s.muted ? '靜音' : vol.value + '%';
  mute.innerHTML = s.muted || Number(vol.value) === 0 ? ICON_OFF : ICON_ON;
  mute.classList.toggle('on', s.muted);
  topBtn.classList.toggle('on', s.alwaysOnTop);
  state = s;
}


vol.addEventListener('pointerdown', () => { dragging = true; });
vol.addEventListener('pointerup', () => { dragging = false; window.fkg.focusGame(); });
vol.addEventListener('input', () => {
  window.fkg.setVolume(Number(vol.value));
  render({ ...state, volume: Number(vol.value) });
});
// 滑鼠滾輪調整音量
vol.parentElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  const v = Math.max(0, Math.min(100, Number(vol.value) + (e.deltaY < 0 ? 5 : -5)));
  window.fkg.setVolume(v);
}, { passive: false });

mute.addEventListener('click', () => window.fkg.setMuted(!state.muted));
topBtn.addEventListener('click', () => window.fkg.setOnTop(!state.alwaysOnTop));
$('reload').addEventListener('click', () => window.fkg.reload());
$('home').addEventListener('click', () => window.fkg.home());
$('wiki').addEventListener('click', () => { window.fkg.wiki(); window.fkg.focusGame(); });

// 截圖按鈕：執行中停用按鈕，完成後短暫顯示結果
function shotButton(id, run, okText) {
  const btn = $(id);
  const label = btn.querySelector('span');
  const text = label.textContent;
  let timer;
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    clearTimeout(timer);
    let ok = false;
    try { ok = await run(); } catch {}
    btn.disabled = false;
    window.fkg.focusGame();
    if (!ok) return;
    label.textContent = okText;
    btn.classList.add('on');
    timer = setTimeout(() => { label.textContent = text; btn.classList.remove('on'); }, 1200);
  });
}
shotButton('shot-save', () => window.fkg.shotSave(), '已儲存');
shotButton('shot-copy', () => window.fkg.shotCopy(), '已複製');

// 遊戲畫面停止更新的提示：點一下重新整理
$('stalled').addEventListener('click', () => { window.fkg.reload(); window.fkg.focusGame(); });
window.fkg.onStalled((v) => { $('stalled').hidden = !v; });

window.fkg.onState(render);
window.fkg.getState().then(render);

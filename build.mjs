// 打包成可攜式 Windows 程式並壓成 rar：node build.mjs  （或 npm run pack）
// 產出：dist/Flower Knight Girl Desktop/Flower Knight Girl.exe
//       dist/Flower-Knight-Girl-Desktop-v<版本>.rar（需要安裝 WinRAR；檔名即 GitHub Release 的附檔名）
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const APP_NAME = 'Flower Knight Girl'; // exe 名稱
const DIST_NAME = 'Flower Knight Girl Desktop'; // 輸出資料夾名稱（也是 rar 內最上層的資料夾）
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
// GitHub 會把附檔名裡的空格換成點，所以 rar 檔名用連字號並加上版本號
const RAR_NAME = `${DIST_NAME.replace(/ /g, '-')}-v${version}.rar`;

const [built] = await packager({
  dir: '.',
  name: APP_NAME, // exe 名稱；package.json 的 name 不變，設定資料夾仍是 %APPDATA%\flower-knight-girl-desktop
  platform: 'win32',
  arch: 'x64',
  icon: 'icon/app.ico',
  out: 'dist',
  overwrite: true,
  asar: true,
  prune: false, // 執行時沒有任何 npm 依賴，直接排除整個 node_modules
  ignore: [
    /^\/node_modules($|\/)/,
    /^\/dist($|\/)/,
    /^\/dist-extra($|\/)/,
    /^\/\.claude($|\/)/,
    /^\/DMM改cookie插for MV3($|\/)/, // 參考用的瀏覽器擴充功能，功能已內建在 main.js
    /^\/build\.mjs$/,
    /^\/start\.vbs$/,
    /^\/start-debug\.vbs$/,
    /^\/package-lock\.json$/,
    /^\/icon\/(?!app\.ico$)/, // icon 資料夾只帶 app.ico
    /\.lnk$/i,
    /\.txt$/i,
  ],
  win32metadata: {
    ProductName: APP_NAME,
    FileDescription: APP_NAME,
    CompanyName: 'flower-knight-girl-desktop',
    OriginalFilename: `${APP_NAME}.exe`,
  },
});

// 資料夾改名為 dist/Flower Knight Girl Desktop
const appDir = path.join('dist', DIST_NAME);
fs.rmSync(appDir, { recursive: true, force: true });
fs.renameSync(built, appDir);

// 附上建立捷徑腳本與使用說明
for (const f of fs.readdirSync('dist-extra')) {
  fs.copyFileSync(path.join('dist-extra', f), path.join(appDir, f));
}
console.log('packaged:', appDir);

// 壓成 rar
const rar = ['C:\\Program Files\\WinRAR\\Rar.exe', 'C:\\Program Files (x86)\\WinRAR\\Rar.exe']
  .find((p) => fs.existsSync(p));
if (!rar) {
  console.log('找不到 WinRAR，略過壓縮。');
} else {
  const rarFile = path.join('dist', RAR_NAME);
  fs.rmSync(rarFile, { force: true });
  // -ep1：壓縮檔內最上層就是「Flower Knight Girl Desktop」資料夾；-m5 最佳壓縮；-md128m 大字典
  execFileSync(rar, ['a', '-r', '-ep1', '-m5', '-md128m', '-idq', rarFile, appDir], { stdio: 'inherit' });
  console.log('rar:', rarFile, (fs.statSync(rarFile).size / 1048576).toFixed(1) + ' MB');
}

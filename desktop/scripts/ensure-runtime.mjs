import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function getElectronExePath() {
  const pkgDir = path.dirname(require.resolve('electron/package.json', { paths: [desktopRoot] }));
  const pathTxt = path.join(pkgDir, 'path.txt');
  const distDir = path.join(pkgDir, 'dist');
  const expectedRel = process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? 'Electron.app/Contents/MacOS/Electron'
      : 'electron';
  const exePath = path.join(distDir, expectedRel);
  const hasPathTxt = fs.existsSync(pathTxt) && fs.readFileSync(pathTxt, 'utf-8').trim() === expectedRel;
  return { pkgDir, distDir, pathTxt, expectedRel, exePath, ok: hasPathTxt && fs.existsSync(exePath) };
}

async function ensureElectron() {
  let state;
  try {
    state = getElectronExePath();
  } catch {
    return;
  }
  if (state.ok) return;

  console.log('[desktop/ensure-runtime] Electron binary missing — restoring...');
  spawnSync(process.execPath, [path.join(state.pkgDir, 'install.js')], { stdio: 'inherit', cwd: state.pkgDir });
  if (getElectronExePath().ok) return;

  // Fallback for Node runtimes where extract-zip inside electron/install.js exits early
  const { downloadArtifact } = require(require.resolve('@electron/get', { paths: [desktopRoot] }));
  const { version } = JSON.parse(fs.readFileSync(path.join(state.pkgDir, 'package.json'), 'utf-8'));
  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform: process.platform,
    arch: process.arch,
  });

  fs.mkdirSync(state.distDir, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync('tar', ['-xf', zipPath, '-C', state.distDir], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', state.distDir], { stdio: 'inherit' });
  }
  const srcDts = path.join(state.distDir, 'electron.d.ts');
  const dstDts = path.join(state.pkgDir, 'electron.d.ts');
  if (fs.existsSync(srcDts)) {
    fs.renameSync(srcDts, dstDts);
  }
  fs.writeFileSync(state.pathTxt, state.expectedRel);
  console.log('[desktop/ensure-runtime] Electron binary ready.');
}

function ensureFfmpeg() {
  try {
    const ffmpegPath = require(require.resolve('ffmpeg-static', { paths: [desktopRoot] }));
    if (typeof ffmpegPath === 'string' && fs.existsSync(ffmpegPath)) return;
    const pkgDir = path.dirname(require.resolve('ffmpeg-static/package.json', { paths: [desktopRoot] }));
    const installer = path.join(pkgDir, 'install.js');
    if (fs.existsSync(installer)) {
      console.log('[desktop/ensure-runtime] Downloading ffmpeg-static binary...');
      spawnSync(process.execPath, [installer], { stdio: 'inherit', cwd: pkgDir });
    }
  } catch {
    // optional dependency
  }
}

await ensureElectron();
ensureFfmpeg();

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile } = require('child_process');
const AdmZip = require('adm-zip');

const RELEASE = {
  version: '5.1',
  base: 'https://github.com/Genymobile/scrcpy/releases/download/v5.1',
  assets: {
    x64: {
      name: 'scrcpy-win64-v5.1.zip',
      sha256: 'c605b06a5875f54dcceecc499dcee0eca0e3102ecfacf738660c12dbcbdc78d4'
    },
    arm64: {
      name: 'scrcpy-winarm64-v5.1.zip',
      sha256: 'd8ef91552640f896fd79a8d09e0ed7b8dac7fc43263e26e4203b680c7a287ddc'
    },
    ia32: {
      name: 'scrcpy-win32-v5.1.zip',
      sha256: 'cc2a110e7caa93f32aa2c9a0cc2d5e8158fabfb07e30e38a276f04839986b641'
    }
  }
};

const SOURCE_LABELS = {
  custom: '自定义目录',
  bundled: '应用内置',
  downloaded: '用户目录',
  path: '系统 PATH'
};

function binNames() {
  const win = process.platform === 'win32';
  return {
    adb: win ? 'adb.exe' : 'adb',
    scrcpy: win ? 'scrcpy.exe' : 'scrcpy'
  };
}

function isEngineDir(dir) {
  if (!dir) return false;
  try {
    const names = binNames();
    return fs.existsSync(path.join(dir, names.scrcpy)) && fs.existsSync(path.join(dir, names.adb));
  } catch (err) {
    return false;
  }
}

function execFileP(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: opts.timeout || 8000,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8'
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function downloadToFile(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'InMirror/1.0 (Windows desktop)' },
      timeout: 30000
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects > 6) {
          reject(new Error('重定向次数过多'));
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        downloadToFile(next, dest, onProgress, redirects + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error('HTTP ' + status));
        return;
      }
      const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      let received = 0;
      let lastEmit = 0;
      const ws = fs.createWriteStream(dest);
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        ws.destroy();
        reject(err);
      };
      res.on('data', (chunk) => {
        received += chunk.length;
        ws.write(chunk);
        const now = Date.now();
        if (now - lastEmit > 140) {
          lastEmit = now;
          onProgress(received, total);
        }
      });
      res.on('end', () => {
        ws.end(() => {
          if (settled) return;
          settled = true;
          onProgress(received, total);
          resolve({ received, total });
        });
      });
      res.on('error', fail);
      ws.on('error', fail);
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', (err) => reject(err));
  });
}

class EngineManager {
  constructor(app, store, logger) {
    this.app = app;
    this.store = store;
    this.logger = logger;
    this.cache = new Map();
    this.installing = false;
  }

  bundledDir() {
    if (this.app.isPackaged) return path.join(process.resourcesPath, 'scrcpy');
    return path.join(this.app.getAppPath(), 'resources', 'scrcpy');
  }

  userEngineDir() {
    return path.join(this.app.getPath('userData'), 'engine');
  }

  latestDownloadedDir() {
    const root = this.userEngineDir();
    try {
      if (!fs.existsSync(root)) return null;
      const dirs = fs.readdirSync(root)
        .filter((name) => name.startsWith('scrcpy-'))
        .map((name) => path.join(root, name))
        .filter((dir) => isEngineDir(dir))
        .map((dir) => ({ dir, mtime: fs.statSync(dir).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      return dirs.length ? dirs[0].dir : null;
    } catch (err) {
      return null;
    }
  }

  scanPath() {
    const names = binNames();
    const parts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const part of parts) {
      try {
        if (fs.existsSync(path.join(part, names.scrcpy)) && fs.existsSync(path.join(part, names.adb))) {
          return part;
        }
      } catch (err) {
        // Ignore unreadable PATH entries.
      }
    }
    return null;
  }

  resolve() {
    const settings = this.store.get();
    const names = binNames();
    const build = (dir, source) => ({
      dir,
      source,
      adbPath: path.join(dir, names.adb),
      scrcpyPath: path.join(dir, names.scrcpy)
    });

    if (settings.engineDir && isEngineDir(settings.engineDir)) {
      return build(settings.engineDir, 'custom');
    }
    const bundled = this.bundledDir();
    if (isEngineDir(bundled)) return build(bundled, 'bundled');

    const downloaded = this.latestDownloadedDir();
    if (downloaded) return build(downloaded, 'downloaded');

    const fromPath = this.scanPath();
    if (fromPath) return build(fromPath, 'path');

    return null;
  }

  async getInfo(force = false) {
    const resolved = this.resolve();
    const settings = this.store.get();
    if (!resolved) {
      let error = '未找到投屏引擎（scrcpy / adb）';
      if (settings.engineDir && !isEngineDir(settings.engineDir)) {
        error = '自定义引擎目录无效：需要同时包含 scrcpy.exe 与 adb.exe';
      }
      return {
        ready: false,
        source: null,
        sourceLabel: '未安装',
        engineVersion: RELEASE.version,
        error
      };
    }

    const cached = this.cache.get(resolved.dir);
    if (cached && !force) return { ...cached };

    let scrcpyVersion = '';
    let adbVersion = '';
    let error = '';
    try {
      const sc = await execFileP(resolved.scrcpyPath, ['--version'], { timeout: 6000 });
      const text = `${sc.stdout}\n${sc.stderr}`;
      const m = text.match(/scrcpy\s+([0-9][^\s<]*)/i);
      scrcpyVersion = m ? m[1] : RELEASE.version;
      const ad = await execFileP(resolved.adbPath, ['version'], { timeout: 6000 });
      const adText = `${ad.stdout}\n${ad.stderr}`;
      const mv = adText.match(/^Version\s+([0-9][^\s]*)/mi) || adText.match(/version\s+([0-9][^\s]*)/i);
      adbVersion = mv ? mv[1] : '';
    } catch (err) {
      error = '投屏引擎无法启动：' + (err.message || '未知错误');
    }

    const info = {
      ready: !error,
      dir: resolved.dir,
      source: resolved.source,
      sourceLabel: SOURCE_LABELS[resolved.source] || resolved.source,
      adbPath: resolved.adbPath,
      scrcpyPath: resolved.scrcpyPath,
      scrcpyVersion: scrcpyVersion || RELEASE.version,
      adbVersion,
      engineVersion: RELEASE.version,
      bundledDir: this.bundledDir(),
      error
    };
    if (!error) this.cache.set(resolved.dir, info);
    return { ...info };
  }

  emitProgress(progress) {
    if (typeof this.progressHandler === 'function') {
      try { this.progressHandler(progress); } catch (err) { /* ignore */ }
    }
  }

  async install(progressHandler) {
    if (this.installing) throw new Error('投屏引擎正在安装中，请稍候');
    this.installing = true;
    this.progressHandler = progressHandler;
    const asset = RELEASE.assets[process.arch] || RELEASE.assets.x64;
    const tmpZip = path.join(os.tmpdir(), `inmirror-scrcpy-${Date.now()}.zip`);
    let target = null;

    try {
      this.logger.info(`准备下载 scrcpy v${RELEASE.version}（${asset.name}）`);
      this.emitProgress({ phase: 'download', percent: 0, message: '正在连接下载源…' });

      const urls = [
        `https://gh-proxy.com/${RELEASE.base}/${asset.name}`,
        `${RELEASE.base}/${asset.name}`
      ];
      let downloaded = false;
      let lastError = null;
      for (const url of urls) {
        try {
          await downloadToFile(url, tmpZip, (received, total) => {
            const percent = total ? Math.min(92, Math.round((received / total) * 92)) : 10;
            const mb = (received / 1024 / 1024).toFixed(1);
            const totalMb = total ? (total / 1024 / 1024).toFixed(1) : '?';
            this.emitProgress({
              phase: 'download',
              percent,
              received,
              total,
              message: `正在下载投屏引擎 ${mb} / ${totalMb} MB`
            });
          });
          downloaded = true;
          break;
        } catch (err) {
          lastError = err;
        }
      }
      if (!downloaded) throw new Error('引擎下载失败：' + (lastError ? lastError.message : '网络不可用'));

      this.emitProgress({ phase: 'verify', percent: 94, message: '正在校验文件完整性…' });
      const hash = await sha256File(tmpZip);
      if (hash.toLowerCase() !== asset.sha256.toLowerCase()) {
        throw new Error('安装包校验失败（SHA-256 不匹配），已中止安装');
      }

      this.emitProgress({ phase: 'extract', percent: 96, message: '正在解压引擎文件…' });
      const root = this.userEngineDir();
      fs.mkdirSync(root, { recursive: true });
      let dirName = `scrcpy-${RELEASE.version}`;
      target = path.join(root, dirName);
      if (fs.existsSync(target)) {
        dirName = `scrcpy-${RELEASE.version}-${Date.now()}`;
        target = path.join(root, dirName);
      }
      fs.mkdirSync(target, { recursive: true });

      const zip = new AdmZip(tmpZip);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const parts = entry.entryName.replace(/\\/g, '/').split('/').filter(Boolean);
        if (parts.length < 2) continue;
        const rel = parts.slice(1).join(path.sep);
        const dest = path.resolve(target, rel);
        if (!dest.startsWith(path.resolve(target) + path.sep)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.getData());
      }

      if (!isEngineDir(target)) throw new Error('解压后的引擎文件不完整');
      try {
        const now = new Date();
        fs.utimesSync(target, now, now);
      } catch (err) { /* ignore */ }

      this.cache.clear();
      this.emitProgress({ phase: 'done', percent: 100, message: '投屏引擎安装完成' });
      this.logger.success(`投屏引擎 scrcpy v${RELEASE.version} 安装完成`);
      return await this.getInfo(true);
    } catch (err) {
      if (target) {
        try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
      this.emitProgress({ phase: 'error', percent: 0, message: err.message });
      this.logger.error('安装投屏引擎失败', err.message);
      throw err;
    } finally {
      this.installing = false;
      this.progressHandler = null;
      try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch (err) { /* ignore */ }
    }
  }
}

module.exports = { EngineManager, RELEASE, isEngineDir };

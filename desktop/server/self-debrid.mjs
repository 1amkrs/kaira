import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import WebTorrent from 'webtorrent';
import parseRange from 'range-parser';
import {
  DEFAULT_TRACKERS,
  isValidInfoHash,
  buildMagnetUri,
  pickTargetTorrentFile,
  getVideoMimeType,
  isBrowserNativeVideoFile,
  rankTorrentioStreams,
  pickFfmpegAudioStreamIndex,
  buildCorsHeaders,
} from './selfDebridUtils.mjs';

const DEFAULT_PORT = Number(process.env.SELF_DEBRID_PORT || process.env.PORT || 8081);
const DEFAULT_HOST = process.env.SELF_DEBRID_HOST || '0.0.0.0';
const DEFAULT_CACHE_DIR = path.resolve(
  process.env.KAIRA_DEBRID_CACHE_DIR || path.join(os.tmpdir(), 'kaira-self-debrid-cache')
);
const MAX_ACTIVE_TORRENTS = Math.max(2, Number(process.env.KAIRA_MAX_TORRENTS || 8));
const TORRENT_READY_TIMEOUT_MS = Math.max(5000, Number(process.env.KAIRA_TORRENT_TIMEOUT_MS || 25000));

const require = createRequire(import.meta.url);

function detectBinary(binName, envOverride) {
  const candidate = (envOverride || '').trim() || binName;
  try {
    execFileSync(candidate, ['-version'], { stdio: 'ignore', timeout: 2500 });
    return candidate;
  } catch {
    return null;
  }
}

function detectFfmpegBinary(envOverride) {
  const fromEnv = (envOverride || '').trim();
  if (fromEnv && detectBinary('ffmpeg', fromEnv)) {
    return fromEnv;
  }
  const fromPath = detectBinary('ffmpeg', '');
  if (fromPath) return fromPath;
  try {
    const staticPath = require('ffmpeg-static');
    if (typeof staticPath === 'string' && staticPath.trim()) {
      const resolved = staticPath.replace('app.asar', 'app.asar.unpacked');
      if (detectBinary('ffmpeg', resolved)) return resolved;
    }
  } catch {
    // optional dependency not installed
  }
  return null;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, buildCorsHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }));
  res.end(body);
}

function matchEpisodePattern(text, season, episode) {
  if (!season || !episode) return true;
  const s = String(season).padStart(2, '0');
  const e = String(episode).padStart(2, '0');
  const rx = new RegExp(`(?:[sS]0?${Number(season)}[\\s._-]*[eE]0?${Number(episode)}\\b|\\b0?${Number(season)}x0?${Number(episode)}\\b|s${s}e${e})`, 'i');
  return rx.test(text);
}

export function createSelfDebridServer(options = {}) {
  const cacheDir = path.resolve(options.cacheDir || DEFAULT_CACHE_DIR);
  fs.mkdirSync(cacheDir, { recursive: true });

  const ffmpegBin = options.ffmpegBin !== undefined
    ? options.ffmpegBin
    : detectFfmpegBinary(process.env.KAIRA_FFMPEG_PATH);
  const ffprobeBin = options.ffprobeBin !== undefined
    ? options.ffprobeBin
    : detectBinary('ffprobe', process.env.KAIRA_FFPROBE_PATH);

  const client = options.torrentClient || new WebTorrent({
    maxConns: Number(process.env.KAIRA_MAX_CONNS || 55),
  });
  const torrentLastUsedAt = new Map();
  const pendingTorrentPromises = new Map();

  function touchTorrent(hash) {
    torrentLastUsedAt.set(String(hash).toLowerCase(), Date.now());
  }

  function evictOldTorrentsIfNeeded(keepHash) {
    if (!client || !Array.isArray(client.torrents) || client.torrents.length <= MAX_ACTIVE_TORRENTS) return;
    const sorted = [...client.torrents]
      .filter(t => t && t.infoHash && t.infoHash.toLowerCase() !== String(keepHash || '').toLowerCase())
      .sort((a, b) => (torrentLastUsedAt.get(a.infoHash.toLowerCase()) || 0) - (torrentLastUsedAt.get(b.infoHash.toLowerCase()) || 0));
    while (client.torrents.length > MAX_ACTIVE_TORRENTS && sorted.length > 0) {
      const oldest = sorted.shift();
      try {
        oldest.destroy({ destroyStore: false });
      } catch {}
    }
  }

  async function ensureTorrentReady(infoHash) {
    const cleanHash = String(infoHash).trim().toLowerCase();
    touchTorrent(cleanHash);

    const existing = client.torrents.find(t => t && t.infoHash && t.infoHash.toLowerCase() === cleanHash);
    if (existing && Array.isArray(existing.files) && existing.files.length > 0) {
      return existing;
    }

    if (pendingTorrentPromises.has(cleanHash)) {
      return pendingTorrentPromises.get(cleanHash);
    }

    const promise = new Promise((resolve, reject) => {
      evictOldTorrentsIfNeeded(cleanHash);
      const magnet = buildMagnetUri(cleanHash);
      const torrent = existing || client.add(magnet, {
        path: cacheDir,
        announce: DEFAULT_TRACKERS,
      });

      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        pendingTorrentPromises.delete(cleanHash);
        reject(new Error('Timed out waiting for torrent metadata/peers'));
      }, TORRENT_READY_TIMEOUT_MS);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingTorrentPromises.delete(cleanHash);
        // Deselect all files initially so only the requested video file pieces are prioritized
        try {
          torrent.files.forEach(f => f.deselect());
        } catch {}
        resolve(torrent);
      };

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingTorrentPromises.delete(cleanHash);
        reject(err || new Error('Torrent failed to initialize'));
      };

      if (torrent.ready || (Array.isArray(torrent.files) && torrent.files.length > 0)) {
        finish();
        return;
      }

      torrent.once('ready', finish);
      torrent.once('error', fail);
    });

    pendingTorrentPromises.set(cleanHash, promise);
    return promise;
  }

  function buildCacheInventory() {
    const cached_hashes = {};
    const cached_files = [];

    for (const t of client.torrents || []) {
      if (!t || !t.infoHash) continue;
      const hash = t.infoHash.toLowerCase();
      const completed = Boolean(t.done || (t.progress || 0) >= 0.99);
      cached_hashes[hash] = {
        completed,
        progress: Number((t.progress || 0).toFixed(4)),
        name: t.name || hash,
      };
      for (let i = 0; i < (t.files || []).length; i++) {
        const f = t.files[i];
        if (!f || !/\.(mp4|m4v|mkv|webm|mov|avi)$/i.test(f.name || '')) continue;
        cached_files.push({
          hash,
          fileIdx: i,
          name: f.name,
          relpath: f.path || f.name,
          size: Number(f.length) || 0,
          completed: Boolean(completed || (f.progress || 0) >= 0.99),
        });
      }
    }

    return { cached_hashes, cached_files };
  }

  function getRequestOrigin(req) {
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${DEFAULT_PORT}`;
    return `${proto}://${host}`;
  }

  async function handleResolve(req, res, parsedUrl) {
    const imdbId = String(parsedUrl.searchParams.get('imdbId') || '').trim();
    const type = parsedUrl.searchParams.get('type') === 'series' ? 'series' : 'movie';
    const season = parsedUrl.searchParams.get('s');
    const episode = parsedUrl.searchParams.get('e');
    const preferredLang = String(parsedUrl.searchParams.get('lang') || 'en').trim().toLowerCase() || 'en';

    if (!/^tt\d+$/i.test(imdbId)) {
      return sendJson(res, 400, { error: 'Valid imdbId (tt...) is required' });
    }

    const mediaKey = type === 'series' && season && episode
      ? `${imdbId}:${Math.max(1, Number(season) || 1)}:${Math.max(1, Number(episode) || 1)}`
      : imdbId;

    const torrentioBase = (process.env.KAIRA_TORRENTIO_BASE || 'https://torrentio.strem.fun').replace(/\/+$/, '');
    const upstreamUrl = `${torrentioBase}/stream/${type}/${encodeURIComponent(mediaKey)}.json`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const upstreamRes = await fetch(upstreamUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!upstreamRes.ok) {
        return sendJson(res, 502, { error: `Torrentio returned HTTP ${upstreamRes.status}`, sources: [] });
      }
      const data = await upstreamRes.json();
      const ranked = rankTorrentioStreams(data?.streams, {
        hasFfmpeg: Boolean(ffmpegBin),
        limit: 8,
        preferredLang,
      });

      const origin = getRequestOrigin(req);
      const { cached_hashes } = buildCacheInventory();
      const labelCounts = new Map();
      const sources = ranked.map((item, idx) => {
        const isCached = Boolean(cached_hashes[item.infoHash]?.completed);
        const sizeLabel = item.sizeGb > 0 ? ` (${item.sizeGb.toFixed(1)} GB)` : '';
        const baseName = `Torrentio${isCached ? ' ⚡' : ''}${sizeLabel}`;
        const dedupNameKey = `${baseName}:${item.quality}`;
        const count = (labelCounts.get(dedupNameKey) || 0) + 1;
        labelCounts.set(dedupNameKey, count);
        const displayName = count > 1 || !sizeLabel ? `${baseName} #${count > 1 ? count : idx + 1}` : baseName;
        const query = [
          item.fileIdx !== undefined ? `file=${item.fileIdx}` : '',
          'audio=aac&transcode=1',
          `lang=${encodeURIComponent(preferredLang)}`,
          item.isMultiAudio ? 'multiaudio=1' : '',
        ].filter(Boolean).join('&');
        return {
          name: displayName,
          title: item.title,
          infoHash: item.infoHash,
          fileIdx: item.fileIdx,
          quality: item.quality,
          seeders: item.seeders,
          sizeGb: item.sizeGb,
          multiAudio: Boolean(item.isMultiAudio),
          cached: isCached,
          kind: 'mp4',
          src: `${origin}/stream/${item.infoHash}?${query}`,
        };
      });

      return sendJson(res, 200, {
        ok: true,
        imdbId,
        type,
        ffmpeg: Boolean(ffmpegBin),
        sources,
      });
    } catch (err) {
      clearTimeout(timer);
      return sendJson(res, 502, { error: err?.message || 'Failed to query Torrentio', sources: [] });
    }
  }

  function probeDurationSeconds(filePath) {
    if (!ffprobeBin || !filePath || !fs.existsSync(filePath)) return null;
    try {
      const out = execFileSync(ffprobeBin, [
        '-v', 'error',
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        filePath,
      ], { encoding: 'utf8', timeout: 2500 });
      const dur = parseFloat(out.trim());
      return Number.isFinite(dur) && dur > 1 ? Math.round(dur) : null;
    } catch {
      return null;
    }
  }

  async function probePreferredAudioIndex(file, preferredLang) {
    if (!ffmpegBin || !preferredLang || preferredLang === 'auto') return 0;
    const diskPath = path.join(cacheDir, file.path || '');
    const useDiskFile = Boolean(file.path && fs.existsSync(diskPath) && fs.statSync(diskPath).size >= 512 * 1024);

    return new Promise((resolve) => {
      let settled = false;
      let stderrText = '';
      const ff = spawn(ffmpegBin, ['-hide_banner', '-i', useDiskFile ? diskPath : 'pipe:0'], {
        stdio: [useDiskFile ? 'ignore' : 'pipe', 'ignore', 'pipe'],
      });
      let probeStream = null;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (probeStream) {
          try { probeStream.destroy(); } catch {}
        }
        try { ff.kill('SIGKILL'); } catch {}
        resolve(pickFfmpegAudioStreamIndex(stderrText, preferredLang));
      };

      const timer = setTimeout(done, 1800);
      ff.stderr.on('data', (chunk) => {
        stderrText += chunk.toString('utf8');
        if (stderrText.length > 65536) {
          stderrText = stderrText.slice(0, 65536);
        }
      });
      ff.on('close', done);
      ff.on('error', done);

      if (!useDiskFile) {
        try {
          ff.stdin.on('error', () => {});
          const probeEnd = Math.max(0, Math.min(Number(file.length) || 2 * 1024 * 1024, 2 * 1024 * 1024) - 1);
          probeStream = file.createReadStream({ start: 0, end: probeEnd });
          probeStream.on('error', done);
          probeStream.pipe(ff.stdin);
        } catch {
          done();
        }
      }
    });
  }

  async function streamWithFfmpeg(req, res, file, startSeconds, preferredLang = 'en') {
    const audioIdx = await probePreferredAudioIndex(file, preferredLang);
    if (req.destroyed || req.socket?.destroyed) return;

    const args = [];
    if (startSeconds > 0) {
      args.push('-ss', String(startSeconds));
    }
    args.push(
      '-i', 'pipe:0',
      '-map', '0:v:0?',
      '-map', `0:a:${audioIdx}?`,
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-ac', '2',
      '-b:a', '192k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      'pipe:1'
    );

    const diskPath = path.join(cacheDir, file.path || '');
    const durationSec = probeDurationSeconds(diskPath);
    const headers = buildCorsHeaders({
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
    });
    if (durationSec) {
      headers['X-Media-Duration'] = String(durationSec);
    }

    res.writeHead(200, headers);
    const ff = spawn(ffmpegBin, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const srcStream = file.createReadStream();

    srcStream.on('error', () => {
      try { ff.kill('SIGKILL'); } catch {}
    });
    ff.stdin.on('error', () => {});
    srcStream.pipe(ff.stdin);
    ff.stdout.pipe(res);

    const cleanup = () => {
      try { srcStream.destroy(); } catch {}
      try { ff.kill('SIGKILL'); } catch {}
    };
    req.on('close', cleanup);
    ff.on('error', () => {
      cleanup();
      if (!res.headersSent) res.writeHead(500, buildCorsHeaders());
      res.end();
    });
  }

  async function handleStream(req, res, parsedUrl, infoHash) {
    if (!isValidInfoHash(infoHash)) {
      return sendJson(res, 400, { error: 'Invalid torrent infoHash' });
    }

    let torrent;
    try {
      torrent = await ensureTorrentReady(infoHash);
    } catch (err) {
      return sendJson(res, 504, { error: err?.message || 'Torrent timed out before metadata arrived' });
    }

    const reqFileIdx = parsedUrl.searchParams.get('file') ?? parsedUrl.searchParams.get('fileIdx');
    const picked = pickTargetTorrentFile(torrent.files, reqFileIdx);
    if (!picked || !picked.file) {
      return sendJson(res, 404, { error: 'No playable video file found inside torrent' });
    }

    const file = picked.file;
    try {
      file.select();
    } catch {}

    const transcode = parsedUrl.searchParams.get('transcode') === '1';
    const startSec = Math.max(0, Number(parsedUrl.searchParams.get('start')) || 0);
    const preferredLang = String(parsedUrl.searchParams.get('lang') || 'en').trim().toLowerCase() || 'en';
    const multiAudio = parsedUrl.searchParams.get('multiaudio') === '1';
    const nativeContainer = isBrowserNativeVideoFile(file.name);

    // Transcode non-native containers (.mkv/.avi), explicit seeks, or foreign-first multi-audio files when ffmpeg is installed
    if (ffmpegBin && ((!nativeContainer && transcode) || startSec > 0 || (multiAudio && transcode && preferredLang !== 'auto'))) {
      return streamWithFfmpeg(req, res, file, startSec, preferredLang);
    }

    const totalSize = Number(file.length) || 0;
    const mimeType = getVideoMimeType(file.name);
    const rangeHeader = req.headers.range;

    if (rangeHeader && totalSize > 0) {
      const ranges = parseRange(totalSize, rangeHeader);
      if (ranges === -1 || ranges === -2 || !Array.isArray(ranges) || ranges.length === 0) {
        res.writeHead(416, buildCorsHeaders({ 'Content-Range': `bytes */${totalSize}` }));
        return res.end();
      }
      const { start, end } = ranges[0];
      const chunkSize = end - start + 1;
      res.writeHead(206, buildCorsHeaders({
        'Content-Type': mimeType,
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(chunkSize),
      }));
      if (req.method === 'HEAD') return res.end();
      const stream = file.createReadStream({ start, end });
      req.on('close', () => {
        try { stream.destroy(); } catch {}
      });
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500, buildCorsHeaders());
        res.end();
      });
      return stream.pipe(res);
    }

    res.writeHead(200, buildCorsHeaders({
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      ...(totalSize > 0 ? { 'Content-Length': String(totalSize) } : {}),
    }));
    if (req.method === 'HEAD') return res.end();
    const stream = file.createReadStream();
    req.on('close', () => {
      try { stream.destroy(); } catch {}
    });
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500, buildCorsHeaders());
      res.end();
    });
    return stream.pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders());
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/' || pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'kaira-self-debrid',
        version: '1.0.0',
        ffmpeg: Boolean(ffmpegBin),
        torrents: Array.isArray(client.torrents) ? client.torrents.length : 0,
      });
    }

    if (pathname === '/cache') {
      return sendJson(res, 200, buildCacheInventory());
    }

    if (pathname === '/cache/check') {
      const title = String(parsedUrl.searchParams.get('title') || '').trim().toLowerCase();
      const season = parsedUrl.searchParams.get('season');
      const episode = parsedUrl.searchParams.get('episode');
      const words = title.split(/[^a-z0-9]+/).filter(w => w.length > 2);
      const { cached_files } = buildCacheInventory();
      const hit = cached_files.find((f) => {
        const combined = `${f.name} ${f.relpath}`.toLowerCase();
        if (season && episode && !matchEpisodePattern(combined, season, episode)) return false;
        return words.length === 0 || words.every(w => combined.includes(w));
      });
      if (!hit) return sendJson(res, 200, { cached: false });
      const origin = getRequestOrigin(req);
      return sendJson(res, 200, {
        cached: true,
        ...hit,
        url: `${origin}/stream/${hit.hash}?file=${hit.fileIdx}&audio=aac&transcode=1`,
      });
    }

    if (pathname === '/resolve') {
      return handleResolve(req, res, parsedUrl);
    }

    const streamMatch = pathname.match(/^\/stream\/([^/]+)$/i);
    if (streamMatch) {
      return handleStream(req, res, parsedUrl, decodeURIComponent(streamMatch[1]));
    }

    return sendJson(res, 404, { error: 'Not Found' });
  });

  return {
    server,
    client,
    close: async () => {
      await new Promise((resolve) => server.close(() => resolve()));
      if (typeof client?.destroy === 'function') {
        await new Promise((resolve) => {
          try {
            client.destroy(() => resolve());
          } catch {
            resolve();
          }
        });
      }
    },
  };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  const instance = createSelfDebridServer();
  instance.server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`[kaira-self-debrid] Listening on http://${DEFAULT_HOST}:${DEFAULT_PORT} (cache: ${DEFAULT_CACHE_DIR})`);
  });
}

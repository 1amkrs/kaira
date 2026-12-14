import path from 'node:path';

export const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://tracker1.bt.moack.co.kr:80/announce',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
];

const VIDEO_EXT_RE = /\.(mp4|m4v|mkv|webm|mov|avi|ts|m2ts)$/i;
const BROWSER_NATIVE_EXT_RE = /\.(mp4|m4v|webm|mov)$/i;

export function isValidInfoHash(raw) {
  const clean = String(raw || '').trim();
  return /^[a-f0-9]{40}$/i.test(clean) || /^[a-z2-7]{32}$/i.test(clean);
}

export function buildMagnetUri(infoHash, displayName = '') {
  const cleanHash = String(infoHash || '').trim().toLowerCase();
  if (!isValidInfoHash(cleanHash)) {
    throw new Error('Invalid torrent infoHash');
  }
  const params = [`xt=urn:btih:${cleanHash}`];
  if (displayName) {
    params.push(`dn=${encodeURIComponent(String(displayName).slice(0, 120))}`);
  }
  for (const tr of DEFAULT_TRACKERS) {
    params.push(`tr=${encodeURIComponent(tr)}`);
  }
  return `magnet:?${params.join('&')}`;
}

export function pickTargetTorrentFile(files, requestedIndex) {
  if (!Array.isArray(files) || files.length === 0) return null;

  const idx = Number(requestedIndex);
  if (Number.isInteger(idx) && idx >= 0 && idx < files.length) {
    const candidate = files[idx];
    if (candidate && VIDEO_EXT_RE.test(String(candidate.name || ''))) {
      return { file: candidate, index: idx };
    }
  }

  let best = null;
  let bestIdx = -1;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!f || !VIDEO_EXT_RE.test(String(f.name || ''))) continue;
    // Skip tiny sample clips when full feature exists
    const isSample = /\bsample\b/i.test(String(f.name || ''));
    const effectiveLen = isSample ? (Number(f.length) || 0) * 0.01 : (Number(f.length) || 0);
    if (!best || effectiveLen > best._effectiveLen) {
      best = { ...f, _effectiveLen: effectiveLen };
      bestIdx = i;
    }
  }

  if (bestIdx >= 0) {
    return { file: files[bestIdx], index: bestIdx };
  }
  return null;
}

export function getVideoMimeType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.avi') return 'video/x-msvideo';
  if (ext === '.ts' || ext === '.m2ts') return 'video/mp2t';
  return 'application/octet-stream';
}

export function isBrowserNativeVideoFile(filename) {
  return BROWSER_NATIVE_EXT_RE.test(String(filename || '').trim());
}

export function parseTorrentioTitleInfo(rawName = '', rawTitle = '') {
  const combined = `${rawName} ${rawTitle}`;
  const qualityMatch = combined.match(/\b(2160p|4K|1080p|720p|480p)\b/i);
  const quality = qualityMatch ? (qualityMatch[1].toUpperCase() === '2160P' ? '4K' : qualityMatch[1].toUpperCase()) : 'HD';
  const seedersMatch = combined.match(/👤\s*(\d+)/);
  const seeders = seedersMatch ? parseInt(seedersMatch[1], 10) : 0;
  const sizeMatch = combined.match(/💾\s*([\d.]+)\s*(GB|MB)/i);
  const sizeGb = sizeMatch
    ? parseFloat(sizeMatch[1]) * (sizeMatch[2].toUpperCase() === 'MB' ? 1 / 1024 : 1)
    : 0;
  const isMp4 = /\.mp4\b/i.test(combined);
  const isMkv = /\.mkv\b/i.test(combined);
  const isHevcOrAv1 = /\b(x265|h\.?265|hevc|av1|10bit|dv|dolby\.?vision)\b/i.test(combined);
  const isH264 = /\b(x264|h\.?264|avc)\b/i.test(combined);
  return { quality, seeders, sizeGb, isMp4, isMkv, isHevcOrAv1, isH264 };
}

export function rankTorrentioStreams(rawStreams, options = {}) {
  const hasFfmpeg = Boolean(options.hasFfmpeg);
  const maxItems = Number(options.limit) > 0 ? Number(options.limit) : 8;
  const list = Array.isArray(rawStreams) ? rawStreams : [];

  const valid = [];
  const seenHashes = new Set();

  for (const s of list) {
    if (!s || typeof s !== 'object' || !isValidInfoHash(s.infoHash)) continue;
    const hash = String(s.infoHash).trim().toLowerCase();
    const dedupKey = `${hash}:${s.fileIdx ?? ''}`;
    if (seenHashes.has(dedupKey)) continue;
    seenHashes.add(dedupKey);

    const titleText = String(s.title || s.description || '');
    const nameText = String(s.name || '');
    if (/invalid.*apikey|api\s*key/i.test(`${nameText} ${titleText}`)) continue;

    const info = parseTorrentioTitleInfo(nameText, titleText);
    // Score lower = higher priority
    let score = 0;

    if (info.isMp4) score -= 25;
    else if (!hasFfmpeg && info.isMkv) score += 35;

    if (info.isH264) score -= 12;
    else if (info.isHevcOrAv1 && !hasFfmpeg) score += 15;

    if (info.quality === '1080P' || info.quality === '1080p') score -= 18;
    else if (info.quality === '4K') score -= hasFfmpeg ? 16 : 6;
    else if (info.quality === '720P' || info.quality === '720p') score -= 10;

    // Seeders give fast startup: strongly reward well-seeded swarms
    score -= Math.min(25, Math.floor(info.seeders / 8));
    if (info.seeders === 0) score += 30;

    // Very huge remux files (> 22GB) buffer much slower over residential/VPS links
    if (info.sizeGb > 22) score += 20;
    else if (info.sizeGb > 0 && info.sizeGb <= 6) score -= 5;

    valid.push({
      infoHash: hash,
      fileIdx: Number.isInteger(Number(s.fileIdx)) ? Number(s.fileIdx) : undefined,
      quality: info.quality,
      seeders: info.seeders,
      sizeGb: info.sizeGb,
      title: titleText.split(/\r?\n/)[0] || `Torrent ${info.quality}`,
      isMp4: info.isMp4,
      _score: score,
    });
  }

  return valid.sort((a, b) => a._score - b._score).slice(0, maxItems);
}

export function buildCorsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, X-Media-Duration',
    ...extra,
  };
}

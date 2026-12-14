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
  const firstLine = String(rawTitle || '').split(/\r?\n/)[0] || '';
  const qualityMatch = combined.match(/\b(2160p|4K|UHD|1080p|720p|480p)\b/i);
  const qRaw = qualityMatch ? qualityMatch[1].toUpperCase() : '';
  const quality = (qRaw === '2160P' || qRaw === '4K' || qRaw === 'UHD') ? '4K' : (qRaw || 'HD');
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

  const hasEnglish = /🇬🇧|🇺🇸|\b(eng|english|ingl[eê]s|original\s*\(?\s*eng)\b|\ben\//i.test(combined);
  const hasForeignMarker = /🇷🇺|🇺🇦|🇮🇹|🇫🇷|🇪🇸|🇩🇪|🇵🇹|🇧🇷|🇮🇳|🇨🇿|🇵🇱|🇹🇷|🇸🇦|🇯🇵|🇰🇷|🇨🇳|\b(rus|ita|vff|truefrench|french|vfq|fre|spa|castellano|latino|ger|deu|hin|hindi|tamil|telugu|ukr|pol|cze|cz|por|dub|mvo|dvo|avo|multi(?:-?audio)?|dual(?:-?audio)?)\b|[\u0400-\u04FF]/i.test(combined);
  const isForeignFirstTracker = /\b(rutracker|rutor|ilcorsaronero|torrent9|mejortorrent|zonatorrent)\b/i.test(combined);
  const isForeignOnly = (hasForeignMarker || isForeignFirstTracker) && !hasEnglish;
  const isMultiAudio = /🇬🇧\s*\/\s*[\uD83C]|[\uD83C][\uDDE6-\uDDFF].*\/.*[\uD83C][\uDDE6-\uDDFF]|multi(?:-?audio)?|dual(?:-?audio)?|\ben\/(?:ita|fr|es|de)|(?:ita|cz|rus|fre|spa)[\s./-]+en(?:g)?\b|dub\s*\+|original\s*\(eng\)/i.test(combined);
  const isForeignFirstMulti = Boolean(
    isMultiAudio && (
      isForeignFirstTracker ||
      /^[^\w]*[\u0400-\u04FF]/.test(firstLine) ||
      /(?:^|[.\s[(])(?:ita|rus|cz|fre|vff|spa|castellano|latino|ger|multi|dub)[.\s/\-+)\]]+(?:eng|en)\b/i.test(firstLine) ||
      /\bdub\s*\+/i.test(firstLine)
    )
  );

  return {
    quality,
    seeders,
    sizeGb,
    isMp4,
    isMkv,
    isHevcOrAv1,
    isH264,
    hasEnglish,
    isForeignOnly,
    isMultiAudio,
    isForeignFirstMulti,
  };
}

export function rankTorrentioStreams(rawStreams, options = {}) {
  const hasFfmpeg = Boolean(options.hasFfmpeg);
  const maxItems = Number(options.limit) > 0 ? Number(options.limit) : 8;
  const preferredLang = String(options.preferredLang || 'en').toLowerCase();
  const preferEnglish = preferredLang === 'en' || preferredLang === 'eng';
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

    if (info.isMp4) score -= hasFfmpeg ? 6 : 22;
    else if (!hasFfmpeg && info.isMkv) score += 38;

    if (info.isH264) score -= hasFfmpeg ? 4 : 10;
    else if (info.isHevcOrAv1 && !hasFfmpeg) score += 18;

    if (info.quality === '4K') score -= hasFfmpeg ? 22 : 6;
    else if (info.quality === '1080P' || info.quality === '1080p') score -= 21;
    else if (info.quality === '720P' || info.quality === '720p') score -= 8;

    // Seeders give fast startup: strongly reward healthy swarms & penalize dead/near-dead peers
    score -= Math.min(35, Math.floor(info.seeders / 5));
    if (info.seeders === 0) score += 50;
    else if (info.seeders < 5) score += 28;
    else if (info.seeders < 15) score += 10;

    // Very huge remux files (> 24GB) buffer slower, keep practical 4K/1080p rips accessible
    if (info.sizeGb > 30) score += 22;
    else if (info.sizeGb > 22) score += 12;
    else if (info.sizeGb > 0 && info.sizeGb <= 6) score -= 4;

    if (preferEnglish) {
      if (info.isForeignOnly) score += 200;
      else if (info.isForeignFirstMulti) score += 45;
      else if (info.isMultiAudio) score += 8;
      else score -= 16; // clean single-language English release
    }

    valid.push({
      infoHash: hash,
      fileIdx: Number.isInteger(Number(s.fileIdx)) ? Number(s.fileIdx) : undefined,
      quality: info.quality,
      seeders: info.seeders,
      sizeGb: info.sizeGb,
      title: titleText.split(/\r?\n/)[0] || `Torrent ${info.quality}`,
      isMp4: info.isMp4,
      isMultiAudio: info.isMultiAudio,
      isForeignOnly: info.isForeignOnly,
      isForeignFirstMulti: info.isForeignFirstMulti,
      _score: score,
    });
  }

  let pool = valid;
  if (preferEnglish && valid.some((item) => !item.isForeignOnly)) {
    pool = valid.filter((item) => !item.isForeignOnly);
  }

  pool.sort((a, b) => a._score - b._score);
  if (pool.length <= maxItems || maxItems < 2) {
    return pool.slice(0, maxItems);
  }

  // Ensure both top 4K and top 1080P options are represented cleanly
  const fourK = pool.filter((item) => item.quality === '4K');
  const tenEighty = pool.filter((item) => item.quality === '1080P');
  const perTierTarget = Math.max(1, Math.floor(maxItems / 2));

  const picked = [];
  const seenKeys = new Set();
  const pushUnique = (item) => {
    const key = `${item.infoHash}:${item.fileIdx ?? ''}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    picked.push(item);
  };

  for (const item of fourK.slice(0, perTierTarget)) pushUnique(item);
  for (const item of tenEighty.slice(0, perTierTarget)) pushUnique(item);
  for (const item of pool) {
    if (picked.length >= maxItems) break;
    pushUnique(item);
  }

  return picked.sort((a, b) => a._score - b._score).slice(0, maxItems);
}

const NON_ENGLISH_LANG_RX = /^(rus|ita|fre|fra|spa|ger|deu|ukr|hin|por|pol|tur|cze|ces|chi|zho|jpn|kor|ara|hun|dut|nld|swe|nor|dan|fin|gre|ell|heb|rum|ron|tha|vie|ind|may|msa|mal|tam|tel)$/i;
const ENGLISH_LANG_RX = /^(eng|en|english)$/i;
const FOREIGN_TITLE_HINT_RX = /\b(dub(?:bed)?|castellano|latino|russian|italian|french|spanish|german|hindi|ukrainian|portuguese|polish|turkish|czech|mvo|dvo|avo)\b|[\u0400-\u04FF]/i;

export function pickFfmpegAudioStreamIndex(ffmpegStderr, preferredLang = 'en') {
  const text = String(ffmpegStderr || '');
  const lines = text.split(/\r?\n/);
  const streams = [];
  let current = null;

  for (const line of lines) {
    const m = line.match(/^\s*Stream\s+#0:(\d+)(?:\(([^)]*)\))?:\s*Audio:\s*(.+)$/i);
    if (m) {
      current = {
        ordinal: streams.length,
        lang: String(m[2] || '').trim().toLowerCase(),
        details: String(m[3] || '').trim(),
        title: '',
        isDefault: /\(default\)/i.test(line),
      };
      streams.push(current);
      continue;
    }
    if (/^\s*Stream\s+#/i.test(line)) {
      current = null;
      continue;
    }
    if (current) {
      const titleMatch = line.match(/^\s*title\s*:\s*(.+)$/i);
      if (titleMatch) {
        current.title = `${current.title} ${titleMatch[1].trim()}`.trim();
      }
    }
  }

  if (streams.length <= 1) return 0;

  const pref = String(preferredLang || 'en').toLowerCase();
  const wantEnglish = pref === 'en' || pref === 'eng';

  let bestOrdinal = 0;
  let bestScore = -Infinity;

  for (const s of streams) {
    let sc = 0;
    const metaCombined = `${s.title} ${s.details}`;
    const isCommentOrAd = /\b(commentary|director|descriptive|description|audio\s*description|visually\s*impaired)\b/i.test(metaCombined);
    if (isCommentOrAd) sc -= 260;

    if (wantEnglish) {
      const hasEngTag = ENGLISH_LANG_RX.test(s.lang);
      const hasEngTitle = /\b(english|eng|original)\b/i.test(s.title) && !FOREIGN_TITLE_HINT_RX.test(s.title);
      const hasForeignTag = Boolean(s.lang && NON_ENGLISH_LANG_RX.test(s.lang));
      const hasForeignTitle = FOREIGN_TITLE_HINT_RX.test(s.title);

      if (hasEngTag) sc += 220;
      else if (hasEngTitle) sc += 140;

      if (hasForeignTag) sc -= 180;
      else if (hasForeignTitle) sc -= 140;

      if (!hasForeignTag && !hasForeignTitle && s.isDefault) sc += 10;
    } else if (pref && pref !== 'auto') {
      if (s.lang === pref || s.lang.startsWith(pref)) sc += 220;
      else if (s.isDefault) sc += 10;
    } else if (s.isDefault) {
      sc += 20;
    }

    if (/\b(7\.1|5\.1|atmos|truehd|dts-hd|eac3)\b/i.test(s.details)) sc += 8;

    // Slight bias toward earlier track on exact ties
    sc -= s.ordinal * 0.1;

    if (sc > bestScore) {
      bestScore = sc;
      bestOrdinal = s.ordinal;
    }
  }

  return bestOrdinal;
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

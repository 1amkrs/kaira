export const FS_PLUS_BASE_URL = 'https://fs.plus.net.bd';
export const ARCHIVE_111477_BASE_URL = 'https://a.111477.xyz';
export const ALLOWED_ARCHIVE_ORIGINS = [FS_PLUS_BASE_URL, ARCHIVE_111477_BASE_URL];

const MOVIE_CATEGORIES = ['English', 'South-Indian', 'Hindi', 'Asian', 'Foreign', 'Indian-Bangla'];
const SERIES_CATEGORIES = ['English', 'Japanese-Anime-Animated', 'Korean', 'Indian-Web-Shows', 'Foreign', 'Pakistani-TV-Series'];
const VIDEO_EXT_RX = /\.(mp4|m4v|webm)$/i;
const ARCHIVE_111477_VIDEO_EXT_RX = /\.(mp4|m4v|webm|mkv)$/i;
const ARCHIVE_111477_NATIVE_EXT_RX = /\.(mp4|m4v|webm)$/i;
const SUBTITLE_EXT_RX = /\.(srt|vtt)$/i;
const DIR_CACHE_TTL_MS = 10 * 60 * 1000;
const DIR_MAX_CACHE_ENTRIES = 180;
const INDEX_CACHE_TTL_MS = 60 * 60 * 1000;
const RATE_LIMIT_COOLDOWN_MS = 45 * 1000;

const dirCache = new Map();

function decodeHtmlEntities(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;/gi, "'");
}

export function parseSizeToGb(sizeStr) {
  const m = String(sizeStr || '').trim().match(/^([\d.]+)\s*(B|KB|MB|GB|TB)$/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  const unit = m[2].toUpperCase();
  if (unit === 'TB') return val * 1024;
  if (unit === 'GB') return val;
  if (unit === 'MB') return val / 1024;
  if (unit === 'KB') return val / (1024 * 1024);
  return val / (1024 * 1024 * 1024);
}

export function parseQualityFromFilename(name) {
  const m = String(name || '').match(/(?:^|[^a-z0-9])(2160p|4K|UHD|1080p|720p|480p)(?:[^a-z0-9]|$)/i);
  if (!m) return 'HD';
  const q = m[1].toUpperCase();
  return (q === '2160P' || q === '4K' || q === 'UHD') ? '4K' : q;
}

export function parseH5aiFallbackEntries(html) {
  const text = String(html || '');
  const entries = [];
  const rowRx = /<td class="fb-n"><a href="([^"]+)">([^<]+)<\/a><\/td><td class="fb-d">([^<]*)<\/td><td class="fb-s">([^<]*)<\/td>/g;
  let m;
  while ((m = rowRx.exec(text)) !== null) {
    const href = decodeHtmlEntities(m[1]).trim();
    const name = decodeHtmlEntities(m[2]).trim();
    if (!href || !name || name === 'Parent Directory') continue;
    entries.push({
      href,
      name,
      isDir: href.endsWith('/'),
      date: m[3].trim(),
      size: decodeHtmlEntities(m[4]).trim(),
      sizeGb: parseSizeToGb(decodeHtmlEntities(m[4]).trim()),
    });
  }
  return entries;
}

export function normalizeArchiveTitle(raw) {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\[tmdb-\d+\]/gi, ' ')
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ')
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractYearFromFolderName(name) {
  const m = String(name || '').match(/\(\s*((?:19|20)\d{2})\s*\)|\b((?:19|20)\d{2})\b/);
  return m ? Number(m[1] || m[2]) : null;
}

export function extractTmdbIdFromFolderName(name) {
  const m = String(name || '').match(/\[tmdb-(\d+)\]/i);
  return m ? m[1] : '';
}

export function scoreArchiveFolderMatch(folderName, queryTitle, queryYear = null, queryTmdbId = '') {
  const cleanQuery = normalizeArchiveTitle(queryTitle);
  const cleanFolder = normalizeArchiveTitle(folderName);
  const folderTmdb = extractTmdbIdFromFolderName(folderName);
  const targetTmdb = String(queryTmdbId || '').trim();

  if (targetTmdb && folderTmdb && folderTmdb === targetTmdb) {
    return 1000;
  }
  if (!cleanQuery || !cleanFolder) return 0;

  const folderYear = extractYearFromFolderName(folderName);
  const targetYear = Number(queryYear) || null;
  const yearExact = Boolean(targetYear && folderYear && folderYear === targetYear);
  const yearClose = Boolean(targetYear && folderYear && Math.abs(folderYear - targetYear) <= 1);
  const yearMismatch = Boolean(targetYear && folderYear && Math.abs(folderYear - targetYear) > 1);

  if (yearMismatch) return 0;

  if (cleanFolder === cleanQuery) {
    if (yearExact) return 520;
    if (yearClose) return 440;
    return targetYear ? 360 : 450;
  }

  // Handle "Title - Subtitle" or "Title (US)" folder variants safely
  const strippedQuery = cleanQuery.replace(/^the\s+/, '');
  const strippedFolder = cleanFolder.replace(/^the\s+/, '');
  if (strippedQuery && strippedFolder === strippedQuery) {
    return yearExact ? 500 : (yearClose ? 420 : 350);
  }

  // Token-equality for cases like "Aadarsha Kutumbam House No 47 - AK 47" vs "Aadarsha Kutumbam House No 47"
  if (cleanQuery.length >= 4 && cleanFolder.startsWith(cleanQuery + ' ') && yearExact) {
    return 320;
  }

  return 0;
}

export function matchesEpisodeFilename(filename, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  if (!Number.isInteger(s) || !Number.isInteger(e) || s < 1 || e < 1) return false;
  const text = String(filename || '');
  const sPad = String(s).padStart(2, '0');
  const ePad = String(e).padStart(2, '0');
  const patterns = [
    new RegExp(`(?:^|[^a-z0-9])s0*${s}[\\s._-]*e0*${e}(?:[^0-9]|$)`, 'i'),
    new RegExp(`(?:^|[^a-z0-9])0*${s}x0*${e}(?:[^0-9]|$)`, 'i'),
    new RegExp(`s${sPad}e${ePad}`, 'i'),
  ];
  return patterns.some((rx) => rx.test(text));
}

export function getArchiveReferer(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (ALLOWED_ARCHIVE_ORIGINS.includes(parsed.origin)) {
      return `${parsed.origin}/`;
    }
  } catch {}
  return `${FS_PLUS_BASE_URL}/`;
}

export function isAllowedArchiveSubtitleUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (!ALLOWED_ARCHIVE_ORIGINS.includes(parsed.origin)) return false;
    return SUBTITLE_EXT_RX.test(decodeURIComponent(parsed.pathname));
  } catch {
    return false;
  }
}

export function resolveMovieYearBucket(year, availableDirs = []) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1900) return [];
  const exact = String(y);
  const buckets = [];
  const hasDir = (name) => availableDirs.length === 0 || availableDirs.includes(name);

  if (y <= 1999 && hasDir('1900-1999')) buckets.push('1900-1999');
  else if (y >= 2000 && y <= 2010 && hasDir('2000-2010')) buckets.push('2000-2010');
  else if (hasDir(exact)) buckets.push(exact);

  // Check ±1 year bucket for festival/theatrical date drift
  for (const delta of [-1, 1]) {
    const adj = y + delta;
    const adjName = adj <= 1999 ? '1900-1999' : (adj <= 2010 ? '2000-2010' : String(adj));
    if (hasDir(adjName) && !buckets.includes(adjName)) buckets.push(adjName);
  }
  return buckets;
}

function orderMovieCategories(country = '', genres = '') {
  const hint = `${country} ${genres}`.toLowerCase();
  if (/\b(india|malayalam|tamil|telugu|kannada|south indian)\b/.test(hint)) {
    return ['South-Indian', 'Hindi', 'English', 'Asian', 'Foreign', 'Indian-Bangla'];
  }
  if (/\b(hindi|bollywood)\b/.test(hint)) {
    return ['Hindi', 'South-Indian', 'English', 'Asian', 'Foreign', 'Indian-Bangla'];
  }
  if (/\b(japan|korea|china|hong kong|taiwan|thailand|indonesia|vietnam)\b/.test(hint)) {
    return ['Asian', 'English', 'Foreign', 'South-Indian', 'Hindi', 'Indian-Bangla'];
  }
  if (/\b(france|spain|italy|germany|russia|mexico|brazil|iran|turkey)\b/.test(hint)) {
    return ['Foreign', 'English', 'Asian', 'South-Indian', 'Hindi', 'Indian-Bangla'];
  }
  return MOVIE_CATEGORIES;
}

function orderSeriesCategories(country = '', genres = '', isAnime = false) {
  const hint = `${country} ${genres}`.toLowerCase();
  if (isAnime || /\b(anime|animation)\b/.test(hint)) {
    return ['Japanese-Anime-Animated', 'English', 'Korean', 'Foreign', 'Indian-Web-Shows', 'Pakistani-TV-Series'];
  }
  if (/\b(korea|south korea)\b/.test(hint)) {
    return ['Korean', 'English', 'Japanese-Anime-Animated', 'Foreign', 'Indian-Web-Shows', 'Pakistani-TV-Series'];
  }
  if (/\b(india|hindi|malayalam|tamil|telugu)\b/.test(hint)) {
    return ['Indian-Web-Shows', 'English', 'Foreign', 'Korean', 'Japanese-Anime-Animated', 'Pakistani-TV-Series'];
  }
  return SERIES_CATEGORIES;
}

function inferSubtitleLanguage(filename) {
  const lower = String(filename || '').toLowerCase();
  if (/\.(?:en|eng|english)\.(?:srt|vtt)$/i.test(lower) || /\benglish\b/i.test(lower)) return 'en';
  if (/\.(?:es|spa|spanish)\.(?:srt|vtt)$/i.test(lower)) return 'es';
  if (/\.(?:fr|fre|fra|french)\.(?:srt|vtt)$/i.test(lower)) return 'fr';
  if (/\.(?:hi|hin|hindi)\.(?:srt|vtt)$/i.test(lower)) return 'hi';
  if (/\.(?:ml|mal|malayalam)\.(?:srt|vtt)$/i.test(lower)) return 'ml';
  return 'en';
}

function formatArchiveUrl(href) {
  if (/^https?:\/\//i.test(href)) return href;
  return `${FS_PLUS_BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`;
}

export function createFsPlusResolver(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(options.timeoutMs || 3500);
  const ttlMs = Number(options.cacheTtlMs || DIR_CACHE_TTL_MS);
  const unreachableCooldownMs = Number(options.unreachableCooldownMs || 2 * 60 * 1000);
  let unreachableUntil = 0;

  async function listDir(dirPath) {
    const key = dirPath;
    const cached = dirCache.get(key);
    if (cached && Date.now() - cached.at < ttlMs) {
      return cached.entries;
    }
    if (Date.now() < unreachableUntil) {
      return [];
    }

    const url = formatArchiveUrl(dirPath);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!res.ok) return [];
      const html = await res.text();
      const entries = parseH5aiFallbackEntries(html);
      if (dirCache.size >= DIR_MAX_CACHE_ENTRIES) {
        const oldestKey = dirCache.keys().next().value;
        if (oldestKey) dirCache.delete(oldestKey);
      }
      dirCache.set(key, { at: Date.now(), entries });
      return entries;
    } catch {
      unreachableUntil = Date.now() + unreachableCooldownMs;
      return [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function collectMediaAndSubs(folderHref, optionsInner = {}) {
    const { season = null, episode = null, isShow = false } = optionsInner;
    let items = await listDir(folderHref);
    if (items.length === 0) return { videos: [], subtitles: [] };

    if (isShow && season && episode) {
      const seasonNum = Number(season);
      const seasonDirs = items.filter((x) => {
        if (!x.isDir) return false;
        const m = x.name.match(/(?:season|s)[\s._-]*0*(\d+)\b/i);
        return m && Number(m[1]) === seasonNum;
      });
      if (seasonDirs.length > 0) {
        const collected = [];
        for (const sd of seasonDirs) {
          collected.push(...(await listDir(sd.href)));
        }
        items = collected;
      }
    }

    let videos = items.filter((x) => !x.isDir && VIDEO_EXT_RX.test(x.name) && !/\bsample\b/i.test(x.name));
    let subtitles = items.filter((x) => !x.isDir && SUBTITLE_EXT_RX.test(x.name));

    if (isShow && season && episode) {
      videos = videos.filter((x) => matchesEpisodeFilename(x.name, season, episode));
      subtitles = subtitles.filter((x) => matchesEpisodeFilename(x.name, season, episode));
    } else if (videos.length === 0) {
      const subDir = items.find((x) => x.isDir && !/^subs?$/i.test(x.name));
      if (subDir) {
        const nested = await listDir(subDir.href);
        videos = nested.filter((x) => !x.isDir && VIDEO_EXT_RX.test(x.name) && !/\bsample\b/i.test(x.name));
        subtitles.push(...nested.filter((x) => !x.isDir && SUBTITLE_EXT_RX.test(x.name)));
      }
    }

    // Check Subs/ folder for extra English subtitle when none sit directly beside video
    if (!isShow && subtitles.length === 0) {
      const subsDir = items.find((x) => x.isDir && /^subs?$/i.test(x.name));
      if (subsDir) {
        const nestedSubs = await listDir(subsDir.href);
        subtitles = nestedSubs.filter((x) => !x.isDir && SUBTITLE_EXT_RX.test(x.name));
      }
    }

    videos.sort((a, b) => {
      const qRank = (q) => (q === '4K' ? 4 : q === '1080P' ? 3 : q === '720P' ? 2 : 1);
      const diff = qRank(parseQualityFromFilename(b.name)) - qRank(parseQualityFromFilename(a.name));
      if (diff !== 0) return diff;
      return b.sizeGb - a.sizeGb;
    });

    return { videos, subtitles };
  }

  async function resolve({ title = '', year = null, kind = 'movie', tmdbId = '', season = null, episode = null, country = '', genres = '', isAnime = false } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle && !tmdbId) return { ok: true, sources: [], subtitles: [] };

    const isShow = kind === 'show' || kind === 'series' || kind === 'tv' || kind === 'anime' || Boolean(season && episode);
    let bestMatch = null;

    if (isShow) {
      const cats = orderSeriesCategories(country, genres, isAnime || kind === 'anime');
      for (const cat of cats) {
        const entries = await listDir(`/TV-Series/${encodeURIComponent(cat)}/`);
        let topInCat = null;
        for (const e of entries) {
          if (!e.isDir) continue;
          const sc = scoreArchiveFolderMatch(e.name, cleanTitle, year, tmdbId);
          if (sc > 0 && (!topInCat || sc > topInCat.score)) {
            topInCat = { entry: e, score: sc, category: cat };
          }
        }
        if (topInCat && (!bestMatch || topInCat.score > bestMatch.score)) {
          bestMatch = topInCat;
          if (bestMatch.score >= 500) break;
        }
      }
    } else {
      const cats = orderMovieCategories(country, genres);
      const defaultBuckets = resolveMovieYearBucket(year);
      for (const cat of cats) {
        const yearDirs = await listDir(`/Movies/${encodeURIComponent(cat)}/`);
        const availableNames = yearDirs.filter((d) => d.isDir).map((d) => d.name);
        const buckets = year ? resolveMovieYearBucket(year, availableNames) : (defaultBuckets.length ? defaultBuckets : availableNames.slice(-3).reverse());
        for (const bucket of buckets) {
          const entries = await listDir(`/Movies/${encodeURIComponent(cat)}/${encodeURIComponent(bucket)}/`);
          let topInBucket = null;
          for (const e of entries) {
            if (!e.isDir) continue;
            const sc = scoreArchiveFolderMatch(e.name, cleanTitle, year, tmdbId);
            if (sc > 0 && (!topInBucket || sc > topInBucket.score)) {
              topInBucket = { entry: e, score: sc, category: `${cat}/${bucket}` };
            }
          }
          if (topInBucket && (!bestMatch || topInBucket.score > bestMatch.score)) {
            bestMatch = topInBucket;
            if (bestMatch.score >= 500) break;
          }
        }
        if (bestMatch && bestMatch.score >= 500) break;
      }

      if (!bestMatch) {
        const docEntries = await listDir('/Video%20%26%20Documentary/Documentary-Films/');
        for (const e of docEntries) {
          if (!e.isDir) continue;
          const sc = scoreArchiveFolderMatch(e.name, cleanTitle, year, tmdbId);
          if (sc > 0 && (!bestMatch || sc > bestMatch.score)) {
            bestMatch = { entry: e, score: sc, category: 'Documentary-Films' };
          }
        }
      }
    }

    if (!bestMatch) {
      return { ok: true, sources: [], subtitles: [] };
    }

    const { videos, subtitles } = await collectMediaAndSubs(bestMatch.entry.href, {
      isShow,
      season,
      episode,
    });

    const folderUrl = formatArchiveUrl(bestMatch.entry.href);
    const sources = videos.slice(0, 4).map((v, idx) => {
      const quality = parseQualityFromFilename(v.name);
      const sizeLabel = v.sizeGb > 0 ? ` (${v.sizeGb.toFixed(1)} GB)` : (idx > 0 ? ` #${idx + 1}` : '');
      return {
        name: `PlusNet${sizeLabel}`,
        provider: 'plusnet',
        kind: 'mp4',
        src: formatArchiveUrl(v.href),
        quality,
        sizeGb: Number(v.sizeGb.toFixed(2)),
        group: 'dedicated',
        steady: true,
        verifiedLive: true,
        noCors: true,
        isArchive: true,
        folder: bestMatch.entry.name,
        folderUrl,
        category: bestMatch.category,
      };
    });

    const formattedSubs = subtitles.slice(0, 6).map((s) => {
      const rawUrl = formatArchiveUrl(s.href);
      return {
        language: inferSubtitleLanguage(s.name),
        src: `/api/archive/sub?url=${encodeURIComponent(rawUrl)}`,
        sdh: /\b(sdh|cc|hi)\b/i.test(s.name),
        source: 'PlusNet Archive',
      };
    });

    return { ok: true, match: bestMatch.entry.name, category: bestMatch.category, folderUrl, sources, subtitles: formattedSubs };
  }

  return { listDir, resolve };
}

export function parseArchive111477Entries(html) {
  const text = String(html || '');
  const entries = [];
  const rowRx = /<tr\b[^>]*data-entry="true"[^>]*data-name="([^"]*)"[^>]*data-url="([^"]*)"[^>]*>[\s\S]*?<td\b[^>]*data-sort="(-?\d+)"[^>]*>/gi;
  let m;
  while ((m = rowRx.exec(text)) !== null) {
    const name = decodeHtmlEntities(m[1]).trim();
    const href = decodeHtmlEntities(m[2]).trim();
    const bytes = Number(m[3]);
    if (!href || !name || name === '..' || name === 'Parent Directory') continue;
    const isDir = href.endsWith('/') || bytes < 0;
    const sizeGb = (!isDir && Number.isFinite(bytes) && bytes > 0)
      ? bytes / (1024 * 1024 * 1024)
      : 0;
    entries.push({
      href,
      name,
      isDir,
      bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
      sizeGb,
    });
  }
  return entries;
}

export function build111477TitleVariants(rawTitle) {
  const base = String(rawTitle || '')
    .replace(/\(\s*(?:19|20)\d{2}\s*\)\s*$/, '')
    .trim();
  if (!base) return [];
  const variants = [];
  const push = (val) => {
    const clean = String(val || '').replace(/\s+/g, ' ').trim();
    if (clean && !variants.includes(clean)) variants.push(clean);
  };
  // Exact title first
  push(base);
  // a.111477.xyz replaces colons with " - " (e.g. "Spider-Man - No Way Home")
  if (base.includes(':')) {
    push(base.replace(/\s*:\s*/g, ' - '));
    push(base.replace(/\s*:\s*/g, ' '));
  }
  // Strip filesystem-unsafe characters
  push(base.replace(/[\/\\?*|"<>&]/g, '').replace(/\s*:\s*/g, ' - '));
  push(base.replace(/[:\/\\?*|"<>&]/g, ''));
  return variants.slice(0, 4);
}

function encodeArchivePathSegment(segment) {
  return encodeURIComponent(String(segment || '')).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function formatArchive111477Url(href) {
  if (/^https?:\/\//i.test(href)) return href;
  return `${ARCHIVE_111477_BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`;
}

function rankArchive111477Video(a, b) {
  const aNative = ARCHIVE_111477_NATIVE_EXT_RX.test(a.name) ? 1 : 0;
  const bNative = ARCHIVE_111477_NATIVE_EXT_RX.test(b.name) ? 1 : 0;
  if (bNative !== aNative) return bNative - aNative;

  const isRemux = (name) => /\bremux\b/i.test(name);
  const aRemux = isRemux(a.name) ? 1 : 0;
  const bRemux = isRemux(b.name) ? 1 : 0;
  if (aRemux !== bRemux) return aRemux - bRemux;

  // Prefer practical browser-streamable sizes (<= 10 GB) before giant disc rips
  const sizeBucket = (gb) => {
    if (gb <= 0) return 2;
    if (gb <= 10) return 0;
    if (gb <= 20) return 1;
    return 3;
  };
  const sbDiff = sizeBucket(a.sizeGb) - sizeBucket(b.sizeGb);
  if (sbDiff !== 0) return sbDiff;

  const qRank = (q) => (q === '1080P' ? 4 : q === '4K' ? 3 : q === '720P' ? 2 : 1);
  const qDiff = qRank(parseQualityFromFilename(b.name)) - qRank(parseQualityFromFilename(a.name));
  if (qDiff !== 0) return qDiff;

  return (a.sizeGb || 99) - (b.sizeGb || 99);
}

function isPlayableArchive111477Video(entry) {
  if (!entry || entry.isDir) return false;
  const name = String(entry.name || '');
  if (!ARCHIVE_111477_VIDEO_EXT_RX.test(name)) return false;
  if (/\bsample\b|\btrailer\b|\bfeaturette\b|\bpart\d{2,3}\b|\bcd[12]\b/i.test(name)) return false;
  return true;
}

export function createArchive111477Resolver(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(options.timeoutMs || 6500);
  const folderTtlMs = Number(options.cacheTtlMs || DIR_CACHE_TTL_MS);
  const indexTtlMs = Number(options.indexTtlMs || INDEX_CACHE_TTL_MS);
  const enableIndexFallback = options.enableIndexFallback !== false;

  const cache = new Map();
  const inflight = new Map();
  let rateLimitedUntil = 0;

  async function fetchEntries(dirPath, isLargeIndex = false) {
    const ttl = isLargeIndex ? indexTtlMs : folderTtlMs;
    const cached = cache.get(dirPath);
    if (cached && Date.now() - cached.at < ttl) {
      return { status: cached.status, entries: cached.entries };
    }
    if (Date.now() < rateLimitedUntil) {
      return { status: 429, entries: [] };
    }
    if (inflight.has(dirPath)) {
      return inflight.get(dirPath);
    }

    const url = formatArchive111477Url(dirPath);
    const task = (async () => {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), isLargeIndex ? Math.max(timeoutMs, 10000) : timeoutMs) : null;
      try {
        const res = await fetchImpl(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0',
            Referer: `${ARCHIVE_111477_BASE_URL}/`,
          },
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (res.status === 429) {
          rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          return { status: 429, entries: [] };
        }
        if (!res.ok) {
          const result = { status: res.status, entries: [] };
          if (res.status === 404) {
            cache.set(dirPath, { at: Date.now(), ...result });
          }
          return result;
        }
        const html = await res.text();
        const entries = parseArchive111477Entries(html);
        if (cache.size >= DIR_MAX_CACHE_ENTRIES) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey) cache.delete(oldestKey);
        }
        const result = { status: res.status, entries };
        cache.set(dirPath, { at: Date.now(), ...result });
        return result;
      } catch {
        return { status: 0, entries: [] };
      } finally {
        if (timer) clearTimeout(timer);
        inflight.delete(dirPath);
      }
    })();

    inflight.set(dirPath, task);
    return task;
  }

  async function findInIndex(rootPath, cleanTitle, year, tmdbId) {
    const { entries } = await fetchEntries(rootPath, true);
    let best = null;
    for (const e of entries) {
      if (!e.isDir) continue;
      const sc = scoreArchiveFolderMatch(e.name, cleanTitle, year, tmdbId);
      if (sc > 0 && (!best || sc > best.score)) {
        best = { entry: e, score: sc };
        if (best.score >= 520) break;
      }
    }
    return best ? best.entry : null;
  }

  async function resolve({ title = '', year = null, kind = 'movie', tmdbId = '', season = null, episode = null, country = '', genres = '', isAnime = false } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return { ok: true, sources: [], subtitles: [] };

    const isShow = kind === 'show' || kind === 'series' || kind === 'tv' || kind === 'anime' || Boolean(season && episode);
    const variants = build111477TitleVariants(cleanTitle);
    const hint = `${country} ${genres}`.toLowerCase();
    const isKorean = /\b(korea|south korea|korean|kdrama|k-drama)\b/.test(hint);
    const isAsian = !isAnime && /\b(japan|china|hong kong|taiwan|thailand|indonesia|vietnam|asia|asian)\b/.test(hint);

    let folderHref = '';
    let folderName = '';
    let category = isShow ? 'tvs' : 'movies';
    let entries = [];

    if (isShow) {
      const seasonNum = Math.max(1, Number(season) || 1);
      // 1. Direct season path probe avoids hitting parent index and minimizes requests
      for (const variant of variants) {
        const directSeasonPath = `/tvs/${encodeArchivePathSegment(variant)}/Season%20${seasonNum}/`;
        const res = await fetchEntries(directSeasonPath);
        if (res.status === 200 && res.entries.length > 0) {
          folderHref = directSeasonPath;
          folderName = `${variant} - Season ${seasonNum}`;
          category = 'tvs';
          entries = res.entries;
          break;
        }
        if (res.status === 429) break;
      }

      // 2. Try show root folder in case seasons use S01 / Specials / flat episode layout
      if (entries.length === 0) {
        for (const variant of variants) {
          const showRootPath = `/tvs/${encodeArchivePathSegment(variant)}/`;
          const res = await fetchEntries(showRootPath);
          if (res.status === 200 && res.entries.length > 0) {
            const seasonDir = res.entries.find((e) => {
              if (!e.isDir) return false;
              const m = e.name.match(/(?:season|s)[\s._-]*0*(\d+)\b/i);
              return m && Number(m[1]) === seasonNum;
            });
            if (seasonDir) {
              const sRes = await fetchEntries(seasonDir.href);
              if (sRes.status === 200 && sRes.entries.length > 0) {
                folderHref = seasonDir.href;
                folderName = `${variant} - ${seasonDir.name}`;
                entries = sRes.entries;
                break;
              }
            } else {
              folderHref = showRootPath;
              folderName = variant;
              entries = res.entries;
              break;
            }
          }
          if (res.status === 429) break;
        }
      }

      // 3. Index fallback only when direct probe missed
      if (entries.length === 0 && enableIndexFallback && Date.now() >= rateLimitedUntil) {
        const searchRoots = isKorean
          ? ['/kdrama/', '/tvs/', '/asiandrama/']
          : (isAsian ? ['/asiandrama/', '/tvs/', '/kdrama/'] : ['/tvs/']);
        for (const root of searchRoots) {
          const hit = await findInIndex(root, cleanTitle, year, tmdbId);
          if (hit) {
            const showItems = await fetchEntries(hit.href);
            const seasonDir = showItems.entries.find((e) => {
              if (!e.isDir) return false;
              const m = e.name.match(/(?:season|s)[\s._-]*0*(\d+)\b/i);
              return m && Number(m[1]) === seasonNum;
            });
            if (seasonDir) {
              const sRes = await fetchEntries(seasonDir.href);
              folderHref = seasonDir.href;
              folderName = `${hit.name} - ${seasonDir.name}`;
              category = root.replace(/\//g, '');
              entries = sRes.entries;
            } else {
              folderHref = hit.href;
              folderName = hit.name;
              category = root.replace(/\//g, '');
              entries = showItems.entries;
            }
            if (entries.length > 0) break;
          }
        }
      }
    } else {
      const targetYear = Number(year) || null;
      // 1. Direct movie path probe (handles exact title and colon -> " - " folders)
      if (targetYear) {
        for (const variant of variants) {
          const directMoviePath = `/movies/${encodeArchivePathSegment(`${variant} (${targetYear})`)}/`;
          const res = await fetchEntries(directMoviePath);
          if (res.status === 200 && res.entries.length > 0) {
            folderHref = directMoviePath;
            folderName = `${variant} (${targetYear})`;
            category = 'movies';
            entries = res.entries;
            break;
          }
          if (res.status === 429) break;
        }
      }

      // 2. Fallback to cached /movies/ index scan if direct path missed
      if (entries.length === 0 && enableIndexFallback && Date.now() >= rateLimitedUntil) {
        const hit = await findInIndex('/movies/', cleanTitle, targetYear, tmdbId);
        if (hit) {
          const res = await fetchEntries(hit.href);
          if (res.status === 200 && res.entries.length > 0) {
            folderHref = hit.href;
            folderName = hit.name;
            category = 'movies';
            entries = res.entries;
          }
        }
      }
    }

    if (entries.length === 0) {
      return { ok: true, sources: [], subtitles: [] };
    }

    let videos = entries.filter(isPlayableArchive111477Video);
    let subtitles = entries.filter((e) => !e.isDir && SUBTITLE_EXT_RX.test(e.name));

    if (isShow && season && episode) {
      videos = videos.filter((e) => matchesEpisodeFilename(e.name, season, episode));
      subtitles = subtitles.filter((e) => matchesEpisodeFilename(e.name, season, episode));
    }

    videos.sort(rankArchive111477Video);

    const folderUrl = folderHref ? formatArchive111477Url(folderHref) : '';
    const sources = videos.slice(0, 4).map((v, idx) => {
      const quality = parseQualityFromFilename(v.name);
      const isNativeMp4 = ARCHIVE_111477_NATIVE_EXT_RX.test(v.name);
      const sizeLabel = v.sizeGb > 0 ? ` (${v.sizeGb.toFixed(1)} GB)` : (idx > 0 ? ` #${idx + 1}` : '');
      const kindLabel = isNativeMp4 ? 'mp4' : 'mkv';
      return {
        name: `111477${sizeLabel}`,
        provider: '111477',
        kind: kindLabel,
        src: formatArchive111477Url(v.href),
        quality,
        sizeGb: Number(v.sizeGb.toFixed(2)),
        group: 'dedicated',
        steady: isNativeMp4,
        verifiedLive: false,
        noCors: true,
        isArchive: true,
        folder: folderName,
        folderUrl,
        category,
      };
    });

    const formattedSubs = subtitles.slice(0, 6).map((s) => {
      const rawUrl = formatArchive111477Url(s.href);
      return {
        language: inferSubtitleLanguage(s.name),
        src: `/api/archive/sub?url=${encodeURIComponent(rawUrl)}`,
        sdh: /\b(sdh|cc|hi)\b/i.test(s.name),
        source: '111477 Archive',
      };
    });

    return {
      ok: true,
      match: folderName,
      category,
      folderUrl,
      sources,
      subtitles: formattedSubs,
    };
  }

  return { fetchEntries, resolve };
}

export function createCombinedArchiveResolver(options = {}) {
  const fsPlus = options.fsPlusResolver || createFsPlusResolver(options.fsPlusOptions || options);
  const archive111477 = options.archive111477Resolver || createArchive111477Resolver(options.archive111477Options || options);

  async function resolve(params = {}) {
    const requested = String(params.source || 'all').toLowerCase();
    const runFsPlus = requested === 'all' || requested === 'plusnet' || requested === 'fsplus';
    const run111477 = requested === 'all' || requested === '111477' || requested === 'a111477';

    const empty = { ok: true, sources: [], subtitles: [] };
    const [plusSettled, aSettled] = await Promise.allSettled([
      runFsPlus ? fsPlus.resolve(params) : Promise.resolve(empty),
      run111477 ? archive111477.resolve(params) : Promise.resolve(empty),
    ]);

    const plusRes = plusSettled.status === 'fulfilled' && plusSettled.value ? plusSettled.value : empty;
    const aRes = aSettled.status === 'fulfilled' && aSettled.value ? aSettled.value : empty;

    const plusSources = Array.isArray(plusRes.sources) ? plusRes.sources : [];
    const aSources = Array.isArray(aRes.sources) ? aRes.sources : [];
    const aNative = aSources.filter((s) => s.kind === 'mp4');
    const aMkv = aSources.filter((s) => s.kind !== 'mp4');

    const sources = [...plusSources, ...aNative, ...aMkv];
    const subtitles = [
      ...(Array.isArray(plusRes.subtitles) ? plusRes.subtitles : []),
      ...(Array.isArray(aRes.subtitles) ? aRes.subtitles : []),
    ];

    return {
      ok: true,
      match: plusRes.match || aRes.match || '',
      category: plusRes.category || aRes.category || '',
      folderUrl: plusRes.folderUrl || aRes.folderUrl || '',
      matches: {
        plusnet: plusRes.match || null,
        a111477: aRes.match || null,
      },
      folders: {
        plusnet: plusRes.folderUrl || null,
        a111477: aRes.folderUrl || null,
      },
      sources,
      subtitles,
    };
  }

  return { resolve, fsPlus, archive111477 };
}

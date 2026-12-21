export const FS_PLUS_BASE_URL = 'https://fs.plus.net.bd';

const MOVIE_CATEGORIES = ['English', 'South-Indian', 'Hindi', 'Asian', 'Foreign', 'Indian-Bangla'];
const SERIES_CATEGORIES = ['English', 'Japanese-Anime-Animated', 'Korean', 'Indian-Web-Shows', 'Foreign', 'Pakistani-TV-Series'];
const VIDEO_EXT_RX = /\.(mp4|m4v|webm)$/i;
const SUBTITLE_EXT_RX = /\.(srt|vtt)$/i;
const DIR_CACHE_TTL_MS = 10 * 60 * 1000;
const DIR_MAX_CACHE_ENTRIES = 180;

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

export function isAllowedArchiveSubtitleUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.origin !== FS_PLUS_BASE_URL) return false;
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
  const timeoutMs = Number(options.timeoutMs || 7000);
  const ttlMs = Number(options.cacheTtlMs || DIR_CACHE_TTL_MS);

  async function listDir(dirPath) {
    const key = dirPath;
    const cached = dirCache.get(key);
    if (cached && Date.now() - cached.at < ttlMs) {
      return cached.entries;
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

    const sources = videos.slice(0, 4).map((v, idx) => {
      const quality = parseQualityFromFilename(v.name);
      const sizeLabel = v.sizeGb > 0 ? ` (${v.sizeGb.toFixed(1)} GB)` : (idx > 0 ? ` #${idx + 1}` : '');
      return {
        name: `PlusNet${sizeLabel}`,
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

    return { ok: true, match: bestMatch.entry.name, category: bestMatch.category, sources, subtitles: formattedSubs };
  }

  return { listDir, resolve };
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface StreamSourceItem {
  name: string;
  kind: 'hls' | 'embed' | string;
  src: string;
  quality?: string;
  group?: string;
  has?: boolean;
}

export function parseSubtitleTimestamp(raw: string): number {
  const cleaned = String(raw || '').trim().replace(',', '.');
  const match = cleaned.match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!match) return NaN;
  const hours = match[1] ? parseInt(match[1], 10) : 0;
  const minutes = parseInt(match[2], 10);
  const seconds = parseInt(match[3], 10);
  const msStr = (match[4] || '0').padEnd(3, '0').slice(0, 3);
  const ms = parseInt(msStr, 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds) || !Number.isFinite(ms)) {
    return NaN;
  }
  return hours * 3600 + minutes * 60 + seconds + ms / 1000;
}

function cleanCueText(rawText: string): string {
  return rawText
    // Strip ASS/SSA style override tags like {\an8}
    .replace(/\{\\[^}]+\}/g, '')
    // Convert <br> tags to newlines
    .replace(/<br\s*\/?>/gi, '\n')
    // Strip WebVTT/HTML formatting tags (<c.color>, <i>, <b>, <font ...>, timestamps <00:01.000>)
    .replace(/<\/?[^>]+>/g, '')
    // Decode common HTML entities
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function parseSubtitleText(raw: string): SubtitleCue[] {
  if (!raw || typeof raw !== 'string') return [];
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map(l => l.trimEnd())
      .filter(l => l.trim().length > 0);
    if (lines.length === 0) continue;

    const timingIdx = lines.findIndex(line => line.includes('-->'));
    if (timingIdx === -1) continue;

    const firstTrimmed = lines[0].trim();
    if (
      timingIdx === 0 &&
      (/^WEBVTT\b/i.test(firstTrimmed) ||
        /^NOTE\b/i.test(firstTrimmed) ||
        /^STYLE\b/i.test(firstTrimmed) ||
        /^REGION\b/i.test(firstTrimmed))
    ) {
      continue;
    }

    const timingLine = lines[timingIdx].trim();
    const parts = timingLine.split(/\s*-->\s*/);
    if (parts.length < 2) continue;

    const startRaw = parts[0].trim().split(/\s+/)[0];
    const endRaw = parts[1].trim().split(/\s+/)[0];
    const start = parseSubtitleTimestamp(startRaw);
    const end = parseSubtitleTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const text = cleanCueText(lines.slice(timingIdx + 1).join('\n'));
    if (!text) continue;

    cues.push({ start, end, text });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

export function getActiveSubtitleText(cues: SubtitleCue[], currentTime: number): string {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(currentTime) || currentTime < 0) {
    return '';
  }
  const active: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.start > currentTime) break;
    if (currentTime >= cue.start && currentTime <= cue.end) {
      active.push(cue.text);
    }
  }
  return active.join('\n');
}

export interface VidoraEmbedOptions {
  tmdbId?: string | number;
  malId?: string | number;
  isAnime?: boolean;
  dub?: boolean;
  startAt?: number;
  subFile?: string;
  subLabel?: string;
}

export function buildEmbedFallbackServers(
  idOrOpts: string | number | VidoraEmbedOptions,
  isShow = false,
  season = 1,
  episode = 1
): StreamSourceItem[] {
  const opts: VidoraEmbedOptions =
    idOrOpts && typeof idOrOpts === 'object' ? idOrOpts : { tmdbId: idOrOpts };
  const s = Math.max(1, Number(season) || 1);
  const e = Math.max(1, Number(episode) || 1);
  const params = new URLSearchParams({
    primaryColor: 'f5f5f7',
    secondaryColor: '111216',
    iconColor: 'ffffff',
    title: 'false',
    poster: 'true',
    autoplay: 'true',
  });
  const startSec = Math.floor(Number(opts.startAt) || 0);
  if (startSec >= 5) params.set('startAt', String(startSec));
  const cleanSub = String(opts.subFile || '').trim();
  if (/^https?:\/\//i.test(cleanSub)) {
    params.set('sub_file', cleanSub);
    params.set('sub_label', String(opts.subLabel || 'English').trim() || 'English');
  }

  if (opts.isAnime) {
    const cleanMal = String(opts.malId || '').trim();
    if (!/^\d+$/.test(cleanMal)) return [];
    params.set('fallback', 'true');
    const mode = opts.dub ? 'dub' : 'sub';
    return [
      {
        name: 'Kaira Cloud',
        kind: 'embed',
        src: `https://vidora.ac/anime/${encodeURIComponent(cleanMal)}/${e}/${mode}?${params.toString()}`,
        quality: '4K',
        group: 'embed',
      },
    ];
  }

  const cleanTmdb = String(opts.tmdbId || '').trim();
  if (!/^\d+$/.test(cleanTmdb)) return [];
  const enc = encodeURIComponent(cleanTmdb);
  if (isShow) {
    params.set('nextbutton', 'true');
    return [
      {
        name: 'Kaira Cloud',
        kind: 'embed',
        src: `https://vidora.ac/tv/${enc}/${s}/${e}?${params.toString()}`,
        quality: '4K',
        group: 'embed',
      },
    ];
  }

  return [
    {
      name: 'Kaira Cloud',
      kind: 'embed',
      src: `https://vidora.ac/movie/${enc}?${params.toString()}`,
      quality: '4K',
      group: 'embed',
    },
  ];
}

export function resolveSubtitleTrackUrl(
  rawSrc: string,
  options: { usedProxy?: boolean; proxyBase?: string; isLocalHost?: boolean; contentType?: string } = {}
): string {
  const trimmed = String(rawSrc || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/api/')) {
    if (options.contentType && options.contentType.toLowerCase().includes('text/html')) return '';
    const cleanProxy = String(options.proxyBase || '').trim().replace(/\/+$/, '');
    if (options.usedProxy && cleanProxy) return `${cleanProxy}${trimmed}`;
    if (options.isLocalHost) return trimmed;
    return cleanProxy ? `${cleanProxy}${trimmed}` : '';
  }
  return trimmed;
}

export function filterStaticHostSources(
  sources: StreamSourceItem[],
  isStaticHost: boolean
): StreamSourceItem[] {
  const list = Array.isArray(sources) ? sources.filter(s => s && s.name && s.src) : [];
  if (!isStaticHost) return list;
  return list.filter(s => {
    const src = String(s.src || '').trim();
    // On static GitHub Pages, relative /api/s/... proxy streams do not exist
    if (src.startsWith('/api/')) return false;
    return /^https:\/\//i.test(src);
  });
}

export function withBasePath(path: string, basePath = '/'): string {
  const raw = String(path || '/');
  if (/^(https?:|mailto:|tel:|#|javascript:)/i.test(raw)) return raw;
  const cleanBase = String(basePath || '/').replace(/\/$/, '');
  if (!cleanBase) return raw.startsWith('/') ? raw : `/${raw}`;
  const normalizedPath = raw.startsWith('/') ? raw : `/${raw}`;
  if (normalizedPath === cleanBase || normalizedPath.startsWith(`${cleanBase}/`)) {
    return normalizedPath;
  }
  return `${cleanBase}${normalizedPath}`;
}

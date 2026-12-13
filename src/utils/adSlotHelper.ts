export interface AdSenseRuntimeConfig {
  client: string;
  railSlot: string;
  feedSlot: string;
}

export interface AdPlacementDecision {
  mode: 'none' | 'rail' | 'feed';
  afterIndices: number[];
}

const DEFAULT_ADSENSE_CLIENT = 'ca-pub-9047551447187712';
const DEFAULT_ADSENSE_RAIL_SLOT = '5944356465';
const DEFAULT_ADSENSE_FEED_SLOT = '3972799248';

function sanitizeSlotId(raw: unknown): string {
  const s = String(raw || '').trim();
  return /^\d{6,20}$/.test(s) ? s : '';
}

function sanitizeClientId(raw: unknown): string {
  const s = String(raw || '').trim();
  return /^ca-pub-\d{10,20}$/i.test(s) ? s : DEFAULT_ADSENSE_CLIENT;
}

export function normalizeAppRoutePath(rawPathname: string, basePath = '/'): string {
  let clean = String(rawPathname || '/').split('?')[0].split('#')[0];
  const cleanBase = String(basePath || '/').replace(/\/+$/, '');
  if (cleanBase && cleanBase !== '/' && (clean === cleanBase || clean.startsWith(`${cleanBase}/`))) {
    clean = clean.slice(cleanBase.length) || '/';
  }
  if (!clean.startsWith('/')) clean = `/${clean}`;
  if (clean.length > 1) clean = clean.replace(/\/+$/, '');
  return clean.toLowerCase();
}

export function isWatchRoutePath(rawPathname: string, basePath = '/'): boolean {
  const norm = normalizeAppRoutePath(rawPathname, basePath);
  return norm === '/watch' || norm.startsWith('/watch/');
}

export function resolveAdConfig(
  windowConfig?: Partial<AdSenseRuntimeConfig> | null,
  storageOverrideJson?: string | null
): AdSenseRuntimeConfig {
  let stored: Partial<AdSenseRuntimeConfig> | null = null;
  if (storageOverrideJson && typeof storageOverrideJson === 'string') {
    try {
      const parsed = JSON.parse(storageOverrideJson);
      if (parsed && typeof parsed === 'object') stored = parsed;
    } catch {
      // Ignore malformed local override
    }
  }

  const rawRailSlot =
    stored && 'railSlot' in stored
      ? stored.railSlot
      : windowConfig && 'railSlot' in windowConfig
        ? windowConfig.railSlot
        : DEFAULT_ADSENSE_RAIL_SLOT;
  const rawFeedSlot =
    stored && 'feedSlot' in stored
      ? stored.feedSlot
      : windowConfig && 'feedSlot' in windowConfig
        ? windowConfig.feedSlot
        : DEFAULT_ADSENSE_FEED_SLOT;

  return {
    client: sanitizeClientId(stored?.client ?? windowConfig?.client),
    railSlot: sanitizeSlotId(rawRailSlot),
    feedSlot: sanitizeSlotId(rawFeedSlot),
  };
}

export function getAdPlacementForRoute(rawPathname: string, basePath = '/'): AdPlacementDecision {
  const norm = normalizeAppRoutePath(rawPathname, basePath);
  if (norm === '/watch' || norm.startsWith('/watch/')) {
    return { mode: 'none', afterIndices: [] };
  }
  if (norm === '/' || norm === '/index.html' || norm === '/movies' || norm === '/tv') {
    // Option 1: below the first 3 rails (and again after 7th rail on longer pages)
    return { mode: 'rail', afterIndices: [2, 6] };
  }
  const isFeedRoute =
    norm === '/discover' ||
    norm === '/search' ||
    norm === '/4k' ||
    norm === '/just-added' ||
    norm === '/new' ||
    norm === '/top-rated' ||
    norm === '/anime' ||
    norm === '/malayalam' ||
    norm === '/awards' ||
    norm === '/collections' ||
    norm.startsWith('/genres/') ||
    norm.startsWith('/collection/') ||
    norm.startsWith('/studio/');
  if (isFeedRoute) {
    // Option 3: mid-grid after card #18 (index 17) when long enough, else post-grid
    return { mode: 'feed', afterIndices: [17] };
  }
  return { mode: 'none', afterIndices: [] };
}

export function shouldCollapseAdElement(
  adStatusAttr: string | null | undefined,
  innerHtml: string | null | undefined,
  timedOut: boolean
): boolean {
  const status = String(adStatusAttr || '').trim().toLowerCase();
  if (status === 'unfilled') return true;
  if (status === 'filled') return false;
  if (timedOut && (!innerHtml || String(innerHtml).trim().length === 0)) return true;
  return false;
}

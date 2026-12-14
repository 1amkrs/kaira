const AD_BLOCK_DOMAINS = [
  // Standard ad & tracking networks
  'doubleclick.net',
  'googlesyndication.com',
  'adservice.google.com',
  'adnxs.com',
  'popads.net',
  'propellerads.com',
  'adsterra.com',
  'clickadu.com',
  'exoclick.com',
  'trafficjunky.com',
  'mgid.com',
  'outbrain.com',
  'taboola.com',
  'adcolony.com',
  'unityads.unity3d.com',
  'scorecardresearch.com',
  'quantserve.com',
  'zedo.com',
  'rubiconproject.com',
  'criteo.com',
  'pubmatic.com',
  'casalemedia.com',
  'advertising.com',
  'exponential.com',
  'openx.net',
  'adroll.com',
  'revcontent.com',
  'contextweb.com',
  'bidswitch.net',
  'smartadserver.com',
  'adform.net',
  'spotxchange.com',
  'moatads.com',
  'chartbeat.net',
  'amazon-adsystem.com',
  'servedby.flashtalking.com',
  'serving-sys.com',
  'imrworldwide.com',
  'hotjar.com',
  'segment.io',
  'statcounter.com',
  'histats.com',
  // Embed popunder, redirect & anti-devtool networks (VidFast / VidLink / 2Embed)
  'intellipopup.com',
  'adsco.re',
  'usrpubtrck.com',
  'yamaexchange.com',
  'tagivi.com',
  'adplox.com',
  'createlouisville.org',
  'whos.amung.us',
  's8ey.com',
  'downloadisready.site',
  'dafapromo.com',
  '2embed.skin',
  'vinnyvower.cfd',
  'preesrestunglicuala.cyou',
  'tocpfef798kqhlgnune5pqrvb1217gkpe.cfd',
  'umami.vidfast.vc',
  'clarity.ms',
  'mc.yandex.ru',
  'cloudflareinsights.com',
  'acscdn.com',
  'al5sm.com',
  'monetag.com',
  'admaven.com',
  'ad-maven.com',
  'hilltopads.net',
  'popcash.net',
  'onclkds.com',
  'realsrv.com',
  'tsyndicate.com',
  'exdynsrv.com',
  'richads.com',
  'evadav.com',
  'galaksion.com',
  'propush.me',
  'topcreativeformat.com',
  'highperformanceformat.com',
  'effectivegatecpm.com',
  'profitabledisplaynetwork.com',
  'juicyads.com',
  'trafficstars.com',
  'pubfuture.com',
  'vdo.ai',
  'imasdk.googleapis.com',
];

const EMBED_PROVIDER_HOSTS = [
  'vidfast.pro',
  'player.vidfast.vc',
  'vidfast.vc',
  'vidlink.pro',
  '2embed.cc',
  'www.2embed.cc',
  'vidsrc.to',
  'vidsrc.me',
  'vidsrc.xyz',
  'vidsrc.icu',
  'autoembed.cc',
  'multiembed.mov',
  'embed.su',
  'smashy.stream',
  'videasy.net',
];

const AD_URL_PATTERNS = [
  /yandex\.ru\/ads/i,
  /\/afu\.php(?:[?#]|$)/i,
  /zimpress(?:\.min)?\.js/i,
  /\/gd\/\d+\?md=/i,
  /\/cuid\/\?f=/i,
  /\/suurl\d*\.php/i,
  /\/ut\/hb\.php/i,
  /disable-devtool/i,
  /\/vast(?:\.xml|[/?&#]|$)/i,
  /\/vpaid/i,
  /\/ads\//i,
  /\/ad\//i,
  /[?&]ad_/i,
  /pagead/i,
  /doubleclick/i,
  /interstitial/i,
  /popunder/i,
  /prebid/i,
  /googleads/i,
];

const MEDIA_STREAM_URL_RX = /\.(?:m3u8|mp4|ts|m4s|webm|mkv|vtt|srt)(?:[?#]|$)|\/(?:master|playlist|seg-\d+|init-s\d+)/i;

function safeUrlHost(rawUrl) {
  try {
    return new URL(String(rawUrl || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isLocalUrl(rawUrl) {
  const s = String(rawUrl || '').trim().toLowerCase();
  if (!s) return true;
  if (s.startsWith('about:') || s.startsWith('data:') || s.startsWith('blob:') || s.startsWith('file:') || s.startsWith('devtools:') || s.startsWith('chrome-extension:')) {
    return true;
  }
  const host = safeUrlHost(s);
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function matchesHostList(host, list) {
  if (!host) return false;
  return list.some((domain) => host === domain || host.endsWith('.' + domain));
}

function isEmbedOriginUrl(rawUrl) {
  const host = safeUrlHost(rawUrl);
  return matchesHostList(host, EMBED_PROVIDER_HOSTS);
}

function shouldBlockAdRequest({ url, resourceType = '', referrer = '' } = {}) {
  const raw = String(url || '').trim();
  if (!raw || isLocalUrl(raw)) return false;

  const host = safeUrlHost(raw);
  if (matchesHostList(host, AD_BLOCK_DOMAINS)) {
    return true;
  }

  const lower = raw.toLowerCase();
  const isYoutubeContent = lower.includes('youtube.com/watch') || lower.includes('youtube.com/embed');
  if (!isYoutubeContent && AD_URL_PATTERNS.some((rx) => rx.test(lower))) {
    return true;
  }

  const isMediaAsset = MEDIA_STREAM_URL_RX.test(lower);
  if (
    !isMediaAsset &&
    isEmbedOriginUrl(referrer) &&
    ['script', 'subFrame', 'xhr', 'ping', 'other'].includes(String(resourceType)) &&
    /\.(?:cfd|cyou|skin)$/i.test(host) &&
    !matchesHostList(host, EMBED_PROVIDER_HOSTS)
  ) {
    return true;
  }

  return false;
}

function shouldAllowNavigation({ targetUrl, isMainFrame = false } = {}) {
  const raw = String(targetUrl || '').trim();
  if (!raw) return false;
  if (isLocalUrl(raw)) return true;

  if (isMainFrame) {
    return false;
  }

  if (shouldBlockAdRequest({ url: raw, resourceType: 'subFrame' })) {
    return false;
  }

  return true;
}

const EMBED_AD_SHIELD_SCRIPT = `(() => {
  if (window.__KAIRA_EMBED_SHIELD__) return;
  window.__KAIRA_EMBED_SHIELD__ = true;

  try {
    const fakeWindow = () => ({
      closed: false,
      focus() {},
      blur() {},
      close() {},
      postMessage() {},
      document: { write() {}, close() {} },
      location: { href: 'about:blank', replace() {}, assign() {} },
    });
    Object.defineProperty(window, 'open', {
      configurable: true,
      writable: true,
      value: () => fakeWindow(),
    });
  } catch {}

  try {
    const style = document.createElement('style');
    style.id = 'kaira-embed-ad-shield-style';
    style.textContent = [
      'ins.adsbygoogle, [id*="ad-" i][class*="banner" i], [class*="popunder" i], iframe[src*="ad" i]:not([src*="vid"]) { display: none !important; pointer-events: none !important; }',
      'a[target="_blank"][style*="fixed" i], a[target="_blank"][style*="absolute" i] { pointer-events: none !important; }',
    ].join('\\n');
    (document.head || document.documentElement).appendChild(style);
  } catch {}

  try {
    document.addEventListener('click', (ev) => {
      const target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      const anchor = target.closest('a[target="_blank"], a[rel*="nofollow"]');
      if (anchor) {
        const href = String(anchor.getAttribute('href') || '');
        if (/^https?:\\/\\//i.test(href) && !href.startsWith(location.origin)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const v = document.querySelector('video');
          if (v && v.paused) { try { v.play().catch(() => {}); } catch {} }
          return;
        }
      }
      // Strip invisible top-level click-capture overlay traps that lack player controls or <video>
      if (target.tagName === 'DIV' && target !== document.body && target !== document.documentElement) {
        const rect = target.getBoundingClientRect ? target.getBoundingClientRect() : null;
        const isFullCover = rect && rect.width > window.innerWidth * 0.7 && rect.height > window.innerHeight * 0.7;
        const hasInteractive = target.querySelector('video, button, [role="button"], input, .jw-wrapper, .plyr, .vjs-tech');
        const cs = window.getComputedStyle ? window.getComputedStyle(target) : null;
        if (isFullCover && !hasInteractive && cs && Number(cs.zIndex) >= 10 && (!target.textContent || !target.textContent.trim())) {
          target.style.pointerEvents = 'none';
          target.style.display = 'none';
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const v = document.querySelector('video');
          if (v && v.paused) { try { v.play().catch(() => {}); } catch {} }
        }
      }
    }, true);
  } catch {}
})();`;

module.exports = {
  AD_BLOCK_DOMAINS,
  EMBED_PROVIDER_HOSTS,
  EMBED_AD_SHIELD_SCRIPT,
  isLocalUrl,
  isEmbedOriginUrl,
  shouldBlockAdRequest,
  shouldAllowNavigation,
};

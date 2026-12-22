import {
  createCombinedArchiveResolver,
  isAllowedArchiveSubtitleUrl,
  getArchiveReferer,
} from '../desktop/server/fsPlusArchive.mjs';

const UPSTREAM_ORIGIN = 'https://fli.cx';
const STREAM_CDN_ORIGIN = 'https://s.fli.cx';
const BROWSER_UA = 'Mozilla/5.0';
const archiveResolver = createCombinedArchiveResolver();

function buildCorsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range',
    ...extra,
  };
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders() });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: buildCorsHeaders() });
    }

    const url = new URL(request.url);
    if (url.pathname === '/api/archive/sources') {
      try {
        const result = await archiveResolver.resolve({
          title: url.searchParams.get('title') || '',
          year: url.searchParams.get('year') || null,
          kind: url.searchParams.get('kind') || 'movie',
          tmdbId: url.searchParams.get('tmdbId') || '',
          season: url.searchParams.get('s') || null,
          episode: url.searchParams.get('e') || null,
          country: url.searchParams.get('country') || '',
          genres: url.searchParams.get('genres') || '',
          isAnime: url.searchParams.get('anime') === '1',
          source: url.searchParams.get('source') || 'all',
        });
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: buildCorsHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' }),
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err?.message || 'Archive lookup failed', sources: [], subtitles: [] }), {
          status: 502,
          headers: buildCorsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
        });
      }
    }
    if (url.pathname === '/api/archive/sub') {
      const target = url.searchParams.get('url') || '';
      if (!isAllowedArchiveSubtitleUrl(target)) {
        return new Response(JSON.stringify({ error: 'Disallowed archive subtitle URL' }), {
          status: 400,
          headers: buildCorsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
        });
      }
      const subRes = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: getArchiveReferer(target) } });
      return new Response(subRes.body, {
        status: subRes.status,
        headers: buildCorsHeaders({ 'Content-Type': subRes.headers.get('content-type') || 'text/plain; charset=utf-8' }),
      });
    }

    let targetUrl = null;
    let customReferer = `${UPSTREAM_ORIGIN}/`;
    if (url.pathname === '/api/introdb') {
      targetUrl = `https://api.introdb.app/segments${url.search}`;
      customReferer = 'https://introdb.app/';
    } else if (url.pathname.startsWith('/api/')) {
      targetUrl = `${UPSTREAM_ORIGIN}${url.pathname}${url.search}`;
    } else if (url.pathname.startsWith('/s/')) {
      targetUrl = `${STREAM_CDN_ORIGIN}${url.pathname}${url.search}`;
    } else {
      return new Response(JSON.stringify({ ok: true, service: 'kaira-api-proxy' }), {
        status: 200,
        headers: buildCorsHeaders({ 'Content-Type': 'application/json' }),
      });
    }

    const upstreamRes = await fetch(targetUrl, {
      method: request.method,
      headers: {
        'User-Agent': BROWSER_UA,
        Referer: customReferer,
      },
    });

    const headers = buildCorsHeaders();
    const ct = upstreamRes.headers.get('content-type');
    if (ct) headers['Content-Type'] = ct;
    const cc = upstreamRes.headers.get('cache-control');
    if (cc) headers['Cache-Control'] = cc;

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers,
    });
  },
};

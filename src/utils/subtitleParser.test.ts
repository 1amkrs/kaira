import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSubtitleTimestamp,
  parseSubtitleText,
  getActiveSubtitleText,
  buildEmbedFallbackServers,
  filterStaticHostSources,
  resolveSubtitleTrackUrl,
  withBasePath
} from './subtitleParser.ts';

test('parseSubtitleTimestamp parses WebVTT and SRT timestamps accurately', () => {
  assert.equal(parseSubtitleTimestamp('00:41.500'), 41.5);
  assert.equal(parseSubtitleTimestamp('00:00:41,500'), 41.5);
  assert.equal(parseSubtitleTimestamp('01:02:03.250'), 3723.25);
  assert.equal(parseSubtitleTimestamp('02:10:05,050'), 7805.05);
  assert.ok(Number.isNaN(parseSubtitleTimestamp('not-a-timestamp')));
});

test('parseSubtitleText parses WebVTT cues with headers, settings, and HTML tags', () => {
  const vtt = `WEBVTT

NOTE comment block to ignore

1
00:00:40.200 --> 00:00:44.000 align:center line:85%
<i>A face</i> &amp; a voyage
<b>home</b>.

00:01:05.000 --> 00:01:08.500
<c.yellow>Hold steady!</c>
`;
  const cues = parseSubtitleText(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 40.2);
  assert.equal(cues[0].end, 44.0);
  assert.equal(cues[0].text, 'A face & a voyage\nhome.');
  assert.equal(cues[1].start, 65);
  assert.equal(cues[1].text, 'Hold steady!');
});

test('parseSubtitleText parses SRT with BOM, CRLF, and ASS tags', () => {
  const srt = '\uFEFF1\r\n00:00:10,000 --> 00:00:12,500\r\n{\\an8}First line\r\nSecond line\r\n\r\n2\r\n00:00:15,250 --> 00:00:18,000\r\n&quot;Hello&quot;\r\n';
  const cues = parseSubtitleText(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 10);
  assert.equal(cues[0].end, 12.5);
  assert.equal(cues[0].text, 'First line\nSecond line');
  assert.equal(cues[1].text, '"Hello"');
});

test('getActiveSubtitleText returns matching cue(s) or empty string outside ranges', () => {
  const cues = parseSubtitleText(`WEBVTT

00:00:10.000 --> 00:00:14.000
Line one

00:00:12.000 --> 00:00:16.000
Line two
`);
  assert.equal(getActiveSubtitleText(cues, 5), '');
  assert.equal(getActiveSubtitleText(cues, 10.5), 'Line one');
  assert.equal(getActiveSubtitleText(cues, 13.0), 'Line one\nLine two');
  assert.equal(getActiveSubtitleText(cues, 15.0), 'Line two');
  assert.equal(getActiveSubtitleText(cues, 17.0), '');
});

test('buildEmbedFallbackServers builds Apple TV styled Kaira Cloud movie, TV, and anime URLs cleanly', () => {
  const movieServers = buildEmbedFallbackServers({ tmdbId: '157336', subFile: 'https://subs.example.com/en.vtt', subLabel: 'English' }, false);
  assert.equal(movieServers.length, 1);
  assert.equal(movieServers[0].name, 'Kaira Cloud');
  assert.equal(movieServers[0].kind, 'embed');
  assert.ok(movieServers[0].src.startsWith('https://vidora.ac/movie/157336?'));
  assert.ok(movieServers[0].src.includes('primaryColor=f5f5f7'));
  assert.ok(movieServers[0].src.includes('secondaryColor=111216'));
  assert.ok(movieServers[0].src.includes('iconColor=ffffff'));
  assert.ok(movieServers[0].src.includes('sub_file=https%3A%2F%2Fsubs.example.com%2Fen.vtt'));
  assert.ok(movieServers[0].src.includes('sub_label=English'));

  const tvServers = buildEmbedFallbackServers({ tmdbId: 94997, startAt: 120 }, true, 2, 4);
  assert.equal(tvServers.length, 1);
  assert.equal(tvServers[0].name, 'Kaira Cloud');
  assert.ok(tvServers[0].src.startsWith('https://vidora.ac/tv/94997/2/4?'));
  assert.ok(tvServers[0].src.includes('nextbutton=true'));
  assert.ok(tvServers[0].src.includes('startAt=120'));

  const animeServers = buildEmbedFallbackServers({ isAnime: true, malId: 16498, dub: false }, true, 1, 3);
  assert.equal(animeServers.length, 1);
  assert.equal(animeServers[0].name, 'Kaira Cloud');
  assert.ok(animeServers[0].src.startsWith('https://vidora.ac/anime/16498/3/sub?'));
  assert.ok(animeServers[0].src.includes('fallback=true'));

  assert.deepEqual(buildEmbedFallbackServers('tt0816692', false), []);
  assert.deepEqual(buildEmbedFallbackServers('invalid', false), []);
});

test('filterStaticHostSources removes relative /api/ streams on static hosts while preserving direct HTTPS HLS', () => {
  const raw = [
    { name: 'Kaira', kind: 'hls', src: '/api/s/abc.m3u8', quality: '4K' },
    { name: 'Vega', kind: 'hls', src: 'https://s.fli.cx/s/xyz.m3u8', quality: '4K' },
    { name: 'VidSrc', kind: 'embed', src: 'https://vidsrc.me/embed/movie?imdb=tt33764258', quality: 'HD' }
  ];
  assert.equal(filterStaticHostSources(raw, false).length, 3);
  const staticOnly = filterStaticHostSources(raw, true);
  assert.equal(staticOnly.length, 2);
  assert.equal(staticOnly[0].name, 'Vega');
  assert.equal(staticOnly[1].name, 'VidSrc');
});

test('withBasePath prefixes repo subpaths safely without double-prefixing', () => {
  assert.equal(withBasePath('/watch/the-odyssey-2026', '/'), '/watch/the-odyssey-2026');
  assert.equal(withBasePath('/watch/the-odyssey-2026', '/kaira/'), '/kaira/watch/the-odyssey-2026');
  assert.equal(withBasePath('/kaira/watch/the-odyssey-2026', '/kaira/'), '/kaira/watch/the-odyssey-2026');
  assert.equal(withBasePath('https://vidlink.pro/movie/tt123', '/kaira/'), 'https://vidlink.pro/movie/tt123');
});

test('resolveSubtitleTrackUrl resolves relative /api/subtitles URLs via worker proxy on static hosts', () => {
  const proxy = 'https://kaira-api-proxy.karthiksatheesh610.workers.dev';
  assert.equal(
    resolveSubtitleTrackUrl('/api/subtitles/file/1952594403', { usedProxy: true, proxyBase: proxy, isLocalHost: false }),
    `${proxy}/api/subtitles/file/1952594403`
  );
  assert.equal(
    resolveSubtitleTrackUrl('/api/subtitles/file/1952594403', { usedProxy: false, isLocalHost: true }),
    '/api/subtitles/file/1952594403'
  );
  assert.equal(
    resolveSubtitleTrackUrl('/api/subtitles/file/1952594403', { usedProxy: false, isLocalHost: false }),
    ''
  );
  assert.equal(
    resolveSubtitleTrackUrl('/api/subtitles/file/1952594403', { usedProxy: true, proxyBase: proxy, contentType: 'text/html' }),
    ''
  );
  assert.equal(
    resolveSubtitleTrackUrl('https://subs5.strem.io/en/download/123', { usedProxy: true, proxyBase: proxy }),
    'https://subs5.strem.io/en/download/123'
  );
});

test('parseSubtitleText handles compact VTT cues without blank line after header or spaces around -->', () => {
  const compact = 'WEBVTT\n00:00:01.000-->00:00:03.500\nFirst line';
  const cues = parseSubtitleText(compact);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 1);
  assert.equal(cues[0].end, 3.5);
  assert.equal(cues[0].text, 'First line');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseH5aiFallbackEntries,
  parseQualityFromFilename,
  scoreArchiveFolderMatch,
  matchesEpisodeFilename,
  resolveMovieYearBucket,
  isAllowedArchiveSubtitleUrl,
  getArchiveReferer,
  createFsPlusResolver,
  parseArchive111477Entries,
  build111477TitleVariants,
  createArchive111477Resolver,
  createCombinedArchiveResolver,
} from './fsPlusArchive.mjs';

test('parseQualityFromFilename detects qualities separated by underscores or dots', () => {
  assert.equal(parseQualityFromFilename('Interstellar (2014)__1080p.BRrip__E-BOX.mp4'), '1080P');
  assert.equal(parseQualityFromFilename('2.Crore.Ki.Shaadi.2026_720p_MYFLIX.mp4'), '720P');
  assert.equal(parseQualityFromFilename('Film.2026.2160p.WEB.mp4'), '4K');
  assert.equal(parseQualityFromFilename('Inception.2010__BRrip__E-BOX.mp4'), 'HD');
});

test('parseH5aiFallbackEntries parses folders, files, sizes, and skips Parent Directory', () => {
  const html = `
    <table>
      <tr><td class="fb-i"></td><td class="fb-n"><a href="/Movies/English/">Parent Directory</a></td><td class="fb-d"></td><td class="fb-s"></td></tr>
      <tr><td class="fb-i"></td><td class="fb-n"><a href="/Movies/English/2014/Interstellar%20%282014%29/">Interstellar (2014)</a></td><td class="fb-d">2026-12-06 14:31</td><td class="fb-s"></td></tr>
      <tr><td class="fb-i"></td><td class="fb-n"><a href="/Movies/English/2014/Interstellar%20%282014%29/Interstellar.mp4">Interstellar.mp4</a></td><td class="fb-d">2016-10-31 04:38</td><td class="fb-s">2431697 KB</td></tr>
    </table>`;
  const entries = parseH5aiFallbackEntries(html);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].isDir, true);
  assert.equal(entries[0].name, 'Interstellar (2014)');
  assert.equal(entries[1].isDir, false);
  assert.ok(entries[1].sizeGb > 2.3 && entries[1].sizeGb < 2.4);
});

test('scoreArchiveFolderMatch prioritizes exact TMDB ID and title+year while rejecting mismatches', () => {
  assert.equal(scoreArchiveFolderMatch('3 Body Problem (2024) [tmdb-108545]', '3 Body Problem', 2024, '108545'), 1000);
  assert.ok(scoreArchiveFolderMatch('Inception (2010)', 'Inception', 2010) >= 500);
  assert.equal(scoreArchiveFolderMatch('Inception (2014)', 'Inception', 2010), 0);
  assert.equal(scoreArchiveFolderMatch('Batman Begins (2005)', 'The Batman', 2022), 0);
});

test('matchesEpisodeFilename and resolveMovieYearBucket handle naming variations', () => {
  assert.equal(matchesEpisodeFilename('3 Body Problem (2024) - S01E02 - Red Coast.mp4', 1, 2), true);
  assert.equal(matchesEpisodeFilename('Show.1x02.1080p.mp4', 1, 2), true);
  assert.equal(matchesEpisodeFilename('Show.S01E12.1080p.mp4', 1, 2), false);
  assert.deepEqual(resolveMovieYearBucket(2010, ['1900-1999', '2000-2010', '2011']), ['2000-2010', '2011']);
  assert.deepEqual(resolveMovieYearBucket(2014, ['2013', '2014', '2015']), ['2014', '2013', '2015']);
});

test('isAllowedArchiveSubtitleUrl restricts subtitle proxying strictly to allowed archive origins', () => {
  assert.equal(isAllowedArchiveSubtitleUrl('https://fs.plus.net.bd/Movies/English/2014/Interstellar%20%282014%29/Interstellar.en.srt'), true);
  assert.equal(isAllowedArchiveSubtitleUrl('https://a.111477.xyz/movies/Interstellar%20%282014%29/Interstellar.en.vtt'), true);
  assert.equal(isAllowedArchiveSubtitleUrl('https://fs.plus.net.bd/Movies/English/2014/video.mp4'), false);
  assert.equal(isAllowedArchiveSubtitleUrl('https://a.111477.xyz/movies/Interstellar%20%282014%29/Interstellar.mkv'), false);
  assert.equal(isAllowedArchiveSubtitleUrl('https://evil.example/sub.srt'), false);
  assert.equal(getArchiveReferer('https://a.111477.xyz/movies/x/y.srt'), 'https://a.111477.xyz/');
  assert.equal(getArchiveReferer('https://fs.plus.net.bd/Movies/x/y.srt'), 'https://fs.plus.net.bd/');
});

test('createFsPlusResolver resolves movie video and srt subtitle using mocked directory HTML', async () => {
  const pages = new Map([
    ['https://fs.plus.net.bd/Movies/English/', '<table><tr><td class="fb-n"><a href="/Movies/English/2014/">2014</a></td><td class="fb-d"></td><td class="fb-s"></td></tr></table>'],
    ['https://fs.plus.net.bd/Movies/English/2014/', '<table><tr><td class="fb-n"><a href="/Movies/English/2014/Interstellar%20%282014%29/">Interstellar (2014)</a></td><td class="fb-d"></td><td class="fb-s"></td></tr></table>'],
    ['https://fs.plus.net.bd/Movies/English/2014/Interstellar%20%282014%29/', '<table><tr><td class="fb-n"><a href="/Movies/English/2014/Interstellar%20%282014%29/Interstellar.1080p.mp4">Interstellar.1080p.mp4</a></td><td class="fb-d"></td><td class="fb-s">2097152 KB</td></tr><tr><td class="fb-n"><a href="/Movies/English/2014/Interstellar%20%282014%29/Interstellar.en.srt">Interstellar.en.srt</a></td><td class="fb-d"></td><td class="fb-s">120 KB</td></tr></table>'],
  ]);
  const resolver = createFsPlusResolver({
    fetchImpl: async (u) => ({
      ok: pages.has(u),
      text: async () => pages.get(u) || '',
    }),
  });
  const result = await resolver.resolve({ title: 'Interstellar', year: 2014, kind: 'movie' });
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].quality, '1080P');
  assert.equal(result.sources[0].noCors, true);
  assert.ok(result.sources[0].src.endsWith('/Interstellar.1080p.mp4'));
  assert.equal(result.subtitles.length, 1);
  assert.equal(result.subtitles[0].language, 'en');
  assert.ok(result.subtitles[0].src.startsWith('/api/archive/sub?url='));
});

test('parseArchive111477Entries and build111477TitleVariants parse real row markup and colon titles', () => {
  const html = `
    <table id="fileTable"><tbody>
      <tr data-entry="true" data-name="movies" data-url="/movies/"><td><a href="/movies/">movies/</a></td><td class="size" data-sort="-1">-</td></tr>
      <tr data-entry="true" data-name="Interstellar.2014.1080p.mp4" data-url="/movies/Interstellar%20%282014%29/Interstellar.2014.1080p.mp4"><td><a href="#">x</a></td><td class="size" data-sort="3221225472">3 GB</td></tr>
      <tr data-entry="true" data-name="Interstellar.2014.1080p.REMUX.mkv" data-url="/movies/Interstellar%20%282014%29/Interstellar.2014.1080p.REMUX.mkv"><td><a href="#">x</a></td><td class="size" data-sort="32212254720">30 GB</td></tr>
    </tbody></table>`;
  const entries = parseArchive111477Entries(html);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].isDir, true);
  assert.equal(entries[1].isDir, false);
  assert.ok(entries[1].sizeGb > 2.9 && entries[1].sizeGb < 3.1);

  const variants = build111477TitleVariants('Spider-Man: No Way Home');
  assert.ok(variants.includes('Spider-Man - No Way Home'));
});

test('createArchive111477Resolver resolves movies and TV episodes while filtering junk and preferring MP4', async () => {
  const pages = new Map([
    ['https://a.111477.xyz/movies/Spider-Man%20-%20No%20Way%20Home%20%282021%29/', `
      <tr data-entry="true" data-name="Spider-Man.2021.1080p.REMUX.mkv" data-url="/movies/Spider-Man%20-%20No%20Way%20Home%20%282021%29/remux.mkv"><td class="size" data-sort="30000000000"></td></tr>
      <tr data-entry="true" data-name="Spider-Man.2021.1080p.iso" data-url="/movies/Spider-Man%20-%20No%20Way%20Home%20%282021%29/disc.iso"><td class="size" data-sort="40000000000"></td></tr>
      <tr data-entry="true" data-name="Spider-Man.2021.1080p.part001.mkv" data-url="/movies/Spider-Man%20-%20No%20Way%20Home%20%282021%29/part001.mkv"><td class="size" data-sort="4000000000"></td></tr>
      <tr data-entry="true" data-name="Spider-Man.2021.1080p.WEB.mp4" data-url="/movies/Spider-Man%20-%20No%20Way%20Home%20%282021%29/web.mp4"><td class="size" data-sort="3500000000"></td></tr>
      <tr data-entry="true" data-name="Spider-Man.2021.en.srt" data-url="/movies/Spider-Man%20-%20No%20Way%20Home%20%282021%29/web.en.srt"><td class="size" data-sort="120000"></td></tr>
    `],
    ['https://a.111477.xyz/tvs/Breaking%20Bad/Season%201/', `
      <tr data-entry="true" data-name="Breaking Bad S01E01 1080p.mkv" data-url="/tvs/Breaking%20Bad/Season%201/S01E01.mkv"><td class="size" data-sort="2500000000"></td></tr>
      <tr data-entry="true" data-name="Breaking Bad S01E02 1080p.mkv" data-url="/tvs/Breaking%20Bad/Season%201/S01E02.mkv"><td class="size" data-sort="2500000000"></td></tr>
    `],
  ]);
  const resolver = createArchive111477Resolver({
    enableIndexFallback: false,
    fetchImpl: async (u) => ({
      ok: pages.has(u),
      status: pages.has(u) ? 200 : 404,
      text: async () => pages.get(u) || '',
    }),
  });

  const movie = await resolver.resolve({ title: 'Spider-Man: No Way Home', year: 2021, kind: 'movie' });
  assert.equal(movie.sources.length, 2);
  assert.equal(movie.sources[0].kind, 'mp4');
  assert.equal(movie.sources[0].provider, '111477');
  assert.ok(movie.sources[0].src.endsWith('/web.mp4'));
  assert.equal(movie.sources[1].kind, 'mkv');
  assert.equal(movie.subtitles.length, 1);

  const ep = await resolver.resolve({ title: 'Breaking Bad', kind: 'show', season: 1, episode: 1 });
  assert.equal(ep.sources.length, 1);
  assert.ok(ep.sources[0].src.endsWith('/S01E01.mkv'));
});

test('createCombinedArchiveResolver merges PlusNet ahead of 111477 and tolerates one provider failing', async () => {
  const combined = createCombinedArchiveResolver({
    fsPlusResolver: {
      resolve: async () => ({
        ok: true,
        match: 'Film (2024)',
        category: 'English/2024',
        folderUrl: 'https://fs.plus.net.bd/Movies/English/2024/Film/',
        sources: [{ name: 'PlusNet (2.0 GB)', provider: 'plusnet', kind: 'mp4', src: 'https://fs.plus.net.bd/a.mp4' }],
        subtitles: [{ language: 'en', src: '/api/archive/sub?url=1' }],
      }),
    },
    archive111477Resolver: {
      resolve: async () => {
        throw new Error('429');
      },
    },
  });
  const res = await combined.resolve({ title: 'Film', year: 2024, kind: 'movie' });
  assert.equal(res.sources.length, 1);
  assert.equal(res.sources[0].provider, 'plusnet');
  assert.equal(res.subtitles.length, 1);

  const combinedBoth = createCombinedArchiveResolver({
    fsPlusResolver: {
      resolve: async () => ({
        ok: true,
        match: 'Film (2024)',
        sources: [{ name: 'PlusNet', provider: 'plusnet', kind: 'mp4', src: 'https://fs.plus.net.bd/a.mp4' }],
        subtitles: [],
      }),
    },
    archive111477Resolver: {
      resolve: async () => ({
        ok: true,
        match: 'Film (2024)',
        sources: [
          { name: '111477 mkv', provider: '111477', kind: 'mkv', src: 'https://a.111477.xyz/b.mkv' },
          { name: '111477 mp4', provider: '111477', kind: 'mp4', src: 'https://a.111477.xyz/b.mp4' },
        ],
        subtitles: [],
      }),
    },
  });
  const merged = await combinedBoth.resolve({ title: 'Film', year: 2024, kind: 'movie' });
  assert.deepEqual(merged.sources.map((s) => s.src), [
    'https://fs.plus.net.bd/a.mp4',
    'https://a.111477.xyz/b.mp4',
    'https://a.111477.xyz/b.mkv',
  ]);
});

test('createFsPlusResolver backs off after network error instead of stalling across categories', async () => {
  let calls = 0;
  const resolver = createFsPlusResolver({
    fetchImpl: async () => {
      calls += 1;
      throw new Error('ETIMEDOUT');
    },
  });
  const res = await resolver.resolve({ title: 'Uncached Test Film', year: 2024, kind: 'movie' });
  assert.equal(calls, 1);
  assert.equal(res.sources.length, 0);
});

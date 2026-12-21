import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseH5aiFallbackEntries,
  parseQualityFromFilename,
  scoreArchiveFolderMatch,
  matchesEpisodeFilename,
  resolveMovieYearBucket,
  isAllowedArchiveSubtitleUrl,
  createFsPlusResolver,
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

test('isAllowedArchiveSubtitleUrl restricts subtitle proxying strictly to fs.plus.net.bd srt/vtt', () => {
  assert.equal(isAllowedArchiveSubtitleUrl('https://fs.plus.net.bd/Movies/English/2014/Interstellar%20%282014%29/Interstellar.en.srt'), true);
  assert.equal(isAllowedArchiveSubtitleUrl('https://fs.plus.net.bd/Movies/English/2014/video.mp4'), false);
  assert.equal(isAllowedArchiveSubtitleUrl('https://evil.example/sub.srt'), false);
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

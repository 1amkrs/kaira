import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAppleTvTime,
  formatAppleTvRemaining,
  computeFloatingTimePercent,
  deduplicateSubtitleTracks,
  buildAppleTvChapters,
  selectBestAudioTrackIndex,
} from './appleTvPlayerUtils';

test('formatAppleTvTime and formatAppleTvRemaining format elapsed and remaining times', () => {
  assert.equal(formatAppleTvTime(0), '0:00');
  assert.equal(formatAppleTvTime(1928), '32:08');
  assert.equal(formatAppleTvTime(3955), '1:05:55');
  assert.equal(formatAppleTvRemaining(1928, 5883), '-1:05:55');
  assert.equal(formatAppleTvRemaining(5900, 5883), '-0:00');
  assert.equal(formatAppleTvRemaining(10, 0), '-0:00');
});

test('computeFloatingTimePercent clamps playhead label safely inside bounds', () => {
  assert.equal(computeFloatingTimePercent(0, 1000), 2);
  assert.equal(computeFloatingTimePercent(500, 1000), 50);
  assert.equal(computeFloatingTimePercent(995, 1000), 86);
  assert.equal(computeFloatingTimePercent(10, 0), 0);
});

test('deduplicateSubtitleTracks groups languages cleanly with Off, Auto, and Apple TV names', () => {
  const tracks = deduplicateSubtitleTracks([
    { language: 'ar', src: '/api/subtitles/file/1', format: 'vtt' },
    { language: 'ar', src: '/api/subtitles/file/2', format: 'vtt' },
    { language: 'en', src: '/api/subtitles/file/3', format: 'vtt', sdh: false },
    { language: 'en', src: '/api/subtitles/file/4', format: 'vtt', sdh: true },
    { language: 'zh', src: '/api/subtitles/file/5', format: 'vtt' },
    { language: 'zh-Hant', src: '/api/subtitles/file/6', format: 'vtt' },
    { language: 'bg', src: '/api/subtitles/file/7', format: 'vtt' },
  ]);

  assert.equal(tracks[0].id, 'off');
  assert.equal(tracks[0].label, 'Off');
  assert.equal(tracks[1].id, 'auto');
  assert.equal(tracks[1].label, 'Auto');
  assert.equal(tracks[1].src, '/api/subtitles/file/4');
  assert.equal(tracks[2].label, 'English (US) CC');
  assert.equal(tracks[3].label, 'English (US)');
  assert.deepEqual(
    tracks.slice(4).map((t) => t.label),
    ['Arabic', 'Bulgarian', 'Chinese, Simplified', 'Chinese, Traditional']
  );
});

test('buildAppleTvChapters generates evenly spaced chapters when duration is valid', () => {
  assert.deepEqual(buildAppleTvChapters(0), []);
  const movieChapters = buildAppleTvChapters(7000, false);
  assert.equal(movieChapters.length, 7);
  assert.equal(movieChapters[0].startSeconds, 0);
  assert.equal(movieChapters[0].title, 'Opening');
  assert.equal(movieChapters[1].startSeconds, 1000);
  assert.equal(movieChapters[1].timeLabel, '16:40');

  const shortShow = buildAppleTvChapters(1200, true);
  assert.equal(shortShow.length, 4);
  assert.equal(shortShow[0].title, 'Cold Open');
});

test('selectBestAudioTrackIndex picks highest-fidelity playable audio track automatically', () => {
  const tracks = [
    { name: 'English Stereo', lang: 'en', audioCodec: 'mp4a.40.2', channels: 2, bitrate: 128000, default: true },
    { name: 'English Audio Description', lang: 'en', audioCodec: 'mp4a.40.2', channels: 2, characteristics: 'public.accessibility.describes-video' },
    { name: 'English 5.1 Surround', lang: 'en', audioCodec: 'ec-3', channels: 6, bitrate: 384000 },
    { name: 'Spanish 5.1', lang: 'es', audioCodec: 'ec-3', channels: 6, bitrate: 384000 },
  ];

  // When browser supports ec-3 (e.g. Safari/Edge), picks English 5.1 Surround over Stereo and AD, without picking Spanish dub
  assert.equal(selectBestAudioTrackIndex(tracks, 'en', () => true), 2);
  // When browser only supports AAC (e.g. Chrome desktop without ec-3), falls back to English Stereo cleanly
  assert.equal(
    selectBestAudioTrackIndex(tracks, 'en', (codec) => codec.startsWith('mp4a')),
    0
  );
  // Higher AAC bitrate wins within same language
  assert.equal(
    selectBestAudioTrackIndex([
      { name: 'English Low', lang: 'en', audioCodec: 'mp4a.40.5', bitrate: 64000, default: true },
      { name: 'English HQ', lang: 'en', audioCodec: 'mp4a.40.2', bitrate: 256000 },
    ]),
    1
  );
  // Preferred English beats a foreign dub even if the foreign dub is tagged default
  assert.equal(
    selectBestAudioTrackIndex(
      [
        { name: 'Russian Dub', lang: 'ru', audioCodec: 'mp4a.40.2', channels: 6, default: true },
        { name: 'English Original', lang: 'en', audioCodec: 'mp4a.40.2', channels: 2 },
      ],
      'en',
      () => true
    ),
    1
  );
});

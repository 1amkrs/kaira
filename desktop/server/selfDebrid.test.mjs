import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  isValidInfoHash,
  buildMagnetUri,
  pickTargetTorrentFile,
  rankTorrentioStreams,
  pickFfmpegAudioStreamIndex,
} from './selfDebridUtils.mjs';
import { createSelfDebridServer } from './self-debrid.mjs';

test('isValidInfoHash and buildMagnetUri validate hashes and append trackers', () => {
  assert.equal(isValidInfoHash('2849211f150e5c21f5e7139aa4b6b9226f01334a'), true);
  assert.equal(isValidInfoHash('not-a-valid-hash'), false);

  const magnet = buildMagnetUri('2849211F150E5C21F5E7139AA4B6B9226F01334A', 'Inception');
  assert.ok(magnet.startsWith('magnet:?xt=urn:btih:2849211f150e5c21f5e7139aa4b6b9226f01334a'));
  assert.ok(magnet.includes('&tr='));
});

test('pickTargetTorrentFile selects requested video index or falls back to largest non-sample video', () => {
  const files = [
    { name: 'Inception.2010.Sample.mp4', length: 90000000 },
    { name: 'Inception.2010.1080p.mp4', length: 2400000000 },
    { name: 'README.txt', length: 500 },
  ];
  assert.equal(pickTargetTorrentFile(files, 1)?.index, 1);
  // Requesting non-video README.txt falls back to main feature, avoiding sample clip
  assert.equal(pickTargetTorrentFile(files, 2)?.index, 1);
  assert.equal(pickTargetTorrentFile(files)?.index, 1);
});

test('rankTorrentioStreams prioritizes well-seeded browser-native MP4s and ignores error pseudo-streams', () => {
  const streams = [
    {
      name: 'Torrentio',
      title: 'Invalid RealDebrid ApiKey/Token!',
      infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
    {
      name: 'Torrentio\n4k HDR',
      title: 'Title 2160p x265 Remux.mkv\n👤 3 💾 45.0 GB ⚙️ YTS',
      infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      fileIdx: 0,
    },
    {
      name: 'Torrentio\n1080p',
      title: 'Title 1080p x264 AAC.mp4\n👤 180 💾 2.1 GB ⚙️ YTS',
      infoHash: 'cccccccccccccccccccccccccccccccccccccccc',
      fileIdx: 1,
    },
  ];
  const ranked = rankTorrentioStreams(streams, { hasFfmpeg: false });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].infoHash, 'cccccccccccccccccccccccccccccccccccccccc');
  assert.equal(ranked[0].isMp4, true);
});

test('rankTorrentioStreams balances 4K and 1080P options and prioritizes clean English torrents over foreign dubs', () => {
  const streams = [
    {
      name: 'Torrentio\n4k HDR',
      title: 'Начало / Inception [2010] Dub + Original (Eng)\n👤 240 💾 77.0 GB ⚙️ Rutracker\n🇬🇧 / 🇷🇺',
      infoHash: '1111111111111111111111111111111111111111',
    },
    {
      name: 'Torrentio\n4k HDR',
      title: 'Inception (2010) 2160p UHD BluRay x265\n👤 95 💾 17.2 GB ⚙️ 1337x',
      infoHash: '2222222222222222222222222222222222222222',
    },
    {
      name: 'Torrentio\n4k',
      title: 'Inception (2010) 2160p HDR10\n👤 80 💾 9.5 GB ⚙️ 1337x',
      infoHash: '3333333333333333333333333333333333333333',
    },
    {
      name: 'Torrentio\n4k',
      title: 'Inception (2010) 2160p Russian Only\n👤 300 💾 12.0 GB ⚙️ Rutor\n🇷🇺',
      infoHash: '4444444444444444444444444444444444444444',
    },
    {
      name: 'Torrentio\n1080p',
      title: 'Inception.2010.1080p.BluRay.x264.AAC.mp4\n👤 220 💾 2.1 GB ⚙️ YTS',
      infoHash: '5555555555555555555555555555555555555555',
    },
    {
      name: 'Torrentio\n1080p',
      title: 'Inception.2010.1080p.WEB-DL.DDP5.1.mkv\n👤 140 💾 4.8 GB ⚙️ RARBG',
      infoHash: '6666666666666666666666666666666666666666',
    },
  ];
  const ranked = rankTorrentioStreams(streams, { hasFfmpeg: true, limit: 4, preferredLang: 'en' });
  assert.ok(ranked.some(s => s.quality === '4K'), 'includes 4K option');
  assert.ok(ranked.some(s => s.quality === '1080P'), 'includes 1080P option');
  assert.equal(ranked.some(s => s.infoHash === '4444444444444444444444444444444444444444'), false, 'excludes Russian-only dub');
  const idxClean4k = ranked.findIndex(s => s.infoHash === '2222222222222222222222222222222222222222');
  const idxMultiRus = ranked.findIndex(s => s.infoHash === '1111111111111111111111111111111111111111');
  assert.ok(idxClean4k >= 0 && (idxMultiRus === -1 || idxClean4k < idxMultiRus), 'clean English 4K outranks Rutracker multi-audio');
});

test('pickFfmpegAudioStreamIndex selects English original track over non-English default track', () => {
  const stderr = [
    'Input #0, matroska,webm, from \'pipe:0\':',
    '  Stream #0:0: Video: hevc (Main 10), yuv420p10le',
    '  Stream #0:1(rus): Audio: ac3, 48000 Hz, 5.1(side) (default)',
    '    Metadata:',
    '      title           : Dub (Russian)',
    '  Stream #0:2(eng): Audio: dts (DTS-HD MA), 48000 Hz, 5.1(side)',
    '    Metadata:',
    '      title           : Original English',
    '  Stream #0:3(eng): Audio: ac3, 48000 Hz, stereo',
    '    Metadata:',
    '      title           : Director Commentary',
  ].join('\n');
  assert.equal(pickFfmpegAudioStreamIndex(stderr, 'en'), 1);
  assert.equal(pickFfmpegAudioStreamIndex(stderr, 'rus'), 0);
});

test('createSelfDebridServer serves /health, /cache, 400 on bad hash, and 206 byte ranges cleanly', async () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'kaira-sd-test-'));
  const samplePayload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  const mockHash = 'abcdef1234567890abcdef1234567890abcdef12';

  const mockClient = {
    torrents: [
      {
        infoHash: mockHash,
        name: 'Sample.Movie.2026',
        done: true,
        progress: 1,
        files: [
          {
            name: 'Sample.Movie.2026.1080p.mp4',
            path: 'Sample.Movie.2026.1080p.mp4',
            length: samplePayload.length,
            progress: 1,
            select: () => {},
            deselect: () => {},
            createReadStream: ({ start = 0, end = samplePayload.length - 1 } = {}) =>
              Readable.from(samplePayload.subarray(start, end + 1)),
          },
        ],
      },
    ],
    add: () => {
      throw new Error('unexpected add');
    },
    destroy: (cb) => cb && cb(),
  };

  const { server, close } = createSelfDebridServer({
    cacheDir: tmpCache,
    ffmpegBin: null,
    ffprobeBin: null,
    torrentClient: mockClient,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.torrents, 1);

    const cacheRes = await fetch(`${baseUrl}/cache/check?title=Sample+Movie`);
    const cacheJson = await cacheRes.json();
    assert.equal(cacheJson.cached, true);
    assert.ok(cacheJson.url.includes(`/stream/${mockHash}`));

    const badRes = await fetch(`${baseUrl}/stream/invalid-hash`);
    assert.equal(badRes.status, 400);

    const rangeRes = await fetch(`${baseUrl}/stream/${mockHash}?file=0`, {
      headers: { Range: 'bytes=0-9' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-9/${samplePayload.length}`);
    assert.equal(rangeRes.headers.get('access-control-allow-origin'), '*');
    const bytesText = await rangeRes.text();
    assert.equal(bytesText, '0123456789');
  } finally {
    await close();
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

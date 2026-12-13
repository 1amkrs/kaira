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

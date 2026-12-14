import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  isEmbedOriginUrl,
  shouldBlockAdRequest,
  shouldAllowNavigation,
} = require('./adBlocker.cjs');

test('shouldBlockAdRequest blocks observed VidFast, VidLink, and 2Embed ad/popup URLs', () => {
  assert.equal(shouldBlockAdRequest({ url: 'https://www.intellipopup.com/S/zimpress.min.js', resourceType: 'script' }), true);
  assert.equal(shouldBlockAdRequest({ url: 'https://k7su5g4rjlqu.l4.adsco.re/', resourceType: 'xhr' }), true);
  assert.equal(shouldBlockAdRequest({ url: 'https://tagivi.com/1/82896b2332b74dfc6fec71bfcd31cba6', resourceType: 'script' }), true);
  assert.equal(shouldBlockAdRequest({ url: 'https://s8ey.com/afu.php?zoneid=123', resourceType: 'subFrame' }), true);
  assert.equal(shouldBlockAdRequest({ url: 'https://dabih.preesrestunglicuala.cyou/gd/130032?md=abc', resourceType: 'xhr' }), true);
  assert.equal(shouldBlockAdRequest({
    url: 'https://ih8kj.randomrotatinghost.cfd/kH5cJYQ4/JLkLJ',
    resourceType: 'script',
    referrer: 'https://player.vidfast.vc/movie/tt1375666',
  }), true);
});

test('shouldBlockAdRequest preserves localhost, player HTML, and HLS video segments', () => {
  assert.equal(shouldBlockAdRequest({ url: 'http://127.0.0.1:8081/health', resourceType: 'xhr' }), false);
  assert.equal(shouldBlockAdRequest({ url: 'https://player.vidfast.vc/movie/tt1375666', resourceType: 'subFrame' }), false);
  assert.equal(shouldBlockAdRequest({
    url: 'https://moon.goldenkite.top/vd/abc/master.m3u8',
    resourceType: 'xhr',
    referrer: 'https://player.vidfast.vc/movie/tt1375666',
  }), false);
  assert.equal(shouldBlockAdRequest({
    url: 'https://stormhive.top/vd/abc/seg-1-s108.ts',
    resourceType: 'xhr',
    referrer: 'https://player.vidfast.vc/movie/tt1375666',
  }), false);
});

test('shouldAllowNavigation prevents top-level hijacks and blocks ad subframe redirects', () => {
  assert.equal(shouldAllowNavigation({ targetUrl: 'http://127.0.0.1:56982/watch/inception-2010', isMainFrame: true }), true);
  assert.equal(shouldAllowNavigation({ targetUrl: 'https://s8ey.com/afu.php', isMainFrame: true }), false);
  assert.equal(shouldAllowNavigation({ targetUrl: 'https://player.vidfast.vc/movie/tt1375666', isMainFrame: true }), false);
  assert.equal(shouldAllowNavigation({ targetUrl: 'https://www.2embed.skin/movie/tt1375666', isMainFrame: false }), false);
  assert.equal(shouldAllowNavigation({ targetUrl: 'https://player.vidfast.vc/movie/tt1375666', isMainFrame: false }), true);
  assert.equal(isEmbedOriginUrl('https://player.vidfast.vc/movie/tt1375666'), true);
});

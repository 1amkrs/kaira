import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isWatchRoutePath,
  resolveAdConfig,
  getAdPlacementForRoute,
  shouldCollapseAdElement,
} from './adSlotHelper.ts';

test('isWatchRoutePath strictly excludes watch routes across root and /kaira/ subpaths', () => {
  assert.equal(isWatchRoutePath('/watch/inception-2010', '/'), true);
  assert.equal(isWatchRoutePath('/kaira/watch/breaking-bad-2008/s1e1', '/kaira/'), true);
  assert.equal(isWatchRoutePath('/discover', '/'), false);
  assert.equal(isWatchRoutePath('/kaira/movies', '/kaira/'), false);
});

test('resolveAdConfig defaults to built-in disp-1/disp-2 slots, validates numeric slots, preserves default client, and accepts localStorage override', () => {
  const defaults = resolveAdConfig(null, null);
  assert.equal(defaults.client, 'ca-pub-9047551447187712');
  assert.equal(defaults.railSlot, '5944356465');
  assert.equal(defaults.feedSlot, '3972799248');

  const valid = resolveAdConfig({ railSlot: '1234567890', feedSlot: 'bad-slot' });
  assert.equal(valid.railSlot, '1234567890');
  assert.equal(valid.feedSlot, '');

  const overridden = resolveAdConfig(
    { railSlot: '1234567890', feedSlot: '9876543210' },
    JSON.stringify({ client: 'ca-pub-1111222233334444', feedSlot: '5555666677' })
  );
  assert.equal(overridden.client, 'ca-pub-1111222233334444');
  assert.equal(overridden.railSlot, '1234567890');
  assert.equal(overridden.feedSlot, '5555666677');
});

test('getAdPlacementForRoute places below-fold rail ads on home/movies/tv, feed ads on browse/search, and disables on watch/detail', () => {
  assert.deepEqual(getAdPlacementForRoute('/'), { mode: 'rail', afterIndices: [2, 6] });
  assert.deepEqual(getAdPlacementForRoute('/kaira/movies', '/kaira/'), { mode: 'rail', afterIndices: [2, 6] });
  assert.deepEqual(getAdPlacementForRoute('/tv'), { mode: 'rail', afterIndices: [2, 6] });

  assert.deepEqual(getAdPlacementForRoute('/discover'), { mode: 'feed', afterIndices: [17] });
  assert.deepEqual(getAdPlacementForRoute('/search?q=batman'), { mode: 'feed', afterIndices: [17] });
  assert.deepEqual(getAdPlacementForRoute('/kaira/malayalam', '/kaira/'), { mode: 'feed', afterIndices: [17] });

  assert.deepEqual(getAdPlacementForRoute('/watch/inception-2010'), { mode: 'none', afterIndices: [] });
  assert.deepEqual(getAdPlacementForRoute('/movie/inception-2010'), { mode: 'none', afterIndices: [] });
  assert.deepEqual(getAdPlacementForRoute('/library'), { mode: 'none', afterIndices: [] });
});

test('shouldCollapseAdElement collapses unfilled slots and empty timed-out containers without touching filled units', () => {
  assert.equal(shouldCollapseAdElement('unfilled', '<ins></ins>', false), true);
  assert.equal(shouldCollapseAdElement(null, '', true), true);
  assert.equal(shouldCollapseAdElement(null, '   ', true), true);
  assert.equal(shouldCollapseAdElement(null, '', false), false);
  assert.equal(shouldCollapseAdElement('filled', '<iframe/>', true), false);
});

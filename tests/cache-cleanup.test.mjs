import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupOrder, groupOf, PROTECT } from '../extension/cache.js';

// The order whole videos leave the browser's cache when it is full (owner, 2026-12-13): Shorts;
// videos watched to the end, free translator then paid; (lines from before tracks: cache.js);
// videos left midway, free then paid; least recently watched first; the last 7 days only at the end.
const now = 100 * 86400_000, day = 86400_000;
const track = (key, { kind = 'video', length = 2700, furthest = 0, ago = 30, paid = true } = {}) => ({ key, kind, length, furthest, seen: now - ago * day, paid });

test('cache clean-up: Shorts first, then finished videos (free, then paid), then unfinished ones (free, then paid)', () => {
  const tracks = [
    track('unfinished-paid', { furthest: 600 }),
    track('finished-paid', { furthest: 2500 }),
    track('short', { kind: 'short', length: 40, furthest: 40, paid: true }),
    track('unfinished-free', { furthest: 600, paid: false }),
    track('finished-free', { furthest: 2500, paid: false }),
  ];
  assert.deepEqual(cleanupOrder(tracks, now).map(t => t.key), ['short', 'finished-free', 'finished-paid', 'unfinished-free', 'unfinished-paid']);
});

test('cache clean-up: "finished" is within 5 minutes or 10% of the end, whichever is less', () => {
  // A 45-minute episode: 4.5 minutes left counts, 6 do not.
  assert.equal(groupOf(track('a', { length: 2700, furthest: 2700 - 270 }), now), 3);
  assert.equal(groupOf(track('b', { length: 2700, furthest: 2700 - 360 }), now), 5);
  // A 2-hour movie: the last 5 minutes.
  assert.equal(groupOf(track('c', { length: 7200, furthest: 7200 - 290 }), now), 3);
  assert.equal(groupOf(track('d', { length: 7200, furthest: 7200 - 400 }), now), 5);
  // An 8-minute video: only the last 48 s, not half of it.
  assert.equal(groupOf(track('e', { length: 480, furthest: 440 }), now), 3);
  assert.equal(groupOf(track('f', { length: 480, furthest: 240 }), now), 5);
  // Length unknown: never counted as finished.
  assert.equal(groupOf(track('g', { length: 0, furthest: 3000 }), now), 5);
});

test('cache clean-up: least recently watched first within a group; the last 7 days only after everything else', () => {
  const tracks = [
    track('recent-short', { kind: 'short', length: 30, ago: 1 }),
    track('old-finished', { furthest: 2600, ago: 60 }),
    track('older-finished', { furthest: 2600, ago: 90 }),
    track('old-unfinished', { furthest: 100, ago: 20 }),
  ];
  assert.deepEqual(cleanupOrder(tracks, now).map(t => t.key), ['older-finished', 'old-finished', 'old-unfinished', 'recent-short']);
  assert.ok(now - tracks[0].seen < PROTECT);
});

test('cache clean-up: the tracks being written are never in the order', () => {
  const tracks = [track('playing', { kind: 'short', length: 30, furthest: 30 }), track('other', { furthest: 2600 })];
  assert.deepEqual(cleanupOrder(tracks, now, new Set(['playing'])).map(t => t.key), ['other']);
});

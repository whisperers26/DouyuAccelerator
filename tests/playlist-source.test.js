const test = require('node:test');
const assert = require('node:assert/strict');
const { playlistToLoad } = require('../douyu-accelerator.user.js');

const A = 'https://play-hw-recpub.douyucdn2.cn/live/1080p60_x/playlist.m3u8?sign=a';
const B = 'https://play-hw-recpub.douyucdn2.cn/live/1440p60a_x/playlist.m3u8?sign=b';

test('loads a new playlist the player asked for', () => {
  assert.equal(playlistToLoad(A, null, new Map()), A);
  assert.equal(playlistToLoad(B, A, new Map()), B);
});

test('ignores the current playlist and non-playlist URLs', () => {
  assert.equal(playlistToLoad(A, A, new Map()), null);
  assert.equal(playlistToLoad('https://v.douyu.com/x.js', null, new Map()), null);
});

test('skips the entries our own playlist fetches leave behind', () => {
  const own = new Map([[A, 1]]);
  assert.equal(playlistToLoad(A, B, own), null);
  assert.equal(own.size, 0);
  // A later request for A is the player's again.
  assert.equal(playlistToLoad(A, B, own), A);
});

test('two playlists seen close together settle on the last one instead of looping', () => {
  // The player loaded A then B; we fetched A, then B. Our fetch of A shows up after B is current.
  const own = new Map();
  let current = null;
  const entries = [A, B];
  for (let step = 0; step < 10 && entries.length; step++) {
    const url = playlistToLoad(entries.shift(), current, own);
    if (url) {
      current = url;
      own.set(url, (own.get(url) || 0) + 1);
      entries.push(url); // the entry our own fetch creates
    }
  }
  assert.equal(current, B);
  assert.equal(entries.length, 0);
});

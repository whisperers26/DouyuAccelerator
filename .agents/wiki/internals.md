# How Douyu video plays, and what the script relies on

Back to [AGENTS.md](../../AGENTS.md). Everything here was measured on 2026-11-19 from the
owner's PC (outside China) in Chrome 157. Re-check it when the script stops helping.

## Stream URL

The player POSTs to `https://v.douyu.com/wgapi/vodnc/front/stream/getStreamUrlWeb`. The body
is `v=...&did=...&tt=...&sign=...&vid=<hash_id>`, produced by `window.ub98484234(point_id, did, ts)`,
a function Douyu ships per video page (it fails with `error 7 权限不足` for any other video).
The answer lists one HLS playlist per quality (`normal` 480P, `high` 720P, `super` 1080P, plus
60 fps and 2K variants for logged-in users on live replays), all on one host:

- uploads: `play-hw-ugcpub.douyucdn2.cn/live/<quality>_<id>-upload-<x>/playlist.m3u8?...`
- live replays: `play-hw-recpub.douyucdn2.cn/live/1080p60_live-<room>...--<date>/playlist.m3u8?...`

`"cdn":"hw"` (Huawei, CNAME `*.cdnhwcoem01.com`). Adding `cdn=tx|ali|ws|...` to the request
changes nothing. `play-tx-ugcpub.douyucdn2.cn` exists (Tencent) but answers 403 to the Huawei
signature, and no other `play-<cdn>-` host resolves. `"p2pmeta":{"p2p":0}`: no P2P on video.
So there is no line to switch to, unlike Bilibili's interchangeable `upos-*` mirrors.

## Playlist and segments

- Plain HLS v3, `#EXT-X-ENDLIST`, no encryption, no variant playlists. The first ~10 segments
  are 2 s, the rest 6 s. Segment URIs are relative (`playlist_<n>.ts?<same query>`).
- The player loads the playlist with XHR and every segment with `fetch`, one at a time, and
  keeps up to ~60–70 s buffered when segments arrive fast.
- `<video>` sits in shadow DOM; its `currentTime` is the playlist timeline (0 = start of
  segment 0), so the playing segment can be found by summing `#EXTINF` durations.
- Segment responses allow CORS from `v.douyu.com`, so the page can fetch them too. They do not
  send `Timing-Allow-Origin`, so performance entries show URL and duration but not sizes.

## The player's request limits (measured 2026-11-28)

- The segment host speaks **HTTP/1.1 only** (ALPN offers no `h2`), so Chrome opens at most 6
  connections to it, shared by the player and the script.
- Douyu's HLS loader (`nomodule-vendor-collectService-*.js`) gives each segment request a
  timeout of `max(2 s × duration, 10 s)`, i.e. 12 s for a 6 s segment, and `tsRetryTimes: 4`
  with 1 s between attempts. Every retry starts from zero. When all 5 attempts fail while the
  player is waiting, it raises a fatal error; the owner sees the video reload from the start.
- A request queued behind 6 of ours counts its queue time against those 12 s. With
  `concurrency: 6` the player timed out on almost every cold segment, which is what caused the
  stalls and restarts on 2K60. Hence `concurrency` 3 by default, 4 at most.
- When the player asks for a segment we are still downloading, the edge answers it as soon as
  our fill finishes (both end at the same moment), so a prefetch that is under way still helps.
- Cold throughput did not grow with more downloads: on a fresh 2K60 (`1440p60a`) replay, 3, 4
  and 6 at once gave 9.5, 11.3 and about 11 Mbps in total. 2K60 segments average 7.2 MB per 6 s
  (9.6 Mbps), so on that day 2K60 was just sustainable and no setting would give more headroom.

## Downloading in a sandboxed frame (measured 2026-11-28)

- Clean test, nothing else playing in the tab: cold 1080p60 segments, 3 parallel gave
  8.3 Mbps, 6 parallel 17.4 Mbps, about 2.9 Mbps each. So parallelism does scale. The earlier
  "3, 4 and 6 give about the same" numbers were measured while the player played in the same
  tab and are wrong about this.
- 1080p60 segments: median 8.2 Mbps, p90 9.7, max 10.9. 2K60: mean 10.2, max 13.2.
- Chrome's 6-connections-per-host limit is per connection pool, and the pool is keyed by the
  network partition. A `sandbox="allow-scripts"` srcdoc iframe has an opaque origin and so its
  own pool. Test: with 6 cold downloads holding the page's connections, a warm segment took
  11.1 s from the page (queued) and 1.2 s from the frame. The CDN sends ACAO `*`, so the frame
  (Origin `null`) can fetch segments. `credentials: 'include'` fails CORS, so that pool is out.
- Since 0.1.3 the script runs its downloads in such a frame, talking to it over a
  MessageChannel. The player keeps all 6 page connections and we use 6 in the frame. Seek to a
  fresh spot, 90 s: 1080p60 smooth from 20 s with the player's buffer at its ~80 s maximum
  from 55 s on. 2K60 smooth from 16 s, ~80 s buffer from 45 s on. 0.1.2 at 1080p60 for
  comparison: smooth from 26 s, buffer stuck at 21–26 s.
- Douyu's VOD player uses `maxBufferTime: 80` (video.js), so ~80 s ahead is all it buffers.

## After a seek (measured 2026-11-28, 2K60, fresh positions)

- The edge fills a cold file from China once, front to back, at about 5–6 Mbps. Byte ranges
  (`Range` works, 206; `HEAD` returns `content-length` at once) do not speed that up: 4
  parallel ranges of one 6 MB segment finished at 2, 4, 7 and 8 s, each when the fill reached
  it. After that the whole file was warm (1.6 s).
- Each extra cold file in flight slows the others (one cold 9.7 MB segment took 27 s while 3
  other downloads ran). But one at a time is slower than 2K60 plays, so after a seek with only
  1 download the video never built a buffer: parallel downloads are required.
- Time to the first smooth frame after a seek: v0.1.1 (skipped the segment the player needs
  next) 38 s; v0.1.2 (downloads it too) 28 s and 20 s. Without the script the first frame came
  at 6 s but it stuttered for the whole minute.
- The edge did not always hand a waiting player request the result of our finished fill: once
  the player's second attempt timed out at 13 s although our copy had finished 8 s earlier.

## Why it stutters

| Segment state on the CDN edge | Throughput (one request) |
|---|---|
| not cached (first viewer in the region) | 4.6–5 Mbps |
| cached | 100–340 Mbps |

1080p60 segments are 5–12 MB per 6 s (7–15 Mbps). Sequential cold fetches take 9–20 s per 6 s
segment, so the player keeps hitting `waiting`. Measured: 3 stalls in 20 s, 15 s played. The
edge caches a segment after one complete download (`X-CCDN-CacheTTL: 2592000`), and cold
requests run in parallel without slowing each other: 6 at once gave 21 Mbps aggregate, 2.4x
what 1080p60 needs.

## What the script does with that

It finds the playlist URL from `PerformanceObserver` resource entries (`.m3u8` on a
`douyucdn` host), fetches and parses it, and every second compares `video.currentTime` with
the segment list. It keeps up to `concurrency` downloads of the segments between the end of
the player's buffer and `aheadSec` seconds past the playhead, reads each one to the end and
throws the bytes away: the point is the edge cache, not a local copy. The player's own later
request then comes from a warm edge. A new playlist URL (quality change, next video) resets
everything; a seek aborts downloads that fell outside the new window.

The cost is roughly double the bandwidth of the video itself. Nothing is kept in memory.

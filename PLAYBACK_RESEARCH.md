# Music playback on Android and desktop

Research notes for the PWA rewrite, based on the code at `da9756f`. No Android
device test has been run for these notes. The cause of the current stalls and
the choice of playback engine are both open.

**Start by testing uninterrupted playback with the screen locked.** The current
player often stops between songs until the phone is unlocked. A second, stricter
goal is gapless playback. A live album split across files should sound like the
continuous recording, with no missing or repeated samples at the join.

The library is mostly MP3 and FLAC. Preserve lossless playback where possible.
Other goals include EQ, gain, click-free pause and resume, optional trimming of
silence between songs, and Android lock-screen and headset controls. Choose on
measured playback quality and reliability. Implementation size is secondary.

## What to investigate in the current player

The most useful first experiment is to disconnect **only the WebSocket** while
HTTP still works. Queue an uncached song next. Repeat with its audio cached but
its metadata missing.

1. [SocketClient](src/utils/typedWs/SocketClient.ts#L83-L124) can close the socket
   on a missed heartbeat. On close it marks the server offline, retries with
   backoff and also retries when the page becomes visible.
2. [useNextTrack](src/client/db/useMakePlaylist/useLocalPlaylist.ts#L128-L155)
   and [nextPlaylistIndex](src/client/db/useMakePlaylist/useSetPlaylistIndex.ts#L48-L84)
   use that state to select cached tracks. A [cache hit](src/client/sw/messages/utils.ts#L39-L52)
   requires both the audio and the exact `track.miniature` response.
3. If no track qualifies, `nextPlaylistIndex` disables autoplay. This can stop
   the queue even when the audio URL is reachable. Check whether a request for
   the next file was ever attempted. A socket reconnect alone does not replay
   the missed transition.

Other paths worth tracing independently are listed below.

| Code | Observation and test |
| --- | --- |
| [NextTrack](src/components/Player/NextTrack/index.tsx#L20-L53) and [Audio](src/components/Player/Audio/index.tsx#L23-L31) | On `ended`, one path sets autoplay, assigns `src`, calls `load()` and advances the queue. React also supplies `src` and `autoPlay`. Log both selections. Try one owner for the transition and capture the outcome of `play()`. The prefetch link is only a hint and depends on the socket and cache. |
| [Local discovery](src/client/local-net/getLocalHost.ts#L5-L25) and [fetchLocalOrRemote](src/client/sw/fetch/media.ts#L78-L94) | An eligible cache miss can wait on a LAN probe without an application timeout. Compare remote-only playback with an unreachable configured LAN host. |
| [Service worker media cache](src/client/sw/fetch/media.ts#L31-L126) | Range assembly shares mutable state across URLs. A late read from A can land in B's ranges. Test overlapping fetches and worker restarts. Key assembly by request or resource and cover asynchronous cache writes with [waitUntil](https://developer.mozilla.org/en-US/docs/Web/API/ExtendableEvent/waitUntil). |
| [Cached ranges](src/client/sw/fetch/media.ts#L129-L167) and [file endpoint](src/pages/api/file/%5Bid%5D.ts#L41-L79) | The worker reads the whole cached file for each range. This can defeat a bounded player buffer. Explicit [HTTP range ends are inclusive](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Range), while `slice` excludes its end. Check `bytes=0-0`, `bytes=0-100`, open-ended ranges and EOF against both paths. |

These are testable failure modes. Chromium [deliberately allows subsequent
hidden media loads for playlists](https://github.com/chromium/chromium/blob/main/components/no_state_prefetch/renderer/no_state_prefetch_utils.cc#L113-L135)
under normal conditions. [Doze](https://developer.android.com/training/monitoring-device-state/doze-standby)
depends on device state. An `ended` event alone establishes neither Doze nor an
autoplay rejection. A rejected [play promise](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play)
is evidence worth capturing.

## First prototype — one audio element and a rolling buffer

Use Media Source Extensions (MSE) to append encoded audio to one timeline.
Route the element through `createMediaElementSource()` for EQ and gain. Start
with plain output to isolate any change introduced by Web Audio.

    HTTP or disk cache → MediaSource / SourceBuffer → <audio>
        → MediaElementAudioSourceNode → EQ → gain → pause fade → output

Append the start of B while A is playing. Once buffered, the join can play
without running a JavaScript callback at that instant. Metadata can catch up
later. Prefetching B and swapping URLs on `ended` still leaves a player restart
at the boundary.

### Keeping memory bounded

The timeline can span hours while only seconds of audio remain resident.
Separate disk prefetch, pending JavaScript chunks and the MSE playback buffer.
Bound all three independently.

- Fetch small chunks and stop reading ahead at a byte or time limit. Release
  consumed chunks. Avoid whole-track `arrayBuffer()` calls for large files.
- Inspect `sourceBuffer.buffered` for the range containing `audio.currentTime`.
  A later buffered range beyond a hole cannot sustain playback through the hole.
- Serialize `appendBuffer()`, [remove()](https://developer.mozilla.org/en-US/docs/Web/API/SourceBuffer/remove)
  and codec changes. Wait for `updating === false` and handle `error` and
  `abort` as well as `updateend`. Periodically remove old data, for example
  `remove(0, currentTime - 10)` when more than ten seconds have elapsed and
  old data remains. This leaves timestamps intact.
- Browsers can evict frames. On [QuotaExceededError](https://developer.chrome.com/blog/quotaexceedederror/),
  retain the failed chunk, reclaim old data, reduce the target and retry.
  If nothing can be freed, wait for progress or split the append. Avoid a
  tight retry loop. Refill evicted ranges on seek from disk or HTTP.

Chromium's [audio budgets](https://github.com/chromium/chromium/blob/main/media/base/demuxer_memory_limit.h)
and [Android selection logic](https://github.com/chromium/chromium/blob/main/media/base/demuxer_memory_limit_android.cc)
currently give a default of 12 MiB and smaller tiers of 5, 2 and 1 MiB.
These are implementation details. At 1,000 kb/s, 12 MiB holds about 101 seconds
of encoded audio before overhead. At 3,000 kb/s that falls to 34 seconds.
Adapt to actual bytes and quota failures, especially with variable-rate FLAC.

### MP3, FLAC and joins

Probe [MSE type support](https://developer.mozilla.org/en-US/docs/Web/API/MediaSource/isTypeSupported_static)
on the target browser, then append and play real samples. Ordinary
`<audio>` support alone says little about MSE.

```js
for (const type of ['audio/mpeg', 'audio/flac', 'audio/mp4; codecs="flac"']) {
  console.log(type, MediaSource.isTypeSupported(type))
}
```

[Chromium's MSE parsers](https://github.com/chromium/chromium/blob/main/media/filters/stream_parser_factory.cc)
accept raw MP3 and FLAC in MP4. There is no raw FLAC parser in that list.
Try losslessly remuxing FLAC on the server into [fragmented MP4](https://www.w3.org/TR/mse-byte-stream-format-isobmff/)
with an initialization segment and media fragments. Keep the originals.
Test [changeType()](https://developer.mozilla.org/en-US/docs/Web/API/SourceBuffer/changeType)
in both directions, including sample-rate and channel-count changes. A
successful append does not establish a gapless decoder transition.

Separate **encoder delay and padding** from **silence in the recording**.
Use reliable gapless metadata when available, check what the decoder already
trims, and validate [append windows and timestamp offsets](https://developer.chrome.com/blog/media-source-extensions-for-audio)
against a known join. Avoid trimming twice. Preserve intentional album gaps by
default. For optional shuffle trimming, analyze the original track edges once
on the server and store trim points in samples with the sample rate. The
[existing analysis worker](src/server/persistent/audioFeatures/describe.mjs)
uses resampled mono and stops decoding at 30 minutes. For longer tracks its
last analysis window misses the actual ending.

For app-controlled pause, ramp a dedicated [GainNode](https://developer.mozilla.org/en-US/docs/Web/API/GainNode)
to zero over roughly 5–15 ms on the audio clock, then pause. Resume muted and
ramp up when playing. Cancel stale pending pauses on rapid toggles. Keep this
gain separate from user volume and loudness normalization.

## One timeline, per-song controls

Store a span for each **queue occurrence**, including repeats. Use the actual
post-trim start and end on the media timeline. At a shared boundary the next
span owns the timestamp. Keep this index when buffered bytes are evicted.

| Operation | Mapping |
| --- | --- |
| Current song | Find the span where `start <= currentTime < end` |
| Duration shown | `end - start` |
| Position shown | `clamp(currentTime - start, 0, end - start)` |
| Seek within a song | `start + clamp(seekTime, 0, end - start)` |

For A lasting 210 seconds and B lasting 270, media time 300 means B at
1:30 of 4:30. Scrubbing B to 0:20 seeks the element to 230 seconds.

Set [Media Session](https://web.dev/articles/media-session) metadata and
`setPositionState({ duration, position, playbackRate })` from the active span.
Register `seekto` for the inverse mapping. Chromium gives priority to the
[reported position](https://github.com/chromium/chromium/blob/main/content/browser/media/session/media_session_impl.cc#L661-L672)
and [registered seek handler](https://github.com/chromium/chromium/blob/main/content/browser/media/session/media_session_impl.cc#L1318-L1331).
Refresh on track changes, seeks, pause, resume and rate changes. Reconcile
from the current clock after delayed events. Android controls vary by device.

Audit these assumptions before integrating a prototype.

- [useAudio](src/components/Player/useAudio.tsx) derives track identity from
  URL changes, counts plays and publishes the element duration. A persistent
  MSE URL breaks that identity scheme. Exclude seek jumps from listening time.
- [ProgressInput](src/components/Player/ProgressInput/index.tsx#L82-L98),
  [previous](src/components/Player/index.tsx#L100-L113) and repeat-one need
  song-relative seeks. [Notification](src/components/Player/Notification/index.tsx)
  currently registers previous and next. Route UI and external controls through
  the same queue logic.
- On skip, shuffle or queue edits, invalidate stale fetches and replace any
  already-buffered future that no longer matches the queue.

## Alternative — decode into bounded PCM buffers

If joins or trimming fail, compare a worker that parses files and decodes via
[WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/AudioDecoder/isConfigSupported_static)
or WASM, resamples to a shared output rate and feeds an
[AudioWorklet through ring buffers](https://developer.chrome.com/blog/audio-worklet-design-pattern/).
Two five-second stereo float32 buffers at 48 kHz use 3.84 MB combined, excluding
decoder and input queues. Keep network and decoding work off the render thread.

Test Android controls **before** investing in the full decoder. Chromium marks
[Web Audio as ambient](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/webaudio/audio_context.cc#L1845-L1851)
and ignores [ambient players for Android audio focus](https://github.com/chromium/chromium/blob/main/content/browser/media/session/media_session_impl.cc#L1650-L1655).
Routing a MediaStream into `audio.srcObject` also has a catch.
[MediaStream players](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/mediastream/web_media_player_ms.cc#L1041-L1051)
are classified as one-shot, and [a session containing only those players is not controllable](https://github.com/chromium/chromium/blob/main/content/browser/media/session/media_session_impl.cc#L842-L855).
Audio focus, audible output and background survival are separate observations.

## Device test plan

1. Compare the current app with a minimal page on a separate origin outside
   the service worker scope. Start with one ordinary audio element, a fixed
   queue and explicit `play()`. Add MSE, then Web Audio, then the app's cache
   and network logic one at a time. Use the same files and phone.
2. Run an hour locked and unplugged, including a large FLAC album and mixed
   MP3/FLAC transitions. Try cached and uncached playback, a network change,
   socket-only loss, long pause and Bluetooth resume, notification scrubbing
   and a seek into evicted data. Repeat without a debugger attached.
3. Save a bounded event log locally for inspection after unlock. Record device,
   Android and Chrome versions, visibility, timestamps, queue selection, socket
   state, HTTP and cache timings, media events, play errors, buffered ranges,
   quota failures and AudioContext state. Distinguish no next selection, no
   request, delayed bytes, rejected playback and decoder stalls.
4. Separately split a synthetic continuous waveform into tracks and compare
   the rendered join against continuous playback. Check gaps, overlaps and
   clicks. Verify memory plateaus over repeated playlists and Android shows
   the correct song, duration and seek target after each transition.

Prefer the rolling MSE design if it passes those tests. If neither web path
meets the Android reliability target, evaluate a native
[Media3 playback service](https://developer.android.com/media/media3/session/background-playback)
with explicit playback resumption. Record the device results here before
committing to an engine.

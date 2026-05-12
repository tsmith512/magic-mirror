# Troubleshooting: WebRTC WHIP/WHEP integration with Cloudflare Stream

## Summary

During development we hit an HTTP 400 error when the browser tried to publish video to Cloudflare Stream via WHIP. The root cause was Trickle ICE PATCH requests that Stream does not support despite its documentation claiming otherwise. This document covers the timeline, what we tried, what failed, and the final working solution.

## Timeline

### 1. Initial approach: `whip-whep` npm package via CDN

The assistant recommended the [`whip-whep`](https://github.com/medooze/whip-whep-js) npm package (by Sergio Garcia Murillo, author of the WHEP spec). It was selected because:

- Zero dependencies, MIT licensed, ~200 lines per client
- Listed as compatible with Cloudflare Stream in the [CF Stream docs](https://developers.cloudflare.com/stream/webrtc-beta/) under "Supported WHIP and WHEP clients" (`@eyevinn/whip-web-client`, which uses the same protocol mechanics)
- Clean API: create your own `RTCPeerConnection`, add tracks, call `whip.publish(pc, url)` or `whep.view(pc, url)`

_**TS Note: Uhhhh, no it is not listed as a recommended library...? Unless it is the source of `WHIPClient` and `WHEPClient` imports unattributed in the code sample. But I also forgot we had that list.**_

We loaded it from esm.sh as ES modules:

```js
import { WHIPClient } from 'https://esm.sh/whip-whep/whip.js';
import { WHEPClient } from 'https://esm.sh/whip-whep/whep.js';
```

### 2. The error

The initial `POST` to the WHIP publish URL returned **201 Created** as expected — the SDP offer/answer exchange succeeded. Immediately after, the library sent one or more **PATCH** requests to the WHIP resource URL (returned in the `Location` header of the 201). These PATCH requests returned:

```
HTTP 400 Bad Request
Body: "Not supported"
```

The library threw an unhandled error because its `patch()` method only suppresses 405 and 501 status codes:

```js
// From medooze whip-whep-js whip.js patch() method:
if (!fetched.ok && fetched.status !== 501 && fetched.status !== 405)
    throw new Error("Request rejected with status " + fetched.status)
```

### 3. Root cause: Trickle ICE

The `whip-whep` library implements [Trickle ICE](https://datatracker.ietf.org/doc/rfc8838/). After the initial SDP offer/answer exchange, it continues to send newly discovered ICE candidates to the server via HTTP PATCH requests with `Content-Type: application/trickle-ice-sdpfrag`.

**Cloudflare Stream does not support these PATCH requests**, despite the Stream WebRTC documentation stating:

> Cloudflare Stream fully supports all aspects of the WHIP and WHEP specifications, including Trickle ICE

_**TS Note: Uhhhh, that is a bold statement; is that accurate? Or did I just miss something when we set it up? Note for docs updates here is clear instructions with specified library.**_


The 400 "Not supported" response is also non-standard. The WHIP spec says a server that does not support Trickle ICE should respond with **405 Method Not Allowed**, not 400. If Stream returned 405, the medooze library would have handled it gracefully (silent no-op) and the connection would have worked.

### 4. Assistant's initial proposed fix

Before the [`webrtc-test`](https://github.com/tsmith512/webrtc-test) demo was discovered, the assistant proposed hand-rolling a ~30-line `publishToWhip()` function that would:

1. Create an `RTCPeerConnection`
2. Add `sendonly` transceivers for each track
3. Create an SDP offer via `pc.createOffer()`
4. Call `pc.setLocalDescription(offer)` to trigger ICE gathering
5. Wait for `iceGatheringState === 'complete'` (all candidates baked into SDP)
6. POST the complete local description to the WHIP URL
7. Set the response as the remote description

This would avoid Trickle ICE entirely by gathering all ICE candidates before sending the offer, so no follow-up PATCH would be needed.

_**TS Note: We did not actually test this approach; it was Opus's suggestion.**_


### 5. What we did instead: vendored the Cloudflare `webrtc-test` demo

Before implementing the hand-rolled fix, we found `/home/tsmith/repos/webrtc-test` — a defunct Cloudflare demo previously referenced by the workers-sdk repo. It contained three small ES module files that solved the exact same problem:

| File | Lines | Purpose |
|------|-------|---------|
| `negotiateConnectionWithClientOffer.js` | ~80 | Shared SDP/ICE exchange — the core fix |
| `WHIPClient.js` | ~60 | WHIP publisher (wraps the negotiation function) |
| `WHEPClient.js` | ~70 | WHEP player (wraps the negotiation function) |

_**TS Note: I don't know where these came from originally.**_


The key function, `negotiateConnectionWithClientOffer`, implements the same gather-then-send pattern the assistant proposed:

```js
// 1. Create offer and set as local description (triggers ICE gathering)
const offer = await peerConnection.createOffer();
await peerConnection.setLocalDescription(offer);

// 2. Wait for ICE gathering to complete (or 1-second timeout)
let ofr = await waitToCompleteICEGathering(peerConnection);

// 3. POST the complete SDP (all ICE candidates baked in) — single request, no PATCH
let response = await postSDPOffer(endpoint, ofr.sdp);
```

We vendored all three files into `public/` unmodified. `main.js` uses `negotiateConnectionWithClientOffer` directly for WHIP publishing (because `WHIPClient` calls `getUserMedia` internally, conflicting with our external camera picker), and uses `WHEPClient` as-is for playback.

Additionally, the demo included `webrtc-adapter` 8.1.2 from CDN for Firefox compatibility, which we adopted.

## Lessons learned

### Cloudflare Stream's Trickle ICE support claim is misleading

The docs say full Trickle ICE support, but PATCH requests are rejected with 400. The non-standard status code (400 instead of 405) also breaks libraries that try to handle the "not supported" case gracefully. Treat Stream as **Trickle ICE incompatible** and always send a complete SDP offer.

_**TS Note: rude...**_

### The `whip-whep` library assumes a compliant server

The medooze library handles 405 and 501 (the spec-defined rejections for unsupported Trickle ICE) but does not handle 400. If Stream returned 405, the library would have worked fine out of the box.

_**TS Note: A more valid statement would be "if medooze is the library and spec interpretation we should be targeting, then..."**_

### The assistant's proposed fix was correct

The hand-rolled `publishToWhip()` function proposed before finding the `webrtc-test` demo was functionally identical to what `negotiateConnectionWithClientOffer` does. We opted for the vendored version because:

- It was battle-tested in Cloudflare's own demo
- It included a retry loop (re-POST every 5 seconds on non-201 responses)
- It included a 1-second timeout fallback for ICE gathering (not just the event listener)
- Having the `WHEPClient` wrapper for playback was convenient

### No misunderstandings from the docs, but one misleading signal

The Cloudflare Stream documentation's claim of full WHIP spec compliance (including Trickle ICE) was the misleading factor. There were no misunderstandings on our part — the library choice was reasonable given the documented compatibility. The issue only surfaced at runtime.

## Current working flow

```
getUserMedia() ──→ RTCPeerConnection (sendonly transceivers)
                        │
                   createOffer()
                        │
                   setLocalDescription()
                        │
                   wait for ICE gathering (≤1s)
                        │
                   POST complete SDP offer ──→ Cloudflare Stream WHIP endpoint
                        │                              │
                   setRemoteDescription() ←── 201 + SDP answer
                        │
                   WebRTC media flows
```

No PATCH requests. No Trickle ICE. Single HTTP round-trip for signaling.

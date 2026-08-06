# Magic Mirror

A WebRTC magic mirror demo built on Cloudflare Workers. The page shows a split view of the local webcam (via `getUserMedia`) alongside a playback of the same feed routed through Cloudflare Stream's WebRTC infrastructure, demonstrating sub-second glass-to-glass latency.

## Architecture

```
Browser
├── Local view   — getUserMedia → <video#local-video>
├── WHIP publish — RTCPeerConnection (sendonly) → Cloudflare Stream live input
└── Playback     — Cloudflare Stream player <iframe> (handles WebRTC internally)

Worker (src/index.ts)
├── GET  /          → static assets (public/)
├── POST /api/start → create Stream live input, enqueue cleanup, return { whip, playerUrl, liveInputId }
└── queue handler   → delete live input after 1-hour delay

Cloudflare Queues
└── magic-mirror-cleanup — producer: /api/start; consumer: same worker; delay: 3600s
```

## Cloudflare Workers

Your knowledge of Workers APIs may be outdated. Always retrieve current documentation before making changes.

- Docs: https://developers.cloudflare.com/workers/
- Limits: https://developers.cloudflare.com/workers/platform/limits/
- Node.js compat: https://developers.cloudflare.com/workers/runtime-apis/nodejs/
- Errors: https://developers.cloudflare.com/workers/observability/errors/

### Commands

| Command | Purpose |
|---------|---------|
| `npx wrangler dev` | Local development |
| `npx wrangler deploy` | Deploy to Cloudflare |
| `npx wrangler types` | Regenerate TypeScript types from wrangler.jsonc |

Run `wrangler types` after any binding change in `wrangler.jsonc`. The generated `worker-configuration.d.ts` is committed. Secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) are typed separately in `src/env.d.ts`, which is not overwritten by `wrangler types`.

### Secrets

Set via `wrangler secret put` for production. For local dev, add to `.dev.vars` (gitignored):

```
CLOUDFLARE_API_TOKEN=<token with Stream:Edit permission>
CLOUDFLARE_ACCOUNT_ID=<your account id>
```

## Cloudflare Stream (WebRTC / WHIP / WHEP)

Docs: https://developers.cloudflare.com/stream/webrtc-beta/

- Live inputs are created per-session via `POST /api/start`, which calls the Stream REST API and returns `{ whip, playerUrl, liveInputId }`.
- **WHIP** (publish): `POST` the SDP offer to the `webRTC.url` from the live input. Responds 201 with an SDP answer.
- **Playback**: uses the Cloudflare Stream player `<iframe>` which handles WebRTC negotiation internally. The `playerUrl` is derived from the WHEP endpoint origin + `/<UID>/iframe`.
- Live inputs are automatically deleted after 1 hour via the cleanup queue.

### Trickle ICE incompatibility

Cloudflare Stream rejects PATCH requests for Trickle ICE with HTTP 400 "Not supported" (non-standard; spec says 405). The workaround is to **wait for ICE gathering to complete locally before sending the offer** — all candidates are baked into the SDP, eliminating the need for any follow-up PATCH.

This is handled by `public/negotiateConnectionWithClientOffer.js` (vendored from the Cloudflare `webrtc-test` demo): it calls `setLocalDescription`, then races `iceGatheringState === 'complete'` against a 1-second timeout, then POSTs the complete SDP.

## Cloudflare Queues

Docs: https://developers.cloudflare.com/queues/
API reference: https://developers.cloudflare.com/queues/configuration/javascript-apis/

- Queue name: `magic-mirror-cleanup`
- Producer binding: `CLEANUP_QUEUE` (in `wrangler.jsonc`)
- Message delay: `delaySeconds: 3600` (max is 86400 / 24 hours)
- Consumer: same worker, `queue()` export; calls Stream REST API to delete the live input
- Create the queue before first deploy: `npx wrangler queues create magic-mirror-cleanup`

## Frontend (public/)

Plain ES modules, no bundler. Served as static assets by the Worker's `ASSETS` binding.

| File | Purpose |
|------|---------|
| `index.html` | Split-view layout: camera picker + local video + remote video |
| `main.js` | Entry point: parallel camera setup + `/api/start`, then WHIP + WHEP |
| `negotiateConnectionWithClientOffer.js` | Vendored: SDP offer/answer exchange with ICE-complete waiting |
| `WHIPClient.js` | Vendored: available for direct use; not imported by main.js (see below) |
| `WHEPClient.js` | Vendored: available for direct use; not imported by main.js (see below) |
| `style.css` | Styles |

`main.js` uses `negotiateConnectionWithClientOffer` directly for WHIP (rather than `WHIPClient`) because `WHIPClient` owns its own `getUserMedia` call internally, which conflicts with the camera picker flow that manages the `MediaStream` externally.

Camera switching uses `RTCRtpSender.replaceTrack()` on the live WHIP `RTCPeerConnection` — no renegotiation required.

`webrtc-adapter` 8.1.2 is loaded from CDN in `index.html` for Firefox compatibility.

## Routing

`run_worker_first: ["/api/*"]` in `wrangler.jsonc` ensures API routes always hit the Worker. All other requests are served from `public/` by the `ASSETS` binding.

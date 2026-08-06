import negotiateConnectionWithClientOffer from './negotiateConnectionWithClientOffer.js';

// ─── Elements ─────────────────────────────────────────────────────────────────

const cameraPicker = document.getElementById('camera-picker');
const localVideo = document.getElementById('local-video');
const remoteFrame = document.getElementById('remote-video');

// ─── State ────────────────────────────────────────────────────────────────────

let currentStream = null; // active local MediaStream
let whipPc = null; // RTCPeerConnection used for broadcasting (needed for replaceTrack on camera switch)

// ─── Camera helpers ───────────────────────────────────────────────────────────

// Start the camera stream for the given deviceId (or the browser default if null).
// Stops the previous stream, assigns srcObject on the local video element.
async function startCamera(deviceId) {
	if (currentStream) {
		currentStream.getTracks().forEach((t) => t.stop());
	}
	const constraints = {
		video: deviceId ? { deviceId: { exact: deviceId } } : true,
		audio: false,
	};
	currentStream = await navigator.mediaDevices.getUserMedia(constraints);
	localVideo.srcObject = currentStream;
	return currentStream;
}

// Enumerate video input devices and populate the picker.
// Must be called after camera permission has been granted so labels are available.
async function populateCameras() {
	const devices = await navigator.mediaDevices.enumerateDevices();
	const videoDevices = devices.filter((d) => d.kind === 'videoinput');

	cameraPicker.innerHTML = '';
	videoDevices.forEach((device, i) => {
		const option = document.createElement('option');
		option.value = device.deviceId;
		option.textContent = device.label || `Camera ${i + 1}`;
		cameraPicker.appendChild(option);
	});
}

// Request camera permission, enumerate devices, and pre-select the active device.
// Returns the initial MediaStream.
async function setupCamera() {
	const stream = await startCamera(null);
	await populateCameras();

	const activeDeviceId = stream.getVideoTracks()[0].getSettings().deviceId;
	if (activeDeviceId) {
		cameraPicker.value = activeDeviceId;
	}

	return stream;
}

// ─── WebRTC helpers ───────────────────────────────────────────────────────────

// Broadcast a local MediaStream to a WHIP endpoint.
// Uses negotiateConnectionWithClientOffer directly (rather than WHIPClient) because
// we already have a MediaStream from setupCamera() — WHIPClient manages its own
// getUserMedia call internally, which would conflict.
// Uses stun:stun.cloudflare.com:3478 and waits for full ICE gathering before
// POSTing the offer, avoiding the Trickle ICE PATCH requests that CF Stream rejects.
async function startWhip(stream, whipUrl) {
	const pc = new RTCPeerConnection({
		iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
		bundlePolicy: 'max-bundle',
	});

	stream.getTracks().forEach((track) => {
		pc.addTransceiver(track, { direction: 'sendonly' });
	});

	await negotiateConnectionWithClientOffer(pc, whipUrl);

	return pc;
}

// Play back the remote stream using the Cloudflare Stream player iframe.
// The player handles WebRTC negotiation internally — no WHEP client needed.
// Delays setting the iframe src to give the WHIP broadcast time to start;
// the Stream player behaves poorly if it connects before any media is flowing.
function startPlayer(playerUrl) {
	setTimeout(() => {
		remoteFrame.src = `${playerUrl}?autoplay=true&muted=true&controls=false`;
	}, 10000);
}

async function startSession() {
	let lastError;

	for (let attempt = 1; attempt <= 3; attempt += 1) {
		try {
			const response = await fetch('/api/start', { method: 'POST' });
			if (!response.ok) {
				const text = await response.text();
				throw new Error(`/api/start failed: ${response.status}${text ? ` ${text}` : ''}`);
			}

			return response.json();
		} catch (err) {
			lastError = err;
			console.error({
				event: 'api_start_failed',
				attempt,
				retriesRemaining: 3 - attempt,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	throw lastError;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

// Camera setup (permission prompt + device enumeration) and live input creation
// are independent — run them in parallel and wait for both to complete.
const [stream, { whip: whipUrl, playerUrl, liveInputId }] = await Promise.all([
	setupCamera(),
	startSession(),
]);

// Expose the live input ID in the URL hash for easy sharing / debugging.
window.location.hash = liveInputId;

// Start broadcasting the local camera and playing back via the Stream player.
whipPc = await startWhip(stream, whipUrl);
startPlayer(playerUrl);

// ─── Camera switching ─────────────────────────────────────────────────────────

// When the user picks a different camera, swap the device without tearing down
// the WHIP connection — replaceTrack() handles this with no renegotiation.
cameraPicker.addEventListener('change', async () => {
	const newStream = await startCamera(cameraPicker.value);
	const newTrack = newStream.getVideoTracks()[0];
	const sender = whipPc?.getSenders().find((s) => s.track?.kind === 'video');
	if (sender) await sender.replaceTrack(newTrack);
});

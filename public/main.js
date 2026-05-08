(async function () {
	const cameraPicker = document.getElementById('camera-picker');
	const localVideo = document.getElementById('local-video');

	let currentStream = null;

	// Start the camera stream for a given deviceId.
	// Pass null/undefined to let the browser pick the default.
	async function startCamera(deviceId) {
		if (currentStream) {
			currentStream.getTracks().forEach((track) => track.stop());
		}

		const constraints = {
			video: deviceId ? { deviceId: { exact: deviceId } } : true,
			audio: false,
		};

		currentStream = await navigator.mediaDevices.getUserMedia(constraints);
		localVideo.srcObject = currentStream;
		return currentStream;
	}

	// Populate the camera picker with available video input devices.
	// Device labels are only available after the user has granted camera permission.
	async function populateCameras() {
		const devices = await navigator.mediaDevices.enumerateDevices();
		const videoDevices = devices.filter((d) => d.kind === 'videoinput');

		cameraPicker.innerHTML = '';
		videoDevices.forEach((device, index) => {
			const option = document.createElement('option');
			option.value = device.deviceId;
			option.textContent = device.label || `Camera ${index + 1}`;
			cameraPicker.appendChild(option);
		});
	}

	// 1. Request initial camera access — this triggers the permission prompt and,
	//    once granted, makes device labels available for enumeration.
	await startCamera(null);

	// 2. Enumerate devices and populate the picker now that we have permission.
	await populateCameras();

	// 3. Pre-select whichever device the browser chose as the default.
	const activeDeviceId = currentStream.getVideoTracks()[0].getSettings().deviceId;
	if (activeDeviceId) {
		cameraPicker.value = activeDeviceId;
	}

	// 4. Switch camera when the user changes the picker.
	cameraPicker.addEventListener('change', () => {
		startCamera(cameraPicker.value);
	});

	// TODO: On load, fire a POST request to /api/start and then:
	// - Add the live input ID to the window.location hash
	// - Start broadcasting the webcam view to the WHIP endpoint
	// - Set up the remote view defined in index.html to play the WHEP endpoint
})();

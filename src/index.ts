import { AutoRouter, error, json } from 'itty-router';

// ─── Types ────────────────────────────────────────────────────────────────────

interface StreamLiveInput {
	uid: string;
	webRTC: { url: string };
	webRTCPlayback: { url: string };
}

interface StreamApiResponse {
	success: boolean;
	errors: { code: number; message: string }[];
	result: StreamLiveInput;
}

interface CleanupMessage {
	liveInputId: string;
}

// ─── Router ───────────────────────────────────────────────────────────────────

const router = AutoRouter<Request, [Env]>();

/**
 * GET /
 * Serve index.html from static assets.
 */
router.get('/', (req, env) => env.ASSETS.fetch(req));

/**
 * POST /api/start
 * Creates a Cloudflare Stream Live Input, publishes a delayed cleanup
 * message to the queue (1 hour), and returns the WHIP + WHEP URLs.
 */
router.post('/api/start', async (_req, env) => {
	// Create a live input via the Stream REST API
	const apiUrl = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream/live_inputs`;

	const response = await fetch(apiUrl, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			meta: { name: `magic-mirror-${Date.now()}` },
		}),
	});

	if (!response.ok) {
		const text = await response.text();
		console.error('Stream API error:', response.status, text);
		return error(502, `Stream API error: ${response.status}`);
	}

	const data = (await response.json()) as StreamApiResponse;

	if (!data.success) {
		const msg = data.errors?.[0]?.message ?? 'Unknown Stream API error';
		console.error('Stream API returned success=false:', data.errors);
		return error(502, msg);
	}

	const { uid, webRTC, webRTCPlayback } = data.result;

	// Publish a delayed message to clean up the live input after 1 hour
	await env.CLEANUP_QUEUE.send({ liveInputId: uid } satisfies CleanupMessage, {
		delaySeconds: 3600,
	});

	return json({
		whip: webRTC.url,
		whep: webRTCPlayback.url,
		liveInputId: uid,
	});
});

// ─── Queue Consumer ───────────────────────────────────────────────────────────

/**
 * Receives delayed messages from the cleanup queue and deletes the
 * corresponding Stream live input via the REST API.
 */
async function handleCleanupQueue(batch: MessageBatch<CleanupMessage>, env: Env): Promise<void> {
	for (const message of batch.messages) {
		const { liveInputId } = message.body;

		try {
			const deleteUrl = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream/live_inputs/${liveInputId}`;

			const response = await fetch(deleteUrl, {
				method: 'DELETE',
				headers: {
					Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
				},
			});

			if (!response.ok) {
				const text = await response.text();
				console.error(`Failed to delete live input ${liveInputId}:`, response.status, text);
				// Retry the message — do not ack
				message.retry();
				continue;
			}

			console.log(`Deleted live input: ${liveInputId}`);
			message.ack();
		} catch (err) {
			console.error(`Error deleting live input ${liveInputId}:`, err);
			message.retry();
		}
	}
}

// ─── Exports ──────────────────────────────────────────────────────────────────

export default {
	fetch: router.fetch,
	queue: handleCleanupQueue,
} satisfies ExportedHandler<Env>;

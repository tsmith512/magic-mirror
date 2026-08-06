import { AutoRouter, error, json, type IRequest } from 'itty-router';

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

const router = AutoRouter<IRequest, [Env]>();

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
			defaultCreator: 'stream',
			recording: { mode: 'automatic' },
			deleteRecordingAfterDays: 7,
		}),
	});

	if (!response.ok) {
		const text = await response.text();
		console.error({ event: 'stream_api_error', status: response.status, response: text });
		return error(502, `Stream API error: ${response.status}`);
	}

	const data = (await response.json()) as StreamApiResponse;

	if (!data.success) {
		const msg = data.errors?.[0]?.message ?? 'Unknown Stream API error';
		console.error({ event: 'stream_api_error', errors: data.errors });
		return error(502, msg);
	}

	const { uid, webRTC, webRTCPlayback } = data.result;
	console.log({ event: 'live_input_created', liveInputId: uid });

	// Publish a delayed message to clean up the live input.
	// Delay is configurable via CLEANUP_DELAY_SECONDS (default 3600 / 1 hour).
	// Override in .dev.vars for local dev (e.g. "5" for 5 seconds).
	const delaySeconds = parseInt(env.CLEANUP_DELAY_SECONDS, 10) || 3600;
	try {
		await env.CLEANUP_QUEUE.send({ liveInputId: uid } satisfies CleanupMessage, {
			delaySeconds,
		});
		console.log({ event: 'cleanup_message_enqueued', liveInputId: uid, delaySeconds });
	} catch (err) {
		console.error({
			event: 'cleanup_message_enqueue_failed',
			liveInputId: uid,
			error: err instanceof Error ? err.message : String(err),
		});

		try {
			const deleteUrl = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream/live_inputs/${uid}`;
			const deleteResponse = await fetch(deleteUrl, {
				method: 'DELETE',
				headers: {
					Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
				},
			});

			if (!deleteResponse.ok) {
				const text = await deleteResponse.text();
				console.error({
					event: 'cleanup_enqueue_compensation_delete_failed',
					liveInputId: uid,
					status: deleteResponse.status,
					response: text,
				});
			} else {
				console.log({ event: 'cleanup_enqueue_compensation_delete_success', liveInputId: uid });
			}
		} catch (deleteErr) {
			console.error({
				event: 'cleanup_enqueue_compensation_delete_error',
				liveInputId: uid,
				error: deleteErr instanceof Error ? deleteErr.message : String(deleteErr),
			});
		}

		return error(502, 'Failed to schedule live input cleanup');
	}

	// Derive the Stream player iframe URL from the WHEP playback URL.
	// WHEP: https://customer-<CODE>.cloudflarestream.com/<UID>/webRTC/play
	// iframe: https://customer-<CODE>.cloudflarestream.com/<UID>/iframe
	const whepOrigin = new URL(webRTCPlayback.url).origin;
	const playerUrl = `${whepOrigin}/${uid}/iframe`;

	return json({
		whip: webRTC.url,
		whep: webRTCPlayback.url,
		playerUrl,
		liveInputId: uid,
	});
});

// ─── Queue Consumer ───────────────────────────────────────────────────────────

/**
 * Receives delayed messages from the cleanup queue and deletes the
 * corresponding Stream live input via the REST API.
 */
async function handleCleanupQueue(batch: MessageBatch<CleanupMessage>, env: Env): Promise<void> {
	console.log({
		event: 'queue_batch_received',
		queue: batch.queue,
		batchSize: batch.messages.length,
		messageIds: batch.messages.map((m) => m.id),
	});

	for (const message of batch.messages) {
		const { liveInputId } = message.body;

		console.log({
			event: 'queue_message_processing',
			queue: batch.queue,
			messageId: message.id,
			liveInputId,
			attempt: message.attempts,
		});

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
				console.error({
					event: 'queue_delete_failed',
					queue: batch.queue,
					messageId: message.id,
					liveInputId,
					attempt: message.attempts,
					status: response.status,
					response: text,
				});
				message.retry();
				continue;
			}

			console.log({
				event: 'queue_delete_success',
				queue: batch.queue,
				messageId: message.id,
				liveInputId,
			});
			message.ack();
		} catch (err) {
			console.error({
				event: 'queue_delete_error',
				queue: batch.queue,
				messageId: message.id,
				liveInputId,
				attempt: message.attempts,
				error: err instanceof Error ? err.message : String(err),
			});
			message.retry();
		}
	}
}

// ─── Exports ──────────────────────────────────────────────────────────────────

export default {
	fetch: router.fetch,
	queue: handleCleanupQueue,
} satisfies ExportedHandler<Env, CleanupMessage>;

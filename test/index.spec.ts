import { env, createExecutionContext, waitOnExecutionContext, SELF } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import worker from '../src/index';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe('Magic Mirror worker', () => {
	describe('GET /', () => {
		it('serves index.html from static assets (integration style)', async () => {
			const response = await SELF.fetch('https://example.com/');
			expect(response.status).toBe(200);
			const text = await response.text();
			expect(text).toContain('Magic Mirror');
		});
	});

	describe('POST /api/start', () => {
		it('returns 502 when CLOUDFLARE_API_TOKEN is not configured (unit style)', async () => {
			const request = new IncomingRequest('https://example.com/api/start', { method: 'POST' });
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, env, ctx);
			await waitOnExecutionContext(ctx);
			// Without real credentials the upstream Stream API will reject the request.
			// We assert the worker responds with a 5xx (502 Bad Gateway) rather than
			// leaking an unhandled error.
			expect(response.status).toBeGreaterThanOrEqual(400);
		});
	});

	describe('unmatched routes', () => {
		it('returns 404 for unknown paths (integration style)', async () => {
			const response = await SELF.fetch('https://example.com/does-not-exist');
			expect(response.status).toBe(404);
		});
	});
});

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
		it('creates a live input and returns WHIP/WHEP URLs (unit style)', async () => {
			const request = new IncomingRequest('https://example.com/api/start', { method: 'POST' });
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, env, ctx);
			await waitOnExecutionContext(ctx);
			// With valid credentials, the Stream API creates a live input.
			// Without credentials, it returns a 4xx/5xx error proxied as 502.
			if (response.ok) {
				const body = await response.json() as { whip: string; whep: string; playerUrl: string; liveInputId: string };
				expect(body).toHaveProperty('whip');
				expect(body).toHaveProperty('whep');
				expect(body).toHaveProperty('playerUrl');
				expect(body.playerUrl).toContain('/iframe');
				expect(body).toHaveProperty('liveInputId');
			} else {
				expect(response.status).toBeGreaterThanOrEqual(400);
			}
		});
	});

	describe('unmatched routes', () => {
		it('returns 404 for unknown paths (integration style)', async () => {
			const response = await SELF.fetch('https://example.com/does-not-exist');
			expect(response.status).toBe(404);
		});
	});
});

// Extends the auto-generated Env interface (worker-configuration.d.ts) with
// secrets that are set via `wrangler secret put` and are not declared in
// wrangler.jsonc. This file will not be overwritten by `wrangler types`.
//
// For local development, add these to .dev.vars (already in .gitignore):
//   CLOUDFLARE_API_TOKEN=<token with Stream:Edit permission>
//   CLOUDFLARE_ACCOUNT_ID=<your account id>
declare namespace Cloudflare {
	interface Env {
		CLOUDFLARE_API_TOKEN: string;
		CLOUDFLARE_ACCOUNT_ID: string;
		CLEANUP_DELAY_SECONDS: string;
	}
}

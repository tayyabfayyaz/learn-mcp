import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * Fetches a client's Client ID Metadata Document (and any keys it points to)
 * for Better Auth's cimd() plugin.
 *
 * When Claude or ChatGPT connects, its client_id is an HTTPS URL such as
 * https://chatgpt.com/oauth/client.json, and our auth server fetches it. A
 * client_id is attacker-controlled input, so this fetch must never be turned
 * against private or internal addresses (server-side request forgery).
 *
 * Better Auth's own fetcher (@better-auth/cimd/node) uses node:dns and
 * node:https to resolve the host once and pin the address. A Worker has no
 * raw sockets, so we use the Fetch API with these rules instead:
 * - HTTPS only, no credentials in the URL, and the host must be a public
 *   name or address (no localhost, private ranges or cloud metadata hosts).
 * - Redirects are refused (301, 302, 303, 307, 308), because a redirect could
 *   point at an address we never checked. 304 Not Modified is allowed through,
 *   because the plugin revalidates a cached document with If-None-Match.
 * - Worker subrequests leave through Cloudflare's network, which does not
 *   route to private or loopback addresses, so a public name that resolves to
 *   a private address still can't reach one.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
	const url = new URL(input instanceof Request ? input.url : input.toString());
	if (url.protocol !== "https:") {
		throw new Error("Client metadata must be fetched over HTTPS.");
	}
	if (url.username || url.password) {
		throw new Error("Client metadata URLs must not contain credentials.");
	}
	if (!isPublicRoutableHost(url.hostname)) {
		throw new Error(`Refusing to fetch client metadata from a non-public host: ${url.hostname}`);
	}

	const response = await fetch(input, { ...init, redirect: "manual" });
	if (response.status >= 300 && response.status < 400 && response.status !== 304) {
		// Read and drop the body so the connection is released.
		await response.body?.cancel();
		throw new Error(
			`Client metadata fetch was redirected (HTTP ${response.status}), which is not allowed.`,
		);
	}
	return response;
};

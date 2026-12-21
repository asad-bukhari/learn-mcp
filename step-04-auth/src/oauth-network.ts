import { isPublicRoutableHost } from "@better-auth/core/utils/host";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type ClientMetadataFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Workers has no socket-level DNS pinning, so validate the destination at the
 * fetch boundary instead: public HTTPS hosts only, GET/HEAD only, and never
 * follow redirects to another (possibly private) host.
 */
export function createClientMetadataFetcher(fetchImpl: typeof fetch = fetch): ClientMetadataFetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.protocol !== "https:") {
      throw new TypeError("Client ID Metadata Document fetch requires HTTPS");
    }
    if (url.username || url.password) {
      throw new TypeError("Client ID Metadata Document URL must not contain credentials");
    }
    if (!isPublicRoutableHost(url.hostname)) {
      throw new TypeError("Client ID Metadata Document host must be public-routable");
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new TypeError("Client ID Metadata Document fetch supports only GET and HEAD");
    }
    const response = await fetchImpl(new Request(request, { redirect: "manual" }));
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel();
      throw new TypeError(`Client ID Metadata Document fetch refused redirect (HTTP ${response.status})`);
    }
    // 304 Not Modified is allowed: the CIMD plugin uses it to revalidate a
    // cached document with If-None-Match or If-Modified-Since.
    return response;
  };
}

export const fetchClientMetadataResource = createClientMetadataFetcher();

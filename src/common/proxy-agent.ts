import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import type { Agent } from 'http';

/**
 * Builds an outbound proxy agent from a URL, or null for a direct connection.
 *
 * Many torrent sources (Torrentio, apibay, EZTV…) are Cloudflare-walled or
 * region-blocked. In production the backend runs offshore and reaches them
 * directly; for local dev we route through a proxy via TORRENT_PROXY_URL.
 *
 * Supported schemes: http(s):// and socks(4|5)://
 */
export function buildProxyAgent(proxyUrl?: string): Agent | undefined {
  if (!proxyUrl) return undefined;
  if (proxyUrl.startsWith('socks')) {
    return new SocksProxyAgent(proxyUrl);
  }
  return new HttpsProxyAgent(proxyUrl);
}

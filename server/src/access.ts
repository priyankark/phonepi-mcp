import net from "node:net";
import type { IncomingMessage } from "node:http";

/** Largest accepted message. Phone photos are sent as base64, so leave room for them. */
export const MAX_PAYLOAD = 32 * 1024 * 1024;

/** ::ffff:192.168.1.2 -> 192.168.1.2, and drop any IPv6 zone. */
export function normalizeAddress(address: string | undefined): string {
  return (address ?? "").replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "").toLowerCase();
}

/** Loopback, private LAN, link-local and Tailscale ranges only. */
export function isPrivateAddress(input: string | undefined): boolean {
  const address = normalizeAddress(input);
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127);
  }
  return net.isIPv6(address) && (address === "::1" || /^f[cd]/.test(address) || /^fe[89ab]/.test(address));
}

function trustedHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  // IP literals and local-only names cannot be DNS-rebound by a website.
  return net.isIP(host) !== 0 || host === "localhost" || !host.includes(".") ||
    host.endsWith(".local") || host.endsWith(".ts.net");
}

/**
 * React Native sends an Origin derived from the server URL, so it always equals
 * Host. A website has its own origin, or, when DNS rebinding, a public hostname.
 */
export function isTrustedOrigin(origin: string | undefined, host: string | undefined): boolean {
  try {
    const target = new URL(`http://${host}`);
    if (!host || !trustedHostname(target.hostname)) return false;
    return origin === undefined || new URL(origin).host === target.host;
  } catch {
    return false;
  }
}

/** Returns a reason to refuse the connection, or null to accept it. */
export function refusal(
  req: IncomingMessage,
  connectedAddress: string | null,
  allowedIps = process.env.PHONEPI_ALLOWED_IPS
): string | null {
  const address = normalizeAddress(req.socket.remoteAddress);
  if (!isPrivateAddress(address)) return "not a private network address";
  if (!isTrustedOrigin(req.headers.origin, req.headers.host)) return "untrusted browser origin";
  const allowed = (allowedIps ?? "").split(",").map((ip) => normalizeAddress(ip.trim())).filter(Boolean);
  if (allowed.length && !allowed.includes(address)) return "not in PHONEPI_ALLOWED_IPS";
  // The same phone may reconnect; another device may not displace it.
  if (connectedAddress !== null && connectedAddress !== address) return "another phone is connected";
  return null;
}

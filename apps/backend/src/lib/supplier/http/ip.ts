import { BlockList, isIP } from "node:net"

/**
 * Address classification for the SSRF guard (supplier-pipeline.md section 5.1).
 * IPv4: everything not in a special-purpose range (IANA registry) is allowed.
 * IPv6: only global unicast 2000::/3 is allowed, minus special ranges inside
 * it; so loopback, unspecified, ULA fc00::/7, link-local, multicast, NAT64 and
 * IPv4-mapped/compatible addresses are all rejected.
 */

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
]

const V6_BLOCKED_INSIDE_GLOBAL: [string, number][] = [
  ["2001::", 23], // IETF protocol assignments (Teredo 2001::/32, ORCHID, benchmarking)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds an IPv4 address)
  ["3fff::", 20], // documentation
]

const v4Blocked = new BlockList()
for (const [net, prefix] of V4_BLOCKED) v4Blocked.addSubnet(net, prefix, "ipv4")

const v6Global = new BlockList()
v6Global.addSubnet("2000::", 3, "ipv6")
const v6Blocked = new BlockList()
for (const [net, prefix] of V6_BLOCKED_INSIDE_GLOBAL)
  v6Blocked.addSubnet(net, prefix, "ipv6")

/** true when the address must never be contacted (or is not an IP at all). */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return v4Blocked.check(address, "ipv4")
  if (family === 6) {
    // Zone IDs (fe80::1%eth0) are link-local by definition.
    if (address.includes("%")) return true
    if (!v6Global.check(address, "ipv6")) return true
    return v6Blocked.check(address, "ipv6")
  }
  return true
}

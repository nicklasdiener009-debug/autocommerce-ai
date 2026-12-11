// Allow-list of remote catalogue image hosts (risk R-030). Same variable and
// format as the backend: CATALOGUE_IMAGE_HOSTS, comma-separated host names.
// Pure and dependency-free: next.config.ts imports it at build time.

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Why an entry is not an allowed host name, or null when it is valid. */
function hostProblem(host: string): string | null {
  if (/[a-z][a-z0-9+.-]*:/i.test(host) || host.includes("//")) {
    return "must be a bare host name, without a scheme or port"
  }
  if (/[/?#@\\]/.test(host)) {
    return "must be a bare host name, without a path, query or credentials"
  }
  if (host.includes("*")) return "must not contain a wildcard"
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "must not be localhost"
  }
  const labels = host.split(".")
  if (host.length > 253 || labels.length < 2 || !labels.every(isLabel)) {
    return "must be a fully qualified ASCII host name (use punycode for IDNs)"
  }
  // An IP address (also the short and hex forms) never has a letter in its
  // last label; no public TLD is all digits.
  if (/^[0-9]+$/.test(labels[labels.length - 1]) || /^0x/i.test(host)) {
    return "must not be an IP address"
  }
  return null
}

function isLabel(label: string): boolean {
  return LABEL.test(label)
}

/**
 * Parse CATALOGUE_IMAGE_HOSTS. Unset or empty gives no hosts. Entries are
 * trimmed and lower-cased; an invalid entry throws with a clear message so the
 * build fails (unlike the backend, which skips such entries).
 */
export function parseImageHosts(value: string | undefined): string[] {
  const hosts: string[] = []
  for (const raw of (value ?? "").split(",")) {
    const host = raw.trim().toLowerCase()
    if (host === "") continue
    const problem = hostProblem(host)
    if (problem) {
      throw new Error(
        `CATALOGUE_IMAGE_HOSTS: invalid entry "${raw.trim()}": ${problem}.`
      )
    }
    if (!hosts.includes(host)) hosts.push(host)
  }
  return hosts
}

/** Exact next/image remote patterns: https, no port, no query, any path. */
export function toRemotePatterns(hosts: string[]) {
  return hosts.map((hostname) => ({
    protocol: "https" as const,
    hostname,
    port: "",
    pathname: "/**",
    search: "",
  }))
}

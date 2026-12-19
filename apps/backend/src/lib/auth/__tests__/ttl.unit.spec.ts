import { authTtlsFromEnv } from "../ttl"

describe("admin credential lifetimes (B119-03)", () => {
  it("defaults to 8 hours for both", () => {
    expect(authTtlsFromEnv({})).toEqual({
      jwtExpiresIn: "8h",
      sessionTtlMs: 8 * 3_600_000,
    })
  })

  it("takes whole hours from 1 to 24 and falls back on anything else", () => {
    expect(
      authTtlsFromEnv({
        AUTH_JWT_TTL_HOURS: "2",
        ADMIN_SESSION_TTL_HOURS: "24",
      })
    ).toEqual({ jwtExpiresIn: "2h", sessionTtlMs: 24 * 3_600_000 })
    for (const bad of ["0", "25", "720", "1.5", "-1", "abc", ""])
      expect(
        authTtlsFromEnv({
          AUTH_JWT_TTL_HOURS: bad,
          ADMIN_SESSION_TTL_HOURS: bad,
        })
      ).toEqual({ jwtExpiresIn: "8h", sessionTtlMs: 8 * 3_600_000 })
  })
})

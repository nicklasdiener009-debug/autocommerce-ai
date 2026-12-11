import fc from "fast-check"
import {
  PRIVACY_STATUSES,
  PrivacyRequestError,
  RESOLUTIONS_BY_KIND,
  TERMINAL_STATUSES,
  canMove,
  dueDate,
  requireActor,
  requireAdmin,
  requireEmail,
  requireEmailHash,
  requireId,
  requireMove,
  requireOneOf,
  requireResolution,
} from "../rules"

/** AG-010-02 privacy request rules (pure). */

const err = (f: () => unknown) => {
  try {
    f()
  } catch (e) {
    return e as PrivacyRequestError
  }
  throw new Error("did not throw")
}

describe("privacy request rules", () => {
  it("due date is 30 days after receipt", () => {
    expect(dueDate(new Date("2026-12-11T10:00:00Z")).toISOString()).toBe(
      "2027-01-10T10:00:00.000Z"
    )
  })

  it("moves only forward and never out of a terminal status", () => {
    expect(canMove("received", "verified")).toBe(true)
    expect(canMove("received", "in_progress")).toBe(false)
    expect(canMove("verified", "in_progress")).toBe(true)
    expect(canMove("in_progress", "completed")).toBe(true)
    fc.assert(
      fc.property(
        fc.constantFrom(...TERMINAL_STATUSES),
        fc.constantFrom(...PRIVACY_STATUSES),
        (from, to) => {
          expect(canMove(from, to)).toBe(false)
          expect(err(() => requireMove(from, to)).code).toBe("request_closed")
        }
      )
    )
    expect(err(() => requireMove("received", "completed"))).toMatchObject({
      code: "invalid_transition",
      status: 409,
    })
    expect(() => requireMove("received", "rejected")).not.toThrow()
  })

  it("matches resolutions to kinds", () => {
    expect(requireResolution("access", "export_provided")).toBe(
      "export_provided"
    )
    expect(requireResolution("deletion", "contact_data_erased")).toBe(
      "contact_data_erased"
    )
    expect(
      err(() => requireResolution("access", "contact_data_erased")).status
    ).toBe(400)
    expect(err(() => requireResolution("correction", "nope")).status).toBe(400)
    expect(RESOLUTIONS_BY_KIND.correction).toEqual([
      "corrected",
      "nothing_to_correct",
    ])
  })

  it("validates ids, enums, addresses, hashes and actors", () => {
    expect(requireId("abc_1", "id")).toBe("abc_1")
    expect(err(() => requireId("bad id", "id")).message).toBe("id is invalid")
    expect(err(() => requireId(3, "id")).code).toBe("invalid_request")
    expect(requireOneOf("a", ["a", "b"], "x")).toBe("a")
    expect(() => requireOneOf("c", ["a", "b"], "x")).toThrow()
    expect(() => requireOneOf(1, ["a"], "x")).toThrow()
    expect(requireEmail(" A@B.TEST ")).toBe("a@b.test")
    for (const e of [1, "x", "a@b", `${"a".repeat(250)}@b.test`])
      expect(() => requireEmail(e)).toThrow()
    expect(requireEmailHash("a".repeat(64))).toHaveLength(64)
    expect(() => requireEmailHash("A".repeat(64))).toThrow()
    expect(requireActor({ type: "system", id: "job" })).toEqual({
      type: "system",
      id: "job",
    })
    for (const a of [
      null,
      {},
      { type: "robot", id: "x" },
      { type: "admin", id: "" },
      { type: "admin", id: "x".repeat(201) },
      { type: "admin" },
    ])
      expect(() => requireActor(a)).toThrow()
    expect(requireAdmin({ type: "admin", id: "user_1" }).id).toBe("user_1")
    expect(err(() => requireAdmin({ type: "agent", id: "a" }))).toMatchObject({
      code: "forbidden",
      status: 403,
    })
  })
})

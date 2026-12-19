import {
  APPROVAL_DEFAULT_DAYS,
  approvalBinding,
  checkApproval,
  requestPackageApproval,
  requireReady,
} from "../package"

const NOW = new Date("2026-12-10T10:00:00Z")
const pkg = {
  id: "pkg_1",
  product_id: "prod_1",
  store_id: "sc_1",
  link_id: "link_1",
  validation_run_id: "run_1",
  evidence_hash: "hash_1",
}
const launch = approvalBinding(pkg, "launch")

const approval = (over: Record<string, unknown> = {}) => ({
  id: "ap_1",
  subject_type: "launch",
  subject_id: "pkg_1",
  store_id: "sc_1",
  consumed_at: null,
  decision: "approved",
  expires_at: new Date(NOW.getTime() + 3600_000),
  evidence_snapshot_hash: "hash_1",
  ...over,
})

function deps(a: any, valid = true) {
  return {
    now: () => NOW,
    lifecycle: {
      getApproval: jest.fn(async () => a),
      isApprovalValid: jest.fn(async () => valid),
      requestApproval: jest.fn(async (x: any) => ({ id: "ap_new", ...x })),
    },
    stores: { getLaunchPackage: jest.fn(async () => pkg) },
  } as any
}

describe("approvalBinding", () => {
  it("a launch approval binds the package, a publication the product", () => {
    expect(launch).toEqual({
      subject_type: "launch",
      subject_id: "pkg_1",
      store_id: "sc_1",
    })
    expect(approvalBinding(pkg, "publication").subject_id).toBe("prod_1")
  })
})

describe("checkApproval refuses with the failing part named", () => {
  const code = (a: any, hash = "hash_1", b = launch, valid = true) =>
    checkApproval(deps(a, valid), "ap_1", b, hash).then(
      () => "ok",
      (e) => e.code
    )
  it("accepts a good approval", async () => {
    expect(await code(approval())).toBe("ok")
  })
  it("unknown approval is 404", async () => {
    expect(await code(null)).toBe("approval_not_found")
  })
  it("wrong subject type or id", async () => {
    expect(await code(approval({ subject_type: "publication" }))).toBe(
      "approval_subject_mismatch"
    )
    expect(await code(approval({ subject_id: "pkg_2" }))).toBe(
      "approval_subject_mismatch"
    )
  })
  it("wrong store, also a missing store", async () => {
    expect(await code(approval({ store_id: "sc_2" }))).toBe(
      "approval_store_mismatch"
    )
    expect(await code(approval({ store_id: undefined }))).toBe(
      "approval_store_mismatch"
    )
  })
  it("consumed beats every other state", async () => {
    expect(
      await code(approval({ consumed_at: NOW, decision: "rejected" }))
    ).toBe("approval_already_consumed")
  })
  it("rejected, expired (by decision and by time), undecided", async () => {
    expect(await code(approval({ decision: "rejected" }))).toBe(
      "approval_rejected"
    )
    expect(await code(approval({ decision: "expired" }))).toBe(
      "approval_expired"
    )
    expect(await code(approval({ expires_at: NOW }))).toBe("approval_expired")
    expect(await code(approval({ decision: "pending" }))).toBe(
      "approval_not_decided"
    )
  })
  it("evidence changed after approval", async () => {
    expect(await code(approval(), "hash_2")).toBe("approval_evidence_changed")
  })
  it("the final lifecycle validity check still decides", async () => {
    expect(await code(approval(), "hash_1", launch, false)).toBe(
      "approval_invalid"
    )
  })
})

describe("requestPackageApproval", () => {
  it("defaults to a 7 day expiry and binds the evidence hash", async () => {
    const d = deps(null)
    const r: any = await requestPackageApproval(
      d,
      "pkg_1",
      "launch",
      { actor_type: "admin", actor_id: "u" } as any,
      undefined,
      "sc_1"
    )
    expect(r.expires_at).toBe(
      new Date(NOW.getTime() + APPROVAL_DEFAULT_DAYS * 86400_000).toISOString()
    )
    expect(r).toMatchObject({
      subject_type: "launch",
      subject_id: "pkg_1",
      store_id: "sc_1",
      evidence_snapshot_hash: "hash_1",
      validation_run_id: "run_1",
    })
  })
  it("a package of another store is 404, like an unknown one", async () => {
    await expect(
      requestPackageApproval(
        deps(null),
        "pkg_1",
        "launch",
        {} as any,
        undefined,
        "sc_other"
      )
    ).rejects.toMatchObject({ code: "package_not_found", status: 404 })
  })
  it("keeps an explicit expiry", async () => {
    const r: any = await requestPackageApproval(
      deps(null),
      "pkg_1",
      "publication",
      {} as any,
      "2027-01-01T00:00:00.000Z",
      "sc_1"
    )
    expect(r.expires_at).toBe("2027-01-01T00:00:00.000Z")
    expect(r.subject_id).toBe("prod_1")
  })
})

describe("requireReady", () => {
  const ok: any = {
    ready: true,
    eligible: true,
    evidence_hash: "h",
    validation_run_id: "r",
    readiness: {},
    reasons: [],
  }
  it("passes complete evidence", () => {
    expect(() => requireReady(ok)).not.toThrow()
  })
  it.each([["ready"], ["eligible"], ["evidence_hash"], ["validation_run_id"]])(
    "refuses without %s",
    (k) => {
      try {
        requireReady({
          ...ok,
          [k]: k.endsWith("hash") || k.endsWith("id") ? null : false,
        })
        throw new Error("did not throw")
      } catch (e: any) {
        expect(e.code).toBe("not_ready")
        expect(e.status).toBe(409)
      }
    }
  )
})

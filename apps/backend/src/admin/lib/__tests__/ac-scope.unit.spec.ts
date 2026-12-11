import {
  readStoredScope,
  SCOPE_STORAGE_KEY,
  writeStoredScope,
} from "../ac-scope"

function memory() {
  const m = new Map<string, string>()
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe("store scope storage", () => {
  it("stores and reads a valid scope", () => {
    const s = memory()
    writeStoredScope(s, "sc_01ABC")
    expect(s.m.get(SCOPE_STORAGE_KEY)).toBe("sc_01ABC")
    expect(readStoredScope(s)).toBe("sc_01ABC")
    writeStoredScope(s, "global")
    expect(readStoredScope(s)).toBe("global")
  })

  it("clears on null or invalid values and ignores tampered storage", () => {
    const s = memory()
    writeStoredScope(s, "sc_1")
    writeStoredScope(s, null)
    expect(readStoredScope(s)).toBeNull()
    writeStoredScope(s, "../../x")
    expect(s.m.has(SCOPE_STORAGE_KEY)).toBe(false)
    s.m.set(SCOPE_STORAGE_KEY, "<script>")
    expect(readStoredScope(s)).toBeNull()
  })

  it("survives missing or throwing storage", () => {
    expect(readStoredScope(undefined)).toBeNull()
    const broken = {
      getItem: () => {
        throw new Error("denied")
      },
      setItem: () => {
        throw new Error("denied")
      },
      removeItem: () => {
        throw new Error("denied")
      },
    }
    expect(readStoredScope(broken)).toBeNull()
    expect(() => writeStoredScope(broken, "sc_1")).not.toThrow()
  })
})

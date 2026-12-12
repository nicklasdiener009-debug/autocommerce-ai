import { mkdtempSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MockMailOutbox } from "../sources"

/** The e2e mail catcher (AG-016-04): file sink only under explicit opt-in. */
const mail = {
  store_id: "sc_a",
  subject_key: "msub_" + "a".repeat(64),
  template: "double_opt_in" as const,
  confirmation_token: "t".repeat(40),
  kind: "mock" as const,
}
const saved = { ...process.env }
afterEach(() => {
  process.env = { ...saved }
})

describe("mail catcher", () => {
  it("writes one JSON line per mail with the opt-in and outside production", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "catcher-")), "mail.jsonl")
    process.env.MARKETING_MAIL_CATCHER_FILE = file
    process.env.AC_E2E_FIXTURES = "1"
    process.env.AC_ENVIRONMENT = "test"
    await new MockMailOutbox().send(mail)
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(mail) + "\n")
  })

  it("writes nothing without the opt-in, without a file or in production", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "catcher-")), "mail.jsonl")
    const outbox = new MockMailOutbox()
    process.env.MARKETING_MAIL_CATCHER_FILE = file
    delete process.env.AC_E2E_FIXTURES
    await outbox.send(mail)
    process.env.AC_E2E_FIXTURES = "1"
    for (const env of ["production", "development", "prod", "staging"]) {
      process.env.AC_ENVIRONMENT = env
      await outbox.send(mail)
    }
    delete process.env.AC_ENVIRONMENT
    await outbox.send(mail)
    process.env.AC_ENVIRONMENT = "test"
    delete process.env.MARKETING_MAIL_CATCHER_FILE
    await outbox.send(mail)
    expect(existsSync(file)).toBe(false)
    expect(outbox.sent).toHaveLength(7)
  })
})

it("never fails the send when the file cannot be written", async () => {
  process.env.MARKETING_MAIL_CATCHER_FILE = "/nonexistent-dir/mail.jsonl"
  process.env.AC_E2E_FIXTURES = "1"
  process.env.AC_ENVIRONMENT = "test"
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {})
  const outbox = new MockMailOutbox()
  await expect(outbox.send(mail)).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalled()
  warn.mockRestore()
})

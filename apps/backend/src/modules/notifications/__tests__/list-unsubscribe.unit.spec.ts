import { listUnsubscribeHeaders } from "../providers/email/list-unsubscribe"
import AcEmail from "../providers/email/service"
import { memoryOutbox, resetOutbox } from "../providers/email/memory-outbox"
import { mailOptionsFromEnv } from "../providers/email/options"

jest.mock("../templates", () => ({
  render: () => ({ subject: "s", text: "t", html: "<p>t</p>" }),
}))

const URL = "https://shop.example.net/u?token=abc"
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any

describe("List-Unsubscribe headers (RFC 8058)", () => {
  beforeEach(() => resetOutbox())

  it("adds both headers for marketing templates with an https url", () => {
    expect(
      listUnsubscribeHeaders("campaign", { list_unsubscribe_url: URL })
    ).toEqual({
      "List-Unsubscribe": `<${URL}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })
  })

  it("adds the mailto alternative when given and valid", () => {
    const h = listUnsubscribeHeaders("newsletter", {
      list_unsubscribe_url: URL,
      list_unsubscribe_mailto: "unsub@shop.example.net",
    })
    expect(h?.["List-Unsubscribe"]).toBe(
      `<${URL}>, <mailto:unsub@shop.example.net>`
    )
  })

  it("never adds them to transactional templates", () => {
    for (const t of [
      "order-confirmation",
      "order-shipped",
      "refund-issued",
      "newsletter-confirm",
      "privacy-completed",
    ]) {
      expect(
        listUnsubscribeHeaders(t, { list_unsubscribe_url: URL })
      ).toBeUndefined()
    }
  })

  it("refuses http, header-injection and missing urls", () => {
    for (const u of [
      "http://x.example/u",
      "https://x.example/u>\r\nBcc: a@b.c",
      undefined,
      5,
    ]) {
      expect(
        listUnsubscribeHeaders("campaign", { list_unsubscribe_url: u })
      ).toBeUndefined()
    }
    expect(listUnsubscribeHeaders("campaign", null)).toBeUndefined()
  })

  it("the provider passes the headers to the transport for marketing only", async () => {
    const p = new AcEmail(
      { logger },
      mailOptionsFromEnv({ MAIL_TRANSPORT: "memory" })
    )
    await p.send({
      to: "a@example.com",
      channel: "email",
      template: "campaign",
      data: { list_unsubscribe_url: URL },
    } as any)
    await p.send({
      to: "a@example.com",
      channel: "email",
      template: "order-confirmation",
      data: { list_unsubscribe_url: URL },
    } as any)
    expect(memoryOutbox[0].headers?.["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click"
    )
    expect(memoryOutbox[1].headers).toBeUndefined()
  })
})

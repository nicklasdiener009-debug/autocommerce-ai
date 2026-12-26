/**
 * B137-01: the SMTP send path never lets nodemailer read local files or fetch
 * URLs on behalf of message content (SSRF / local file read via path/href).
 */
const sendMail = jest.fn(async (_msg: Record<string, unknown>) => ({
  messageId: "<m@x>",
  rejected: [] as string[],
}))
jest.mock("nodemailer", () => ({
  __esModule: true,
  default: { createTransport: jest.fn(() => ({ sendMail })) },
}))
jest.mock("../templates", () => ({
  render: () => ({ subject: "s", text: "t", html: "<p>h</p>" }),
}))

import AcEmailNotificationProviderService from "../providers/email/service"

describe("ac-email SMTP send hardening", () => {
  it("sends with file and URL access disabled", async () => {
    const svc = new AcEmailNotificationProviderService(
      { logger: { info() {}, warn() {}, error() {} } as any },
      {
        transport: "smtp",
        from: "a@example.invalid",
        envLabel: "TEST",
        supportContact: "x",
        smtp: {
          host: "127.0.0.1",
          port: 1025,
          secure: false,
          requireTLS: false,
        },
      }
    )
    await svc.send({
      to: "b@example.invalid",
      channel: "email",
      template: "any",
      data: {},
    } as any)
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0]).toMatchObject({
      disableFileAccess: true,
      disableUrlAccess: true,
    })
  })
})

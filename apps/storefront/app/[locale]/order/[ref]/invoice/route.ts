import { cookies } from "next/headers"
import { isValidOrderRef, orderCookieName } from "@/lib/cookies"
import { backendConfig } from "@/lib/medusa/client"

// GET /[locale]/order/[ref]/invoice[?doc=<id>]: the customer's VAT invoice
// (or one of its credit notes) as a PDF. The order token stays in the cookie
// set at checkout and is sent to the backend from here, never to the browser
// URL. Without access the answer is a plain 404.

const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/

type Doc = { id: string; kind: "invoice" | "credit_note" }

function notFound() {
  return new Response("Not found", { status: 404 })
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ ref: string }> }
) {
  const { ref } = await params
  if (!isValidOrderRef(ref)) return notFound()
  const token = (await cookies()).get(orderCookieName(ref))?.value
  if (!token) return notFound()
  const { baseUrl, publishableKey } = backendConfig()
  const headers = {
    "x-ac-order-token": token,
    ...(publishableKey ? { "x-publishable-api-key": publishableKey } : {}),
  }
  const base = `${baseUrl}/store/ac/orders/${encodeURIComponent(ref)}/invoices`
  try {
    const wanted = new URL(request.url).searchParams.get("doc")
    let id = wanted && DOC_ID.test(wanted) ? wanted : null
    if (!id) {
      const list = await fetch(base, { headers, cache: "no-store" })
      if (!list.ok) return notFound()
      const body = (await list.json()) as { invoices?: Doc[] }
      id = body.invoices?.find((d) => d.kind === "invoice")?.id ?? null
    }
    if (!id) return notFound()
    const pdf = await fetch(`${base}/${encodeURIComponent(id)}/pdf`, {
      headers,
      cache: "no-store",
    })
    if (!pdf.ok) return notFound()
    return new Response(await pdf.arrayBuffer(), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition":
          pdf.headers.get("content-disposition") ??
          'attachment; filename="invoice.pdf"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch {
    return new Response("Service unavailable", { status: 503 })
  }
}

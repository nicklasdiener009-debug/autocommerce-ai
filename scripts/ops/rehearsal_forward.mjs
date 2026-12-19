// Rehearsal helper (B185-02), local only. The Stripe fixture binds 127.0.0.1 inside the
// backend container's network namespace; the worker lives in its own namespace and also
// needs "Stripe". A unix socket on the shared filesystem bridges the two:
//   node rehearsal_forward.mjs unix <sock> <port>   (run in the backend netns: sock -> 127.0.0.1:port)
//   node rehearsal_forward.mjs tcp  <sock> <port>   (run in the worker netns: 127.0.0.1:port -> sock)
import net from "node:net"
import fs from "node:fs"
const [mode, sock, portArg] = process.argv.slice(2)
const port = Number(portArg)
if (!["unix", "tcp"].includes(mode) || !sock || !Number.isInteger(port)) {
  console.error("usage: rehearsal_forward.mjs unix|tcp <sock> <port>")
  process.exit(2)
}
const pipe = (c, u) => {
  c.pipe(u).pipe(c)
  c.on("error", () => u.destroy())
  u.on("error", () => c.destroy())
}
if (mode === "unix") {
  try { fs.unlinkSync(sock) } catch {}
  net.createServer((c) => pipe(c, net.connect(port, "127.0.0.1"))).listen(sock)
} else {
  net.createServer((c) => pipe(c, net.connect(sock))).listen(port, "127.0.0.1")
}

import { renderAllMails } from "./render-all"

/** Prints every preview mail as JSON on stdout (used by render_mails.py). */
process.stdout.write(JSON.stringify(renderAllMails()))

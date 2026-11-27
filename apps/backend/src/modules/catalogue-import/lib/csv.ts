/**
 * Minimal RFC 4180 CSV reader and writer (no dependency). Quoted fields may
 * hold commas, quotes ("") and newlines. A UTF-8 BOM is ignored.
 */

export class CsvParseError extends Error {
  constructor(
    message: string,
    public readonly line: number
  ) {
    super(message)
    this.name = "CsvParseError"
  }
}

export type CsvRow = { line: number; cells: string[] }

export function parseCsv(input: string): CsvRow[] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const rows: CsvRow[] = []
  let cells: string[] = []
  let cell = ""
  let quoted = false
  let afterQuote = false
  let line = 1
  let rowLine = 1

  const endCell = () => {
    cells.push(cell)
    cell = ""
    afterQuote = false
  }
  const endRow = () => {
    endCell()
    // Skip fully empty lines (including a trailing newline at end of file).
    if (!(cells.length === 1 && cells[0] === "")) {
      rows.push({ line: rowLine, cells })
    }
    cells = []
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
          afterQuote = true
        }
      } else {
        if (ch === "\n") line++
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      if (cell !== "" || afterQuote) {
        throw new CsvParseError("unexpected quote inside a field", line)
      }
      quoted = true
      continue
    }
    if (ch === ",") {
      endCell()
      continue
    }
    if (ch === "\r" && text[i + 1] === "\n") {
      continue
    }
    if (ch === "\n" || ch === "\r") {
      endRow()
      line++
      rowLine = line
      continue
    }
    if (afterQuote) {
      throw new CsvParseError("text after a closing quote", line)
    }
    cell += ch
  }
  if (quoted) {
    throw new CsvParseError("unterminated quoted field", rowLine)
  }
  if (cell !== "" || cells.length || afterQuote) {
    endRow()
  }
  return rows
}

/**
 * Neutralises spreadsheet formula injection: a cell starting with = + - @,
 * tab or carriage return gets a leading apostrophe.
 */
export function neutraliseCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value)
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
}

export function toCsv(header: string[], rows: unknown[][]): string {
  const quote = (v: unknown) => {
    const s = neutraliseCell(v)
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return (
    [header, ...rows].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n"
  )
}

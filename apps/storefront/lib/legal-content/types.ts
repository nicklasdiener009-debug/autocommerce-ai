export type LegalSection = {
  heading: string
  paragraphs: string[]
  items?: string[]
}
export type LegalDoc = { sections: LegalSection[] }

/** The default assistant is stored as “LinX 主理人”; the product calls it LinX 助手. */
export const LINX_ASSISTANT_DISPLAY_NAME = 'LinX 助手'
const LEGACY_SECRETARY_NAMES = new Set(['LinX 主理人', 'AI Secretary', 'Secretary'])

export function displayAssistantName(name?: string | null): string {
  const trimmed = name?.trim()
  if (!trimmed || LEGACY_SECRETARY_NAMES.has(trimmed)) return LINX_ASSISTANT_DISPLAY_NAME
  return trimmed
}

/** Its name where the assistant acts in a sentence or on a button: “LinX” until the person renames it. */
export function assistantShortName(name?: string | null): string {
  const display = displayAssistantName(name)
  return display === LINX_ASSISTANT_DISPLAY_NAME ? 'LinX' : display
}

/** Puts the assistant's name for “{名}” in a sentence, spaced from the Chinese around it when it is Latin. */
export function withAssistantName(sentence: string, name: string): string {
  const gap = (edge: string | undefined) => (/[!-~]/u.test(edge ?? '') ? ' ' : '')
  return sentence.replace(/(\S?)\{名\}(\S?)/gu, (_match, before: string, after: string) => {
    const space = (neighbour: string, edge: string | undefined) => (/\p{Script=Han}/u.test(neighbour) ? gap(edge) : '')
    return `${before}${space(before, name[0])}${name}${space(after, name[name.length - 1])}${after}`
  })
}

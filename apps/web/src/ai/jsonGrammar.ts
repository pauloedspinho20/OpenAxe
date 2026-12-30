/**
 * A JSON Schema as a grammar for WebLLM, for compact JSON.
 *
 * WebLLM can take the schema itself, but then allows 16 spaces between any two parts and gives
 * every text its own rule. One rig schema took 700 MB and many seconds to compile, all of them
 * are kept, and the third one crashed the compiler for good (see `docs/known-issues.md`).
 */

/** The parts of JSON Schema the rig formats use. */
export interface GrammarSchema {
  type?: string
  enum?: readonly string[]
  anyOf?: readonly GrammarSchema[]
  properties?: Readonly<Record<string, GrammarSchema>>
  required?: readonly string[]
  additionalProperties?: boolean | GrammarSchema
  items?: GrammarSchema
  minItems?: number
  maxItems?: number
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
}

const literal = (text: string) => JSON.stringify(text)
const jsonString = (text: string) => literal(JSON.stringify(text))

/** `item`, from `min` to `max` times, with commas. */
function repeated(item: string, min: number, max?: number): string {
  if (max === 0) return '""'
  const more = `{${Math.max(0, min - 1)},${max === undefined ? '' : max - 1}}`
  const some = `${item} ("," ${item})${more}`
  return min > 0 ? some : `(${some})?`
}

export function jsonGrammar(schema: GrammarSchema): string {
  /** Rule by its body, so that equal parts are compiled once. */
  const rules = new Map<string, string>()
  const rule = (body: string): string => {
    const name = rules.get(body) ?? `r${rules.size}`
    rules.set(body, name)
    return name
  }
  // A limit in words: one in characters takes a rule state for each, and seconds to compile.
  // It is there to end a text the model repeats itself in; the parser cuts it to length.
  const word = rule(String.raw`([^" {}\\\x00-\x1f] | "\\" ["\\/bfnrt])+`)
  const text = (min: number, max?: number) => {
    const words = max === undefined ? '' : Math.max(1, Math.ceil(max / 8)) - 1
    const some = `${word} (" " ${word}){0,${words}}`
    return rule(`"\\"" ${min > 0 ? some : `(${some})?`} "\\""`)
  }

  const visit = (s: GrammarSchema): string => {
    if (s.anyOf) return rule(s.anyOf.map(visit).join(' | '))
    if (s.enum) return rule(s.enum.map(jsonString).join(' | '))
    switch (s.type) {
      case 'string':
        return text(s.minLength ?? 0, s.maxLength)
      case 'boolean':
        return rule('"true" | "false"')
      case 'integer':
        if (s.minimum !== undefined && s.maximum !== undefined) {
          const { minimum, maximum } = s
          const all = Array.from({ length: maximum - minimum + 1 }, (_, i) => `"${minimum + i}"`)
          return rule(all.join(' | '))
        }
        return rule('"-"? ("0" | [1-9] [0-9]{0,5})')
      case 'number':
        return rule('"-"? ("0" | [1-9] [0-9]{0,5}) ("." [0-9]{1,4})?')
      case 'array':
        return rule(`"[" ${repeated(visit(s.items!), s.minItems ?? 0, s.maxItems)} "]"`)
      case 'object':
        return object(s)
      default:
        throw new Error(`No grammar for ${JSON.stringify(s)}`)
    }
  }

  const object = ({ properties, required = [], additionalProperties }: GrammarSchema): string => {
    if (!properties) {
      const pair = rule(`${text(1, 32)} ":" ${visit(additionalProperties as GrammarSchema)}`)
      return rule(`"{" ${repeated(pair, 0, 12)} "}"`)
    }
    const pairs = Object.entries(properties).map(([key, value]) => ({
      pair: `${literal(`${JSON.stringify(key)}:`)} ${visit(value)}`,
      needed: required.includes(key),
    }))
    // Without a first one that is always there, a comma can't be tied to what follows it.
    if (!pairs[0]?.needed) {
      const any = rule(pairs.map(({ pair }) => pair).join(' | '))
      return rule(`"{" ${repeated(any, 0, pairs.length)} "}"`)
    }
    const [first, ...others] = pairs
    const rest = others.map(({ pair, needed }) => `("," ${pair})${needed ? '' : '?'}`)
    return rule(`"{" ${[first.pair, ...rest].join(' ')} "}"`)
  }

  const root = visit(schema)
  return [`root ::= ${root}`, ...[...rules].map(([body, name]) => `${name} ::= ${body}`)].join('\n')
}

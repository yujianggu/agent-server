import { useLayoutEffect, useRef } from 'react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { yaml, yamlFrontmatter } from '@codemirror/lang-yaml'
import { bracketMatching, defaultHighlightStyle, indentOnInput, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { Annotation, Compartment, EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'

interface SkillCodeEditorProps {
  path: string
  value: string
  onChange: (value: string) => void
  onSave: () => void
  readOnly?: boolean
  autoFocus?: boolean
}

const externalChange = Annotation.define<boolean>()
const editorTheme = EditorView.theme({
  '&': { width: '100%', minHeight: '16rem', maxHeight: 'min(62vh, 40rem)', color: 'var(--ink)' },
  '&.cm-focused': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '14px', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { padding: '12px 0', caretColor: 'var(--ink)' },
  '.cm-line': { paddingInline: '12px' },
  '.cm-gutters': { backgroundColor: 'var(--sidebar)', borderColor: 'var(--line)', color: 'var(--muted)' },
  '.cm-activeLine': { backgroundColor: 'var(--wash)' },
  '@media (pointer: coarse)': {
    '.cm-scroller': { fontSize: '16px' },
  },
})

function fileLanguage(path: string): Extension {
  const name = path.split('/').at(-1)?.toLowerCase() ?? ''
  if (/\.(md|markdown)$/.test(name)) return yamlFrontmatter({ content: markdown() })
  if (/\.ya?ml$/.test(name)) return yaml()
  if (/\.pyw?$/.test(name)) return python()
  if (/\.[cm]?tsx?$/.test(name)) return javascript({ typescript: true, jsx: name.endsWith('tsx') })
  if (/\.[cm]?jsx?$/.test(name)) return javascript({ jsx: name.endsWith('jsx') })
  if (/\.(sh|bash|zsh)$/.test(name)) return StreamLanguage.define(shell)
  return []
}

function editability(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]
}

function normalizedText(value: string) {
  return value.replace(/\r\n?/g, '\n')
}

function changedRange(previous: string, next: string) {
  let from = 0
  const sharedLength = Math.min(previous.length, next.length)
  while (from < sharedLength && previous[from] === next[from]) from++
  let to = previous.length
  let insertEnd = next.length
  while (to > from && insertEnd > from && previous[to - 1] === next[insertEnd - 1]) {
    to--
    insertEnd--
  }
  return { from, to, insert: next.slice(from, insertEnd) }
}

export default function SkillCodeEditor({ path, value, onChange, onSave, readOnly = false, autoFocus = false }: SkillCodeEditorProps) {
  const container = useRef<HTMLDivElement>(null)
  const active = useRef<{ view: EditorView; editable: Compartment; lineEnding: string }>(undefined)
  const latest = useRef({ value, onChange, onSave, readOnly })

  useLayoutEffect(() => { latest.current = { value, onChange, onSave, readOnly } }, [value, onChange, onSave, readOnly])

  useLayoutEffect(() => {
    if (!container.current) return
    const initial = latest.current
    const editable = new Compartment()
    const view = new EditorView({
      parent: container.current,
      state: EditorState.create({
        doc: normalizedText(initial.value),
        extensions: [
          editorTheme, lineNumbers(), highlightActiveLine(), history(), indentOnInput(), bracketMatching(),
          syntaxHighlighting(defaultHighlightStyle), fileLanguage(path), EditorView.lineWrapping,
          editable.of(editability(initial.readOnly)),
          EditorView.contentAttributes.of(view => ({
            'aria-label': '文件内容', 'aria-multiline': 'true', 'aria-readonly': String(view.state.readOnly),
            role: 'textbox', tabindex: '0',
          })),
          Prec.high(keymap.of([{ key: 'Mod-s', preventDefault: true, stopPropagation: true, run: () => {
            latest.current.onSave()
            return true
          } }])),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of(update => {
            if (update.transactions.some(transaction => transaction.docChanged && !transaction.annotation(externalChange))) {
              const ending = active.current?.lineEnding ?? '\n'
              const text = update.state.doc.toString()
              latest.current.onChange(ending === '\n' ? text : text.replace(/\n/g, ending))
            }
          }),
        ],
      }),
    })
    active.current = { view, editable, lineEnding: initial.value.match(/\r\n|\r|\n/)?.[0] ?? '\n' }
    return () => {
      active.current = undefined
      view.destroy()
    }
  }, [path])

  useLayoutEffect(() => {
    const editor = active.current
    if (!editor) return
    const { view, editable } = editor
    const previous = view.state.doc.toString()
    const next = normalizedText(value)
    const changes = previous === next ? undefined : changedRange(previous, next)
    const effects = view.state.readOnly === readOnly ? undefined : editable.reconfigure(editability(readOnly))
    editor.lineEnding = value.match(/\r\n|\r|\n/)?.[0] ?? editor.lineEnding
    if (changes || effects) view.dispatch({ changes, effects, annotations: [externalChange.of(true), Transaction.addToHistory.of(false)] })
  }, [value, readOnly])

  useLayoutEffect(() => { if (autoFocus) active.current?.view.focus() }, [autoFocus, path])

  return <div className="skill-code-editor" ref={container} />
}

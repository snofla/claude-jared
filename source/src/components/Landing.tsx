import { MAX_SET_FILES } from '../lib/set-pick'
import { MAX_BYTES } from '../lib/source'
import { COPY } from '../lib/copy'
import type { RecentEntry } from '../lib/storage'
import type { Theme } from '../lib/theme'
import { formatBytes } from '../lib/util'
import type { KeptAsk, KeptOutcome } from '../state/flows'
import { Button, IconBrand, IconButton, IconFile, IconUpload, IconX, LinkButton } from '../ui'
import { ThemeButton } from './ThemeButton'
import { Version } from './Version'

interface Props {
  recent: RecentEntry[]
  onPick: () => void
  onSample: () => void
  onSampleDiff: () => void
  onOpenRecent: (hash: string) => void
  /** The kept review whose files the page asks for, below its entry, with what the last choice of them came to. */
  asking: { ask: KeptAsk; result?: Extract<KeptOutcome, { kind: 'other' | 'missing' }> } | null
  /** Open the dialog that takes the files of the review that is asked for. */
  onChooseKept: () => void
  /** Put the question away. */
  onCloseKept: () => void
  onForget: (hash: string) => void
  theme: Theme
  onTheme: () => void
}

/** What the note below a kept review says: what it needs to go on, or what the last choice of its files came to. */
function keptNote({ ask, result }: NonNullable<Props['asking']>): string {
  if (ask.kind === 'file') return result?.kind === 'other' ? COPY.keptFileOther(result.picked, ask.name) : ask.commits ? COPY.keptCommitNote : COPY.keptFileNote(ask.name)
  if (result?.kind === 'missing') return COPY.keptSetShort(result.needed, result.other)
  return ask.commits ? COPY.keptBranchNote : COPY.keptSetNote(ask.names.length)
}

export function Landing({ recent, onPick, onSample, onSampleDiff, onOpenRecent, asking, onChooseKept, onCloseKept, onForget, theme, onTheme }: Props) {
  return (
    <main className="landing">
      <div className="landing-inner">
        <div className="landing-top">
          <div className="brand brand-lg">
            <IconBrand /> Jared <Version />
          </div>
          <ThemeButton theme={theme} onNext={onTheme} />
        </div>
        <h1>Review code, line by line.</h1>
        <p className="lede">
          Open any source file, select the lines that matter, and leave a comment or a better implementation. Your review
          is saved as you go and can be exported at any time.
        </p>

        <button type="button" className="dropzone" onClick={onPick}>
          <IconUpload size={28} />
          <span className="dropzone-title">Drop files or a folder here, or click to choose files</span>
          <span className="muted">Any text-based language, or a unified diff · up to {MAX_SET_FILES} files and {formatBytes(MAX_BYTES)} in all</span>
        </button>

        <p className="landing-alt">
          No file handy?{' '}
          <LinkButton onClick={onSample}>Try a sample</LinkButton>{' '}
          or{' '}
          <LinkButton onClick={onSampleDiff}>a sample diff</LinkButton>
        </p>

        {recent.length > 0 && (
          <section className="recent" aria-label="Recent reviews">
            <h2>Continue reviewing</h2>
            <p className="recent-kept muted">{COPY.keptOnlyComments}</p>
            <ul>
              {recent.map((r) => {
                const open = asking?.ask.hash === r.hash ? asking : null
                const noteId = `kept-${r.hash}`
                return (
                <li
                  key={r.hash}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape' || !open) return
                    e.stopPropagation()
                    onCloseKept()
                    e.currentTarget.querySelector<HTMLButtonElement>('.recent-open')?.focus()
                  }}
                >
                  <button type="button" className="recent-open" aria-expanded={open !== null} aria-controls={open ? noteId : undefined} onClick={() => onOpenRecent(r.hash)}>
                    <IconFile />
                    <span className="recent-name">{r.files === undefined ? r.name : COPY.fileCount(r.files)}</span>
                    <span className="muted">
                      {r.files !== undefined && r.names ? `${COPY.recentFiles(r.files, r.names)} · ` : ''}
                      {r.comments} comment{r.comments === 1 ? '' : 's'}
                      {r.submittedAt ? ' · exported' : ''}
                    </span>
                  </button>
                  <IconButton
                    label={`Forget ${r.files === undefined ? r.name : COPY.recentFiles(r.files, r.names ?? [])}`}
                    title={r.files === undefined ? 'Forget this review' : COPY.forgetSet}
                    icon={<IconX />}
                    onClick={() => onForget(r.hash)}
                  />
                  {open && (
                    <div className="recent-note" id={noteId}>
                      <p aria-live="polite">{keptNote(open)}</p>
                      <Button size="sm" onClick={onChooseKept}>
                        {open.ask.kind === 'file' ? COPY.keptFileChoose(open.ask.name) : COPY.keptSetChoose(open.ask.names.length)}
                      </Button>
                    </div>
                  )}
                </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
    </main>
  )
}

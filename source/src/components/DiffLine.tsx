import { memo, type CSSProperties, type PointerEvent } from 'react'
import { bodyOf, rowName, signOf, type RowKind } from '../lib/diff'
import type { LineTokens } from '../lib/highlight'
import { cx } from '../lib/util'
import { COPY } from '../lib/copy'
import { Button, IconCheck, IconPlus } from '../ui'
import { FileTitle } from './FileTitle'
import { Tokens } from './Tokens'

interface Props {
  n: number
  kind: RowKind
  oldNo: number | null
  newNo: number | null
  /** The row as written in the diff, sign and all. */
  text: string
  tokens: LineTokens | null
  /** For a file's header row: what it says, and a word for what happened to the file. */
  title: string | null
  badge: string | null
  /** For a file's header row when the diff has a list of files: whether the reviewer has marked the file as viewed, and the press that toggles it. Both are left out for every other row. */
  viewed?: boolean
  onViewed?: () => void
  /** The name of that button for a screen reader: it says the file, as the visible word does not. */
  viewedName?: string
  /** The code is too long to colour; a note says so. */
  uncoloured: boolean
  /** The columns of the indent of the code after the sign, when long lines wrap: its continuation lines hang by it, as the styles cap it. Left out when they do not wrap. */
  indent?: number
  selected: boolean
  reviewed: boolean
  /** The lanes that have a comment bar on this row, as bits (`laneMasks`); 0 for none. */
  lanes: number
  hovered: boolean
  flash: boolean
  onGutterPointerDown: (e: PointerEvent<HTMLElement>) => void
  onGutterPointerMove: (e: PointerEvent<HTMLElement>) => void
  onGutterPointerLeave: () => void
  onAdd: (line: number) => void
}

const LONG_LINE_NOTE = 'Not highlighted: this line is too long'

/** One row of a diff, drawn like a source line: the numbers of the old and the new file in the gutter, then the sign, then the code. */
export const DiffLine = memo(function DiffLine({
  n,
  kind,
  oldNo,
  newNo,
  text,
  tokens,
  title,
  badge,
  viewed,
  onViewed,
  viewedName,
  uncoloured,
  indent,
  selected,
  reviewed,
  lanes,
  hovered,
  flash,
  onGutterPointerDown,
  onGutterPointerMove,
  onGutterPointerLeave,
  onAdd,
}: Props) {
  const isCode = kind === 'context' || kind === 'add' || kind === 'del'
  return (
    <div
      className={cx('row', `is-${kind}`, selected && 'is-selected', reviewed && 'is-reviewed', lanes > 0 && `lanes-${lanes}`, hovered && 'is-hovered', flash && 'is-flash')}
      data-line={n}
    >
      <div className="gutter" onPointerDown={onGutterPointerDown} onPointerMove={onGutterPointerMove} onPointerLeave={onGutterPointerLeave}>
        <button
          type="button"
          className="gutter-add"
          tabIndex={-1}
          aria-label={`Comment on ${rowName({ kind, oldNo, newNo })}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onAdd(n)}
        >
          <IconPlus />
        </button>
        <span className="num">{oldNo}</span>
        <span className="num">{newNo}</span>
      </div>
      <div className="sign" aria-hidden="true">
        {signOf(kind)}
      </div>
      <div
        className="code"
        data-note={uncoloured ? LONG_LINE_NOTE : undefined}
        style={indent === undefined || kind === 'file' ? undefined : ({ '--indent': indent } as CSSProperties)}
      >
        {kind === 'file' ? (
          <>
            <FileTitle path={title ?? ''} badge={badge} />
            {onViewed && (
              <Button
                size="sm"
                className="file-viewed"
                pressed={viewed}
                aria-label={viewedName}
                icon={<IconCheck />}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onViewed}
              >
                {COPY.viewed}
              </Button>
            )}
          </>
        ) : isCode ? (
          <Tokens tokens={tokens} fallback={bodyOf(text, kind)} />
        ) : (
          text
        )}
      </div>
    </div>
  )
})

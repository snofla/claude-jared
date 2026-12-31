import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { useLatest } from '../hooks/useTokens'
import { COPY } from '../lib/copy'
import { bodyOf, fileBadge, fileTitle, type ParsedDiff } from '../lib/diff'
import { isTooLongToHighlight, type LineTokens } from '../lib/highlight'
import { languageName, PLAIN_TEXT } from '../lib/language'
import { commentBarTitle, labelOfRange, rangeOf, suggestionWarning } from '../lib/review'
import { setRangeLabel, type SetLayout } from '../lib/set-view'
import {
  autoscrollDelta,
  pointInside,
  selectionAtPress,
  selectionForAdd,
  selectionFromMouseUp,
  selectionKeyDelta,
  within,
  type HighlightedText,
} from '../lib/selection'
import {
  commentAtLane,
  commentLanes,
  commentsByEnd,
  hasOverlap,
  indentsOf,
  laneAtOffset,
  laneMasks,
  maxColumns,
  opensWrapped,
  pressesBar,
  wrapModel,
  wrapPieces,
  wrapTexts,
} from '../lib/viewer'
import type { Action } from '../state/reducer'
import type { Draft, LineSelection, ReviewComment, SourceFile } from '../types'
import { Button, FloatingToolbar, IconButton, IconCheck, IconMessage, IconX, Kbd } from '../ui'
import { CodeLine } from './CodeLine'
import { DiffLine } from './DiffLine'
import { ReviewCard } from './ReviewCard'
import { ReviewComposer } from './ReviewComposer'
import { SetHeader } from './SetHeader'
import { Ruler } from './Ruler'

interface Props {
  file: SourceFile
  /** The file as a diff, when it is shown as one: then `tokens` has one entry for each row of it. */
  diff: ParsedDiff | null
  tokens: Array<LineTokens | null> | null
  comments: ReviewComment[]
  selection: LineSelection | null
  draft: Draft | null
  hoveredId: string | null
  flashId: string | null
  /** Bump `nonce` to scroll `line` into view, or, when `comment` is given, the card of that comment; line 0 is the very top, above the first row. */
  scrollRequest: { line: number; nonce: number; comment?: string; block?: 'start' | 'center' } | null
  onHover: (id: string | null) => void
  /** A press on a comment bar in the gutter: go to that comment's card. */
  onReach: (id: string) => void
  /** The file of a diff that is at the top of the view, said when it changes; for the list of files. Left out for a text with no list. */
  onFileInView?: (index: number) => void
  /** The keys that move through the files of a diff: `]`, `[` and `V`. Left out when there is no list, and the keys then do nothing. */
  onFileKey?: (key: 'next' | 'previous' | 'viewed') => void
  /** Which files of the diff are marked as viewed, by their place in the diff, and the press on a file header's button that toggles one. Left out when there is no list. */
  viewedFiles?: ReadonlySet<number>
  onToggleViewed?: (index: number) => void
  /**
   * A set of files drawn as one list of rows (`setLayout`): then `file` is the one that stands for the set (its lines are the rows), `tokens` has an entry
   * for each row, `comments` are in rows, and a file's header is a row with its own *Viewed* button (`viewedFiles` and `onToggleViewed` are by file).
   */
  layout?: SetLayout | null
  /**
   * In a set of commits, the commit that is shown: its head is drawn above its rows, with its short hash, the first line of its message and a button that marks the
   * commit as viewed, and scrolls away with them. The code is named by it.
   */
  commit?: { short: string; subject: string; viewed: boolean; onViewed: () => void } | null
  /** Whether long lines wrap at the width of the middle, as the reviewer chose; a file with a line that is too long to colour opens unwrapped all the same. */
  wrap?: boolean
  /** Whether the file wraps although it has a line too long to colour, which the reviewer chose for it alone. */
  wrapAnyway?: boolean
  /** A press of W in the code: the wrapping turned over, as the menu's item does. */
  onWrapKey?: () => void
  dispatch: Dispatch<Action>
}

const AUTOSCROLL_EDGE = 40

/** The language of the file that row `row` of a set is in. */
const languageAt = (layout: SetLayout, row: number): string => layout.texts[layout.rows[row - 1]?.file ?? 0]?.language ?? 'text'

/**
 * Where the header of a file sits in the flow, as the position to scroll the scroller to: the bottom of the row before it, or the top for the first file.
 * A header is sticky, so one that the view has passed stays stuck at the top, and asking the browser to scroll it into view finds it in place and does nothing.
 */
function headerPlace(scroller: HTMLElement, header: Element): number {
  const before = header.previousElementSibling
  return before ? scroller.scrollTop + before.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top : 0
}

function lineOfNode(node: Node | null): number | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null)
  const row = el?.closest<HTMLElement>('[data-line]')
  return row ? Number(row.dataset.line) : null
}

/** True if (node, offset) is at the very start of its line's text, e.g. after a triple-click. */
function atLineStart(node: Node, offset: number): boolean {
  const el = node instanceof Element ? node : node.parentElement
  const code = el?.closest('[data-line]')?.querySelector('.code')
  if (!code) return false
  const probe = document.createRange()
  probe.selectNodeContents(code)
  probe.setEnd(node, offset)
  return probe.toString() === ''
}

export function CodeViewer({
  file,
  diff,
  tokens,
  comments,
  selection,
  draft,
  hoveredId,
  flashId,
  scrollRequest,
  onHover,
  onReach,
  onFileInView,
  onFileKey,
  viewedFiles,
  onToggleViewed,
  layout = null,
  commit = null,
  wrap = false,
  wrapAnyway = false,
  onWrapKey,
  dispatch,
}: Props) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const dragAnchor = useRef(1)
  const lastFocus = useRef(1)
  const pointer = useRef({ x: 0, y: 0 })
  const mouseDownLine = useRef<number | null>(null)
  const scrollToFocus = useRef(false) // set by a key that moves the selection: the page scrolls once it has rendered the move

  const lineCount = file.lines.length
  const selectionRef = useLatest(selection)
  const draftRef = useLatest(draft)

  const sel = selection ? rangeOf(selection) : null
  const hover = hoveredId ? comments.find((c) => c.id === hoveredId) : undefined
  const flash = flashId ? comments.find((c) => c.id === flashId) : undefined

  // The lane of each comment's bar in the gutter, and for each line the lanes that have a bar on it: one number that the rows are memoised on.
  const lanes = useMemo(() => commentLanes(comments), [comments])
  const masks = useMemo(() => laneMasks(comments, lineCount, lanes), [comments, lineCount, lanes])
  const commentsRef = useLatest(comments)
  const onHoverRef = useLatest(onHover)
  const onReachRef = useLatest(onReach)
  const overBar = useRef(false) // the pointer is on a comment bar, and the hover that was set is that bar's
  const byEnd = useMemo(() => commentsByEnd(comments), [comments])

  // Long lines wrap when the reviewer wants them to, unless the file has a line that is too long to colour. Rows are rendered lazily (content-visibility),
  // so neither the scroll width of unwrapped lines nor the height of wrapped ones can come from the DOM: the widest line gives the first, and a model of
  // the wrapping gives the ruler's places for the second.
  // The code of each row, in a diff without its sign, when the reviewer wants lines wrapped: whether the file opens wrapped is read from it, as the colouring reads it,
  // and its indent and the pieces that it may break between are made from it; a file's header, which never wraps, has no pieces.
  const texts = useMemo(() => (wrap || wrapAnyway ? wrapTexts(file.lines, diff) : null), [wrap, wrapAnyway, diff, file.lines])
  const wrapped = useMemo(() => texts !== null && (wrapAnyway || opensWrapped(texts, true)), [texts, wrapAnyway])
  const columns = useMemo(() => (wrapped ? 0 : maxColumns(file.lines)), [file.lines, wrapped])
  const indents = useMemo(() => (wrapped && texts ? indentsOf(texts) : null), [wrapped, texts])
  // What the page measures of the wrapped rows, again whenever the middle's size changes: the columns of a row's first visual line; the width of the characters
  // of a diff's meta and note rows against the code's, which are smaller; and the height of a file's header in lines, which is more than one.
  const [wrapPage, setWrapPage] = useState({ columns: 0, small: 1, head: 1 })
  const pieces = useMemo(() => {
    if (!wrapped || !texts) return null
    const kind = (i: number) => diff?.rows[i]?.kind
    return wrapPieces(texts, {
      head: (i) => kind(i) === 'file' || (layout?.rows[i] !== undefined && layout.rows[i].line === null),
      scale: (i) => (kind(i) === 'meta' || kind(i) === 'note' ? wrapPage.small : 1),
    })
  }, [wrapped, texts, diff, layout, wrapPage.small])
  const prefix = useMemo(() => (pieces && indents && wrapPage.columns > 0 ? wrapModel(pieces, indents, wrapPage.columns, wrapPage.head) : null), [pieces, indents, wrapPage.columns, wrapPage.head])

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!wrapped || !scroller) return
    const measure = () => {
      const row = scroller.querySelector('.row:not(.is-file)')
      const gutter = row?.querySelector('.gutter')
      const code = row?.querySelector('.code')
      if (!gutter || !code) return
      // One column of the code's font, which is the scroller's (a diff's meta rows are smaller), and the width that a row's first visual line has: the middle's
      // width less the widths of the gutter and the sign and the code's padding. Those are read from the styles and not from the row's box, since a row that
      // is not near the view is not laid out.
      const probe = document.createElement('span')
      probe.style.cssText = 'position: absolute; visibility: hidden; white-space: pre; width: 100ch'
      scroller.append(probe)
      const column = probe.getBoundingClientRect().width / 100
      probe.remove()
      const style = getComputedStyle(code)
      const sign = row?.querySelector('.sign')
      const width =
        scroller.clientWidth - parseFloat(getComputedStyle(gutter).flexBasis) - (sign ? parseFloat(getComputedStyle(sign).flexBasis) : 0) - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const size = parseFloat(getComputedStyle(scroller).fontSize)
      const meta = scroller.querySelector('.row.is-meta .code, .row.is-note .code')
      const head = scroller.querySelector('.row.is-file')
      const line = parseFloat(getComputedStyle(scroller).lineHeight)
      if (column > 0) {
        const next = {
          columns: Math.max(1, Math.floor(width / column)),
          small: meta ? parseFloat(getComputedStyle(meta).fontSize) / size : 1,
          head: head && line > 0 ? head.getBoundingClientRect().height / line : 1,
        }
        setWrapPage((was) => (was.columns === next.columns && was.small === next.small && was.head === next.head ? was : next))
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [wrapped, file])

  // ---- line selection by dragging the gutter ------------------------------------------------

  /** The comment whose bar the pointer is on, in the gutter of line `n`: the lanes are columns at the left edge, wider than their bars. */
  const barAt = useCallback(
    (e: PointerEvent<HTMLElement>, n: number): ReviewComment | undefined => {
      const lane = laneAtOffset(e.clientX - e.currentTarget.getBoundingClientRect().left)
      return lane === null ? undefined : commentAtLane(commentsRef.current, n, lane)
    },
    [commentsRef],
  )

  // The mouse resting on a bar shows which comment it is, and the lines it covers as a hovered card does. A finger cannot: the panel is its way.
  const onGutterPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch' || e.buttons !== 0) return
      const row = e.currentTarget.closest<HTMLElement>('[data-line]')
      const bar = row ? barAt(e, Number(row.dataset.line)) : undefined
      const title = bar ? commentBarTitle(bar) : ''
      if (e.currentTarget.title !== title) e.currentTarget.title = title
      if (bar) onHoverRef.current(bar.id)
      else if (overBar.current) onHoverRef.current(null)
      overBar.current = !!bar
    },
    [barAt, onHoverRef],
  )

  const onGutterPointerLeave = useCallback(() => {
    if (overBar.current) onHoverRef.current(null)
    overBar.current = false
  }, [onHoverRef])

  const onGutterPointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      const row = e.currentTarget.closest<HTMLElement>('[data-line]')
      if (!row) return
      const n = Number(row.dataset.line)
      e.preventDefault() // no text selection, no focus theft
      // A press on a comment bar goes to that comment and does not start a selection of lines; with Shift, Ctrl or Meta held it is a press on the line.
      const bar = pressesBar(e) ? barAt(e, n) : undefined
      if (bar) {
        onReachRef.current(bar.id)
        return
      }
      scrollToFocus.current = false
      innerRef.current?.focus({ preventScroll: true })
      const pressed = selectionAtPress(selectionRef.current, n, e.shiftKey)
      dragAnchor.current = pressed.anchor
      lastFocus.current = n
      pointer.current = { x: e.clientX, y: e.clientY }
      dispatch({ type: 'select', selection: pressed, commit: false })
      setDragging(true)
    },
    [barAt, dispatch, onReachRef, selectionRef],
  )

  useEffect(() => {
    if (!dragging) return
    const scroller = scrollerRef.current!
    let frame = 0

    const tick = () => {
      const rect = scroller.getBoundingClientRect()
      const { x, y } = pointer.current
      const scroll = autoscrollDelta(y, rect.top, rect.bottom, AUTOSCROLL_EDGE)
      if (scroll !== 0) scroller.scrollTop += scroll

      const at = pointInside(x, y, rect)
      const probe = document.elementFromPoint(at.x, at.y)
      const row = probe?.closest<HTMLElement>('[data-line]')
      const n = row ? Number(row.dataset.line) : null
      if (n !== null && n !== lastFocus.current) {
        lastFocus.current = n
        dispatch({ type: 'select', selection: { anchor: dragAnchor.current, focus: n }, commit: false })
      }
      frame = requestAnimationFrame(tick)
    }

    const onMove = (e: globalThis.PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY }
    }
    const onUp = () => {
      setDragging(false)
      dispatch({ type: 'commitSelection' })
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [dragging, dispatch])

  // ---- clicking / highlighting text in the code itself ----------------------------------------
  // Disabled while a comment is open so a stray click can't move the composer.

  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const row = target.closest<HTMLElement>('[data-line]')
    scrollToFocus.current = false
    mouseDownLine.current = row && !target.closest('.gutter') ? Number(row.dataset.line) : null
  }

  const onMouseUp = (e: MouseEvent<HTMLDivElement>) => {
    const downLine = mouseDownLine.current
    mouseDownLine.current = null
    if (draftRef.current || downLine === null || e.button !== 0) return

    // What the browser has highlighted, read as the lines its ends are on; the rule for what that selects is `selectionFromMouseUp`.
    const domSelection = window.getSelection()
    let text: HighlightedText | null = null
    if (domSelection && !domSelection.isCollapsed && domSelection.rangeCount > 0) {
      const range = domSelection.getRangeAt(0)
      text = {
        first: lineOfNode(range.startContainer),
        last: lineOfNode(range.endContainer),
        endAtLineStart: atLineStart(range.endContainer, range.endOffset),
      }
    }
    const next = selectionFromMouseUp(selectionRef.current, downLine, e.shiftKey, text)
    if (next) dispatch({ type: 'select', selection: next })
  }

  // ---- keyboard -------------------------------------------------------------------------------

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return
    const current = selectionRef.current

    // The reducer works out where the move lands from the selection it holds, not from `current`, which is the one of the last
    // render: key events that arrive before a render (a held key) add up.
    const delta = selectionKeyDelta(e.key)
    if (delta !== null) {
      e.preventDefault()
      scrollToFocus.current = true
      dispatch({ type: 'moveSelection', delta, extend: e.shiftKey })
      return
    }

    switch (e.key) {
      case 'c':
      case 'Enter':
        if (current) {
          e.preventDefault()
          dispatch({ type: 'startDraft' })
        }
        return
      case ']':
      case '[':
      case 'v':
        if (onFileKey) {
          e.preventDefault()
          onFileKey(e.key === ']' ? 'next' : e.key === '[' ? 'previous' : 'viewed')
        }
        return
      case 'w':
        if (onWrapKey) {
          e.preventDefault()
          onWrapKey()
        }
        return
      case 'Escape':
        dispatch(draftRef.current ? { type: 'cancelDraft' } : { type: 'select', selection: null })
    }
  }

  // Scroll to where the keys have taken the selection, once, after the render that has the final line.
  useEffect(() => {
    if (!scrollToFocus.current) return
    scrollToFocus.current = false
    if (selection) scrollerRef.current?.querySelector(`[data-line="${selection.focus}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selection])

  const onAdd = useCallback(
    (n: number) => {
      const next = selectionForAdd(selectionRef.current, n)
      if (next) dispatch({ type: 'select', selection: next })
      dispatch({ type: 'startDraft' })
    },
    [dispatch, selectionRef],
  )

  // ---- scrolling, focus -----------------------------------------------------------------------

  useEffect(() => {
    if (!scrollRequest) return
    const scroller = scrollerRef.current
    // The very top, with what is drawn above the first row: a commit that is chosen starts there, whatever was scrolled or left before it.
    // The call is not returned: a browser may give back a promise for it, which React would take for this effect's cleanup.
    if (scrollRequest.line === 0) {
      scroller?.scrollTo({ top: 0 })
      return
    }
    const card = scrollRequest.comment ? scroller?.querySelector(`[data-comment="${CSS.escape(scrollRequest.comment)}"]`) : null
    const target = card ?? scroller?.querySelector(`[data-line="${scrollRequest.line}"]`)
    if (!scroller || !target) return
    if (target.classList.contains('is-file')) scroller.scrollTo({ top: headerPlace(scroller, target), behavior: 'smooth' })
    else target.scrollIntoView({ block: scrollRequest.block ?? 'center', behavior: 'smooth' })
  }, [scrollRequest])

  // The file at the top of the view, below the header that stays there, for the list of files: looked at once a frame while the page scrolls.
  const seenFile = useRef(-2)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!onFileInView || (!diff && !layout) || !scroller) return
    let frame = 0
    const look = () => {
      frame = 0
      const box = scroller.getBoundingClientRect()
      const line = document.elementFromPoint(box.left + 80, box.top + 28)?.closest<HTMLElement>('[data-line]')?.dataset.line
      // At the end of a view that has been scrolled the last file is the one in view, however short it is: it can never reach the top.
      const atEnd = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
      const fileCount = layout ? layout.texts.length : diff!.files.length
      const rowFile = (row: number): number => (layout ? (layout.rows[row - 1]?.file ?? 0) : Math.max(0, diff!.rows[row - 1]?.file ?? 0))
      const file = atEnd ? fileCount - 1 : line ? rowFile(Number(line)) : null
      if (file !== null && file !== seenFile.current) {
        seenFile.current = file
        onFileInView(file)
      }
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(look)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    look()
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [diff, layout, onFileInView])

  // After a comment is saved or cancelled, hand focus back to the code so the keyboard keeps working.
  const hadDraft = useRef(false)
  useEffect(() => {
    if (hadDraft.current && !draft && document.activeElement === document.body) {
      innerRef.current?.focus({ preventScroll: true })
    }
    hadDraft.current = draft !== null
  }, [draft])

  // ---- render ---------------------------------------------------------------------------------

  const innerStyle = wrapped ? undefined : ({ minWidth: `max(100%, calc(var(--gutter-w) + ${columns}ch + 40px))` } as CSSProperties)

  return (
    <div className="viewer">
      <div className="viewer-main">
        <div
          className={dragging ? 'scroller is-dragging' : 'scroller'}
          ref={scrollerRef}
          data-wrap={wrapped ? '' : undefined}
          // The average number of visual lines of a row, from the model: a row that is not laid out yet takes that height, and not one line, so that the scroll's height and the
          // thumb do not grow as the reviewer scrolls.
          style={prefix && lineCount > 0 ? ({ '--avg-rows': prefix[lineCount] / lineCount } as CSSProperties) : undefined}
        >
          {commit && (
            <div className="commit-head">
              <code className="commit-head-hash">{commit.short}</code>
              <span className="commit-head-subject" title={commit.subject}>
                {commit.subject}
              </span>
              <Button size="sm" className="file-viewed" pressed={commit.viewed} aria-label={COPY.commitHeadViewed(commit.short, commit.subject)} icon={<IconCheck />} onClick={commit.onViewed}>
                {COPY.viewed}
              </Button>
            </div>
          )}
          <div
            className={diff ? 'inner is-diff' : 'inner'}
            ref={innerRef}
            style={innerStyle}
            tabIndex={0}
            role="group"
            aria-label={`${layout ? 'Text' : diff ? 'Diff' : 'Source'} of ${commit ? `commit ${commit.short}, ${commit.subject}` : file.name}. Arrow keys select lines, C adds a comment.`}
            onKeyDown={onKeyDown}
            onMouseDown={onMouseDown}
            onMouseUp={onMouseUp}
          >
            {file.lines.map((text, i) => {
              const n = i + 1
              const cards = byEnd.get(n)
              const row = diff?.rows[i]
              const common = {
                n,
                text,
                tokens: tokens?.[i] ?? null,
                selected: !!sel && within(n, sel.start, sel.end),
                reviewed: masks[n] !== 0,
                lanes: masks[n],
                hovered: !!hover && within(n, hover.startLine, hover.endLine),
                flash: !!flash && within(n, flash.startLine, flash.endLine),
                onGutterPointerDown,
                onGutterPointerMove,
                onGutterPointerLeave,
                onAdd,
                indent: indents ? indents[i] : undefined,
              }
              const owner = row && row.file >= 0 ? diff.files[row.file] : null
              const place = layout?.rows[i]
              return (
                <Fragment key={n}>
                  {place && place.line === null ? (
                    <SetHeader
                      n={n}
                      name={text}
                      badge={languageName(layout!.texts[place.file].language)}
                      viewed={viewedFiles?.has(place.file)}
                      onViewed={onToggleViewed ? () => onToggleViewed(place.file) : undefined}
                    />
                  ) : row ? (
                    <DiffLine
                      {...common}
                      kind={row.kind}
                      oldNo={row.oldNo}
                      newNo={row.newNo}
                      title={row.kind === 'file' && owner ? fileTitle(owner) : null}
                      badge={row.kind === 'file' && owner ? fileBadge(owner) : null}
                      viewed={row.kind === 'file' && viewedFiles ? viewedFiles.has(row.file) : undefined}
                      onViewed={row.kind === 'file' && onToggleViewed && row.file >= 0 ? () => onToggleViewed(row.file) : undefined}
                      viewedName={row.kind === 'file' && owner ? COPY.viewedMark(owner.path) : undefined}
                      uncoloured={!!owner && owner.language !== PLAIN_TEXT && isTooLongToHighlight(bodyOf(text, row.kind))}
                    />
                  ) : (
                    <CodeLine
                      {...common}
                      shownAs={place?.line ?? n}
                      uncoloured={(layout ? languageAt(layout, n) : file.language) !== PLAIN_TEXT && isTooLongToHighlight(text)}
                    />
                  )}
                  {cards?.map(
                    (c) =>
                      c.id !== draft?.id && (
                        <ReviewCard
                          key={c.id}
                          comment={c}
                          language={layout ? languageAt(layout, c.startLine) : file.language}
                          fileTokens={tokens}
                          onHover={onHover}
                          flash={flashId === c.id}
                          dispatch={dispatch}
                        />
                      ),
                  )}
                  {draft && draft.range.end === n && (
                    <ReviewComposer
                      draft={draft}
                      lines={file.lines}
                      language={layout ? languageAt(layout, draft.range.start) : file.language}
                      label={layout ? setRangeLabel(layout, draft.range.start, draft.range.end) : labelOfRange(diff, draft.range.start, draft.range.end)}
                      canSuggest={!diff && !(layout && languageAt(layout, draft.range.start) === 'diff')}
                      warning={suggestionWarning(comments, draft)}
                      flash={draft.id !== null && flashId === draft.id}
                      dispatch={dispatch}
                    />
                  )}
                </Fragment>
              )
            })}
          </div>
        </div>

        {sel && !draft && (
          <FloatingToolbar label="Selection actions" className="selbar">
            <span className="selbar-label">{layout ? setRangeLabel(layout, sel.start, sel.end) : labelOfRange(diff, sel.start, sel.end)}</span>
            <Button variant="primary" size="sm" icon={<IconMessage />} onClick={() => dispatch({ type: 'startDraft' })}>
              Comment <Kbd>C</Kbd>
            </Button>
            <IconButton
              label="Clear selection"
              title="Clear selection (Esc)"
              icon={<IconX />}
              onClick={() => dispatch({ type: 'select', selection: null })}
            />
          </FloatingToolbar>
        )}
      </div>

      <Ruler
        total={lineCount}
        comments={comments}
        lanes={hasOverlap(lanes) ? lanes : null}
        selection={sel}
        prefix={prefix}
        onJump={(line) => scrollerRef.current?.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'center' })}
      />
    </div>
  )
}

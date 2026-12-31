import type { ReviewComment } from '../types.ts'
import { bodyOf, type RowKind } from './diff.ts'
import { isTooLongToHighlight } from './highlight.ts'

/** What the code viewer draws its rows from. Plain functions of the comments and the lines of the file. */

/** How many lanes of comment bars the gutter draws side by side. A fourth comment that overlaps the others shares the last lane. */
export const LANES = 3
/** The width of one comment bar in pixels, and the distance between the left edges of two lanes: the CSS of `.row.lanes-N` says the same. */
export const LANE_WIDTH = 3
export const LANE_STEP = 6

/**
 * The order that comments are given lanes in: by first line, the longer range first, then by the time they were made. Not the order of
 * `sortComments`, which the review keeps and a reader follows: that one puts the shorter range first.
 */
function laneOrder(comments: readonly ReviewComment[]): ReviewComment[] {
  return [...comments].sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine || a.createdAt.localeCompare(b.createdAt))
}

/**
 * The lane (0 to `LANES` - 1) that the bar of each comment is drawn in, by comment id. Each comment takes the lowest lane that is free
 * over its lines, so a review in which no two comments overlap has every bar in the first lane, where the one bar always was.
 */
export function commentLanes(comments: readonly ReviewComment[]): Map<string, number> {
  const lanes = new Map<string, number>()
  const busyUntil: number[] = [] // the last line that a comment in each lane covers
  for (const c of laneOrder(comments)) {
    let lane = busyUntil.findIndex((end) => end < c.startLine)
    if (lane < 0) lane = Math.min(busyUntil.length, LANES - 1)
    busyUntil[lane] = c.endLine // in the shared last lane this may shrink, and then no comment gets another lane for it: the answer there is the last lane either way
    lanes.set(c.id, lane)
  }
  return lanes
}

/** Whether any two comments overlap, which is when a second lane is in use. */
export function hasOverlap(lanes: ReadonlyMap<string, number>): boolean {
  return [...lanes.values()].some((lane) => lane > 0)
}

/**
 * For each line, the lanes that have a bar on it, as bits (lane 0 is 1, lane 1 is 2, lane 2 is 4), indexed by line number from 1 (index 0
 * is not used). 0 is a line that no comment covers. A comment is cut off at the last line.
 */
export function laneMasks(comments: readonly ReviewComment[], lineCount: number, lanes: ReadonlyMap<string, number> = commentLanes(comments)): Uint8Array {
  const masks = new Uint8Array(lineCount + 1)
  for (const c of comments) {
    const bit = 1 << (lanes.get(c.id) ?? 0)
    for (let l = c.startLine; l <= Math.min(c.endLine, lineCount); l++) masks[l] |= bit
  }
  return masks
}

/**
 * Whether a press on the gutter may be a press on a comment bar: a mouse or a pen, with no modifier key. A finger is too wide for the bars (the
 * comments panel is its way), and Shift, Ctrl and Meta on the gutter extend or move a selection of lines, as they did before there were bars.
 */
export function pressesBar(press: { pointerType: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean {
  return (press.pointerType === 'mouse' || press.pointerType === 'pen') && !press.shiftKey && !press.ctrlKey && !press.metaKey
}

/** The lane under a pointer that is `x` pixels from the left edge of the gutter, or `null` when it is not over a lane. A lane's column is `LANE_STEP` wide, wider than its bar. */
export function laneAtOffset(x: number): number | null {
  return x >= 0 && x < LANES * LANE_STEP ? Math.floor(x / LANE_STEP) : null
}

/** The comment whose bar is in `lane` on `line`: of several in a shared lane, the first in the order that lanes are given. */
export function commentAtLane(comments: readonly ReviewComment[], line: number, lane: number): ReviewComment | undefined {
  const lanes = commentLanes(comments)
  return laneOrder(comments).find((c) => lanes.get(c.id) === lane && c.startLine <= line && line <= c.endLine)
}

/** The comments that end on each line, in the order they were given: a comment is drawn below the last line it covers. */
export function commentsByEnd(comments: readonly ReviewComment[]): Map<number, ReviewComment[]> {
  const byEnd = new Map<number, ReviewComment[]>()
  for (const c of comments) {
    const list = byEnd.get(c.endLine)
    if (list) list.push(c)
    else byEnd.set(c.endLine, [c])
  }
  return byEnd
}

/**
 * The width of the widest line in characters, for the width of the scrolling area: rows are drawn lazily, so it cannot be read
 * from the page. A tab counts as four characters.
 */
export function maxColumns(lines: readonly string[]): number {
  let max = 0
  for (const line of lines) {
    const tabs = line.includes('\t') ? line.split('\t').length - 1 : 0
    max = Math.max(max, line.length + tabs * 3)
  }
  return max
}

// ---- wrapping long lines ----------------------------------------------------------------------------------------------------------------
// A line that is wider than the middle may continue underneath, under its own number, instead of scrolling sideways. Its continuation lines hang by the
// line's own indent, capped, plus two columns, so that a deep line does not hang far in. The page lays the rows out; the functions below say what that
// layout is, so that the ruler can place a comment's tick by visual lines without measuring rows that are not drawn yet.

/** The most columns that a continuation line hangs by its line's indent, and the columns that it hangs past that: the styles of a wrapped row say the same. */
export const HANG_CAP = 6
export const HANG_EXTRA = 2

/** The most that a row's indent is kept as: it is kept in a byte. */
export const MAX_INDENT = 255

/**
 * The columns that the whitespace at the start of a line takes, with a tab stop every `tab` columns: a tab after two spaces takes two. A line of
 * nothing but whitespace takes none, so that a blank line does not hang its continuation far in.
 */
export function leadingColumns(line: string, tab = 4): number {
  let columns = 0
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === ' ') columns++
    else if (c === '\t') columns += tab - (columns % tab)
    else return columns
  }
  return 0
}

/** The indent of each line, in columns, capped at `MAX_INDENT`: one byte for each line, made once for the file. */
export function indentsOf(lines: readonly string[], tab = 4): Uint8Array {
  const indents = new Uint8Array(lines.length)
  for (let i = 0; i < lines.length; i++) indents[i] = Math.min(leadingColumns(lines[i], tab), MAX_INDENT)
  return indents
}

/** Code points that a monospaced font draws two columns wide (East Asian wide and full-width forms, and most pictographs), as pairs of the first and the last. */
const WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
]

/** Code points that take no column of their own: the marks that combine with the letter before them, and the characters of no width. */
const NONE: ReadonlyArray<readonly [number, number]> = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x200b, 0x200f],
  [0x20d0, 0x20ff],
  [0x2060, 0x2064],
  [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f],
  [0xfeff, 0xfeff],
]

const among = (ranges: ReadonlyArray<readonly [number, number]>, point: number): boolean => ranges.some(([first, last]) => point >= first && point <= last)

/** The columns that a character takes in a monospaced font: a wide one two, a combining mark or a character of no width none, any other one. */
function columnsOf(point: number): number {
  return point < 0x0300 ? 1 : among(NONE, point) ? 0 : among(WIDE, point) ? 2 : 1
}

/** What the page is told of the rows of a file that wraps, beyond their text: which rows never wrap, such as a file's header, how wide a row's characters are, and the tab stops. */
export interface WrapRows {
  /** A row that never wraps, such as a file's header: it takes `headLines` lines in `wrapModel`. */
  head?: (i: number) => boolean
  /** The width of a row's characters against the code's: less than 1 for a row in a smaller font. */
  scale?: (i: number) => number
  /** The columns between tab stops. */
  tab?: number
}

// Where Chrome 158 may break a line between two characters that are not whitespace, as the page showed it for every pair of printable ASCII characters:
// after a hyphen and after a question mark before most characters, and before an opening bracket after most punctuation; and after a hyphen before a
// letter beyond ASCII.
const AFTER_HYPHEN = new Set('"#%&\'(*+-0123456789<=>@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\^_`abcdefghijklmnopqrstuvwxyz{|~')
const AFTER_QUESTION = new Set('#$%&(*+-0123456789<=>@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\^_`abcdefghijklmnopqrstuvwxyz{|~')
const BEFORE_OPENING = new Set('!"#%&)*+,.:;=>\\]|}~')
const OPENING = new Set('(<[{')

function breaksBetween(previous: string, next: string): boolean {
  if (previous === '-') return AFTER_HYPHEN.has(next) || (next.codePointAt(0)! > 0x7f && /\p{L}/u.test(next))
  if (previous === '?') return AFTER_QUESTION.has(next)
  return OPENING.has(next) && BEFORE_OPENING.has(previous)
}

/**
 * The pieces that the page may break each line between, made once for the whole file: for each line, the columns of a word and of the whitespace after
 * it, in turn; a line that starts with whitespace starts with a word of no columns. A word ends at a space or a tab, and between two characters where
 * Chrome may break too, such as after a hyphen or before an opening bracket. A tab takes the columns to its next stop, a wide character two and a
 * combining mark none, each times the row's `scale`. Row `i`'s pieces are those from `pieces[starts[i]]` up to, and not including, `pieces[starts[i + 1]]`;
 * a head row has none, and is marked in `heads`.
 */
export function wrapPieces(lines: readonly string[], rows: WrapRows = {}): { pieces: Float64Array; starts: Uint32Array; heads: Uint8Array } {
  const { head = () => false, scale = () => 1, tab = 4 } = rows
  const pieces: number[] = []
  const starts = new Uint32Array(lines.length + 1)
  const heads = new Uint8Array(lines.length)
  for (let i = 0; i < lines.length; i++) {
    starts[i] = pieces.length
    if (head(i)) {
      heads[i] = 1
      continue
    }
    const times = scale(i)
    let column = 0
    let word = 0
    let space = 0
    let previous = ''
    for (const character of lines[i]) {
      const white = character === ' ' || character === '\t'
      const width = character === '\t' ? tab - (column % tab) : columnsOf(character.codePointAt(0)!)
      // A word ends where whitespace has followed it, and between two characters where Chrome may break: the page may break the line there.
      if ((!white && space > 0) || (!white && word > 0 && space === 0 && breaksBetween(previous, character))) {
        pieces.push(word * times, space * times)
        word = 0
        space = 0
      }
      if (white) space += width
      else word += width
      column += width
      previous = character
    }
    if (word > 0 || space > 0) pieces.push(word * times, space * times)
  }
  starts[lines.length] = pieces.length
  return { pieces: Float64Array.from(pieces), starts, heads }
}

/**
 * Where each row starts when the rows wrap: the visual lines of the rows before it, as prefix sums. A row's first line has `columns`, and each of its
 * continuation lines `columns` less its hang (its indent, capped at `HANG_CAP`, plus `HANG_EXTRA`), and at least one. A row is laid out as the page
 * lays out text that wraps at spaces: a word goes on the line if it fits, else on the next one, and a word longer than a whole line is broken inside;
 * whitespace at the end of a line takes no room of the next. A row with no pieces takes one line, and a head row `headLines`, the height of a file's
 * header in lines. `prefix[i]` is the visual lines of the first `i` rows, so row `n`, counted from 1, starts at `prefix[n - 1]` and the rows end at `prefix[rows]`.
 */
export function wrapModel(wrap: { pieces: ArrayLike<number>; starts: ArrayLike<number>; heads?: ArrayLike<number> }, indents: ArrayLike<number>, columns: number, headLines = 1): Float64Array {
  const rows = wrap.starts.length - 1
  const prefix = new Float64Array(rows + 1)
  const first = Math.max(1, Math.floor(columns))
  for (let i = 0; i < rows; i++) {
    if (wrap.heads?.[i]) {
      prefix[i + 1] = prefix[i] + headLines
      continue
    }
    const rest = Math.max(1, first - (Math.min(indents[i] ?? 0, HANG_CAP) + HANG_EXTRA))
    let lines = 1
    let room = first
    let at = 0
    for (let p = wrap.starts[i]; p < wrap.starts[i + 1]; p += 2) {
      let word = wrap.pieces[p]
      if (word > 0 && at + word > room) {
        if (at > 0) {
          lines++
          room = rest
          at = 0
        }
        while (word > room) {
          word -= room
          lines++
          room = rest
        }
      }
      at += word + wrap.pieces[p + 1]
    }
    prefix[i + 1] = prefix[i] + lines
  }
  return prefix
}

/**
 * The place of lines `start` to `end` on the ruler, as fractions of its height from its top: by visual lines when the rows wrap (`prefix` from
 * `wrapModel`), else by lines, every row one line.
 */
export function rulerPlace(start: number, end: number, total: number, prefix: ArrayLike<number> | null = null): { top: number; height: number } {
  if (prefix && prefix.length === total + 1 && prefix[total] > 0) {
    const all = prefix[total]
    return { top: prefix[start - 1] / all, height: (prefix[end] - prefix[start - 1]) / all }
  }
  return { top: (start - 1) / total, height: (end - start + 1) / total }
}

/**
 * Whether a file opens with its long lines wrapped: when the reviewer wants it, unless the file has a line that is too long to colour. One such line
 * wrapped would be many screens high, and its comments' cards as far below its number; the limit is the colouring's, so that the page says one thing
 * about lines of that size.
 */
export function opensWrapped(lines: readonly string[], wanted: boolean): boolean {
  return wanted && !lines.some(isTooLongToHighlight)
}

/** The text of each row as it wraps and as the colouring reads it: a diff's code without its sign, and the lines of any other file as they are. */
export function wrapTexts(lines: readonly string[], diff: { rows: readonly { kind: RowKind }[] } | null): readonly string[] {
  return diff ? lines.map((text, i) => bodyOf(text, diff.rows[i]?.kind ?? 'context')) : lines
}

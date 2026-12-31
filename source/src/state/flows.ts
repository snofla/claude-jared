import type { AnyReview, Draft, SourceFile } from '../types'
import { COPY } from '../lib/copy'
import { setHashOf } from '../lib/hash'
import type { Platform, Picked } from '../lib/platform'
import type { FragmentRead } from '../lib/fragment-link'
import { hasUnsubmittedChanges, identityOf, planOpen, writingCount } from '../lib/review'
import { MAX_BYTES, MAX_SET_BYTES, buildSource, prepareSource, tooBig } from '../lib/source'
import { MAX_SCANNED, MAX_SET_FILES, planPicked, type SetPlan } from '../lib/set-pick'
import { formatBytes } from '../lib/util'
import type { Action, AppState } from './reducer'

/**
 * What the interface does with the places it runs in: open a file and ask about replacing a review, go back to a kept one,
 * leave a file. Each flow takes the platform, so that a test runs it on `memoryPlatform` and a tab runs it on `browserPlatform`; none of them calls
 * a browser API, and none of them dispatches: they say what to dispatch, and the interface does it.
 */

/** What came of asking to open a file. */
export type OpenOutcome =
  /**
   * Open it: dispatch the action. The file is the one that the page will hold, with the language of its kept review; `null` for a set of files,
   * which the page builds itself. `note` is what to tell the reviewer once it is open, such as which files of a pick were left out.
   */
  | { kind: 'opened'; action: Action; file: SourceFile | null; note?: string }
  /** The file that is open already: nothing changes. */
  | { kind: 'same' }
  /** The reviewer chose to keep what is open. */
  | { kind: 'declined' }
  /** The file cannot be opened, and why. */
  | { kind: 'refused'; error: string }

/** What a flow needs to know of the page: the review that is open, and the comment being written. */
export interface OpenSession {
  review: AnyReview | null
  draft: Draft | null
  /** The comments being written in other commits of a set, put aside with them. */
  aside?: Readonly<Record<string, Draft>>
}

/** Remember that the file is the one that is open, which the start page lists first. Its text is not kept. */
export function keepOpen(platform: Platform, file: SourceFile): void {
  platform.reviews.setLast(file.hash)
}

/** What is open, as far as keeping its review goes: the file (for a set, the one that stands for it), its review, and the files of a set. */
export type KeptOpen = Pick<AppState, 'file' | 'review' | 'set'>

/**
 * Keep the review of what is open, as the page does once it has drawn a change: a review of one file as it is, and a set whole the first time, with the
 * record of its files, and then its review alone. `keptSet` is the hash of the set that is kept whole already, and what comes back is the hash of the one that is kept
 * whole now; with nothing open, nothing is kept and none is.
 */
export function keepReview(platform: Platform, open: KeptOpen, keptSet: string | null): string | null {
  const { file, review, set } = open
  if (!review || !file) return null
  if (review.version === 1) platform.reviews.saveReview(review)
  else if (set) {
    if (keptSet === file.hash) platform.reviews.saveSetReview(review)
    else {
      platform.reviews.saveSet(review)
      platform.reviews.setLast(file.hash)
      return file.hash
    }
  }
  return keptSet
}

/**
 * Keep the review that a request takes the page away from, before the page adopts what comes next. The page keeps a review once it has drawn a change,
 * and a script can send a change and a `close`, or an `open` of another file, at once: the two are drawn together, after the file is left, and the change
 * would never be kept. `next` is the file that the request leaves open; when it is the one that is open, nothing is left and nothing is kept here.
 * `keptSet` as for `keepReview`.
 */
export function keepBeforeLeaving(platform: Platform, left: KeptOpen, next: SourceFile | null, keptSet: string | null): string | null {
  return next?.hash === left.file?.hash ? keptSet : keepReview(platform, left, keptSet)
}

/**
 * Put back the entry of the open review when another tab has written the list without it, while the review itself is still kept: a tab may write the list
 * before an entry that another tab has just written reaches it, so two tabs can each leave out the other's new entry. The entry is made from the review as it
 * is kept, which another tab with the same review open may have changed since. A review that is no longer kept was forgotten, or forgotten to make room, and
 * stays out.
 */
export function listOpenAgain(platform: Platform, open: KeptOpen): void {
  const { file, review } = open
  if (!review || !file || platform.reviews.recent().some((entry) => entry.hash === file.hash)) return
  const kept = review.version === 1 ? platform.reviews.review(file.hash) : platform.reviews.setReview(file.hash)
  if (kept?.version === 1) platform.reviews.saveReview(kept)
  else if (kept) platform.reviews.saveSetReview(kept)
}

/** Remember that no file is open. */
export function closeFile(platform: Platform): void {
  platform.reviews.setLast(null)
}

/** Whether giving the review up needs a question first: there is something to lose: saved comments, an overall summary or a comment being written. An empty review is given up at once. */
export function mustAskBeforeCancel(session: OpenSession): boolean {
  return (session.review?.comments.length ?? 0) > 0 || (session.review?.summary.trim() ?? '') !== '' || writingCount(session.draft, session.aside) > 0
}

/**
 * Whether this page load brings a file to open: the receiver of its address, or a link or a boot script whose first request is an `open`. Such a load tells of the
 * review that the last visit left behind; any other load shows the start page, with that review first. The link in the address goes before the boot script, as the
 * page follows them.
 */
export function loadOpensFile(fragment: FragmentRead | null, boot: FragmentRead | null, host: string | null): boolean {
  if (host !== null) return true
  const link = fragment ?? boot
  return link !== null && link.ok && (link.messages[0] as { type?: unknown }).type === 'open'
}

/** What a load that opens a file leaves behind and has to tell of: the last review, when it has comments that have not left the page; `null` when there is none. */
export function leftBehind(platform: Platform): { name: string; hash: string; comments: number; changedSince: boolean } | null {
  const hash = platform.reviews.lastHash()
  const review = hash ? (platform.reviews.review(hash) ?? platform.reviews.setReview(hash)) : null
  if (!review || review.comments.length === 0 || !hasUnsubmittedChanges(review)) return null
  return { ...identityOf(review), comments: review.comments.length, changedSince: review.submittedAt !== null }
}

/** Give a review up: forget the file and its review, as Forget does on the start page, and remember that no file is open. */
export function cancelReview(platform: Platform, hash: string): void {
  platform.reviews.forget(hash)
  closeFile(platform)
}

/** The file, kept, with the review that was kept for it (a file that was reviewed before comes back as it was, language included). */
function open(platform: Platform, incoming: SourceFile): Extract<OpenOutcome, { kind: 'opened' }> {
  const stored = platform.reviews.review(incoming.hash)
  const file = stored ? { ...incoming, language: stored.file.language } : incoming
  keepOpen(platform, file)
  return { kind: 'opened', file, action: { type: 'open', name: file.name, text: file.content, review: stored, now: platform.environment.now() } }
}

/** Open a file over what is open: nothing for the file that is open, and a question when something would be lost (saved comments, or a comment being written). */
export function openFile(platform: Platform, session: OpenSession, incoming: SourceFile): OpenOutcome {
  const plan = planOpen(session.review, session.draft, incoming, session.aside)
  if (plan.kind === 'ignore') return { kind: 'same' }
  if (plan.kind === 'ask' && !platform.prompts.confirm(plan.message)) return { kind: 'declined' }
  return open(platform, incoming)
}

/** Open what was picked or dropped. The question comes after the read, so that a file that is refused never asks to replace anything. */
export async function openPicked(platform: Platform, session: OpenSession, picked: Picked): Promise<OpenOutcome> {
  const read = await platform.input.read(picked)
  return read.ok ? openFile(platform, session, read.file) : { kind: 'refused', error: read.error }
}

/** Open a file that arrived as text, such as the one that a receiver holds. */
export function openText(platform: Platform, session: OpenSession, name: string, text: string): OpenOutcome {
  const prepared = prepareSource(name, text)
  return prepared.ok ? openFile(platform, session, prepared.file) : { kind: 'refused', error: prepared.error }
}

/** What to tell the reviewer of a pick that opens none: the reason, and what was left out. */
function refusal(plan: Extract<SetPlan, { kind: 'refused' }>): string {
  const reason =
    plan.reason === 'nothing'
      ? COPY.setNothing
      : plan.reason === 'folder'
        ? COPY.setFolderNotRead
        : plan.reason === 'too-many'
          ? COPY.setTooMany(plan.count, MAX_SET_FILES)
          : plan.reason === 'too-many-found'
            ? COPY.setTooManyFound(MAX_SCANNED, MAX_SET_FILES)
            : COPY.setTooBigTogether(formatBytes(MAX_SET_BYTES))
  return plan.leftOut.length > 0 ? `${reason} ${COPY.setLeftOut(plan.leftOut, formatBytes(MAX_BYTES))}` : reason
}

/**
 * Open what was picked or dropped when it may be several files or a folder. One file is opened exactly as `openPicked` opens it, with the same
 * words when it is refused. Several are a set when two or more are text: in path order, what is left out is said, and nothing is opened of a pick
 * that is too much, which is not cut to size. The question about replacing a review comes after the read, as for a file.
 */
export async function openPickedMany(platform: Platform, session: OpenSession, picked: Picked): Promise<OpenOutcome> {
  const read = await platform.input.readMany(picked)
  if (read.files.length === 1 && read.unread === 0 && !read.unreadFolders?.length) {
    const only = read.files[0]
    if (only.text === null) return { kind: 'refused', error: only.size > MAX_BYTES ? tooBig(only.name, only.size) : COPY.couldNotRead(only.name) }
    return openText(platform, session, only.name, only.text)
  }
  const plan = planPicked(read)
  if (plan.kind === 'refused') return { kind: 'refused', error: refusal(plan) }
  const note = plan.leftOut.length > 0 ? COPY.setLeftOut(plan.leftOut, formatBytes(MAX_BYTES)) : undefined
  if (plan.kind === 'one') {
    const outcome = openText(platform, session, plan.file.name, plan.file.text)
    return outcome.kind === 'opened' ? { ...outcome, note } : outcome
  }
  // The set stands for its files in the one question and the one comparison that a file would: its name says how many there are, its hash is the set's.
  const incoming = { name: COPY.fileCount(plan.files.length), hash: setHashOf(plan.files.map((f) => buildSource(f.name, f.text))) }
  const ask = planOpen(session.review, session.draft, incoming, session.aside)
  if (ask.kind === 'ignore') return { kind: 'same' }
  if (ask.kind === 'ask' && !platform.prompts.confirm(ask.message)) return { kind: 'declined' }
  // The same files again bring back the review that was kept for them, as the same file does: the page keeps a set on its own, so nothing is saved here.
  return { kind: 'opened', file: null, note, action: { type: 'openSet', files: plan.files, review: platform.reviews.setReview(incoming.hash), now: platform.environment.now() } }
}

/**
 * What going on with a kept review needs, since its text is not kept: its file, or each file of a set, given again. `name` and `names` are the names that
 * the review was opened with, which may be paths; `accept` is the extension of the one file, for the dialog to offer files of it. `commits` says that the
 * texts are the changes of commits, which the helper names for their hashes and keeps for an hour only: Claude opens them again.
 */
export type KeptAsk =
  | { kind: 'file'; hash: string; name: string; accept: string | null; commits: boolean }
  | { kind: 'set'; hash: string; names: string[]; commits: boolean }

/** The name of a file without its folders. */
const baseName = (name: string): string => name.slice(name.lastIndexOf('/') + 1)
/** The extension of a name, with its dot, or `null` when it has none. */
function extensionOf(name: string): string | null {
  const base = baseName(name)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot) : null
}
/** Whether a file is the change of a commit as the helper writes it: a diff named for the first 12 characters of the commit's hash. */
const isCommit = (file: { name: string; language: string }): boolean => file.language === 'diff' && /^[0-9a-f]{12}\.diff$/.test(baseName(file.name))

/** What to ask for to go on with a kept review of a file or of a set of files; when its review is not there any more it is forgotten, and that is said. */
export function openRecent(platform: Platform, hash: string): { kind: 'ask'; ask: KeptAsk } | { kind: 'gone' } {
  const review = platform.reviews.review(hash)
  if (review) {
    const { name } = review.file
    return { kind: 'ask', ask: { kind: 'file', hash, name, accept: extensionOf(name), commits: isCommit(review.file) } }
  }
  const set = platform.reviews.setReview(hash)
  if (set) return { kind: 'ask', ask: { kind: 'set', hash, names: set.files.map((file) => file.name), commits: set.files.every(isCommit) } }
  platform.reviews.forget(hash)
  return { kind: 'gone' }
}

/** What came of giving the files of a kept review: it opens, or what was given is another version, or for a set which files are still needed and which are other versions. */
export type KeptOutcome = OpenOutcome | { kind: 'gone' } | { kind: 'other'; picked: string } | { kind: 'missing'; needed: string[]; other: string[] }

/**
 * Go on with a kept review with the files that the reviewer gave for it. A file is the one that was reviewed when its text, under the name that the review was
 * opened with, has the review's hash, whatever its own name is; so a file chosen from its folder goes on with a review that was opened with its path. A set opens
 * only when each of its files is given, found by its text in the same way; a file that is not found is another version when a file of its name was given, and
 * still needed when none was. `picked` is what the dialog gave: one file for a file, and all of them for a set.
 */
export async function continueKept(platform: Platform, session: OpenSession, ask: KeptAsk, picked: Picked): Promise<KeptOutcome> {
  if (ask.kind === 'file') {
    const read = await platform.input.read(picked)
    if (!read.ok) return { kind: 'refused', error: read.error }
    const file = buildSource(ask.name, read.file.content)
    return file.hash === ask.hash ? openFile(platform, session, file) : { kind: 'other', picked: read.file.name }
  }
  const review = platform.reviews.setReview(ask.hash)
  if (!review) {
    platform.reviews.forget(ask.hash)
    return { kind: 'gone' }
  }
  const read = await platform.input.readMany(picked)
  const texts = read.files.flatMap((file) => (file.text === null ? [] : [{ name: file.name, text: file.text }]))
  const needed: string[] = []
  const other: string[] = []
  const files = review.files.map((kept) => {
    const found = texts.find((t) => buildSource(kept.name, t.text).hash === kept.hash)
    if (!found) (texts.some((t) => baseName(t.name) === baseName(kept.name)) ? other : needed).push(kept.name)
    return { name: kept.name, text: found?.text ?? '' }
  })
  if (needed.length > 0 || other.length > 0) return { kind: 'missing', needed, other }
  const plan = planOpen(session.review, session.draft, { name: COPY.fileCount(files.length), hash: ask.hash }, session.aside)
  if (plan.kind === 'ignore') return { kind: 'same' }
  if (plan.kind === 'ask' && !platform.prompts.confirm(plan.message)) return { kind: 'declined' }
  platform.reviews.setLast(ask.hash)
  return { kind: 'opened', file: null, action: { type: 'openSet', files, review, now: platform.environment.now() } }
}

/** Whether to go on with something that would throw away the comment being written: no question when there is no comment. */
export function mayDiscard(platform: Platform, draft: Draft | null, aside: Readonly<Record<string, Draft>> = {}): boolean {
  const writing = writingCount(draft, aside)
  return writing === 0 || platform.prompts.confirm(writing === 1 ? COPY.discardComment : COPY.discardWritten(writing))
}

/** What to ask the reviewer when a link asks to replace the file and the page declined: what the replacing would lose, or the page's own words. */
export function replaceQuestion(session: OpenSession, name: string, text: string, declined: string): string {
  const prepared = prepareSource(name, text)
  const plan = prepared.ok ? planOpen(session.review, session.draft, prepared.file, session.aside) : null
  return plan?.kind === 'ask' ? plan.message : declined
}

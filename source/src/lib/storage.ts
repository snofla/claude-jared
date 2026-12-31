import type { Review, SetReview } from '../types'
import { setHashOf } from './hash'
import { parseSetReview } from './review'
import { layoutRecord, parseLayoutRecord, usualLayout, type Layout } from './settings'
import { parseTheme, THEME_KEY, type Theme } from './theme'

/**
 * Persistence is plain localStorage, keyed by a hash of the file name + content. The page keeps the reviews, never the text of a file:
 *
 *   jared:list           [{ hash, name, ... }]   the reviews that are kept, most recently used first
 *   jared:index          [{ hash, name, ... }]   the same list as earlier versions keep it, each entry with the texts of its files under
 *                        jared:src:<hash> ({ name, content }). An earlier version lists an entry only while its texts are kept, and makes room
 *                        by forgetting the entries at the end of this list. So this page writes no entry here, and moves each entry that an
 *                        earlier version wrote into its own list before it removes the texts: at its load, and when another tab writes one
 *   jared:last           hash of the file or the set that was open last, which the start page lists first
 *   jared:review:<hash>  Review                  small; rewritten on every change
 *   jared:set:<hash>     { files: [{ id, name, hash }] }   a review of several files: the hash is the set's (`setHashOf`), and the
 *                        review is `jared:review:<hash>` as a version-2 review
 *   jared:theme          'system' | 'light' | 'dark'   the colour scheme the reviewer chose
 *   jared:layout         { v, files, comments }   the widths of the list of files and of the comments panel, and the list's mode and whether the
 *                        panel is open, when the reviewer chose them: the page's own copy of what the service keeps for every window (`settings.ts`)
 *
 * Splitting source from review keeps the frequent writes tiny.
 */

const LIST = 'jared:list'
const INDEX = 'jared:index'
const LAST = 'jared:last'
const SRC = 'jared:src:'
const srcKey = (hash: string) => `${SRC}${hash}`
const reviewKey = (hash: string) => `jared:review:${hash}`
const viewedKey = (hash: string) => `jared:viewed:${hash}`
const setKey = (hash: string) => `jared:set:${hash}`

export interface RecentEntry {
  hash: string
  name: string
  lineCount: number
  comments: number
  updatedAt: string
  submittedAt: string | null
  /** For a review of several files only: how many, and the names of the first three in the review's order. The hash is then the set's. */
  files?: number
  names?: string[]
}

/** The files of a review of several files as they are kept: the ids and the hashes, in the review's order. */
interface SetRecord {
  files: Array<{ id: string; name: string; hash: string }>
}

/** Whether the last attempt to persist failed (quota or blocked storage), observable from React. */
let recordFailed = false
let reviewFailed = false
const listeners = new Set<() => void>()

function report(kind: 'record' | 'review', ok: boolean): boolean {
  const before = recordFailed || reviewFailed
  if (kind === 'record') recordFailed = !ok
  else reviewFailed = !ok
  if (before !== (recordFailed || reviewFailed)) listeners.forEach((notify) => notify())
  return ok
}

export function subscribeStorageStatus(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const storageFailed = (): boolean => recordFailed || reviewFailed

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? null : (JSON.parse(raw) as T)
  } catch {
    return null
  }
}

function readEntries(key: string): RecentEntry[] {
  const entries = read<RecentEntry[]>(key)
  return Array.isArray(entries) ? entries.filter((entry) => !!entry && typeof entry.hash === 'string') : []
}

/**
 * The two lists as one, the page's own first: an entry that only the list of an earlier version has goes where its time puts it, and an entry
 * that both have is the one that changed last, in the place of the page's own.
 */
function merged(list: readonly RecentEntry[], index: readonly RecentEntry[]): RecentEntry[] {
  const out = [...list]
  for (const entry of index) {
    const at = out.findIndex((e) => e.hash === entry.hash)
    if (at !== -1) {
      if (entry.updatedAt > out[at].updatedAt) out[at] = entry
      continue
    }
    const later = out.findIndex((e) => e.updatedAt < entry.updatedAt)
    out.splice(later === -1 ? out.length : later, 0, entry)
  }
  return out
}

/** The hashes of the texts that the entries of an earlier version's list need, for that version to list them. */
function textsOfIndex(): Set<string> {
  const hashes = new Set<string>()
  for (const entry of readEntries(INDEX)) {
    if (entry.files === undefined) hashes.add(entry.hash)
    else for (const file of readSet(entry.hash)?.files ?? []) hashes.add(file.hash)
  }
  return hashes
}

/** The keys of the texts that are kept, which only an earlier version writes. */
function textKeys(): string[] {
  return keysOf(SRC)
}

/** The keys of the store that begin with `prefix`. */
function keysOf(prefix: string): string[] {
  const keys: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) keys.push(key)
    }
  } catch {
    /* storage unavailable */
  }
  return keys
}

/**
 * Remove the texts of files that an earlier version kept, moving the entries of its list into the page's own before their texts go, so that no entry
 * is ever in that list without its texts. The texts that no entry needs go first, which makes room for the move, and then those of the entries moved;
 * an entry that cannot be moved keeps its texts. Whether a text was removed.
 */
export function removeTexts(): boolean {
  const removed = removeUnneeded()
  moveIndex()
  return removeUnneeded() || removed
}

/** Remove each text that no entry of an earlier version's list needs. Whether one was removed. */
function removeUnneeded(): boolean {
  const needed = textsOfIndex()
  let removed = false
  for (const key of textKeys())
    if (!needed.has(key.slice(SRC.length))) {
      remove(key)
      removed = true
    }
  return removed
}

/**
 * Move the entries of an earlier version's list into the page's own: the whole list at once when there is room for it, and otherwise one entry at a
 * time, each taken out of that list before it is put into the page's own, so that a step needs about as much room as it frees. An entry that still
 * does not fit goes back, and it and those after it stay in the earlier list.
 */
function moveIndex(): void {
  const index = readEntries(INDEX)
  if (index.length === 0) return
  try {
    localStorage.setItem(LIST, JSON.stringify(merged(readEntries(LIST), index)))
    localStorage.removeItem(INDEX)
    return
  } catch {
    // no room for the whole list: one entry at a time
  }
  for (const entry of index) {
    let before: string | null = null
    try {
      before = localStorage.getItem(INDEX)
      const rest = readEntries(INDEX).filter((e) => e.hash !== entry.hash)
      if (rest.length > 0) localStorage.setItem(INDEX, JSON.stringify(rest))
      else localStorage.removeItem(INDEX)
      localStorage.setItem(LIST, JSON.stringify(merged(readEntries(LIST), [entry])))
    } catch {
      try {
        if (before !== null) localStorage.setItem(INDEX, before)
      } catch {
        /* storage unavailable */
      }
      return
    }
  }
}

function remove(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* storage unavailable */
  }
}

/**
 * Write; if the quota is hit, remove the texts that an earlier version kept, then forget the least recently used other reviews, and retry. `value`
 * gives what to write and is called again for each try, since making room changes the lists that it reads.
 */
function write(key: string, value: () => unknown, keepHash: string): boolean {
  // A review is tried once: when forgetting it cannot take it out of the list (the store takes no write at all), it would come up again for ever.
  const tried = new Set<string>()
  let texts = true
  for (;;) {
    const json = JSON.stringify(value())
    try {
      localStorage.setItem(key, json)
      return true
    } catch {
      if (texts) {
        texts = false
        if (removeTexts()) continue
      }
      const victim = listRecent()
        .reverse()
        .find((entry) => entry.hash !== keepHash && !tried.has(entry.hash))
      if (!victim) return false
      tried.add(victim.hash)
      forget(victim.hash)
    }
  }
}

export function saveReview(review: Review): boolean {
  const { hash, name, lineCount } = review.file
  const entry: RecentEntry = {
    hash,
    name,
    lineCount,
    comments: review.comments.length,
    updatedAt: review.updatedAt,
    submittedAt: review.submittedAt,
  }
  return report('review', write(reviewKey(hash), () => review, hash) && write(LIST, () => [entry, ...readEntries(LIST).filter((e) => e.hash !== hash)], hash))
}

function setEntry(setHash: string, review: SetReview): RecentEntry {
  return {
    hash: setHash,
    name: review.files[0].name,
    lineCount: review.files.reduce((total, file) => total + file.lineCount, 0),
    comments: review.comments.length,
    updatedAt: review.updatedAt,
    submittedAt: review.submittedAt,
    files: review.files.length,
    names: review.files.slice(0, 3).map((file) => file.name),
  }
}

/** Keep a review of several files: the record of which files the set has and their ids, and the review. */
export function saveSet(review: SetReview): boolean {
  const setHash = setHashOf(review.files)
  const record: SetRecord = { files: review.files.map(({ id, name, hash }) => ({ id, name, hash })) }
  // The review and its entry go first, since the sweep of another tab removes a record that has no review.
  const saved = saveSetReview(review)
  report('record', write(setKey(setHash), () => record, setHash))
  return saved
}

/** Keep the review of a set again after a change; the record is kept already. */
export function saveSetReview(review: SetReview): boolean {
  const setHash = setHashOf(review.files)
  const entry = setEntry(setHash, review)
  return report('review', write(reviewKey(setHash), () => review, setHash) && write(LIST, () => [entry, ...readEntries(LIST).filter((e) => e.hash !== setHash)], setHash))
}

/** The review of the set with this hash, if it is kept and is a review of version 2. */
export function loadSetReview(setHash: string): SetReview | null {
  return parseSetReview(read<unknown>(reviewKey(setHash)))
}

function isReview(value: unknown): value is Review {
  const r = value as Review | null
  return !!r && r.version === 1 && Array.isArray(r.comments) && typeof r.file?.hash === 'string'
}

export function loadReview(hash: string): Review | null {
  const review = read<Review>(reviewKey(hash))
  return isReview(review) ? review : null
}

/** The colour scheme the reviewer chose, or `system` when none is stored or the storage cannot be read. */
export function loadTheme(): Theme {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY))
  } catch {
    return 'system'
  }
}

export function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* storage unavailable: the choice holds until the page is closed */
  }
}

/** The key of the layout that the reviewer kept: `{ v, files, comments }`, the page's own copy. */
export const LAYOUT_KEY = 'jared:layout'

/** The layout that the reviewer kept, or the usual one when none is stored, it is not right or the storage cannot be read. */
export function loadLayout(): Layout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    return raw === null ? usualLayout() : parseLayoutRecord(JSON.parse(raw))
  } catch {
    return usualLayout()
  }
}

/** Keeps the layout: silent when the storage is blocked or full, since a layout that was not kept is no lost review, and it does not set the flag of a failure that the reviews do. */
export function saveLayout(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layoutRecord(layout)))
  } catch {
    /* storage unavailable: the layout holds until the page is closed */
  }
}

/** The key of whether the reviewer wraps long lines: `true` when on, and no key when off. */
export const WRAP_KEY = 'jared:wrap'

/** Whether the reviewer wraps long lines: off when the key holds anything but `true`, or the storage cannot be read. */
export function loadWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_KEY) === 'true'
  } catch {
    return false
  }
}

/** Keeps whether long lines are wrapped: the key when on, none when off; silent when the storage is blocked or full, as the layout is. */
export function saveWrap(wrap: boolean): void {
  try {
    if (wrap) localStorage.setItem(WRAP_KEY, 'true')
    else localStorage.removeItem(WRAP_KEY)
  } catch {
    /* storage unavailable: the choice holds until the page is closed */
  }
}

/** Forgets the layout that was kept. The colour scheme is its own key and stays. */
export function clearLayout(): void {
  try {
    localStorage.removeItem(LAYOUT_KEY)
  } catch {
    /* storage unavailable: nothing was kept */
  }
}

export function setLast(hash: string | null): void {
  if (hash === null) remove(LAST)
  else
    try {
      localStorage.setItem(LAST, hash)
    } catch {
      /* storage unavailable */
    }
}

/** The hash of the file or the set that was open last, or `null` when none was or the storage cannot be read. */
export function loadLastHash(): string | null {
  try {
    return localStorage.getItem(LAST)
  } catch {
    return null
  }
}

/** The files of a review that the reviewer has marked as viewed, by the ids that name them. Not part of the review: they are the reviewer's own place in it. */
export function loadViewed(hash: string): string[] {
  const ids = read<unknown>(viewedKey(hash))
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

export function saveViewed(hash: string, ids: readonly string[]): void {
  if (ids.length === 0) return remove(viewedKey(hash))
  try {
    localStorage.setItem(viewedKey(hash), JSON.stringify(ids))
  } catch {
    /* storage unavailable or full: the marks are lost, which costs the reviewer a few clicks and nothing else */
  }
}

/** The reviews that are kept, most recently used first: the page's own list, with what an earlier version has listed since. */
export function listRecent(): RecentEntry[] {
  return merged(readEntries(LIST), readEntries(INDEX))
}

/** The record of a set, if it is one: a list of entries. What is in an entry is compared with the review's before it is used, so it is not checked here. */
function readSet(hash: string): SetRecord | null {
  const record = read<SetRecord>(setKey(hash))
  return !!record && Array.isArray(record.files) && record.files.every((file) => !!file) ? record : null
}

function dropFrom(key: string, hash: string): void {
  const entries = readEntries(key)
  if (!entries.some((e) => e.hash === hash)) return
  try {
    localStorage.setItem(key, JSON.stringify(entries.filter((e) => e.hash !== hash)))
  } catch {
    /* storage unavailable */
  }
}

/**
 * Forget a review of a file, or of several files (by the hash of the set): the review, its viewed marks, its place in both lists and the texts that an
 * earlier version kept for it, unless an entry of that version's list still needs them.
 */
export function forget(hash: string): void {
  const files = readSet(hash)?.files ?? [{ id: 'f1', name: '', hash }]
  remove(setKey(hash))
  remove(reviewKey(hash))
  remove(viewedKey(hash))
  dropFrom(LIST, hash)
  dropFrom(INDEX, hash)
  const needed = textsOfIndex()
  for (const file of files) if (!needed.has(file.hash)) remove(srcKey(file.hash))
}

/** How long the sweep leaves a review that no list names: a week, time for a tab that has it open to list it again, or for its files to be opened again, which lists it too. */
export const ORPHAN_GRACE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Remove what no list names, at a load: a review that is in neither this version's list nor an earlier one's, with the record of its set and its viewed marks,
 * once it has not changed for a week (`ORPHAN_GRACE_MS`), so that a review that a tab has written and not yet listed, or that another tab's list left out,
 * stays; and a record or marks with no review. A review whose time cannot be read stays. `now` is the time of the load, in milliseconds. Says whether anything
 * was removed.
 */
export function sweepOrphans(now: number): boolean {
  const listed = new Set([...readEntries(LIST), ...readEntries(INDEX)].map((entry) => entry.hash))
  const hashes = new Set<string>()
  for (const prefix of ['jared:review:', 'jared:set:', 'jared:viewed:']) for (const key of keysOf(prefix)) hashes.add(key.slice(prefix.length))
  let removed = false
  for (const hash of hashes) {
    if (listed.has(hash)) continue
    const review = read<{ updatedAt?: unknown }>(reviewKey(hash))
    if (review && !(now - Date.parse(String(review.updatedAt)) >= ORPHAN_GRACE_MS)) continue
    remove(setKey(hash))
    remove(reviewKey(hash))
    remove(viewedKey(hash))
    removed = true
  }
  return removed
}

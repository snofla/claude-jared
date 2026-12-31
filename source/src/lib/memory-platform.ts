import type { Review, SetReview } from '../types.ts'
import { setHashOf } from './hash.ts'
import type { Platform } from './platform.ts'
import { prepareSource } from './source.ts'
import { usualLayout, type Layout } from './settings.ts'
import { createSettingsService } from './settings-service.ts'
import type { SettingsRemote } from './settings-remote.ts'
import type { RecentEntry } from './storage.ts'
import { parseTheme, type Theme } from './theme.ts'

/** What `memoryPlatform` takes as a picked file: a name and its text. */
export interface MemoryPicked {
  name: string
  text: string
}

/** What `fields.edit` takes as a field: its text and selection, which an edit changes. */
export interface MemoryField {
  value: string
  selectionStart: number
  selectionEnd: number
}

/** What it takes as a pick of several files, or a drop of them: the files, and how many more were seen and not read. */
export interface MemoryPickedMany {
  files: MemoryPicked[]
  unread?: number
  /** The folders of the pick that the browser would not read, as `ReadMany` has them. */
  unreadFolders?: string[]
}

export interface MemoryPlatformOptions {
  /** The answers to `prompts.confirm`, one for each question, in order; a question after the last answer is answered yes. */
  answers?: boolean[]
  /** Whether the store is full: saving then fails, and `reviews.failed()` says so. */
  full?: boolean
  /** Whether the clipboard works. Default true. */
  clipboard?: boolean
  /** The time at which the clock starts, as an ISO 8601 string. Each call of `now()` is one second later. */
  start?: string
  /** The place that keeps the settings for every window, and the record that the page's script had of it, as a test makes them (a fake server); none by default. */
  settings?: { remote?: SettingsRemote; boot?: unknown }
}

/** A platform that keeps everything in memory and records what it was asked, for tests: the same services as a browser tab, with no browser. */
export interface MemoryPlatform extends Platform {
  /** The questions that were asked, in order. */
  asked: string[]
  downloads: Array<{ filename: string; text: string; mime: string }>
  copied: string[]
  /** The colour scheme as it was last applied. */
  applied: Theme[]
  /** Writes the list of reviews as another tab would: `change` gives the new list from the old, and the page is told, as by the browser's `storage` event. */
  otherTab(change: (entries: RecentEntry[]) => RecentEntry[]): void
}

export function memoryPlatform(options: MemoryPlatformOptions = {}): MemoryPlatform {
  const reviews = new Map<string, Review>()
  const viewed = new Map<string, string[]>()
  /** The sets that are kept, by the hash of the set: the review. */
  const sets = new Map<string, SetReview>()
  let index: RecentEntry[] = []
  let last: string | null = null
  // The page's own copy of the settings, as `localStorage` holds it in a browser, behind the same service.
  let kept: Theme = 'system'
  let keptLayout: Layout = usualLayout()
  let keptWrap = false
  const settings = createSettingsService({
    local: {
      loadTheme: () => kept,
      saveTheme: (value) => void (kept = value),
      loadLayout: () => structuredClone(keptLayout),
      saveLayout: (layout) => void (keptLayout = structuredClone(layout)),
      clearLayout: () => void (keptLayout = usualLayout()),
      loadWrap: () => keptWrap,
      saveWrap: (wrap) => void (keptWrap = wrap),
    },
    remote: options.settings?.remote ?? null,
    boot: options.settings?.boot ?? null,
  })
  let failed = false
  let ticks = 0
  let ids = 0
  const listeners = new Set<() => void>()
  const lists = new Set<() => void>()
  const answers = [...(options.answers ?? [])]
  const start = Date.parse(options.start ?? '2026-01-01T00:00:00.000Z')

  const setFailed = (value: boolean) => {
    if (failed === value) return
    failed = value
    listeners.forEach((notify) => notify())
  }
  const keep = <T>(save: () => T): void => {
    if (options.full) setFailed(true)
    else {
      save()
      setFailed(false)
    }
  }
  /** The index entry of a set, as the browser keeps it. */
  const setEntry = (setHash: string, review: SetReview): RecentEntry => ({
    hash: setHash,
    name: review.files[0].name,
    lineCount: review.files.reduce((total, file) => total + file.lineCount, 0),
    comments: review.comments.length,
    updatedAt: review.updatedAt,
    submittedAt: review.submittedAt,
    files: review.files.length,
    names: review.files.slice(0, 3).map((file) => file.name),
  })
  const storeSetReview = (review: SetReview): void => {
    const setHash = setHashOf(review.files)
    sets.set(setHash, review)
    index = [setEntry(setHash, review), ...index.filter((e) => e.hash !== setHash)]
  }

  const platform: MemoryPlatform = {
    asked: [],
    downloads: [],
    copied: [],
    applied: [],
    otherTab: (change) => {
      index = change([...index])
      lists.forEach((notify) => notify())
    },
    reviews: {
      lastHash: () => last,
      recent: () => [...index],
      review: (hash) => reviews.get(hash) ?? null,
      saveReview: (review) =>
        keep(() => {
          const { hash, name, lineCount } = review.file
          reviews.set(hash, review)
          index = [{ hash, name, lineCount, comments: review.comments.length, updatedAt: review.updatedAt, submittedAt: review.submittedAt }, ...index.filter((e) => e.hash !== hash)]
        }),
      setLast: (hash) => {
        last = hash
      },
      setReview: (setHash) => sets.get(setHash) ?? null,
      saveSet: (review) => keep(() => storeSetReview(review)),
      saveSetReview: (review) => keep(() => storeSetReview(review)),
      forget: (hash) => {
        sets.delete(hash)
        reviews.delete(hash)
        viewed.delete(hash)
        index = index.filter((entry) => entry.hash !== hash)
      },
      viewed: (hash) => viewed.get(hash) ?? [],
      setViewed: (hash, ids) => {
        viewed.set(hash, [...ids])
      },
      failed: () => failed,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      subscribeList: (listener) => {
        lists.add(listener)
        return () => {
          lists.delete(listener)
        }
      },
    },
    theme: {
      load: settings.theme.load,
      save: (value) => settings.theme.save(parseTheme(value)),
      apply: (value) => {
        platform.applied.push(value)
      },
      subscribe: settings.theme.subscribe,
    },
    layout: settings.layout,
    wrap: settings.wrap,
    input: {
      read: async (picked) => {
        const { name, text } = picked as MemoryPicked
        return prepareSource(name, text)
      },
      capture: (drop) => drop,
      readMany: async (picked) => {
        const { files, unread, unreadFolders } = picked as MemoryPickedMany
        return { unread: unread ?? 0, files: files.map(({ name, text }) => ({ name, text, size: new TextEncoder().encode(text).length })), ...(unreadFolders?.length ? { unreadFolders } : {}) }
      },
    },
    fields: {
      edit: (field, edit) => {
        const f = field as MemoryField
        f.value = f.value.slice(0, edit.from) + edit.insert + f.value.slice(edit.to)
        f.selectionStart = edit.start
        f.selectionEnd = edit.end
      },
    },
    submit: {
      download: (filename, text, mime) => {
        platform.downloads.push({ filename, text, mime })
      },
      copy: async (text) => {
        if (options.clipboard === false) return false
        platform.copied.push(text)
        return true
      },
    },
    prompts: {
      confirm: (message) => {
        platform.asked.push(message)
        return answers.shift() ?? true
      },
    },
    environment: {
      now: () => new Date(start + 1000 * ticks++).toISOString(),
      uid: () => `id-${++ids}`,
    },
  }
  return platform
}

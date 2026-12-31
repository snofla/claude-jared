import type { Review, SetReview, SourceFile } from '../types.ts'
import type { TextEdit } from './indent.ts'
import type { ReadMany } from './set-pick.ts'
import type { OpenResult } from './source.ts'
import type { RecentEntry } from './storage.ts'
import type { Layout } from './settings.ts'
import type { LayoutChange } from './settings-service.ts'
import type { Theme } from './theme.ts'

/**
 * What Jared needs from the place it runs, as small services whose arguments and results are plain data. The interface and its
 * flows (`src/state/flows.ts`) ask the platform; they call no browser API themselves, so that a tab (`browserPlatform`), a test
 * (`memoryPlatform`), and later a webview or a native application are each one platform and no change to the app. The wording of a prompt
 * belongs to the app: the platform only shows the text it is given.
 */

/** A file that the reviewer picked or dropped, as the platform that handed it over knows it. The app passes it back to `input.read` and never looks inside. */
export type Picked = unknown

/** A file and the review of it, as kept between visits. */
export interface KeptSession {
  file: SourceFile
  review: Review
}

/** The files of a review of several files and the review, as kept between visits: the files in the order of the review. */
export interface KeptSet {
  files: SourceFile[]
  review: SetReview
}

/** What is kept between visits: the reviews, the sources of the files, and which file was open last. */
export interface ReviewsService {
  /** The file that was open at the last visit, with its review. */
  last(): KeptSession | null
  /** The files that were reviewed, most recent first. */
  recent(): RecentEntry[]
  review(hash: string): Review | null
  session(hash: string): KeptSession | null
  saveSource(file: SourceFile): void
  saveReview(review: Review): void
  /** The set that was open at the last visit, with its review; `null` when the last was a single file or none. */
  lastSet(): KeptSet | null
  /** The review of the set with this hash (`setHashOf`), or `null`; for restoring it when the same files are opened again. */
  setReview(setHash: string): SetReview | null
  /** The set with this hash, with its review, when all its files are kept. */
  savedSet(setHash: string): KeptSet | null
  /** Keep the files of a set and its review; `files` are in the order of `review.files`. */
  saveSet(files: readonly SourceFile[], review: SetReview): void
  /** Keep the review of a set again after a change. */
  saveSetReview(review: SetReview): void
  /** Which file is the last one open; `null` when none is. */
  setLast(hash: string | null): void
  /** Forget a file, or a set (by its hash): its review and its place in the list. The text of a file stays while another review that is kept has it. */
  forget(hash: string): void
  /** The ids of the files of a review that the reviewer marked as viewed: their own place in the review, not part of it. */
  viewed(hash: string): string[]
  setViewed(hash: string, ids: readonly string[]): void
  /** Whether the last attempt to keep something failed (a full or blocked store); `subscribe` tells when that changes. */
  failed(): boolean
  subscribe(listener: () => void): () => void
}

export interface Platform {
  reviews: ReviewsService
  /** The reviewer's choice of colour scheme: kept, and shown. */
  theme: {
    load(): Theme
    save(theme: Theme): void
    apply(theme: Theme): void
    /**
     * Tells when a scheme comes from the place that keeps the settings for every window and is not the one the page has; a listener that subscribes when the scheme
     * has changed since the last `load` is told of it at once. Gives a way to stop listening.
     */
    subscribe(listener: (theme: Theme) => void): () => void
  }
  /**
   * The layout of the page, kept with the colour scheme in one record of settings: the widths of the list of files and of the comments panel, the list's mode and
   * whether the panel is open, when the reviewer chose them. A load gives what the page has at once; a save is a change to one panel, merged into what is kept
   * and not waited for (a failure is silent: the page keeps its state); `clear` is *Reset layout*; `subscribe` tells of a layout that comes later from the place
   * that keeps it, and a listener that subscribes when the layout has changed since the last `load` is told of it at once.
   */
  layout: {
    load(): Layout
    save(change: LayoutChange): void
    clear(): void
    subscribe(listener: (layout: Layout) => void): () => void
  }
  /**
   * Whether long lines are wrapped, kept in the same record of settings: off unless the reviewer chose; `subscribe` tells of a value that comes later from the place that keeps
   * it, and a listener that subscribes when the value has changed since the last `load` is told of it at once.
   */
  wrap: {
    load(): boolean
    save(wrap: boolean): void
    subscribe(listener: (wrap: boolean) => void): () => void
  }
  /** Getting a source file in: the platform reads what it picked, and gives its name and text, or why it cannot be opened. */
  input: {
    read(picked: Picked): Promise<OpenResult>
    /** What a drop holds, taken at once, in the event itself (a browser empties it afterwards), so that `readMany` can read it later. */
    capture(drop: unknown): Picked
    /** Read what was picked or dropped when it may be several files or a folder: each file with its name, size and text (not read when over the size). */
    readMany(picked: Picked): Promise<ReadMany>
  }
  /** Changing the text of a field the way typing does, so that the browser's own undo takes the change back in one step. `field` is the page's text area: only its platform knows what it is. */
  fields: {
    edit(field: unknown, edit: TextEdit): void
  }
  /** Getting a review out, as a file or as text on the clipboard; `copy` says whether it worked. */
  submit: {
    download(filename: string, text: string, mime: string): void
    copy(text: string): Promise<boolean>
  }
  /** Asking the reviewer a question that has two answers, with the words that the app gives it. */
  prompts: {
    confirm(message: string): boolean
  }
  /** What the app may not read for itself: the time, as an ISO 8601 string, and a new id. */
  environment: {
    now(): string
    uid(): string
  }
}

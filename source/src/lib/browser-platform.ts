import type { Platform } from './platform.ts'
import { hostFromSearch, receiverSettingsAddress, SETTINGS_KEY, settingsBoot } from './host-link.ts'
import { createSettingsService, type SettingsService } from './settings-service.ts'
import { settingsRemote } from './settings-remote.ts'
import { applyTheme, captureDrop, copyText, downloadText, editField, readMany, readPickedFile, type Capture } from './browser-io.ts'
import {
  clearLayout,
  forget,
  listRecent,
  loadLastHash,
  loadLayout,
  loadReview,
  loadSetReview,
  loadTheme,
  loadViewed,
  loadWrap,
  saveLayout,
  saveReview,
  saveSet,
  saveSetReview,
  saveTheme,
  saveViewed,
  saveWrap,
  removeTexts,
  setLast,
  storageFailed,
  sweepOrphans,
  subscribeStorageStatus,
} from './storage.ts'
import { nowIso, uid } from './util.ts'

/**
 * The settings of a tab: the page's own copy in `localStorage`, and, when the page knows a place that keeps them for every window, that place: the Jared service
 * that served the page, whose script says where (`window.__JARED_SETTINGS`), or a receiver (`?host=`). A page opened from a path has neither.
 */
function browserSettings(): SettingsService {
  const page = typeof window === 'undefined' ? null : window
  const boot = page ? settingsBoot((page as unknown as Record<string, unknown>)[SETTINGS_KEY], page.location.origin) : { url: null, record: null }
  const address = boot.url ?? (page ? receiverSettingsAddress(hostFromSearch(page.location.search)) : null)
  return createSettingsService({ local: { loadTheme, saveTheme, loadLayout, saveLayout, clearLayout, loadWrap, saveWrap }, remote: address ? settingsRemote(address) : null, boot: boot.record })
}

/**
 * The platform of a browser tab: what the app does itself, behind the services. Together with `storage.ts` and `browser-io.ts`
 * it is the only code that touches `localStorage`, a `File`, a `Blob`, the clipboard or `window.confirm`
 * (a test checks that), so that anything that is not a browser tab is another platform. The page has one, `browserPlatform`; its settings are made on
 * first use, so that a module that only imports it reads no `window`, and a test makes a platform of its own with `createBrowserPlatform`.
 * Making it removes the texts of files that an earlier version of the page kept, and then what no list names; each change to those texts that another
 * tab makes removes them again, and a write of the list of reviews by another tab, or a store cleared, is told to the page (`reviews.subscribeList`).
 */
export function createBrowserPlatform(): Platform {
  removeTexts()
  sweepOrphans(Date.now())
  const lists = new Set<() => void>()
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
    window.addEventListener('storage', (event) => {
      if (event.key === null || event.key === 'jared:index' || event.key.startsWith('jared:src:')) removeTexts()
      if (event.key === null || event.key === 'jared:list') lists.forEach((notify) => notify())
    })
  let settings: SettingsService | null = null
  const settingsService = (): SettingsService => (settings ??= browserSettings())
  return {
    reviews: {
      lastHash: loadLastHash,
      recent: listRecent,
      review: loadReview,
      saveReview: (review) => void saveReview(review),
      setReview: loadSetReview,
      saveSet: (review) => void saveSet(review),
      saveSetReview: (review) => void saveSetReview(review),
      setLast,
      forget,
      viewed: loadViewed,
      setViewed: saveViewed,
      failed: storageFailed,
      subscribe: subscribeStorageStatus,
      subscribeList: (listener) => {
        lists.add(listener)
        return () => {
          lists.delete(listener)
        }
      },
    },
    theme: {
      load: () => settingsService().theme.load(),
      save: (theme) => settingsService().theme.save(theme),
      apply: applyTheme,
      subscribe: (listener) => settingsService().theme.subscribe(listener),
    },
    layout: {
      load: () => settingsService().layout.load(),
      save: (change) => settingsService().layout.save(change),
      clear: () => settingsService().layout.clear(),
      subscribe: (listener) => settingsService().layout.subscribe(listener),
    },
    wrap: {
      load: () => settingsService().wrap.load(),
      save: (wrap) => settingsService().wrap.save(wrap),
      subscribe: (listener) => settingsService().wrap.subscribe(listener),
    },
    input: {
      read: (picked) => readPickedFile(picked as File),
      capture: (drop) => captureDrop(drop as DataTransfer),
      readMany: (picked) => readMany(picked as File[] | Capture),
    },
    fields: { edit: (field, edit) => editField(field as HTMLTextAreaElement, edit) },
    submit: { download: downloadText, copy: copyText },
    prompts: { confirm: (message) => window.confirm(message) },
    environment: { now: nowIso, uid },
  }
}

export const browserPlatform: Platform = createBrowserPlatform()

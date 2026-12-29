/**
 * Cross-device sync polling policy.
 *
 * The registry is one Supabase query; polling it every
 * SYNC_POLL_INTERVAL_MS while the tab is visible makes a change made
 * on another device (phone upload, laptop rename) appear here within
 * ~20 seconds without a manual refresh. Polling pauses when the tab
 * is hidden, the device is offline, an upload is running (the upload
 * itself refreshes the list when it finishes, and a mid-upload reload
 * only churns the UI), or data-saver mode is on. Focus / visibility /
 * online events still sync immediately (see App.tsx), throttled by
 * SYNC_MIN_GAP_MS so focus flapping cannot spam the query.
 */
export const SYNC_POLL_INTERVAL_MS = 20_000;
export const SYNC_MIN_GAP_MS = 10_000;

export interface SyncPollState {
  visible: boolean;
  online: boolean;
  uploading: boolean;
  saveData?: boolean;
}

export function shouldSyncPoll(state: SyncPollState): boolean {
  return state.visible && state.online && !state.uploading && !state.saveData;
}

/** True when enough time passed since the last sync to run another. */
export function syncDue(lastSyncAt: number, now: number, minGap = SYNC_MIN_GAP_MS): boolean {
  return now - lastSyncAt >= minGap;
}

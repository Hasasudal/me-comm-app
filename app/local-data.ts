// What this browser may keep after a sign-out: display choices, and per-member "seen" timestamps that hold no content.
const KEPT = /^micom:(theme$|sidebar-closed$|notice-closed:|[a-z]+-seen:)/;
let cleared = false;
/** False once the member has left, so the page being unloaded does not save its list again. */
export const maySaveLocalData = () => !cleared;
const OWNER_KEY = 'micom:owner';
/** On sign-in: a session can end without a sign-out here, so what someone else (or an unknown member) left goes now. */
export function claimLocalData(userId: string) {
  try {
    if (localStorage.getItem(OWNER_KEY) === userId) return;
    clearLocalData();
    localStorage.setItem(OWNER_KEY, userId);
  } catch {}
}
/** Drops drafts, the nickname and saved lists, so the next person on a shared computer does not see them. */
export function clearLocalData() {
  cleared = true;
  for (const area of ['localStorage', 'sessionStorage'] as const) {
    try {
      const store = window[area];
      for (const key of Object.keys(store)) if (key.startsWith('micom:') && !KEPT.test(key)) store.removeItem(key);
    } catch {}
  }
}

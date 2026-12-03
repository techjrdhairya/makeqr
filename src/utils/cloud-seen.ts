/**
 * Remembers which QR / file ids this account has ever had in the cloud (per account, per browser).
 * An item that was seen in the cloud and is now missing from a server snapshot was deleted somewhere
 * else, so it must not be uploaded again. Items never seen in the cloud are simply not synced yet.
 */
type Kind = 'qr' | 'file';
const key = (kind: Kind, uid: string) => `makeqr_cloud_seen_${kind}_v1_${uid}`;
const CAP = 3000;

export function loadSeen(kind: Kind, uid: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key(kind, uid)) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveSeen(kind: Kind, uid: string, ids: Set<string>) {
  try {
    const list = Array.from(ids);
    localStorage.setItem(key(kind, uid), JSON.stringify(list.length > CAP ? list.slice(-CAP) : list));
  } catch {
    /* storage full or unavailable: syncing still works, it just forgets across reloads */
  }
}

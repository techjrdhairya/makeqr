/**
 * Cloud persistence for the MakeQR API server (Firestore via Firebase Admin SDK).
 *
 * Enabled when FIREBASE_SERVICE_ACCOUNT is set (JSON, or base64 of the JSON).
 * Collections (server-only — browsers can't read them, Firestore rules deny clients):
 *   srv_links/{slug}                 short links
 *   srv_files/{id}                   file records (metadata)
 *   srv_files/{id}/chunks/{000..}    file contents, split into ~700 KB pieces
 *   srv_scans/{key}                  scan analytics
 * Without the env var the server falls back to local JSON files (local dev).
 */
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import crypto from 'crypto';

export const MAX_FILE_BYTES = 5 * 1024 * 1024; // keeps each file to ~8 Firestore documents
const CHUNK_BYTES = 700 * 1024; // < 1 MiB document limit, with headroom

let db: Firestore | null = null;

export function initCloud(): boolean {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return false;
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf-8');
    const sa = JSON.parse(json);
    if (sa.private_key) sa.private_key = String(sa.private_key).replace(/\\n/g, '\n');
    const app = getApps()[0] || initializeApp({ credential: cert(sa), projectId: sa.project_id });
    const dbId = process.env.FIRESTORE_DATABASE_ID || '(default)';
    db = dbId === '(default)' ? getFirestore(app) : getFirestore(app, dbId);
    db.settings({ ignoreUndefinedProperties: true });
    console.log(`[store] Firestore persistence ENABLED (project ${sa.project_id}).`);
    return true;
  } catch (e) {
    console.error('[store] FIREBASE_SERVICE_ACCOUNT is set but invalid — falling back to local files:', e);
    db = null;
    return false;
  }
}

export const cloudEnabled = () => db !== null;

/** Verifies a Firebase ID token from an `Authorization: Bearer <token>` header. */
export async function verifyToken(header?: string): Promise<{ uid: string; email?: string } | null> {
  if (!db) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header || '');
  if (!m) return null;
  try {
    const d = await getAuth(getApps()[0]).verifyIdToken(m[1]);
    return { uid: d.uid, email: d.email };
  } catch {
    return null;
  }
}

/** Writes only what changed between flushes (and deletes what disappeared). */
class DiffSync<T> {
  private last = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  constructor(private collection: string, private toDoc: (v: T) => Record<string, any>) {}

  hydrate(items: Record<string, any>[], idOf: (d: any) => string) {
    for (const d of items) this.last.set(idOf(d), JSON.stringify(d));
  }

  schedule(getAll: () => [string, T][]) {
    this.getAll = getAll;
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 400);
  }
  private getAll: () => [string, T][] = () => [];

  async flush() {
    if (!db) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    try {
      const current = new Map(this.getAll());
      const writes: [string, Record<string, any>, string][] = [];
      for (const [id, v] of current) {
        const doc = this.toDoc(v);
        const json = JSON.stringify(doc);
        if (this.last.get(id) !== json) writes.push([id, doc, json]);
      }
      const deletes = [...this.last.keys()].filter((id) => !current.has(id));
      for (let i = 0; i < writes.length; i += 300) {
        const batch = db.batch();
        for (const [id, doc] of writes.slice(i, i + 300)) batch.set(db.collection(this.collection).doc(id), doc);
        await batch.commit();
        for (const [id, , json] of writes.slice(i, i + 300)) this.last.set(id, json);
      }
      for (let i = 0; i < deletes.length; i += 300) {
        const batch = db.batch();
        for (const id of deletes.slice(i, i + 300)) batch.delete(db.collection(this.collection).doc(id));
        await batch.commit();
        for (const id of deletes.slice(i, i + 300)) this.last.delete(id);
      }
    } catch (e) {
      console.error(`[store] Failed saving ${this.collection}:`, e);
      setTimeout(() => this.flush(), 5000); // retry
    } finally {
      this.running = false;
      if (this.again) { this.again = false; this.flush(); }
    }
  }
}

export const linkSync = new DiffSync<any>('srv_links', (v) => v);
export const scanSync = new DiffSync<any>('srv_scans', (v) => v);
export const pageSync = new DiffSync<any>('srv_pages', (v) => v);
export const fileSync = new DiffSync<any>('srv_files', (v) => {
  // never put file bytes inside the metadata document
  const { url, previewUrl, ...rest } = v;
  return {
    ...rest,
    url: typeof url === 'string' && url.startsWith('data:') ? rest.rawUrl || '' : url,
    previewUrl: typeof previewUrl === 'string' && previewUrl.startsWith('data:') ? undefined : previewUrl,
  };
});

export async function loadAll(): Promise<{ links: any[]; files: any[]; scans: any[]; pages: any[] }> {
  if (!db) return { links: [], files: [], scans: [], pages: [] };
  const [l, f, s, pg] = await Promise.all([
    db.collection('srv_links').get(),
    db.collection('srv_files').get(),
    db.collection('srv_scans').get(),
    db.collection('srv_pages').get(),
  ]);
  const links = l.docs.map((d) => d.data());
  const files = f.docs.map((d) => d.data());
  const scans = s.docs.map((d) => d.data());
  const pages = pg.docs.map((d) => d.data());
  pageSync.hydrate(pages, (d) => d.id);
  linkSync.hydrate(links, (d) => d.id);
  fileSync.hydrate(files, (d) => d.id);
  scanSync.hydrate(scans, (d) => d.key);
  return { links, files, scans, pages };
}

// ---- file bytes ----
const cache = new Map<string, Buffer>();
let cacheBytes = 0;
const CACHE_LIMIT = 64 * 1024 * 1024;
function cachePut(id: string, buf: Buffer) {
  if (buf.length > CACHE_LIMIT / 2) return;
  cachePurge(id);
  cache.set(id, buf);
  cacheBytes += buf.length;
  while (cacheBytes > CACHE_LIMIT && cache.size > 1) {
    const oldest = cache.keys().next().value as string;
    cachePurge(oldest);
  }
}
function cachePurge(id: string) {
  const b = cache.get(id);
  if (b) { cacheBytes -= b.length; cache.delete(id); }
}

export const md5 = (b: Buffer) => crypto.createHash('md5').update(b).digest('hex');

export async function saveBytes(id: string, buf: Buffer): Promise<number> {
  if (!db) throw new Error('Cloud storage not enabled');
  const col = db.collection('srv_files').doc(id).collection('chunks');
  const count = Math.max(1, Math.ceil(buf.length / CHUNK_BYTES));
  for (let i = 0; i < count; i += 4) {
    const batch = db.batch();
    for (let j = i; j < Math.min(i + 4, count); j++) {
      batch.set(col.doc(String(j).padStart(4, '0')), {
        i: j,
        data: buf.subarray(j * CHUNK_BYTES, (j + 1) * CHUNK_BYTES),
      });
    }
    await batch.commit();
  }
  // remove stale chunks if the file got smaller
  const old = await col.get();
  const stale = old.docs.filter((d) => (d.data().i as number) >= count);
  if (stale.length) {
    const batch = db.batch();
    stale.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  cachePut(id, buf);
  return count;
}

export async function readBytes(id: string, chunkCount: number): Promise<Buffer | null> {
  if (!db) return null;
  const hit = cache.get(id);
  if (hit) { cachePut(id, hit); return hit; }
  const col = db.collection('srv_files').doc(id).collection('chunks');
  const refs = Array.from({ length: chunkCount }, (_, i) => col.doc(String(i).padStart(4, '0')));
  const snaps = await db.getAll(...refs);
  const parts: Buffer[] = [];
  for (const s of snaps) {
    if (!s.exists) return null;
    parts.push(Buffer.from(s.data()!.data as Uint8Array));
  }
  const buf = Buffer.concat(parts);
  cachePut(id, buf);
  return buf;
}

/** Removes a file's stored bytes (all chunks) and its in-memory copy. */
export async function deleteBytes(id: string): Promise<void> {
  cachePurge(id);
  if (!db) return;
  const snap = await db.collection('srv_files').doc(id).collection('chunks').select('i').get();
  for (let i = 0; i < snap.docs.length; i += 300) {
    const batch = db.batch();
    snap.docs.slice(i, i + 300).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

/** How many stored chunks exist for a file (used to repair records that lost their metadata). */
export async function countChunks(id: string): Promise<number> {
  if (!db) return 0;
  const snap = await db.collection('srv_files').doc(id).collection('chunks').select('i').get();
  return snap.size;
}

export async function resetAll() {
  if (!db) return;
  cache.clear(); cacheBytes = 0;
  for (const c of ['srv_links', 'srv_files', 'srv_scans']) {
    await db.recursiveDelete(db.collection(c));
  }
  linkSync.hydrate([], (d) => d.id);
}


// ---------- Referral coins (server-authoritative) ----------
// srv_referral_codes/{CODE}  -> { uid }          srv_referral_users/{uid} -> { code, referredBy?, referralsCount, referralEarned }
// Coins live in users/{uid}.coins (the app's profile document); only this server credits referral coins.
export const REFERRAL_BONUS = Math.max(1, Number(process.env.REFERRAL_BONUS) || 25);
export const REFERRAL_CAP = 20; // rewarded referrals per person
export const REFERRAL_WINDOW_DAYS = 7; // a code can only be added within a week of creating the account
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newRefCode = () => Array.from(crypto.randomBytes(8), (b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');

let accountIsNewOverride: ((uid: string) => Promise<boolean>) | null = null;
/** Test seam: lets unit tests supply a fake Firestore and account-age check. */
export const __testHooks = {
  setDb(d: any) { db = d; },
  setAccountCheck(f: (uid: string) => Promise<boolean>) { accountIsNewOverride = f; },
};

async function accountIsNew(uid: string): Promise<boolean> {
  if (accountIsNewOverride) return accountIsNewOverride(uid);
  try {
    const u = await getAuth().getUser(uid);
    const created = new Date(u.metadata.creationTime).getTime();
    return Date.now() - created <= REFERRAL_WINDOW_DAYS * 86400_000;
  } catch { return false; }
}

export async function getReferralInfo(uid: string) {
  if (!db) throw new Error('cloud-disabled');
  const database = db;
  const meRef = database.collection('srv_referral_users').doc(uid);
  let data = (await meRef.get()).data();
  for (let i = 0; i < 6 && !data?.code; i++) {
    const code = newRefCode();
    await database.runTransaction(async (t) => {
      const cur = (await t.get(meRef)).data();
      if (cur?.code) return;
      const cRef = database.collection('srv_referral_codes').doc(code);
      if ((await t.get(cRef)).exists) return; // collision, loop again
      t.set(cRef, { uid, createdAt: Date.now() });
      t.set(meRef, { code, createdAt: Date.now() }, { merge: true });
    });
    data = (await meRef.get()).data();
  }
  if (!data?.code) throw new Error('could-not-create-code');
  const redeemed = Boolean(data.referredBy);

  // Friends who joined with this user's code (newest first). Sorted in memory, so no composite index is needed.
  const friends: { name: string; at: number; bonus: number }[] = [];
  try {
    const logSnap = await database.collection('srv_referral_log').where('referrerUid', '==', uid).limit(100).get();
    const rows = logSnap.docs.map((d) => d.data());
    const names = await Promise.all(rows.map(async (r) => {
      if (r.refereeName) return String(r.refereeName);
      try { return String((await database.collection('users').doc(r.refereeUid).get()).data()?.displayName || 'A friend'); } catch { return 'A friend'; }
    }));
    rows.forEach((r, i) => friends.push({ name: names[i], at: Number(r.at) || 0, bonus: Number(r.bonus) || REFERRAL_BONUS }));
    friends.sort((a, b) => b.at - a.at);
  } catch (e) { console.warn('[referral] could not list friends:', e); }

  let referredByName = data.referredByName as string | undefined;
  if (redeemed && !referredByName) {
    try { referredByName = String((await database.collection('users').doc(data.referredBy).get()).data()?.displayName || 'A friend'); } catch { referredByName = 'A friend'; }
  }
  return {
    enabled: true,
    friends: friends.slice(0, 50),
    referredByName: referredByName || undefined,
    code: data.code as string,
    count: (data.referralsCount as number) || 0,
    earned: (data.referralEarned as number) || 0,
    redeemed,
    canRedeem: !redeemed && (await accountIsNew(uid)),
    bonus: REFERRAL_BONUS,
    cap: REFERRAL_CAP,
    windowDays: REFERRAL_WINDOW_DAYS,
  };
}

type RedeemResult = { ok: true; newCoins: number; bonus: number; referrerName: string } | { ok: false; status: number; error: string };

export async function redeemReferral(uid: string, raw: string): Promise<RedeemResult> {
  if (!db) throw new Error('cloud-disabled');
  const database = db;
  const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) return { ok: false, status: 400, error: 'That referral code does not look right.' };
  if (!(await accountIsNew(uid))) {
    return { ok: false, status: 403, error: `Referral codes can only be added within ${REFERRAL_WINDOW_DAYS} days of creating your account.` };
  }
  await getReferralInfo(uid); // makes sure this user has their own record
  return database.runTransaction(async (t): Promise<RedeemResult> => {
    const codeSnap = await t.get(database.collection('srv_referral_codes').doc(code));
    if (!codeSnap.exists) return { ok: false, status: 404, error: 'Referral code not found.' };
    const referrerUid: string = codeSnap.data()!.uid;
    if (referrerUid === uid) return { ok: false, status: 400, error: 'You cannot use your own referral code.' };
    const meRef = database.collection('srv_referral_users').doc(uid);
    const refRef = database.collection('srv_referral_users').doc(referrerUid);
    const meProfile = database.collection('users').doc(uid);
    const refProfile = database.collection('users').doc(referrerUid);
    const [me, rr, meP, rrP] = await Promise.all([t.get(meRef), t.get(refRef), t.get(meProfile), t.get(refProfile)]);
    if (me.data()?.referredBy) return { ok: false, status: 409, error: 'You have already used a referral code.' };
    if (rr.data()?.referredBy === uid) return { ok: false, status: 409, error: 'That person was referred by you, so this code cannot be used.' };
    if ((rr.data()?.referralsCount || 0) >= REFERRAL_CAP) return { ok: false, status: 409, error: 'This code has reached its referral limit.' };
    if (!meP.exists) return { ok: false, status: 409, error: 'Your account is still being set up. Try again in a few seconds.' };
    if (!rrP.exists) return { ok: false, status: 409, error: 'The owner of this code has not finished setting up their account.' };
    const referrerName = String(rrP.data()?.displayName || 'A friend');
    const refereeName = String(meP.data()?.displayName || 'A friend');
    t.set(meRef, { referredBy: referrerUid, referredByCode: code, referredByName: referrerName, redeemedAt: Date.now() }, { merge: true });
    t.set(refRef, { referralsCount: FieldValue.increment(1), referralEarned: FieldValue.increment(REFERRAL_BONUS) }, { merge: true });
    t.update(meProfile, { coins: FieldValue.increment(REFERRAL_BONUS), lifetimeCoins: FieldValue.increment(REFERRAL_BONUS), updatedAt: new Date().toISOString() });
    // lastReferral* lets the referrer's open app show "<friend> joined" live
    t.update(refProfile, { coins: FieldValue.increment(REFERRAL_BONUS), lifetimeCoins: FieldValue.increment(REFERRAL_BONUS), lastReferralName: refereeName, lastReferralAt: Date.now(), lastReferralBonus: REFERRAL_BONUS, updatedAt: new Date().toISOString() });
    t.set(database.collection('srv_referral_log').doc(), { referrerUid, refereeUid: uid, code, bonus: REFERRAL_BONUS, at: Date.now(), refereeName, referrerName });
    const base = typeof meP.data()?.coins === 'number' ? (meP.data()!.coins as number) : 50;
    return { ok: true, newCoins: base + REFERRAL_BONUS, bonus: REFERRAL_BONUS, referrerName };
  });
}


/* ====================================================================================
 * QRoin Shop — recurring coin sinks, cosmetics, gifting and the monthly leaderboard.
 * Everything that spends or moves coins runs here in Firestore transactions (server-
 * authoritative), so the browser can't forge balances, credits or purchases.
 *   srv_shop/{uid}   aiCredits, aiDay/aiUsed, noBrandingUntil, owned[], flair, lbOptIn, monthBase, giftDay/giftSent
 *   srv_gifts/{id}   gift log
 * ================================================================================== */
export type ShopItem = { id: string; kind: 'ai' | 'branding' | 'flair' | 'pack'; name: string; cost: number; credits?: number; days?: number; emoji?: string; blurb?: string };

export const SHOP_ITEMS: ShopItem[] = [
  { id: 'ai-10', kind: 'ai', name: '10 AI credits', cost: 8, credits: 10, blurb: 'For the AI Brand Stylist and AI chat once your free daily uses are gone.' },
  { id: 'ai-30', kind: 'ai', name: '30 AI credits', cost: 20, credits: 30, blurb: 'Best for regular use.' },
  { id: 'ai-100', kind: 'ai', name: '100 AI credits', cost: 60, credits: 100, blurb: 'Stock up and forget about limits.' },
  { id: 'brand-7', kind: 'branding', name: 'No branding · 7 days', cost: 20, days: 7, blurb: 'Hides “Made with MakeQR” on all your hosted pages.' },
  { id: 'brand-30', kind: 'branding', name: 'No branding · 30 days', cost: 60, days: 30, blurb: 'A full month of clean, white-label pages.' },
  { id: 'flair-fire', kind: 'flair', name: 'Fire', cost: 15, emoji: '🔥' },
  { id: 'flair-star', kind: 'flair', name: 'Star', cost: 15, emoji: '⭐' },
  { id: 'flair-rocket', kind: 'flair', name: 'Rocket', cost: 25, emoji: '🚀' },
  { id: 'flair-ninja', kind: 'flair', name: 'Ninja', cost: 40, emoji: '🥷' },
  { id: 'flair-crown', kind: 'flair', name: 'Crown', cost: 40, emoji: '👑' },
  { id: 'pack-diwali', kind: 'pack', name: 'Diwali Lights', cost: 40, blurb: '4 festive designs in gold, saffron and magenta.' },
  { id: 'pack-holi', kind: 'pack', name: 'Holi Colours', cost: 40, blurb: '4 vibrant, multi-colour designs.' },
  { id: 'pack-winter', kind: 'pack', name: 'Winter Frost', cost: 40, blurb: '4 icy blue and silver designs.' },
  { id: 'pack-summer', kind: 'pack', name: 'Summer Splash', cost: 40, blurb: '4 bright tropical designs.' },
];

const GIFT_MIN = 5, GIFT_MAX = 100, GIFT_DAILY_CAP = 100, GIFT_MIN_ACCOUNT_DAYS = 7;
const FREE_AI_PER_DAY = [10, 15, 25, -1]; // bronze, gold, premium, shogun (-1 = unlimited)
const TIER_MINS = [0, 250, 750, 2000];

const num = (v: unknown, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const needDb = (): Firestore => { if (!db) throw new Error('cloud-disabled'); return db; };
const monthKey = () => new Date().toISOString().slice(0, 7);
const dayKey = () => new Date().toISOString().slice(0, 10);
const tierIdx = (lifetime: number) => { let i = 0; TIER_MINS.forEach((m, k) => { if (lifetime >= m) i = k; }); return i; };
/** One prestige star for every 2,000 lifetime QRoins beyond Shogun VIP (first star at 4,000). Max 10. */
export const prestigeStars = (lifetime: number) => (lifetime >= 4000 ? Math.min(10, Math.floor(lifetime / 2000) - 1) : 0);
const discountPct = (lifetime: number) => Math.min(20, prestigeStars(lifetime) * 2);
const priceFor = (item: ShopItem, lifetime: number) => Math.max(1, Math.ceil(item.cost * (100 - discountPct(lifetime)) / 100));
const shortName = (dn: unknown) => {
  const parts = String(dn || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Member';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
};
const aiAllowance = (lifetime: number) => FREE_AI_PER_DAY[tierIdx(lifetime)];

type ShopErr = { ok: false; status: number; error: string };

export async function getShopState(uid: string) {
  const database = needDb();
  const sRef = database.collection('srv_shop').doc(uid);
  const [u, s] = await Promise.all([database.collection('users').doc(uid).get(), sRef.get()]);
  if (!u.exists) throw new Error('no-profile');
  const ud = u.data()!;
  const sd: Record<string, any> = s.data() || {};
  const coins = num(ud.coins, 50);
  const lifetime = num(ud.lifetimeCoins, coins);
  const month = monthKey();
  if (sd.monthBase?.month !== month) { // baseline for "earned this month"
    sd.monthBase = { month, lifetime };
    await sRef.set({ monthBase: sd.monthBase }, { merge: true });
  }
  const allowance = aiAllowance(lifetime);
  const used = sd.aiDay === dayKey() ? num(sd.aiUsed) : 0;
  const gifts: { from: string; amount: number; at: number }[] = [];
  try {
    const snap = await database.collection('srv_gifts').where('toUid', '==', uid).limit(50).get();
    snap.docs.forEach((d) => { const g = d.data(); gifts.push({ from: String(g.fromName || 'A friend'), amount: num(g.amount), at: num(g.at) }); });
    gifts.sort((a, b) => b.at - a.at);
  } catch (e) { console.warn('[shop] gifts list failed:', e); }
  const giftsSentToday = sd.giftDay === dayKey() ? num(sd.giftSent) : 0;
  const stars = prestigeStars(lifetime);
  return {
    enabled: true,
    coins, lifetime,
    stars, discount: discountPct(lifetime),
    items: SHOP_ITEMS.map((i) => ({ ...i, price: priceFor(i, lifetime) })),
    ai: { credits: num(sd.aiCredits), allowance, usedToday: used, freeLeft: allowance < 0 ? -1 : Math.max(0, allowance - used) },
    noBrandingUntil: num(sd.noBrandingUntil),
    owned: Array.isArray(sd.owned) ? (sd.owned as string[]) : [],
    flair: (sd.flair as string) || null,
    lbOptIn: Boolean(sd.lbOptIn),
    gifts: gifts.slice(0, 10),
    giftLimits: { min: GIFT_MIN, max: GIFT_MAX, dailyLeft: Math.max(0, GIFT_DAILY_CAP - giftsSentToday), minAccountDays: GIFT_MIN_ACCOUNT_DAYS },
  };
}

export async function buyShopItem(uid: string, itemId: string): Promise<ShopErr | { ok: true; newCoins: number; itemName: string }> {
  const database = needDb();
  const item = SHOP_ITEMS.find((i) => i.id === itemId);
  if (!item) return { ok: false, status: 404, error: 'That item does not exist.' };
  const uRef = database.collection('users').doc(uid);
  const sRef = database.collection('srv_shop').doc(uid);
  return database.runTransaction(async (t): Promise<ShopErr | { ok: true; newCoins: number; itemName: string }> => {
    const [u, s] = await Promise.all([t.get(uRef), t.get(sRef)]);
    if (!u.exists) return { ok: false, status: 409, error: 'Your account is still being set up. Try again in a few seconds.' };
    const ud = u.data()!; const sd: Record<string, any> = s.data() || {};
    const coins = num(ud.coins, 50);
    const price = priceFor(item, num(ud.lifetimeCoins, coins));
    if (coins < price) return { ok: false, status: 402, error: `You need ${price - coins} more QRoins.` };
    const owned: string[] = Array.isArray(sd.owned) ? sd.owned : [];
    const patch: Record<string, any> = {};
    if (item.kind === 'ai') patch.aiCredits = FieldValue.increment(item.credits || 0);
    else if (item.kind === 'branding') patch.noBrandingUntil = Math.max(Date.now(), num(sd.noBrandingUntil)) + (item.days || 0) * 86400_000;
    else {
      if (owned.includes(item.id)) return { ok: false, status: 409, error: 'You already own this.' };
      patch.owned = FieldValue.arrayUnion(item.id);
      if (item.kind === 'flair') patch.flair = item.id;
    }
    t.set(sRef, patch, { merge: true });
    t.update(uRef, { coins: FieldValue.increment(-price), updatedAt: new Date().toISOString() });
    if (item.kind === 'branding') brandingCache.delete(uid);
    return { ok: true, newCoins: coins - price, itemName: item.name };
  });
}

export async function setFlair(uid: string, flairId: string | null): Promise<ShopErr | { ok: true }> {
  const database = needDb();
  const sRef = database.collection('srv_shop').doc(uid);
  if (flairId) {
    const sd = (await sRef.get()).data() || {};
    if (!SHOP_ITEMS.some((i) => i.id === flairId && i.kind === 'flair') || !(sd.owned || []).includes(flairId)) {
      return { ok: false, status: 403, error: 'You do not own that flair.' };
    }
  }
  await sRef.set({ flair: flairId }, { merge: true });
  return { ok: true };
}

export async function setLeaderboardOptIn(uid: string, on: boolean): Promise<void> {
  await needDb().collection('srv_shop').doc(uid).set({ lbOptIn: on }, { merge: true });
}

async function accountAgeDays(uid: string): Promise<number> {
  try { return (Date.now() - new Date((await getAuth().getUser(uid)).metadata.creationTime).getTime()) / 86400_000; }
  catch { return 0; }
}

/** Gift QRoins to another member, identified by their referral code. Gifts never raise the recipient's lifetime tier score. */
export async function giftCoins(uid: string, rawCode: string, rawAmount: unknown): Promise<ShopErr | { ok: true; newCoins: number; toName: string; amount: number }> {
  const database = needDb();
  const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const amount = Math.floor(Number(rawAmount));
  if (code.length !== 8) return { ok: false, status: 400, error: 'Enter your friend’s 8-character code (found on their Rewards page).' };
  if (!(amount >= GIFT_MIN && amount <= GIFT_MAX)) return { ok: false, status: 400, error: `You can gift ${GIFT_MIN} to ${GIFT_MAX} QRoins at a time.` };
  if ((await accountAgeDays(uid)) < GIFT_MIN_ACCOUNT_DAYS) return { ok: false, status: 403, error: `Gifting unlocks ${GIFT_MIN_ACCOUNT_DAYS} days after you create your account.` };
  return database.runTransaction(async (t): Promise<ShopErr | { ok: true; newCoins: number; toName: string; amount: number }> => {
    const codeSnap = await t.get(database.collection('srv_referral_codes').doc(code));
    if (!codeSnap.exists) return { ok: false, status: 404, error: 'No member has that code.' };
    const toUid: string = codeSnap.data()!.uid;
    if (toUid === uid) return { ok: false, status: 400, error: 'You cannot gift QRoins to yourself.' };
    const fromRef = database.collection('users').doc(uid), toRef = database.collection('users').doc(toUid), sRef = database.collection('srv_shop').doc(uid);
    const [from, to, s] = await Promise.all([t.get(fromRef), t.get(toRef), t.get(sRef)]);
    if (!from.exists || !to.exists) return { ok: false, status: 409, error: 'One of the accounts is not ready yet.' };
    const sd: Record<string, any> = s.data() || {};
    const sentToday = sd.giftDay === dayKey() ? num(sd.giftSent) : 0;
    if (sentToday + amount > GIFT_DAILY_CAP) return { ok: false, status: 429, error: `Daily gift limit reached (${GIFT_DAILY_CAP} QRoins per day).` };
    const coins = num(from.data()!.coins, 50);
    if (coins < amount) return { ok: false, status: 402, error: `You only have ${coins} QRoins.` };
    const toName = shortName(to.data()!.displayName), fromName = shortName(from.data()!.displayName);
    const now = new Date().toISOString();
    t.update(fromRef, { coins: FieldValue.increment(-amount), updatedAt: now });
    t.update(toRef, { coins: FieldValue.increment(amount), updatedAt: now }); // coins only; lifetime (tier) is untouched
    t.set(sRef, { giftDay: dayKey(), giftSent: sentToday + amount }, { merge: true });
    t.set(database.collection('srv_gifts').doc(), { fromUid: uid, toUid, fromName, toName, amount, at: Date.now() });
    return { ok: true, newCoins: coins - amount, toName, amount };
  });
}

/** Top members by QRoins earned this calendar month (opt-in only). */
export async function getLeaderboard(uid: string) {
  const database = needDb();
  const month = monthKey();
  const snap = await database.collection('srv_shop').where('lbOptIn', '==', true).limit(400).get();
  const rows = snap.docs.filter((d) => d.data().monthBase?.month === month);
  const refs = rows.map((d) => database.collection('users').doc(d.id));
  const users = refs.length ? await database.getAll(...refs) : [];
  const board = rows.map((d, i) => {
    const sd = d.data(); const ud = users[i].data() || {};
    const lifetime = num(ud.lifetimeCoins);
    const flair = SHOP_ITEMS.find((x) => x.id === sd.flair)?.emoji || '';
    return { uid: d.id, name: shortName(ud.displayName), earned: Math.max(0, lifetime - num(sd.monthBase.lifetime)), flair, stars: prestigeStars(lifetime) };
  }).filter((r) => r.earned > 0).sort((a, b) => b.earned - a.earned);
  const myIdx = board.findIndex((r) => r.uid === uid);
  return {
    month,
    top: board.slice(0, 10).map(({ uid: _u, ...r }, i) => ({ rank: i + 1, ...r, me: board[i].uid === uid })),
    me: myIdx >= 0 ? { rank: myIdx + 1, earned: board[myIdx].earned } : null,
  };
}

/** Spends one AI use: the free daily allowance first, then purchased credits. */
export async function consumeAi(uid: string): Promise<{ ok: true } | { ok: false }> {
  const database = needDb();
  const uRef = database.collection('users').doc(uid), sRef = database.collection('srv_shop').doc(uid);
  return database.runTransaction(async (t) => {
    const [u, s] = await Promise.all([t.get(uRef), t.get(sRef)]);
    const ud = u.data() || {}; const sd: Record<string, any> = s.data() || {};
    const allowance = aiAllowance(num(ud.lifetimeCoins, num(ud.coins, 0)));
    if (allowance < 0) return { ok: true as const };
    const used = sd.aiDay === dayKey() ? num(sd.aiUsed) : 0;
    if (used < allowance) { t.set(sRef, { aiDay: dayKey(), aiUsed: used + 1 }, { merge: true }); return { ok: true as const }; }
    if (num(sd.aiCredits) > 0) { t.set(sRef, { aiDay: dayKey(), aiUsed: used, aiCredits: FieldValue.increment(-1) }, { merge: true }); return { ok: true as const }; }
    return { ok: false as const };
  });
}

const brandingCache = new Map<string, { v: boolean; t: number }>();
/** True while the page owner has an active "No branding" boost (cached for a minute). */
export async function hasNoBranding(ownerUid?: string): Promise<boolean> {
  if (!db || !ownerUid) return false;
  const hit = brandingCache.get(ownerUid);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  let v = false;
  try { v = num((await db.collection('srv_shop').doc(ownerUid).get()).data()?.noBrandingUntil) > Date.now(); } catch { /* ignore */ }
  brandingCache.set(ownerUid, { v, t: Date.now() });
  return v;
}

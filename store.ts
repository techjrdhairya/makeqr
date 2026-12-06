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
import { createHash, randomBytes } from 'crypto';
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
  const lifetime = Math.max(num(ud.lifetimeCoins), coins); // same rule as the app: tier = highest QRoins reached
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
    streak: streakView(sd),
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
    const price = priceFor(item, Math.max(num(ud.lifetimeCoins), coins));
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
    // Lock in the tier first: spending QRoins must never lower the membership tier.
    t.update(uRef, { coins: FieldValue.increment(-price), lifetimeCoins: Math.max(num(ud.lifetimeCoins), coins), updatedAt: new Date().toISOString() });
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

/** Gift QRoins to another member, identified by their referral code.  */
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
    const toCoins = num(to.data()!.coins, 50);
    // Sender's tier is locked in before the coins leave; the recipient's tier reflects the higher balance they now hold.
    t.update(fromRef, { coins: FieldValue.increment(-amount), lifetimeCoins: Math.max(num(from.data()!.lifetimeCoins), coins), updatedAt: now });
    t.update(toRef, { coins: FieldValue.increment(amount), lifetimeCoins: Math.max(num(to.data()!.lifetimeCoins), toCoins + amount), updatedAt: now });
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
    const lifetime = Math.max(num(ud.lifetimeCoins), num(ud.coins));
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
    const allowance = aiAllowance(Math.max(num(ud.lifetimeCoins), num(ud.coins)));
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


/* ====================================================================================
 * Daily check-in streak + in-app notices (scan milestones)
 *   srv_shop/{uid}: streak, streakBest, streakLast ("YYYY-MM-DD" in CHECKIN_TZ_MIN)
 *   srv_notices/{id}: { uid, text, at, read }
 * ================================================================================== */
const CHECKIN_TZ_MIN = Number(process.env.CHECKIN_TZ_MIN ?? 330); // default IST
const dayAt = (offsetDays = 0) => new Date(Date.now() + CHECKIN_TZ_MIN * 60_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
export const checkInReward = (streak: number) => 2 + (streak % 7 === 0 ? 10 : 0) + (streak % 30 === 0 ? 40 : 0);

export function streakView(sd: Record<string, any>) {
  const last = sd.streakLast as string | undefined;
  const claimedToday = last === dayAt(0);
  const alive = claimedToday || last === dayAt(-1);
  const count = alive ? num(sd.streak) : 0;
  return { count, best: Math.max(num(sd.streakBest), count), claimedToday, nextReward: checkInReward(count + 1), toBonus: 7 - (count % 7) };
}

export async function dailyCheckIn(uid: string): Promise<ShopErr | { ok: true; streak: number; reward: number; newCoins: number }> {
  const database = needDb();
  const uRef = database.collection('users').doc(uid), sRef = database.collection('srv_shop').doc(uid);
  return database.runTransaction(async (t): Promise<ShopErr | { ok: true; streak: number; reward: number; newCoins: number }> => {
    const [u, s] = await Promise.all([t.get(uRef), t.get(sRef)]);
    if (!u.exists) return { ok: false, status: 409, error: 'Your account is still being set up. Try again in a few seconds.' };
    const sd: Record<string, any> = s.data() || {};
    if (sd.streakLast === dayAt(0)) return { ok: false, status: 409, error: 'You already checked in today. Come back tomorrow!' };
    const streak = sd.streakLast === dayAt(-1) ? num(sd.streak) + 1 : 1;
    const reward = checkInReward(streak);
    const coins = num(u.data()!.coins, 50);
    t.set(sRef, { streak, streakLast: dayAt(0), streakBest: Math.max(num(sd.streakBest), streak) }, { merge: true });
    t.update(uRef, { coins: FieldValue.increment(reward), lifetimeCoins: FieldValue.increment(reward), updatedAt: new Date().toISOString() });
    return { ok: true, streak, reward, newCoins: coins + reward };
  });
}

export async function addNotice(uid: string, text: string): Promise<void> {
  if (!db || !uid) return;
  try { await db.collection('srv_notices').add({ uid, text, at: Date.now(), read: false }); }
  catch (e) { console.warn('[notices] add failed:', e); }
}
export async function getNotices(uid: string): Promise<{ id: string; text: string; at: number }[]> {
  const snap = await needDb().collection('srv_notices').where('uid', '==', uid).limit(60).get();
  return snap.docs.filter((d) => !d.data().read).map((d) => ({ id: d.id, text: String(d.data().text), at: num(d.data().at) }))
    .sort((a, b) => b.at - a.at).slice(0, 10);
}
export async function markNoticesRead(uid: string): Promise<void> {
  const database = needDb();
  const snap = await database.collection('srv_notices').where('uid', '==', uid).limit(60).get();
  const batch = database.batch();
  snap.docs.forEach((d) => { if (!d.data().read) batch.update(d.ref, { read: true }); });
  await batch.commit();
}


/* ====================================================================================
 * Community template gallery
 *   srv_templates/{id}        { ownerUid, by, name, design, uses, reports, hidden, createdAt }
 *   srv_tplUses/{id}_{uid}    one doc per (template, user): rewards the creator once per user
 *   srv_tplReports/{id}_{uid} one report per user; a template auto-hides at 3 reports
 * Designs are rebuilt from a strict whitelist, so no user text / URLs / images can be smuggled in.
 * ================================================================================== */
export type TemplateDesign = {
  colors: { foregroundType: string; fgColor1: string; fgColor2: string; gradientAngle: number; bgColor: string; eyeOuterColor: string; eyeInnerColor: string };
  shapes: { dotType: string; cornerSquareType: string; cornerDotType: string };
  frame: { style: string; frameColor: string; textColor: string; badgeColor: string };
};
const HEX6 = /^#[0-9a-fA-F]{6}$/;
const pick = (v: unknown, allowed: string[], d: string) => (typeof v === 'string' && allowed.includes(v) ? v : d);
const hex = (v: unknown, d: string) => (typeof v === 'string' && HEX6.test(v) ? v.toLowerCase() : d);

export function sanitizeDesign(raw: any): TemplateDesign | null {
  if (!raw || typeof raw !== 'object' || !raw.colors || !raw.shapes) return null;
  const c = raw.colors, s = raw.shapes, f = raw.frame || {};
  if (!HEX6.test(String(c.fgColor1)) || !HEX6.test(String(c.bgColor))) return null;
  return {
    colors: {
      foregroundType: pick(c.foregroundType, ['none', 'linear', 'radial'], 'none'),
      fgColor1: hex(c.fgColor1, '#000000'), fgColor2: hex(c.fgColor2, hex(c.fgColor1, '#000000')),
      gradientAngle: Math.max(0, Math.min(360, Math.round(num(c.gradientAngle, 0)))),
      bgColor: hex(c.bgColor, '#ffffff'),
      eyeOuterColor: hex(c.eyeOuterColor, hex(c.fgColor1, '#000000')), eyeInnerColor: hex(c.eyeInnerColor, hex(c.fgColor1, '#000000')),
    },
    shapes: {
      dotType: pick(s.dotType, ['square', 'dots', 'rounded', 'extra-rounded', 'classy', 'classy-rounded'], 'square'),
      cornerSquareType: pick(s.cornerSquareType, ['square', 'dot', 'extra-rounded'], 'square'),
      cornerDotType: pick(s.cornerDotType, ['square', 'dot'], 'square'),
    },
    frame: {
      style: pick(f.style, ['none', 'bottom-banner', 'top-pill', 'polaroid', 'badge-tag', 'minimal-border', 'phone-frame', 'stamp'], 'none'),
      frameColor: hex(f.frameColor, '#0f172a'), textColor: hex(f.textColor, '#ffffff'), badgeColor: hex(f.badgeColor, '#0f172a'),
    },
  };
}

const TEMPLATE_MAX_PER_USER = 10, TEMPLATE_DAILY_CREATOR_CAP = 20, TEMPLATE_REPORT_HIDE = 3;
let tplCache: { at: number; rows: any[] } | null = null;

export async function publishTemplate(uid: string, rawName: unknown, rawDesign: unknown): Promise<ShopErr | { ok: true; id: string }> {
  const database = needDb();
  const name = String(rawName || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (name.length < 2) return { ok: false, status: 400, error: 'Give your template a name (2–40 characters).' };
  const design = sanitizeDesign(rawDesign);
  if (!design) return { ok: false, status: 400, error: 'That design could not be published.' };
  const mine = await database.collection('srv_templates').where('ownerUid', '==', uid).limit(TEMPLATE_MAX_PER_USER + 1).get();
  if (mine.size >= TEMPLATE_MAX_PER_USER) return { ok: false, status: 429, error: `You can publish up to ${TEMPLATE_MAX_PER_USER} templates. Delete one first.` };
  const u = await database.collection('users').doc(uid).get();
  const ref = database.collection('srv_templates').doc();
  await ref.set({ ownerUid: uid, by: shortName(u.data()?.displayName), name, design, uses: 0, reports: 0, hidden: false, createdAt: Date.now() });
  tplCache = null;
  return { ok: true, id: ref.id };
}

export async function listTemplates(viewerUid: string | undefined, sort: 'popular' | 'new') {
  const database = needDb();
  if (!tplCache || Date.now() - tplCache.at > 30_000) {
    const snap = await database.collection('srv_templates').orderBy('createdAt', 'desc').limit(300).get();
    tplCache = { at: Date.now(), rows: snap.docs.map((d) => ({ id: d.id, ...d.data() })) };
  }
  const rows = tplCache.rows.filter((r) => !r.hidden);
  rows.sort(sort === 'new' ? (a, b) => b.createdAt - a.createdAt : (a, b) => (b.uses - a.uses) || (b.createdAt - a.createdAt));
  return rows.slice(0, 60).map((r) => ({ id: r.id, name: r.name, by: r.by, design: r.design, uses: num(r.uses), mine: !!viewerUid && r.ownerUid === viewerUid, createdAt: r.createdAt }));
}

export async function deleteTemplate(uid: string, id: string): Promise<ShopErr | { ok: true }> {
  const ref = needDb().collection('srv_templates').doc(String(id));
  const snap = await ref.get();
  if (!snap.exists) return { ok: false, status: 404, error: 'Template not found.' };
  if (snap.data()!.ownerUid !== uid) return { ok: false, status: 403, error: 'That template is not yours.' };
  await ref.delete(); tplCache = null;
  return { ok: true };
}

/** Records that `uid` applied a template; pays its creator 1 QRoin the first time each member uses it (capped daily). */
export async function useTemplate(uid: string, id: string): Promise<ShopErr | { ok: true; rewarded: boolean }> {
  const database = needDb();
  const tRef = database.collection('srv_templates').doc(String(id));
  const useRef = database.collection('srv_tplUses').doc(`${String(id)}_${uid}`);
  let notify: { owner: string; name: string; uses: number } | null = null;
  const result = await database.runTransaction(async (t): Promise<ShopErr | { ok: true; rewarded: boolean }> => {
    const [tpl, used] = await Promise.all([t.get(tRef), t.get(useRef)]);
    if (!tpl.exists || tpl.data()!.hidden) return { ok: false, status: 404, error: 'Template not found.' };
    if (used.exists) return { ok: true, rewarded: false };
    const td = tpl.data()!; const owner: string = td.ownerUid;
    t.set(useRef, { uid, at: Date.now() });
    t.update(tRef, { uses: FieldValue.increment(1) });
    if (owner === uid) return { ok: true, rewarded: false };
    const oRef = database.collection('users').doc(owner), sRef = database.collection('srv_shop').doc(owner);
    const [o, s] = await Promise.all([t.get(oRef), t.get(sRef)]);
    const sd: Record<string, any> = s.data() || {};
    const earned = sd.tplDay === dayKey() ? num(sd.tplEarned) : 0;
    const uses = num(td.uses) + 1;
    if (TPL_NOTIFY.includes(uses)) notify = { owner, name: String(td.name), uses };
    if (!o.exists || earned >= TEMPLATE_DAILY_CREATOR_CAP) return { ok: true, rewarded: false };
    t.update(oRef, { coins: FieldValue.increment(1), lifetimeCoins: FieldValue.increment(1), updatedAt: new Date().toISOString() });
    t.set(sRef, { tplDay: dayKey(), tplEarned: earned + 1 }, { merge: true });
    return { ok: true, rewarded: true };
  });
  if (notify) { const n = notify as { owner: string; name: string; uses: number }; addNotice(n.owner, `🎨 Your template “${n.name}” has been used ${n.uses} time${n.uses === 1 ? '' : 's'}. You earn 1 QRoin per new user!`); }
  if (result.ok) tplCache = null;
  return result;
}
const TPL_NOTIFY = [1, 10, 50, 100, 500, 1000];

export async function reportTemplate(uid: string, id: string): Promise<{ ok: true }> {
  const database = needDb();
  const tRef = database.collection('srv_templates').doc(String(id));
  const rRef = database.collection('srv_tplReports').doc(`${String(id)}_${uid}`);
  await database.runTransaction(async (t) => {
    const [tpl, rep] = await Promise.all([t.get(tRef), t.get(rRef)]);
    if (!tpl.exists || rep.exists) return;
    const reports = num(tpl.data()!.reports) + 1;
    t.set(rRef, { uid, at: Date.now() });
    t.update(tRef, { reports, hidden: reports >= TEMPLATE_REPORT_HIDE });
  });
  tplCache = null;
  return { ok: true };
}


/* ====================================================================================
 * Developer API keys
 *   srv_apikeys/{kid}  { uid, label, hash (sha256 of the key), prefix, createdAt, lastUsedAt, uses }
 * The full key is shown once at creation; only its hash is stored.
 * ================================================================================== */
const MAX_API_KEYS = 3;
const hashKey = (k: string) => createHash('sha256').update(k).digest('hex');
const keyCache = new Map<string, { uid: string; kid: string; t: number; touched: number }>();

export async function createApiKey(uid: string, rawLabel: unknown): Promise<ShopErr | { ok: true; key: string; kid: string }> {
  const database = needDb();
  const label = String(rawLabel || '').replace(/[<>]/g, '').trim().slice(0, 40) || 'My app';
  const existing = await database.collection('srv_apikeys').where('uid', '==', uid).limit(MAX_API_KEYS + 1).get();
  if (existing.size >= MAX_API_KEYS) return { ok: false, status: 429, error: `You can have up to ${MAX_API_KEYS} API keys. Revoke one first.` };
  const key = `mqk_${randomBytes(24).toString('base64url')}`;
  const ref = database.collection('srv_apikeys').doc();
  await ref.set({ uid, label, hash: hashKey(key), prefix: key.slice(0, 10), createdAt: Date.now(), lastUsedAt: 0, uses: 0 });
  return { ok: true, key, kid: ref.id };
}

export async function listApiKeys(uid: string) {
  const snap = await needDb().collection('srv_apikeys').where('uid', '==', uid).limit(10).get();
  return snap.docs.map((d) => { const k = d.data(); return { kid: d.id, label: String(k.label), prefix: String(k.prefix), createdAt: num(k.createdAt), lastUsedAt: num(k.lastUsedAt), uses: num(k.uses) }; })
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function revokeApiKey(uid: string, kid: string): Promise<ShopErr | { ok: true }> {
  const ref = needDb().collection('srv_apikeys').doc(String(kid));
  const snap = await ref.get();
  if (!snap.exists || snap.data()!.uid !== uid) return { ok: false, status: 404, error: 'Key not found.' };
  await ref.delete();
  for (const [h, v] of keyCache) if (v.kid === kid) keyCache.delete(h);
  return { ok: true };
}

/** Resolves a raw key to its owner (cached 60 s). Returns null for unknown or revoked keys. */
export async function resolveApiKey(raw: string): Promise<{ uid: string; kid: string } | null> {
  if (!db || !/^mqk_[A-Za-z0-9_-]{32,}$/.test(raw)) return null;
  const h = hashKey(raw);
  let hit = keyCache.get(h);
  if (!hit || Date.now() - hit.t > 60_000) {
    const snap = await db.collection('srv_apikeys').where('hash', '==', h).limit(1).get();
    if (snap.empty) { keyCache.delete(h); return null; }
    hit = { uid: String(snap.docs[0].data().uid), kid: snap.docs[0].id, t: Date.now(), touched: hit?.touched || 0 };
    keyCache.set(h, hit);
    if (keyCache.size > 2000) keyCache.clear();
  }
  if (Date.now() - hit.touched > 300_000) { // record usage at most every 5 minutes
    hit.touched = Date.now();
    db.collection('srv_apikeys').doc(hit.kid).update({ lastUsedAt: Date.now(), uses: FieldValue.increment(1) }).catch(() => { /* key may have just been revoked */ });
  }
  return { uid: hit.uid, kid: hit.kid };
}

import type { ExclusiveDesign } from './tiers';

export interface ShopItemView {
  id: string; kind: 'ai' | 'branding' | 'flair' | 'pack'; name: string; cost: number; price: number;
  credits?: number; days?: number; emoji?: string; blurb?: string;
}
export interface ShopState {
  enabled: boolean;
  coins: number; lifetime: number; stars: number; discount: number;
  items: ShopItemView[];
  ai: { credits: number; allowance: number; usedToday: number; freeLeft: number };
  noBrandingUntil: number;
  owned: string[];
  flair: string | null;
  lbOptIn: boolean;
  streak: { count: number; best: number; claimedToday: boolean; nextReward: number; toBonus: number };
  gifts: { from: string; amount: number; at: number }[];
  giftLimits: { min: number; max: number; dailyLeft: number; minAccountDays: number };
}
export interface LeaderboardState {
  month: string;
  top: { rank: number; name: string; earned: number; flair: string; stars: number; me: boolean }[];
  me: { rank: number; earned: number } | null;
}

type Res<T> = { ok: true; data: T } | { ok: false; error: string };
async function call<T>(url: string, body?: unknown): Promise<Res<T>> {
  try {
    const r = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, data: j as T } : { ok: false, error: j.error || 'Something went wrong. Please try again.' };
  } catch { return { ok: false, error: 'Could not reach the server. Check your connection.' }; }
}
export const shopApi = {
  state: () => call<ShopState>('/api/shop'),
  buy: (itemId: string) => call<{ newCoins: number; itemName: string; shop: ShopState }>('/api/shop/buy', { itemId }),
  flair: (flair: string | null) => call<{ shop: ShopState }>('/api/shop/flair', { flair }),
  checkIn: () => call<{ streak: number; reward: number; newCoins: number; shop: ShopState }>('/api/shop/checkin', {}),
  gift: (code: string, amount: number) => call<{ newCoins: number; toName: string; amount: number; shop: ShopState }>('/api/shop/gift', { code, amount }),
  leaderboard: () => call<LeaderboardState>('/api/shop/leaderboard'),
  optIn: (on: boolean) => call<{ shop: ShopState }>('/api/shop/leaderboard/optin', { on }),
};

const mk = (
  id: string, name: string, fg1: string, fg2: string, bg: string, eo: string, ei: string,
  dotType: any, cs: any = 'extra-rounded', cd: any = 'dot', angle = 135,
): ExclusiveDesign => ({
  id, name, tier: 'bronze',
  colors: { foregroundType: fg1 === fg2 ? 'none' : 'linear', fgColor1: fg1, fgColor2: fg2, gradientAngle: angle, bgColor: bg, eyeOuterColor: eo, eyeInnerColor: ei },
  shapes: { dotType, cornerSquareType: cs, cornerDotType: cd },
  frame: { frameColor: eo, textColor: bg, badgeColor: eo },
});

/** Seasonal packs sold in the QRoin Shop (ids must match the server catalog). */
export const SEASONAL_PACKS: { id: string; name: string; emoji: string; designs: ExclusiveDesign[] }[] = [
  { id: 'pack-diwali', name: 'Diwali Lights', emoji: '🪔', designs: [
    mk('diwali-diya', 'Diya Glow', '#b45309', '#ea580c', '#fffbeb', '#9a3412', '#ea580c', 'rounded'),
    mk('diwali-rangoli', 'Rangoli', '#be185d', '#ea580c', '#fff7ed', '#9d174d', '#c2410c', 'dots'),
    mk('diwali-gold', 'Festive Gold', '#713f12', '#ca8a04', '#fefce8', '#713f12', '#a16207', 'classy-rounded'),
    mk('diwali-night', 'Lantern Night', '#fbbf24', '#f97316', '#1c1917', '#fbbf24', '#f97316', 'extra-rounded'),
  ] },
  { id: 'pack-holi', name: 'Holi Colours', emoji: '🎨', designs: [
    mk('holi-gulal', 'Gulal Pink', '#db2777', '#7c3aed', '#fdf4ff', '#a21caf', '#db2777', 'dots'),
    mk('holi-lime', 'Lime Splash', '#65a30d', '#0891b2', '#f7fee7', '#4d7c0f', '#0e7490', 'rounded'),
    mk('holi-sunny', 'Sunny Marigold', '#f59e0b', '#dc2626', '#fffbeb', '#b45309', '#dc2626', 'classy'),
    mk('holi-rainbow', 'Rainbow Burst', '#ef4444', '#3b82f6', '#ffffff', '#7c3aed', '#16a34a', 'extra-rounded', 'extra-rounded', 'dot', 45),
  ] },
  { id: 'pack-winter', name: 'Winter Frost', emoji: '❄️', designs: [
    mk('winter-ice', 'Glacier', '#0369a1', '#38bdf8', '#f0f9ff', '#075985', '#0ea5e9', 'rounded'),
    mk('winter-silver', 'Silver Snow', '#475569', '#94a3b8', '#f8fafc', '#334155', '#64748b', 'classy-rounded'),
    mk('winter-midnight', 'Midnight Frost', '#bae6fd', '#e0f2fe', '#0c4a6e', '#7dd3fc', '#e0f2fe', 'dots'),
    mk('winter-pine', 'Frozen Pine', '#166534', '#0e7490', '#f0fdf4', '#14532d', '#0e7490', 'square', 'square', 'square'),
  ] },
  { id: 'pack-summer', name: 'Summer Splash', emoji: '🌴', designs: [
    mk('summer-mango', 'Mango', '#f59e0b', '#ea580c', '#fffbeb', '#c2410c', '#f59e0b', 'rounded'),
    mk('summer-lagoon', 'Lagoon', '#0891b2', '#16a34a', '#ecfeff', '#0e7490', '#15803d', 'dots'),
    mk('summer-coral', 'Coral Reef', '#f43f5e', '#fb923c', '#fff1f2', '#be123c', '#ea580c', 'extra-rounded'),
    mk('summer-sunset', 'Beach Sunset', '#7c3aed', '#f97316', '#fffbeb', '#6d28d9', '#ea580c', 'classy-rounded', 'extra-rounded', 'dot', 160),
  ] },
];

export const noticeApi = {
  list: () => call<{ notices: { id: string; text: string; at: number }[] }>('/api/notices'),
  read: () => call<{ success: boolean }>('/api/notices/read', {}),
};

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { useAuth } from './AuthContext';
import { useCoins } from './CoinsContext';
import { shopApi, ShopState } from '../utils/shop';

interface ShopCtx {
  shop: ShopState | null;
  /** True when the server has no cloud storage (shop unavailable) */
  unavailable: boolean;
  flairEmoji: string;
  refresh: () => Promise<void>;
  buy: (itemId: string) => Promise<{ ok: boolean; message: string }>;
  setFlair: (id: string | null) => Promise<{ ok: boolean; message: string }>;
  checkIn: () => Promise<{ ok: boolean; message: string }>;
  gift: (code: string, amount: number) => Promise<{ ok: boolean; message: string }>;
  setLeaderboardOptIn: (on: boolean) => Promise<void>;
}


/** Fills any field an older server response may lack, so the Rewards page can never crash on missing data. */
const normalize = (s: any): ShopState => ({
  enabled: true,
  coins: Number(s?.coins) || 0, lifetime: Number(s?.lifetime) || 0, stars: Number(s?.stars) || 0, discount: Number(s?.discount) || 0,
  items: Array.isArray(s?.items) ? s.items : [],
  ai: { credits: 0, allowance: 0, usedToday: 0, freeLeft: 0, ...(s?.ai || {}) },
  noBrandingUntil: Number(s?.noBrandingUntil) || 0,
  owned: Array.isArray(s?.owned) ? s.owned : [],
  flair: s?.flair ?? null,
  lbOptIn: !!s?.lbOptIn,
  streak: { count: 0, best: 0, claimedToday: false, nextReward: 2, toBonus: 7, ...(s?.streak || {}) },
  gifts: Array.isArray(s?.gifts) ? s.gifts : [],
  giftLimits: { min: 5, max: 100, dailyLeft: 100, minAccountDays: 7, ...(s?.giftLimits || {}) },
});

const Ctx = createContext<ShopCtx | undefined>(undefined);

export const ShopProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const { setCoinsFromServer } = useCoins();
  const [shop, setShop] = useState<ShopState | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const refresh = useCallback(async () => {
    if (!user) { setShop(null); return; }
    const r = await shopApi.state();
    if (r.ok) { setUnavailable(r.data.enabled === false); setShop(r.data.enabled === false ? null : normalize(r.data)); }
  }, [user?.uid]);

  useEffect(() => { refresh(); }, [refresh]);

  const buy = async (itemId: string) => {
    const r = await shopApi.buy(itemId);
    if (!r.ok) return { ok: false, message: r.error };
    setShop(normalize(r.data.shop));
    setCoinsFromServer(r.data.newCoins, 0, `Purchased ${r.data.itemName}`);
    return { ok: true, message: `Purchased ${r.data.itemName}!` };
  };
  const setFlair = async (id: string | null) => {
    const r = await shopApi.flair(id);
    if (!r.ok) return { ok: false, message: r.error };
    setShop(normalize(r.data.shop));
    return { ok: true, message: id ? 'Flair equipped.' : 'Flair removed.' };
  };
  const checkIn = async () => {
    const r = await shopApi.checkIn();
    if (!r.ok) return { ok: false, message: r.error };
    setShop(normalize(r.data.shop));
    setCoinsFromServer(r.data.newCoins, r.data.reward, `Day ${r.data.streak} check-in`);
    return { ok: true, message: `Day ${r.data.streak} streak! +${r.data.reward} QRoins 🔥` };
  };
  const gift = async (code: string, amount: number) => {
    const r = await shopApi.gift(code, amount);
    if (!r.ok) return { ok: false, message: r.error };
    setShop(normalize(r.data.shop));
    setCoinsFromServer(r.data.newCoins, 0, `Gifted ${r.data.amount} QRoins to ${r.data.toName}`);
    return { ok: true, message: `Sent ${r.data.amount} QRoins to ${r.data.toName}! 🎁` };
  };
  const setLeaderboardOptIn = async (on: boolean) => {
    const r = await shopApi.optIn(on);
    if (r.ok) setShop(normalize(r.data.shop));
  };

  const flairEmoji = shop?.flair ? (shop.items.find((i) => i.id === shop.flair)?.emoji || '') : '';

  return <Ctx.Provider value={{ shop, unavailable, flairEmoji, refresh, buy, setFlair, checkIn, gift, setLeaderboardOptIn }}>{children}</Ctx.Provider>;
};

export const useShop = (): ShopCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useShop must be used within a ShopProvider');
  return c;
};

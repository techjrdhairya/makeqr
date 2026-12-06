import React, { useEffect, useState } from 'react';
import { ShoppingBag, Sparkles, Gift, Trophy, Palette, Zap, Check, Star } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCoins } from '../context/CoinsContext';
import { useShop } from '../context/ShopContext';
import { LeaderboardState, shopApi, SEASONAL_PACKS } from '../utils/shop';
import { getPrestige } from '../utils/tiers';
import { DesignSwatch } from './DesignSwatch';

type Tab = 'boosts' | 'flair' | 'packs' | 'gift' | 'board';
const TABS: { id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'boosts', label: 'Boosts', icon: Zap },
  { id: 'flair', label: 'Flair', icon: Sparkles },
  { id: 'packs', label: 'Packs', icon: Palette },
  { id: 'gift', label: 'Gift', icon: Gift },
  { id: 'board', label: 'Leaderboard', icon: Trophy },
];

const Price: React.FC<{ cost: number; price: number }> = ({ cost, price }) => (
  <span className="inline-flex items-center gap-1">
    {price < cost && <s className="opacity-60">{cost}</s>}{price} 🪙
  </span>
);

/** QRoin Shop: spend coins on recurring boosts, cosmetics and seasonal packs; gift coins; monthly leaderboard. */
export const ShopPanel: React.FC = () => {
  const { user, openAuthModal } = useAuth();
  const { lifetimeCoins } = useCoins();
  const { shop, unavailable, buy, setFlair, checkIn, gift, setLeaderboardOptIn } = useShop();
  const [tab, setTab] = useState<Tab>('boosts');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState(10);
  const [board, setBoard] = useState<LeaderboardState | null>(null);
  const prestige = getPrestige(lifetimeCoins);

  useEffect(() => { if (tab === 'board' && shop) shopApi.leaderboard().then((r) => r.ok && setBoard(r.data)); }, [tab, shop?.lbOptIn, !!shop]);

  const act = async (key: string, fn: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(key); setMsg(null);
    const r = await fn();
    setMsg({ ok: r.ok, text: r.message }); setBusy(null);
  };

  const card = 'rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';
  const btn = 'inline-flex shrink-0 items-center gap-1 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-amber-600 disabled:opacity-50 cursor-pointer';

  if (!user || unavailable || !shop) {
    return (
      <section className={card}>
        <h2 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"><ShoppingBag className="h-3.5 w-3.5 text-amber-500" /> QRoin Shop</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {unavailable ? 'The shop is not available on this server right now.' : 'Spend QRoins on AI credits, white-label pages, flair, seasonal design packs and gifts. '}
          {!user && <button type="button" onClick={openAuthModal} className="font-bold text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer">Sign in to open the shop</button>}
          {user && !unavailable && 'Loading…'}
        </p>
      </section>
    );
  }

  const byKind = (k: string) => shop.items.filter((i) => i.kind === k);
  const owns = (id: string) => shop.owned.includes(id);
  const brandLeft = shop.noBrandingUntil - Date.now();

  return (
    <section className={card}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"><ShoppingBag className="h-3.5 w-3.5 text-amber-500" /> QRoin Shop</h2>
        <span className="text-xs font-bold text-slate-700 dark:text-slate-200">{shop.coins} 🪙</span>
      </div>

      <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-orange-200/70 bg-orange-50/60 p-3 dark:border-orange-900/40 dark:bg-orange-950/20">
        <div>
          <div className="text-sm font-extrabold text-slate-900 dark:text-white">🔥 {shop.streak.count}-day streak</div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {shop.streak.claimedToday ? 'Checked in today. See you tomorrow!' : `Check in for +${shop.streak.nextReward} QRoins.`} Day 7 pays +10 and day 30 pays +40 extra. Best: {shop.streak.best}.
          </div>
        </div>
        <button type="button" disabled={shop.streak.claimedToday || busy === 'checkin'} onClick={() => act('checkin', checkIn)} className={btn}>
          {shop.streak.claimedToday ? <><Check className="h-3.5 w-3.5" /> Done</> : 'Check in'}
        </button>
      </div>

      {prestige.stars > 0 ? (
        <p className="mb-3 flex items-center gap-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
          {Array.from({ length: prestige.stars }).map((_, i) => <Star key={i} className="h-3 w-3 fill-current" />)}
          <span className="ml-1">Prestige {prestige.stars}: {prestige.discount}% off everything here</span>
        </p>
      ) : (
        <p className="mb-3 text-[11px] text-slate-500 dark:text-slate-400">Reach {Math.max(0, 4000 - lifetimeCoins)} more lifetime QRoins to earn your first Prestige ★ (2% off the shop per star).</p>
      )}

      <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => (
          <button key={t.id} type="button" onClick={() => { setTab(t.id); setMsg(null); }}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${tab === t.id ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'}`}>
            <t.icon className="h-3.5 w-3.5" />{t.label}
          </button>
        ))}
      </div>

      {msg && <p className={`mb-3 text-xs font-semibold ${msg.ok ? 'text-emerald-600' : 'text-rose-600'}`}>{msg.text}</p>}

      {tab === 'boosts' && (
        <div className="space-y-5">
          <div>
            <div className="mb-1 text-sm font-extrabold text-slate-900 dark:text-white">AI credits</div>
            <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
              {shop.ai.freeLeft < 0 ? 'Shogun VIP: unlimited AI. ' : `Free today: ${shop.ai.freeLeft} of ${shop.ai.allowance}. `}
              You have <b>{shop.ai.credits}</b> credits (used after your free daily uses).
            </p>
            <div className="space-y-2">{byKind('ai').map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/70 p-3 dark:border-slate-700/70">
                <div><div className="text-sm font-bold text-slate-900 dark:text-white">{i.name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{i.blurb}</div></div>
                <button type="button" disabled={busy === i.id} onClick={() => act(i.id, () => buy(i.id))} className={btn}><Price cost={i.cost} price={i.price} /></button>
              </div>))}
            </div>
          </div>
          <div>
            <div className="mb-1 text-sm font-extrabold text-slate-900 dark:text-white">White-label pages</div>
            <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">{brandLeft > 0 ? `Active for ${Math.ceil(brandLeft / 86400000)} more day(s). Buying again extends it.` : 'Remove “Made with MakeQR” from your hosted pages.'}</p>
            <div className="space-y-2">{byKind('branding').map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/70 p-3 dark:border-slate-700/70">
                <div><div className="text-sm font-bold text-slate-900 dark:text-white">{i.name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{i.blurb}</div></div>
                <button type="button" disabled={busy === i.id} onClick={() => act(i.id, () => buy(i.id))} className={btn}><Price cost={i.cost} price={i.price} /></button>
              </div>))}
            </div>
          </div>
        </div>
      )}

      {tab === 'flair' && (
        <div>
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">Show an emoji next to your name in the top bar and on the leaderboard.</p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {byKind('flair').map((i) => {
              const own = owns(i.id), on = shop.flair === i.id;
              return (
                <div key={i.id} className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-center ${on ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30' : 'border-slate-200/70 dark:border-slate-700/70'}`}>
                  <span className="text-3xl">{i.emoji}</span>
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-100">{i.name}</span>
                  {own
                    ? <button type="button" disabled={busy === i.id} onClick={() => act(i.id, () => setFlair(on ? null : i.id))} className="text-[11px] font-bold text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer">{on ? <><Check className="mr-0.5 inline h-3 w-3" />Equipped</> : 'Equip'}</button>
                    : <button type="button" disabled={busy === i.id} onClick={() => act(i.id, () => buy(i.id))} className={btn}><Price cost={i.cost} price={i.price} /></button>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'packs' && (
        <div>
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">Own forever. Owned packs appear in the design step of the QR editor.</p>
          <div className="space-y-3">
            {byKind('pack').map((i) => {
              const pack = SEASONAL_PACKS.find((p) => p.id === i.id);
              const own = owns(i.id);
              return (
                <div key={i.id} className="rounded-xl border border-slate-200/70 p-3 dark:border-slate-700/70">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <div><div className="text-sm font-bold text-slate-900 dark:text-white">{pack?.emoji} {i.name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{i.blurb}</div></div>
                    {own ? <span className="rounded-lg bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">Owned</span>
                      : <button type="button" disabled={busy === i.id} onClick={() => act(i.id, () => buy(i.id))} className={btn}><Price cost={i.cost} price={i.price} /></button>}
                  </div>
                  <div className="flex gap-2">{pack?.designs.map((d) => <DesignSwatch key={d.id} design={d} size={48} />)}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'gift' && (
        <div>
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
            Send {shop.giftLimits.min}–{shop.giftLimits.max} QRoins to a friend using their 8-character code (shown on their Rewards page). Gifts go straight to their balance. You can still gift {shop.giftLimits.dailyLeft} today. Needs an account at least {shop.giftLimits.minAccountDays} days old.
          </p>
          <div className="flex flex-wrap gap-2">
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))} placeholder="Friend’s code" className="w-36 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono tracking-widest dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <input type="number" min={shop.giftLimits.min} max={shop.giftLimits.max} value={amount} onChange={(e) => setAmount(Number(e.target.value))} className="w-20 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <button type="button" disabled={busy === 'gift' || code.length !== 8} onClick={() => act('gift', async () => { const r = await gift(code, amount); if (r.ok) setCode(''); return r; })} className={btn}><Gift className="h-3.5 w-3.5" /> Send gift</button>
          </div>
          {shop.gifts.length > 0 && (
            <div className="mt-4">
              <div className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">Gifts you received</div>
              <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">{shop.gifts.map((g, i) => <li key={i}>🎁 {g.from} sent you <b>{g.amount}</b> QRoins · {new Date(g.at).toLocaleDateString()}</li>)}</ul>
            </div>
          )}
        </div>
      )}

      {tab === 'board' && (
        <div>
          <label className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={shop.lbOptIn} onChange={(e) => setLeaderboardOptIn(e.target.checked)} className="h-4 w-4 cursor-pointer" />
            Show me on the leaderboard (first name and last initial only)
          </label>
          <p className="mb-2 text-[11px] text-slate-500 dark:text-slate-400">Top members by QRoins earned in {board?.month || 'this month'}. Resets every month.</p>
          {!board ? <p className="text-xs text-slate-400">Loading…</p> : board.top.length === 0 ? <p className="text-xs text-slate-400">No one has earned QRoins this month yet. Opt in and be first!</p> : (
            <ol className="space-y-1.5">{board.top.map((r) => (
              <li key={r.rank} className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs ${r.me ? 'bg-indigo-50 dark:bg-indigo-950/40' : 'bg-slate-50 dark:bg-slate-800/60'}`}>
                <span className="font-bold text-slate-800 dark:text-slate-100">{r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : `#${r.rank}`} {r.flair} {r.name} {r.stars > 0 && <span className="text-rose-500">{'★'.repeat(Math.min(r.stars, 5))}</span>}</span>
                <span className="font-extrabold text-emerald-600 dark:text-emerald-400">+{r.earned} 🪙</span>
              </li>))}
            </ol>
          )}
          {board?.me && !board.top.some((r) => r.me) && <p className="mt-2 text-xs font-semibold text-slate-600 dark:text-slate-300">Your rank: #{board.me.rank} (+{board.me.earned} 🪙)</p>}
        </div>
      )}
    </section>
  );
};

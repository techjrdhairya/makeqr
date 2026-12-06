import type { QRConfig } from '../types';
import type { ExclusiveDesign } from './tiers';

export interface CommunityTemplate { id: string; name: string; by: string; design: Omit<ExclusiveDesign, 'id' | 'name' | 'tier'>; uses: number; mine: boolean; createdAt: number }

type Res<T> = { ok: true; data: T } | { ok: false; error: string };
async function call<T>(url: string, method = 'GET', body?: unknown): Promise<Res<T>> {
  try {
    const r = await fetch(url, { method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, data: j as T } : { ok: false, error: j.error || 'Something went wrong. Please try again.' };
  } catch { return { ok: false, error: 'Could not reach the server.' }; }
}

export const templateApi = {
  list: (sort: 'popular' | 'new') => call<{ enabled: boolean; templates: CommunityTemplate[] }>(`/api/templates?sort=${sort}`),
  publish: (name: string, design: unknown) => call<{ id: string }>('/api/templates', 'POST', { name, design }),
  remove: (id: string) => call<{ success: boolean }>(`/api/templates/${encodeURIComponent(id)}`, 'DELETE'),
  use: (id: string) => call<{ rewarded: boolean }>(`/api/templates/${encodeURIComponent(id)}/use`, 'POST', {}),
  report: (id: string) => call<{ ok: boolean }>(`/api/templates/${encodeURIComponent(id)}/report`, 'POST', {}),
};

/** The shareable part of a design: colours, shapes and frame colours only (never the content, logo or text). */
export const designFromConfig = (c: QRConfig) => ({
  colors: {
    foregroundType: c.colors.foregroundType, fgColor1: c.colors.fgColor1, fgColor2: c.colors.fgColor2, gradientAngle: c.colors.gradientAngle,
    bgColor: c.colors.bgColor, eyeOuterColor: c.colors.eyeOuterColor, eyeInnerColor: c.colors.eyeInnerColor,
  },
  shapes: { dotType: c.shapes.dotType, cornerSquareType: c.shapes.cornerSquareType, cornerDotType: c.shapes.cornerDotType },
  frame: { style: c.frame.style, frameColor: c.frame.frameColor, textColor: c.frame.textColor, badgeColor: c.frame.badgeColor },
});

export const asSwatchDesign = (t: { id: string; name: string; design: CommunityTemplate['design'] }): ExclusiveDesign => ({ id: t.id, name: t.name, tier: 'bronze', ...t.design });

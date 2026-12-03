import { CFG } from "./config";

export function parseModel(model: string): { provider: string; id: string } {
  const i = model.indexOf("/");
  if (i < 0) return { provider: "opencode", id: model };
  return { provider: model.slice(0, i), id: model.slice(i + 1) };
}

export function shortModel(model: string): string {
  const { provider, id } = parseModel(model);
  return `${provider}/${id}`;
}

const parked = new Map<string, number>();

export function park(model: string, ms = 10 * 60_000) {
  parked.set(model, Date.now() + ms);
}

export function parkedUntil(model: string): number {
  const t = parked.get(model);
  if (!t) return 0;
  if (t <= Date.now()) {
    parked.delete(model);
    return 0;
  }
  return t;
}

export function unpark(model: string) {
  parked.delete(model);
}

export function clearParked() {
  parked.clear();
}

/** Next candidate that is not parked and not already tried. */
export function nextModel(current: string, tried: string[]): string | null {
  const chain = [CFG.defaultModel, ...CFG.fallbacks, ...CFG.models];
  const seen = new Set([current, ...tried]);
  for (const m of chain) {
    if (seen.has(m)) continue;
    if (parkedUntil(m)) continue;
    return m;
  }
  // everything parked: pick the soonest-expiring non-tried model
  let best: { m: string; t: number } | null = null;
  for (const m of chain) {
    if (tried.includes(m) || m === current) continue;
    const t = parkedUntil(m);
    if (!best || t < best.t) best = { m, t };
  }
  return best?.m ?? null;
}

export function isRateLimit(err: any): boolean {
  const txt = JSON.stringify(err ?? {}).toLowerCase();
  return /(429|rate.?limit|quota|too many|overload|capacity|503|502|529|temporarily unavailable|resource_exhausted)/.test(txt);
}

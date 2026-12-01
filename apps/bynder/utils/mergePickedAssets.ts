type WithId = { id?: unknown };

const UUID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i;

/**
 * Canonical asset key: unwraps Compact View's base64 "Asset_id <uuid>" ids, then strips dashes
 * and lowercases, so legacy stored ids match the picker's databaseId. Null when there is no id.
 */
export function assetKey(asset: WithId): string | null {
  const raw = asset?.id == null ? '' : String(asset.id);
  if (!raw) return null;
  let id = raw;
  if (!/^[0-9a-f-]+$/i.test(raw)) {
    try {
      id = atob(raw).match(UUID)?.[0] ?? raw;
    } catch {
      // not base64: use as-is
    }
  }
  return id.replace(/-/g, '').toLowerCase();
}

/**
 * Merge a prefilled picker result into the field's stored value (BYN-24).
 * Assets still picked keep their stored position (with the picker's fresh data), unticked assets
 * and stored duplicates are dropped, and the remaining picks are appended in the order returned.
 */
export function mergePickedAssets<T extends WithId>(currentValue: T[] | null | undefined, result: T[]): T[] {
  const resultKeys = result.map(assetKey);
  const used = new Set<number>();
  const kept: T[] = [];
  for (const stored of currentValue || []) {
    const k = assetKey(stored);
    if (k === null) continue;
    const i = resultKeys.findIndex((rk, idx) => rk === k && !used.has(idx));
    if (i < 0) continue;
    used.add(i);
    kept.push(result[i]);
  }
  return [...kept, ...result.filter((_, i) => !used.has(i))];
}

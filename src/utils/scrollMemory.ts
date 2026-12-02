const MAX_SCROLL_ENTRIES = 120;
const scrollOffsets = new Map<string, number>();
const viewModes = new Map<string, string>();

export function getSavedScrollOffset(key: string): number {
  return scrollOffsets.get(key) ?? 0;
}

export function setSavedScrollOffset(key: string, offset: number): void {
  const safeOffset = Number.isFinite(offset) && offset > 0 ? offset : 0;
  if (scrollOffsets.has(key)) {
    scrollOffsets.delete(key);
  }
  scrollOffsets.set(key, safeOffset);

  if (scrollOffsets.size > MAX_SCROLL_ENTRIES) {
    const oldestKey = scrollOffsets.keys().next().value;
    if (oldestKey !== undefined) {
      scrollOffsets.delete(oldestKey);
    }
  }
}

export function getSavedViewMode<T extends string>(key: string, fallback: T): T {
  return (viewModes.get(key) as T | undefined) ?? fallback;
}

export function setSavedViewMode(key: string, mode: string): void {
  viewModes.set(key, mode);
}

export function clearSavedScrollOffset(prefix: string): void {
  for (const key of Array.from(scrollOffsets.keys())) {
    if (key === prefix || key.startsWith(`${prefix}:`)) {
      scrollOffsets.delete(key);
    }
  }
  for (const key of Array.from(viewModes.keys())) {
    if (key === prefix || key.startsWith(`${prefix}:`)) {
      viewModes.delete(key);
    }
  }
}

export function scheduleRestoreOffset(key: string, apply: (offset: number) => void): void {
  const saved = getSavedScrollOffset(key);
  if (saved > 0) {
    requestAnimationFrame(() => apply(saved));
  }
}

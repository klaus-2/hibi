/**
 * Pure, zero-dependency dynamic-height virtual list math engine.
 *
 * Uses prefix-sum arrays (Float64Array) + O(log N) binary search so lists with
 * 50,000+ variable-height rows compute visible slices in microseconds without
 * external runtime dependencies.
 */

export type VirtualScrollAlign = "auto" | "start" | "center" | "end";

export interface VirtualRange {
  startIndex: number;
  endIndex: number;
  totalHeight: number;
  paddingTop: number;
  paddingBottom: number;
  renderedCount: number;
}

export interface VirtualLayoutCache {
  readonly count: number;
  /** Cumulative start offset of item `i`; length = `count + 1`, where `offsets[count] === totalHeight`. */
  readonly offsets: Float64Array;
  readonly totalHeight: number;
}

/**
 * Builds cumulative offset prefix sums for `count` items using measured heights
 * keyed by stable item key, falling back to `estimateSize(index)` for unmeasured items.
 */
export function buildVirtualLayout(
  count: number,
  getKey: (index: number) => string,
  measuredHeights: ReadonlyMap<string, number>,
  estimateSize: (index: number) => number
): VirtualLayoutCache {
  const safeCount = Math.max(0, Math.floor(count));
  const offsets = new Float64Array(safeCount + 1);

  let running = 0;
  for (let i = 0; i < safeCount; i++) {
    offsets[i] = running;
    const key = getKey(i);
    const measured = measuredHeights.get(key);
    const size =
      measured !== undefined && Number.isFinite(measured) && measured > 0
        ? measured
        : Math.max(1, estimateSize(i));
    running += size;
  }
  offsets[safeCount] = running;

  return {
    count: safeCount,
    offsets,
    totalHeight: running,
  };
}

/**
 * Binary searches `offsets` for the first item index whose bottom edge (`offsets[i + 1]`)
 * is strictly greater than `scrollOffset`. Returns `count` if `scrollOffset >= totalHeight`.
 */
export function findIndexAtOffset(layout: VirtualLayoutCache, scrollOffset: number): number {
  const { count, offsets } = layout;
  if (count === 0) return 0;
  if (scrollOffset <= 0) return 0;
  if (scrollOffset >= layout.totalHeight) return count - 1;

  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] <= scrollOffset) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/**
 * Computes the overscanned visible index window and top/bottom spacer heights
 * for flow-based (div or semantic table) virtualization.
 */
export function computeVirtualRange(
  layout: VirtualLayoutCache,
  scrollTop: number,
  viewportHeight: number,
  overscan: number
): VirtualRange {
  const { count, offsets, totalHeight } = layout;
  if (count === 0) {
    return {
      startIndex: 0,
      endIndex: -1,
      totalHeight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      renderedCount: 0,
    };
  }

  const safeViewport = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 1);
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const clampedScroll = Math.max(0, Math.min(scrollTop, Math.max(0, totalHeight - safeViewport)));

  const firstVisible = findIndexAtOffset(layout, clampedScroll);
  const lastVisible = findIndexAtOffset(layout, clampedScroll + safeViewport);

  const startIndex = Math.max(0, firstVisible - safeOverscan);
  const endIndex = Math.min(count - 1, lastVisible + safeOverscan);

  const paddingTop = offsets[startIndex];
  const paddingBottom = Math.max(0, totalHeight - offsets[endIndex + 1]);

  return {
    startIndex,
    endIndex,
    totalHeight,
    paddingTop,
    paddingBottom,
    renderedCount: endIndex >= startIndex ? endIndex - startIndex + 1 : 0,
  };
}

/**
 * Computes scroll-anchoring adjustment when a previously estimated item located
 * strictly above the current viewport (`itemStartOffset < scrollTop`) changes height.
 * Keeping `scrollTop` shifted by `deltaHeight` prevents jarring viewport jumps
 * during upward scrolling or dynamic height measurements.
 */
export function computeScrollAnchorAdjustment(
  itemStartOffset: number,
  currentScrollTop: number,
  previousHeight: number,
  nextHeight: number
): number {
  if (currentScrollTop <= 0) return 0;
  if (itemStartOffset >= currentScrollTop) return 0;
  const delta = nextHeight - previousHeight;
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) return 0;
  return delta;
}

/**
 * Computes the target `scrollTop` required to bring `index` into view according to `align`.
 */
export function computeScrollToIndexOffset(
  layout: VirtualLayoutCache,
  index: number,
  currentScrollTop: number,
  viewportHeight: number,
  align: VirtualScrollAlign = "auto"
): number {
  const { count, offsets, totalHeight } = layout;
  if (count === 0) return 0;

  const clampedIndex = Math.max(0, Math.min(count - 1, Math.floor(index)));
  const safeViewport = Math.max(1, viewportHeight);
  const maxScroll = Math.max(0, totalHeight - safeViewport);

  const itemStart = offsets[clampedIndex];
  const itemEnd = offsets[clampedIndex + 1];
  const itemSize = itemEnd - itemStart;

  let target = currentScrollTop;
  if (align === "start") {
    target = itemStart;
  } else if (align === "end") {
    target = itemEnd - safeViewport;
  } else if (align === "center") {
    target = itemStart - (safeViewport - itemSize) / 2;
  } else {
    // "auto": minimal scroll only if outside current viewport
    if (itemStart < currentScrollTop) {
      target = itemStart;
    } else if (itemEnd > currentScrollTop + safeViewport) {
      target = itemEnd - safeViewport;
    }
  }

  return Math.max(0, Math.min(maxScroll, target));
}

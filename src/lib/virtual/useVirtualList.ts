import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildVirtualLayout,
  computeScrollAnchorAdjustment,
  computeScrollToIndexOffset,
  computeVirtualRange,
  type VirtualScrollAlign,
} from "@/lib/virtual/virtualListEngine";

export interface UseVirtualListOptions {
  /** Total number of items in the list. */
  count: number;
  /** Returns a stable unique key for item at `index` (used to cache measured heights across filters). */
  getItemKey: (index: number) => string;
  /** Returns an estimated height in pixels for an unmeasured item at `index`. */
  estimateSize: (index: number) => number;
  /** Number of extra rows to mount above and below the viewport. Defaults to 6. */
  overscan?: number;
  /** Fallback viewport height in pixels before ResizeObserver reports a non-zero height. */
  fallbackViewportHeight?: number;
  /** Changing this key resets scrollTop to 0 (e.g. when switching documents or filters). */
  resetScrollKey?: string;
}

export interface VirtualListResult {
  /** Attach to the scrollable container element (`overflow-auto` / `hibi-scroll`). */
  scrollContainerRef: (node: HTMLDivElement | null) => void;
  /** Attach as `ref={(el) => measureRow(itemKey, index, el)}` on each rendered row element. */
  measureRow: (itemKey: string, index: number, node: HTMLElement | null) => void;
  /** First rendered item index (inclusive). */
  startIndex: number;
  /** Last rendered item index (inclusive; -1 when count === 0). */
  endIndex: number;
  /** Total estimated + measured height of the virtualized list in pixels. */
  totalHeight: number;
  /** Height of the leading spacer in pixels. */
  paddingTop: number;
  /** Height of the trailing spacer in pixels. */
  paddingBottom: number;
  /** Number of items currently mounted in the DOM. */
  renderedCount: number;
  /** Programmatically scroll an item into view. */
  scrollToIndex: (index: number, align?: VirtualScrollAlign) => void;
  /** Immediately reset scroll position to top. */
  scrollToTop: () => void;
}

const DEFAULT_FALLBACK_VIEWPORT_HEIGHT = 640;
const MAX_CACHED_KEYS = 20_000;

/**
 * High-performance dynamic-height React virtualizer hook using a single shared
 * ResizeObserver for all mounted rows, rAF-coalesced passive scroll tracking,
 * and automatic upward-scroll anchoring.
 */
export function useVirtualList({
  count,
  getItemKey,
  estimateSize,
  overscan = 6,
  fallbackViewportHeight = DEFAULT_FALLBACK_VIEWPORT_HEIGHT,
  resetScrollKey,
}: UseVirtualListOptions): VirtualListResult {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const scrollElementRef = useRef<HTMLDivElement | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const scrollTopRef = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(fallbackViewportHeight);

  // Height measurements keyed by stable item key; version bump triggers layout recomputation
  const heightsMapRef = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);

  // Active DOM nodes -> metadata for the single shared ResizeObserver
  const nodeMetaRef = useRef<WeakMap<Element, { key: string; index: number }>>(new WeakMap());
  const observedByKeyRef = useRef<Map<string, HTMLElement>>(new Map());
  const rowObserverRef = useRef<ResizeObserver | null>(null);

  const rafScrollRef = useRef<number | null>(null);
  const rafMeasureRef = useRef<number | null>(null);
  const pendingAnchorDeltaRef = useRef(0);

  const getItemKeyRef = useRef(getItemKey);
  getItemKeyRef.current = getItemKey;
  const estimateSizeRef = useRef(estimateSize);
  estimateSizeRef.current = estimateSize;

  const layout = useMemo(() => {
    void measureVersion;
    return buildVirtualLayout(
      count,
      (idx) => getItemKeyRef.current(idx),
      heightsMapRef.current,
      (idx) => estimateSizeRef.current(idx)
    );
  }, [count, getItemKey, estimateSize, measureVersion]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const scrollContainerRef = useCallback((node: HTMLDivElement | null) => {
    scrollElementRef.current = node;
    setScrollElement(node);
  }, []);

  // Observe scroll position (passive + rAF coalesced) and viewport container height
  useEffect(() => {
    if (!scrollElement) return;

    const syncViewport = () => {
      const nextHeight = scrollElement.clientHeight;
      if (nextHeight > 0) {
        setViewportHeight((prev) => (Math.abs(prev - nextHeight) >= 1 ? nextHeight : prev));
      }
    };

    syncViewport();

    const handleScroll = () => {
      scrollTopRef.current = scrollElement.scrollTop;
      if (rafScrollRef.current !== null) return;
      rafScrollRef.current = window.requestAnimationFrame(() => {
        rafScrollRef.current = null;
        const latest = scrollElementRef.current?.scrollTop ?? 0;
        scrollTopRef.current = latest;
        setScrollTop((prev) => (Math.abs(prev - latest) >= 1 ? latest : prev));
      });
    };

    scrollElement.addEventListener("scroll", handleScroll, { passive: true });

    let containerObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      containerObserver = new ResizeObserver(syncViewport);
      containerObserver.observe(scrollElement);
    } else {
      window.addEventListener("resize", syncViewport);
    }

    return () => {
      scrollElement.removeEventListener("scroll", handleScroll);
      if (containerObserver) {
        containerObserver.disconnect();
      } else {
        window.removeEventListener("resize", syncViewport);
      }
      if (rafScrollRef.current !== null) {
        window.cancelAnimationFrame(rafScrollRef.current);
        rafScrollRef.current = null;
      }
    };
  }, [scrollElement]);

  // Reset scroll to top when the logical dataset identity changes (e.g., new doc/filter)
  const prevResetKeyRef = useRef<string | undefined>(resetScrollKey);
  useEffect(() => {
    if (resetScrollKey === undefined || resetScrollKey === prevResetKeyRef.current) return;
    prevResetKeyRef.current = resetScrollKey;
    const el = scrollElementRef.current;
    if (el && el.scrollTop !== 0) {
      el.scrollTop = 0;
    }
    scrollTopRef.current = 0;
    setScrollTop(0);
  }, [resetScrollKey]);

  // Flush batched row measurements in a single animation frame
  const scheduleMeasureFlush = useCallback(() => {
    if (rafMeasureRef.current !== null) return;
    rafMeasureRef.current = window.requestAnimationFrame(() => {
      rafMeasureRef.current = null;
      const anchorDelta = pendingAnchorDeltaRef.current;
      pendingAnchorDeltaRef.current = 0;
      const el = scrollElementRef.current;
      if (el && Math.abs(anchorDelta) >= 0.5 && el.scrollTop > 0) {
        const nextScrollTop = Math.max(0, el.scrollTop + anchorDelta);
        el.scrollTop = nextScrollTop;
        scrollTopRef.current = nextScrollTop;
        setScrollTop(nextScrollTop);
      }
      setMeasureVersion((v) => v + 1);
    });
  }, []);

  const recordMeasuredHeight = useCallback(
    (key: string, index: number, measuredHeight: number) => {
      if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) return;
      const rounded = Math.round(measuredHeight * 2) / 2;
      const map = heightsMapRef.current;
      const prev = map.get(key);
      if (prev !== undefined && Math.abs(prev - rounded) < 0.5) return;

      const currentLayout = layoutRef.current;
      const prevEffective =
        prev !== undefined ? prev : Math.max(1, estimateSizeRef.current(index));
      const itemStart =
        index >= 0 && index < currentLayout.count ? currentLayout.offsets[index] : Number.POSITIVE_INFINITY;

      // Bound cache size cleanly to prevent unbounded growth across long sessions
      if (map.size >= MAX_CACHED_KEYS && !map.has(key)) {
        const oldestKey = map.keys().next().value;
        if (oldestKey !== undefined) {
          map.delete(oldestKey);
        }
      }
      map.set(key, rounded);

      const anchorDelta = computeScrollAnchorAdjustment(
        itemStart,
        scrollTopRef.current,
        prevEffective,
        rounded
      );
      if (anchorDelta !== 0) {
        pendingAnchorDeltaRef.current += anchorDelta;
      }

      scheduleMeasureFlush();
    },
    [scheduleMeasureFlush]
  );

  // Initialize single shared ResizeObserver for all currently mounted rows
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const meta = nodeMetaRef.current.get(entry.target);
        if (!meta) continue;
        const borderBox = entry.borderBoxSize?.[0];
        const height =
          borderBox && borderBox.blockSize > 0
            ? borderBox.blockSize
            : (entry.target as HTMLElement).offsetHeight;
        recordMeasuredHeight(meta.key, meta.index, height);
      }
    });
    rowObserverRef.current = observer;

    // Re-observe any nodes registered before the effect ran
    for (const node of observedByKeyRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      rowObserverRef.current = null;
      if (rafMeasureRef.current !== null) {
        window.cancelAnimationFrame(rafMeasureRef.current);
        rafMeasureRef.current = null;
      }
    };
  }, [recordMeasuredHeight]);

  const measureRow = useCallback(
    (itemKey: string, index: number, node: HTMLElement | null) => {
      const prevNode = observedByKeyRef.current.get(itemKey);
      if (prevNode && prevNode !== node) {
        rowObserverRef.current?.unobserve(prevNode);
        observedByKeyRef.current.delete(itemKey);
      }
      if (!node) return;

      nodeMetaRef.current.set(node, { key: itemKey, index });
      if (prevNode !== node) {
        observedByKeyRef.current.set(itemKey, node);
        rowObserverRef.current?.observe(node);
      }

      const immediateHeight = node.offsetHeight;
      if (immediateHeight > 0) {
        recordMeasuredHeight(itemKey, index, immediateHeight);
      }
    },
    [recordMeasuredHeight]
  );

  const range = useMemo(
    () => computeVirtualRange(layout, scrollTop, viewportHeight, overscan),
    [layout, scrollTop, viewportHeight, overscan]
  );

  const scrollToIndex = useCallback(
    (index: number, align: VirtualScrollAlign = "auto") => {
      const el = scrollElementRef.current;
      if (!el) return;
      const currentViewport = el.clientHeight > 0 ? el.clientHeight : viewportHeight;
      const nextTop = computeScrollToIndexOffset(
        layoutRef.current,
        index,
        el.scrollTop,
        currentViewport,
        align
      );
      el.scrollTop = nextTop;
      scrollTopRef.current = nextTop;
      setScrollTop(nextTop);
    },
    [viewportHeight]
  );

  const scrollToTop = useCallback(() => {
    const el = scrollElementRef.current;
    if (el) {
      el.scrollTop = 0;
    }
    scrollTopRef.current = 0;
    setScrollTop(0);
  }, []);

  return {
    scrollContainerRef,
    measureRow,
    startIndex: range.startIndex,
    endIndex: range.endIndex,
    totalHeight: range.totalHeight,
    paddingTop: range.paddingTop,
    paddingBottom: range.paddingBottom,
    renderedCount: range.renderedCount,
    scrollToIndex,
    scrollToTop,
  };
}

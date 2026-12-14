import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildVirtualLayout,
  computeScrollAnchorAdjustment,
  computeScrollToIndexOffset,
  computeVirtualRange,
  findIndexAtOffset,
} from "./virtualListEngine";

describe("virtualListEngine (dynamic-height O(log N) virtualizer)", () => {
  it("handles empty and small lists with zero spacer overhead", () => {
    const measured = new Map<string, number>();

    const emptyLayout = buildVirtualLayout(0, (i) => `k-${i}`, measured, () => 80);
    const emptyRange = computeVirtualRange(emptyLayout, 0, 600, 5);
    assert.equal(emptyRange.renderedCount, 0);
    assert.equal(emptyRange.totalHeight, 0);
    assert.equal(emptyRange.paddingTop, 0);
    assert.equal(emptyRange.paddingBottom, 0);

    const smallLayout = buildVirtualLayout(5, (i) => `k-${i}`, measured, () => 80);
    const smallRange = computeVirtualRange(smallLayout, 0, 600, 4);
    assert.equal(smallRange.startIndex, 0);
    assert.equal(smallRange.endIndex, 4);
    assert.equal(smallRange.renderedCount, 5);
    assert.equal(smallRange.paddingTop, 0);
    assert.equal(smallRange.paddingBottom, 0);
    assert.equal(smallRange.totalHeight, 400);
  });

  it("mounts only a tiny bounded slice for 10,000+ variable-height rows", () => {
    const measured = new Map<string, number>([
      ["row-0", 120],
      ["row-5000", 240],
      ["row-5001", 180],
    ]);

    const layout = buildVirtualLayout(
      10_000,
      (i) => `row-${i}`,
      measured,
      (i) => (i % 3 === 0 ? 110 : 84)
    );

    assert.equal(layout.count, 10_000);
    assert.ok(layout.totalHeight > 900_000);

    // Jump straight to middle of 10,000-row list
    const midOffset = layout.offsets[5000];
    assert.equal(findIndexAtOffset(layout, midOffset), 5000);

    const range = computeVirtualRange(layout, midOffset, 600, 6);
    assert.ok(range.startIndex <= 4994);
    assert.ok(range.endIndex >= 5005);
    assert.ok(range.renderedCount <= 25, `Expected <= 25 mounted rows, got ${range.renderedCount}`);
    assert.equal(range.paddingTop, layout.offsets[range.startIndex]);
    assert.equal(
      Math.round(range.paddingTop + (layout.offsets[range.endIndex + 1] - layout.offsets[range.startIndex]) + range.paddingBottom),
      Math.round(layout.totalHeight)
    );
  });

  it("computes scroll-anchoring deltas only for items strictly above the viewport", () => {
    // Item above scrollTop grows by 80px -> shift scrollTop by +80px
    assert.equal(computeScrollAnchorAdjustment(120, 400, 60, 140), 80);
    // Item above scrollTop shrinks by 40px -> shift scrollTop by -40px
    assert.equal(computeScrollAnchorAdjustment(120, 400, 140, 100), -40);
    // Item at or below scrollTop -> never shift scrollTop
    assert.equal(computeScrollAnchorAdjustment(400, 400, 60, 140), 0);
    assert.equal(computeScrollAnchorAdjustment(520, 400, 60, 140), 0);
    // At very top (scrollTop === 0) -> never shift scrollTop
    assert.equal(computeScrollAnchorAdjustment(0, 0, 60, 140), 0);
  });

  it("calculates exact scrollToIndex offsets for start, center, end, and auto alignments", () => {
    const layout = buildVirtualLayout(100, (i) => `item-${i}`, new Map(), () => 100);
    // Total height = 10,000, viewport = 500, maxScroll = 9,500
    assert.equal(computeScrollToIndexOffset(layout, 20, 0, 500, "start"), 2000);
    assert.equal(computeScrollToIndexOffset(layout, 20, 0, 500, "center"), 1800);
    assert.equal(computeScrollToIndexOffset(layout, 20, 0, 500, "end"), 1600);
    // Auto alignment: already visible item stays put
    assert.equal(computeScrollToIndexOffset(layout, 22, 2000, 500, "auto"), 2000);
    // Auto alignment: item below viewport scrolls minimally to bottom edge
    assert.equal(computeScrollToIndexOffset(layout, 30, 2000, 500, "auto"), 2600);
    // Auto alignment: item above viewport scrolls minimally to top edge
    assert.equal(computeScrollToIndexOffset(layout, 5, 2000, 500, "auto"), 500);
    // Clamps to valid scroll bounds
    assert.equal(computeScrollToIndexOffset(layout, 99, 0, 500, "start"), 9500);
    assert.equal(computeScrollToIndexOffset(layout, 0, 500, 500, "end"), 0);
  });
});

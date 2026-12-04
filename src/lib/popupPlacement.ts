export interface WorkAreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SmartPopupPlacementInput {
  /** Anchor X in physical pixels (typically cursor / selection end X). */
  anchorX: number;
  /** Anchor Y in physical pixels (typically cursor / selection end Y). */
  anchorY: number;
  /** Desired popup width in physical pixels. */
  popupWidth: number;
  /** Desired popup height in physical pixels. */
  popupHeight: number;
  /** Usable monitor work area (excluding taskbar) in physical pixels. */
  workArea: WorkAreaRect;
  /** Monitor DPI scale factor (e.g. 1.0, 1.25, 1.5, 2.0). */
  scaleFactor?: number;
  /** If true (e.g. compact icon bar), prefer placing above anchor before flipping below. */
  preferAbove?: boolean;
}

export interface SmartPopupPlacementResult {
  /** Clamped top-left X in physical pixels. */
  x: number;
  /** Clamped top-left Y in physical pixels. */
  y: number;
  /** Effective popup width guaranteed to fit inside the work area. */
  width: number;
  /** Effective popup height guaranteed to fit inside the work area. */
  height: number;
  /** Chosen vertical placement relative to the anchor. */
  verticalPlacement: "below" | "above" | "clamped";
  /** Chosen horizontal alignment relative to the anchor. */
  horizontalAlignment: "start" | "end" | "clamped";
}

/**
 * Computes an intelligent, taskbar-aware popup position that:
 * 1. Keeps the entire popup strictly inside the active monitor's usable work area.
 * 2. Automatically flips above the selection/cursor when opening below would clip
 *    off-screen or hide behind the taskbar (and vice-versa when `preferAbove` is true).
 * 3. Aligns horizontally near the cursor without crossing monitor edges.
 * 4. Caps effective popup dimensions safely on very small or high-DPI screens.
 *
 * Mirrors `compute_smart_popup_position` in `src-tauri/src/lib.rs` 1:1.
 */
export function computeSmartPopupPosition(
  input: SmartPopupPlacementInput
): SmartPopupPlacementResult {
  const scale =
    Number.isFinite(input.scaleFactor) && (input.scaleFactor ?? 1) > 0
      ? (input.scaleFactor as number)
      : 1;
  const preferAbove = Boolean(input.preferAbove);

  const workX = input.workArea.x;
  const workY = input.workArea.y;
  const workW = Math.max(1, input.workArea.width);
  const workH = Math.max(1, input.workArea.height);
  const workRight = workX + workW;
  const workBottom = workY + workH;

  const edgeMargin = Math.round(12 * scale);
  const gapBelow = Math.round(14 * scale);
  const gapAbove = Math.round(24 * scale);
  const horizontalLead = Math.round(20 * scale);

  const maxUsableW = Math.max(1, workW - edgeMargin * 2);
  const maxUsableH = Math.max(1, workH - edgeMargin * 2);
  const effW = Math.min(Math.max(1, input.popupWidth), maxUsableW);
  const effH = Math.min(Math.max(1, input.popupHeight), maxUsableH);

  const minX = workX + edgeMargin;
  const maxX = Math.max(minX, workRight - edgeMargin - effW);
  const minY = workY + edgeMargin;
  const maxY = Math.max(minY, workBottom - edgeMargin - effH);

  // --- Vertical placement: smart below <-> above flip ---
  const belowY = input.anchorY + gapBelow;
  const aboveY = input.anchorY - gapAbove - effH;
  const spaceBelow = workBottom - edgeMargin - belowY;
  const spaceAbove = input.anchorY - gapAbove - (workY + edgeMargin);

  let rawY: number;
  let verticalPlacement: "below" | "above" | "clamped";

  if (!preferAbove) {
    if (spaceBelow >= effH) {
      rawY = belowY;
      verticalPlacement = "below";
    } else if (spaceAbove >= effH) {
      rawY = aboveY;
      verticalPlacement = "above";
    } else if (spaceAbove > spaceBelow) {
      rawY = minY;
      verticalPlacement = "clamped";
    } else {
      rawY = maxY;
      verticalPlacement = "clamped";
    }
  } else {
    if (spaceAbove >= effH) {
      rawY = aboveY;
      verticalPlacement = "above";
    } else if (spaceBelow >= effH) {
      rawY = belowY;
      verticalPlacement = "below";
    } else if (spaceBelow > spaceAbove) {
      rawY = maxY;
      verticalPlacement = "clamped";
    } else {
      rawY = minY;
      verticalPlacement = "clamped";
    }
  }

  const clampedY = Math.min(Math.max(Math.round(rawY), minY), maxY);

  // --- Horizontal placement: natural start-align, flip to end-align near right edge ---
  const startX = input.anchorX - horizontalLead;
  const endX = input.anchorX + horizontalLead - effW;

  let rawX: number;
  let horizontalAlignment: "start" | "end" | "clamped";

  if (startX >= minX && startX <= maxX) {
    rawX = startX;
    horizontalAlignment = "start";
  } else if (startX > maxX && endX >= minX && endX <= maxX) {
    rawX = endX;
    horizontalAlignment = "end";
  } else {
    rawX = startX;
    horizontalAlignment = "clamped";
  }

  const clampedX = Math.min(Math.max(Math.round(rawX), minX), maxX);

  return {
    x: clampedX,
    y: clampedY,
    width: Math.round(effW),
    height: Math.round(effH),
    verticalPlacement,
    horizontalAlignment,
  };
}

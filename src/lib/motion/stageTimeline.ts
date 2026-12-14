export type ExtrapolationType = "extend" | "clamp" | "identity";

export interface InterpolateOptions {
  extrapolateLeft?: ExtrapolationType;
  extrapolateRight?: ExtrapolationType;
}

export interface SpringPhysicsConfig {
  damping?: number;
  stiffness?: number;
  mass?: number;
  overshootClamping?: boolean;
}

export interface EvaluateSpringParams {
  frame: number;
  fps: number;
  config?: SpringPhysicsConfig;
  from?: number;
  to?: number;
}

export interface TimelineAdvanceResult {
  nextFrame: number;
  completed: boolean;
}

const DEFAULT_SPRING: Required<SpringPhysicsConfig> = {
  damping: 10,
  stiffness: 100,
  mass: 1,
  overshootClamping: false,
};

/**
 * Piecewise-linear interpolation between monotonic `inputRange` and `outputRange`.
 * Drop-in deterministic replacement for Remotion's `interpolate()` with zero external runtime.
 */
export function interpolateRange(
  input: number,
  inputRange: readonly number[],
  outputRange: readonly number[],
  options: InterpolateOptions = {}
): number {
  const count = Math.min(inputRange.length, outputRange.length);
  if (count === 0) return 0;
  if (count === 1) return outputRange[0];

  const extrapolateLeft = options.extrapolateLeft ?? "extend";
  const extrapolateRight = options.extrapolateRight ?? "extend";

  if (input <= inputRange[0]) {
    if (extrapolateLeft === "clamp") return outputRange[0];
    if (extrapolateLeft === "identity") return input;
    const span = inputRange[1] - inputRange[0];
    if (span === 0) return outputRange[0];
    const ratio = (input - inputRange[0]) / span;
    return outputRange[0] + ratio * (outputRange[1] - outputRange[0]);
  }

  const last = count - 1;
  if (input >= inputRange[last]) {
    if (extrapolateRight === "clamp") return outputRange[last];
    if (extrapolateRight === "identity") return input;
    const span = inputRange[last] - inputRange[last - 1];
    if (span === 0) return outputRange[last];
    const ratio = (input - inputRange[last - 1]) / span;
    return outputRange[last - 1] + ratio * (outputRange[last] - outputRange[last - 1]);
  }

  for (let i = 0; i < last; i++) {
    const inStart = inputRange[i];
    const inEnd = inputRange[i + 1];
    if (input >= inStart && input <= inEnd) {
      const span = inEnd - inStart;
      if (span === 0) return outputRange[i + 1];
      const ratio = (input - inStart) / span;
      return outputRange[i] + ratio * (outputRange[i + 1] - outputRange[i]);
    }
  }

  return outputRange[last];
}

/**
 * Analytical closed-form damped harmonic oscillator spring solver.
 * Evaluates in O(1) time for any `(frame, fps)` without numerical drift.
 */
export function evaluateSpring({
  frame,
  fps,
  config,
  from = 0,
  to = 1,
}: EvaluateSpringParams): number {
  if (!Number.isFinite(frame) || frame <= 0) return from;
  const safeFps = Math.max(1, Number.isFinite(fps) ? fps : 60);
  const t = frame / safeFps;

  const damping = Math.max(0.01, config?.damping ?? DEFAULT_SPRING.damping);
  const stiffness = Math.max(0.01, config?.stiffness ?? DEFAULT_SPRING.stiffness);
  const mass = Math.max(0.01, config?.mass ?? DEFAULT_SPRING.mass);
  const overshootClamping = config?.overshootClamping ?? DEFAULT_SPRING.overshootClamping;

  const omega0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));

  let progress: number;
  if (zeta < 1) {
    // Underdamped spring
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-zeta * omega0 * t);
    progress =
      1 -
      envelope *
        (Math.cos(omegaD * t) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * t));
  } else if (Math.abs(zeta - 1) < 1e-6) {
    // Critically damped spring
    const envelope = Math.exp(-omega0 * t);
    progress = 1 - envelope * (1 + omega0 * t);
  } else {
    // Overdamped spring
    const root = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega0 * (zeta - root);
    const r2 = -omega0 * (zeta + root);
    const c1 = r2 / (r2 - r1);
    const c2 = -r1 / (r2 - r1);
    progress = 1 - (c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t));
  }

  if (Math.abs(1 - progress) < 1e-4 && t > 0.2) {
    progress = 1;
  }

  if (overshootClamping) {
    progress = Math.max(0, Math.min(1, progress));
  }

  return from + (to - from) * progress;
}

/**
 * Advances a continuous frame cursor by `deltaMs` at `fps`, respecting loop & clamp bounds.
 */
export function advanceTimelineFrame(
  currentFrame: number,
  deltaMs: number,
  fps: number,
  totalFrames: number,
  loop: boolean
): TimelineAdvanceResult {
  const safeTotal = Math.max(1, Math.floor(totalFrames));
  const safeFps = Math.max(1, fps);
  const clampedDelta = Math.max(0, Math.min(deltaMs, 100));
  const rawNext = currentFrame + (clampedDelta / 1000) * safeFps;

  if (rawNext >= safeTotal) {
    if (loop) {
      return {
        nextFrame: rawNext % safeTotal,
        completed: false,
      };
    }
    return {
      nextFrame: safeTotal - 1,
      completed: true,
    };
  }

  return {
    nextFrame: Math.max(0, rawNext),
    completed: false,
  };
}

/**
 * Computes the uniform scale ratio needed to fit a logical `stageWidth × stageHeight`
 * composition inside a live DOM container without clipping or distortion.
 */
export function computeStageScale(
  containerWidth: number,
  containerHeight: number,
  stageWidth: number,
  stageHeight: number
): number {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(stageWidth) ||
    containerWidth <= 0 ||
    stageWidth <= 0
  ) {
    return 1;
  }
  const scaleX = containerWidth / stageWidth;
  if (
    Number.isFinite(containerHeight) &&
    Number.isFinite(stageHeight) &&
    containerHeight > 0 &&
    stageHeight > 0
  ) {
    return Math.min(scaleX, containerHeight / stageHeight);
  }
  return scaleX;
}

/**
 * Formats a frame number at `fps` into `MM:SS` tabular display format.
 */
export function formatFrameTimecode(frame: number, fps: number): string {
  const safeFps = Math.max(1, fps);
  const totalSeconds = Math.max(0, Math.floor(frame / safeFps));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

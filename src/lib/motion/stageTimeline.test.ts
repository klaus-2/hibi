import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advanceTimelineFrame,
  computeStageScale,
  evaluateSpring,
  formatFrameTimecode,
  interpolateRange,
} from "@/lib/motion/stageTimeline";

describe("stageTimeline (zero-dependency 60fps SVG + Motion timeline engine)", () => {
  it("interpolates linear and multi-segment ranges with clamp, extend, and identity modes", () => {
    assert.equal(interpolateRange(5, [0, 10], [0, 100]), 50);
    assert.equal(interpolateRange(15, [0, 10, 20], [0, 50, 150]), 100);

    // Clamping
    assert.equal(
      interpolateRange(-10, [0, 10], [20, 80], { extrapolateLeft: "clamp" }),
      20
    );
    assert.equal(
      interpolateRange(50, [0, 10], [20, 80], { extrapolateRight: "clamp" }),
      80
    );

    // Extending (default)
    assert.equal(interpolateRange(15, [0, 10], [0, 100]), 150);
    assert.equal(interpolateRange(-5, [0, 10], [0, 100]), -50);

    // Identity extrapolation
    assert.equal(
      interpolateRange(-7, [0, 10], [20, 80], { extrapolateLeft: "identity" }),
      -7
    );
    assert.equal(
      interpolateRange(99, [0, 10], [20, 80], { extrapolateRight: "identity" }),
      99
    );
  });

  it("evaluates underdamped, critically damped, and overdamped closed-form springs", () => {
    // At frame <= 0 returns `from`
    assert.equal(evaluateSpring({ frame: 0, fps: 60 }), 0);
    assert.equal(evaluateSpring({ frame: -5, fps: 60, from: 10, to: 50 }), 10);

    // Underdamped spring settles to 1
    const mid = evaluateSpring({
      frame: 12,
      fps: 60,
      config: { damping: 14, stiffness: 180, mass: 0.7 },
    });
    const settled = evaluateSpring({
      frame: 120,
      fps: 60,
      config: { damping: 14, stiffness: 180, mass: 0.7 },
    });
    assert.ok(mid > 0.3 && mid < 1.25, `expected smooth mid-spring progress, got ${mid}`);
    assert.equal(settled, 1);

    // Critically damped (zeta = 1 -> damping = 2 * sqrt(k * m) = 20)
    const crit = evaluateSpring({
      frame: 30,
      fps: 60,
      config: { damping: 20, stiffness: 100, mass: 1 },
    });
    assert.ok(crit > 0.85 && crit <= 1, `expected critically damped progress, got ${crit}`);

    // Overdamped (zeta > 1) never overshoots 1
    const over = evaluateSpring({
      frame: 25,
      fps: 60,
      config: { damping: 32, stiffness: 100, mass: 1 },
    });
    assert.ok(over > 0.4 && over <= 1, `expected overdamped monotonic progress, got ${over}`);

    // Overshoot clamping bounds output to [0, 1]
    for (let f = 0; f <= 60; f++) {
      const clamped = evaluateSpring({
        frame: f,
        fps: 60,
        config: { damping: 4, stiffness: 260, mass: 1, overshootClamping: true },
      });
      assert.ok(clamped >= 0 && clamped <= 1, `overshootClamping violated at frame ${f}: ${clamped}`);
    }
  });

  it("advances frames accurately across display refresh rates with delta clamping and looping", () => {
    const step60 = advanceTimelineFrame(0, 1000 / 60, 60, 900, true);
    assert.ok(Math.abs(step60.nextFrame - 1) < 1e-6);
    assert.equal(step60.completed, false);

    // Huge background tab jump (>100ms) is clamped to 100ms (= 6 frames at 60fps)
    const clampedJump = advanceTimelineFrame(10, 5000, 60, 900, true);
    assert.equal(clampedJump.nextFrame, 16);

    // Looping wraps cleanly
    const looped = advanceTimelineFrame(898, 50, 60, 900, true);
    assert.equal(looped.nextFrame, 1);
    assert.equal(looped.completed, false);

    // Non-looping stops at last frame
    const ended = advanceTimelineFrame(898, 50, 60, 900, false);
    assert.equal(ended.nextFrame, 899);
    assert.equal(ended.completed, true);
  });

  it("computes responsive stage scale ratios and MM:SS timecodes", () => {
    assert.equal(computeStageScale(960, 540, 960, 540), 1);
    assert.equal(computeStageScale(480, 270, 960, 540), 0.5);
    assert.equal(computeStageScale(1200, 270, 960, 540), 0.5);
    assert.equal(computeStageScale(0, 0, 960, 540), 1);

    assert.equal(formatFrameTimecode(0, 60), "00:00");
    assert.equal(formatFrameTimecode(180, 60), "00:03");
    assert.equal(formatFrameTimecode(900, 60), "00:15");
    assert.equal(formatFrameTimecode(3660, 60), "01:01");
  });
});

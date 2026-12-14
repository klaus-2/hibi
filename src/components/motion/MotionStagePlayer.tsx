import React, {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  advanceTimelineFrame,
  computeStageScale,
  formatFrameTimecode,
} from "@/lib/motion/stageTimeline";

export interface StageTimelineContextValue {
  frame: number;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  playing: boolean;
  reducedMotion: boolean;
}

const StageTimelineContext = createContext<StageTimelineContextValue>({
  frame: 0,
  fps: 60,
  width: 960,
  height: 540,
  durationInFrames: 180,
  playing: false,
  reducedMotion: false,
});

export function useStageFrame(): number {
  return useContext(StageTimelineContext).frame;
}

export function useStageConfig(): StageTimelineContextValue {
  return useContext(StageTimelineContext);
}

export interface StageFillProps {
  children?: React.ReactNode;
  style?: React.CSSProperties;
  className?: string;
}

export function StageFill({ children, style, className }: StageFillProps) {
  return (
    <div
      className={className}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export interface StageSequenceProps {
  from: number;
  durationInFrames: number;
  children: React.ReactNode;
  sceneKey?: string;
  animateTransition?: boolean;
}

export function StageSequence({
  from,
  durationInFrames,
  children,
  sceneKey,
  animateTransition = true,
}: StageSequenceProps) {
  const parent = useContext(StageTimelineContext);
  const localFrame = parent.frame - from;
  const isVisible = localFrame >= 0 && localFrame < durationInFrames;

  const childContext = useMemo<StageTimelineContextValue>(
    () => ({
      ...parent,
      frame: Math.max(0, localFrame),
      durationInFrames,
    }),
    [durationInFrames, localFrame, parent]
  );

  if (!animateTransition || parent.reducedMotion) {
    if (!isVisible) return null;
    return (
      <StageTimelineContext.Provider value={childContext}>
        <div style={{ position: "absolute", inset: 0 }}>{children}</div>
      </StageTimelineContext.Provider>
    );
  }

  return (
    <AnimatePresence mode="sync" initial={false}>
      {isVisible ? (
        <StageTimelineContext.Provider value={childContext}>
          <motion.div
            key={sceneKey ?? `seq-${from}`}
            initial={{ opacity: 0, scale: 0.992 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            style={{ position: "absolute", inset: 0 }}
          >
            {children}
          </motion.div>
        </StageTimelineContext.Provider>
      ) : null}
    </AnimatePresence>
  );
}

export interface StageChapterMarker {
  id: string;
  startFrame: number;
  label: string;
}

export interface MotionStagePlayerRef {
  seekTo: (frame: number) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  getCurrentFrame: () => number;
}

export interface MotionStagePlayerProps {
  compositionWidth: number;
  compositionHeight: number;
  durationInFrames: number;
  fps?: number;
  autoPlay?: boolean;
  loop?: boolean;
  controls?: boolean;
  chapters?: readonly StageChapterMarker[];
  onFrameChange?: (frame: number) => void;
  ariaLabel?: string;
  playLabel?: string;
  pauseLabel?: string;
  restartLabel?: string;
  scrubLabel?: string;
  children: React.ReactNode;
}

export const MotionStagePlayer = forwardRef<MotionStagePlayerRef, MotionStagePlayerProps>(
  function MotionStagePlayer(
    {
      compositionWidth,
      compositionHeight,
      durationInFrames,
      fps = 60,
      autoPlay = true,
      loop = true,
      controls = true,
      chapters,
      onFrameChange,
      ariaLabel = "Interactive animated preview",
      playLabel = "Play",
      pauseLabel = "Pause",
      restartLabel = "Restart",
      scrubLabel = "Timeline progress",
      children,
    },
    ref
  ) {
    const prefersReducedMotion = Boolean(useReducedMotion());
    const containerRef = useRef<HTMLDivElement>(null);
    const frameFloatRef = useRef(0);
    const lastNotifiedFrameRef = useRef(0);
    const onFrameChangeRef = useRef(onFrameChange);
    onFrameChangeRef.current = onFrameChange;

    const [frame, setFrame] = useState(0);
    const [playing, setPlaying] = useState(() => autoPlay && !prefersReducedMotion);
    const [scale, setScale] = useState(1);

    const safeTotal = Math.max(1, Math.floor(durationInFrames));

    const commitFrame = useCallback(
      (targetFrame: number) => {
        const clamped = Math.max(0, Math.min(safeTotal - 1, targetFrame));
        frameFloatRef.current = clamped;
        const floored = Math.floor(clamped);
        setFrame(floored);
        if (floored !== lastNotifiedFrameRef.current) {
          lastNotifiedFrameRef.current = floored;
          onFrameChangeRef.current?.(floored);
        }
      },
      [safeTotal]
    );

    useImperativeHandle(
      ref,
      () => ({
        seekTo: (nextFrame: number) => {
          commitFrame(nextFrame);
        },
        play: () => {
          if (frameFloatRef.current >= safeTotal - 1 && !loop) {
            commitFrame(0);
          }
          setPlaying(true);
        },
        pause: () => {
          setPlaying(false);
        },
        toggle: () => {
          setPlaying((prev) => {
            if (!prev && frameFloatRef.current >= safeTotal - 1 && !loop) {
              commitFrame(0);
            }
            return !prev;
          });
        },
        getCurrentFrame: () => Math.floor(frameFloatRef.current),
      }),
      [commitFrame, loop, safeTotal]
    );

    // Responsive uniform scaling for logical stage coordinates
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;

      const updateScale = () => {
        const width = el.clientWidth;
        const height = el.clientHeight;
        if (width > 0) {
          setScale(
            computeStageScale(width, height, compositionWidth, compositionHeight)
          );
        }
      };

      updateScale();
      if (typeof ResizeObserver === "undefined") {
        window.addEventListener("resize", updateScale);
        return () => window.removeEventListener("resize", updateScale);
      }

      const observer = new ResizeObserver(updateScale);
      observer.observe(el);
      return () => observer.disconnect();
    }, [compositionHeight, compositionWidth]);

    // Delta-time accurate rAF playback loop (pauses automatically when tab is hidden)
    useEffect(() => {
      if (!playing) return;
      let rafId = 0;
      let lastTs: number | null = null;

      const tick = (ts: number) => {
        if (typeof document !== "undefined" && document.hidden) {
          lastTs = ts;
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        if (lastTs === null) {
          lastTs = ts;
        }
        const deltaMs = ts - lastTs;
        lastTs = ts;

        const advanced = advanceTimelineFrame(
          frameFloatRef.current,
          deltaMs,
          fps,
          safeTotal,
          loop
        );
        frameFloatRef.current = advanced.nextFrame;
        const floored = Math.floor(advanced.nextFrame);
        if (floored !== lastNotifiedFrameRef.current) {
          lastNotifiedFrameRef.current = floored;
          setFrame(floored);
          onFrameChangeRef.current?.(floored);
        }

        if (advanced.completed) {
          setPlaying(false);
          return;
        }
        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);
      return () => {
        window.cancelAnimationFrame(rafId);
      };
    }, [fps, loop, playing, safeTotal]);

    const contextValue = useMemo<StageTimelineContextValue>(
      () => ({
        frame,
        fps,
        width: compositionWidth,
        height: compositionHeight,
        durationInFrames: safeTotal,
        playing,
        reducedMotion: prefersReducedMotion,
      }),
      [compositionHeight, compositionWidth, fps, frame, playing, prefersReducedMotion, safeTotal]
    );

    const progressPct = safeTotal > 1 ? (frame / (safeTotal - 1)) * 100 : 100;

    const handleStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        commitFrame(frame - 15);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        commitFrame(frame + 15);
      } else if (e.key === "Home") {
        e.preventDefault();
        commitFrame(0);
      } else if (e.key === "End") {
        e.preventDefault();
        commitFrame(safeTotal - 1);
      }
    };

    const handleScrubPointer = (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      commitFrame(Math.round(ratio * (safeTotal - 1)));
    };

    return (
      <div
        className="flex w-full flex-col select-none"
        role="region"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={handleStageKeyDown}
        data-testid="motion-stage-player"
        data-playing={playing ? "true" : "false"}
      >
        {/* Scaled 16:9 Stage Surface */}
        <div
          ref={containerRef}
          className="relative w-full overflow-hidden bg-[var(--hibi-bg)]"
          style={{ aspectRatio: `${compositionWidth} / ${compositionHeight}` }}
        >
          <StageTimelineContext.Provider value={contextValue}>
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: compositionWidth,
                height: compositionHeight,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
                willChange: playing ? "transform" : undefined,
              }}
            >
              {children}
            </div>
          </StageTimelineContext.Provider>
        </div>

        {/* Minimal Solid Transport Bar */}
        {controls ? (
          <div className="flex items-center gap-2.5 border-t border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-3 py-2">
            <button
              type="button"
              data-testid="motion-stage-toggle"
              aria-label={playing ? pauseLabel : playLabel}
              onClick={() => setPlaying((p) => !p)}
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
            >
              {playing ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
              )}
            </button>

            <button
              type="button"
              data-testid="motion-stage-restart"
              aria-label={restartLabel}
              onClick={() => {
                commitFrame(0);
                setPlaying(true);
              }}
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>

            {/* Interactive Scrub Bar with Chapter Markers */}
            <div
              role="slider"
              tabIndex={0}
              aria-label={scrubLabel}
              aria-valuemin={0}
              aria-valuemax={safeTotal - 1}
              aria-valuenow={frame}
              aria-valuetext={`${formatFrameTimecode(frame, fps)} / ${formatFrameTimecode(safeTotal, fps)}`}
              data-testid="motion-stage-scrubber"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                handleScrubPointer(e);
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) {
                  handleScrubPointer(e);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  commitFrame(frame - 15);
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  commitFrame(frame + 15);
                }
              }}
              className="relative flex h-6 flex-1 cursor-pointer items-center"
            >
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-elevated)]">
                <motion.div
                  className="h-full rounded-full bg-[var(--hibi-accent)]"
                  style={{ width: `${progressPct}%` }}
                  transition={{ duration: 0.04, ease: "linear" }}
                />
                {chapters?.map((chapter) => {
                  if (chapter.startFrame <= 0) return null;
                  const pct = (chapter.startFrame / safeTotal) * 100;
                  return (
                    <span
                      key={chapter.id}
                      aria-hidden="true"
                      style={{ left: `${pct}%` }}
                      className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--hibi-bg)]/80"
                    />
                  );
                })}
              </div>
              <span
                aria-hidden="true"
                style={{ left: `${progressPct}%` }}
                className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--hibi-bg)] bg-[var(--hibi-accent)] shadow-xs"
              />
            </div>

            <span
              data-testid="motion-stage-timecode"
              className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]"
            >
              {formatFrameTimecode(frame, fps)} / {formatFrameTimecode(safeTotal, fps)}
            </span>
          </div>
        ) : null}
      </div>
    );
  }
);

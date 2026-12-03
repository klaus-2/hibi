import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AnimatePresence,
  motion,
  useAnimate,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "motion/react";
import { HIBI_COLORS, MOCHI_BODY_PATH } from "@brand/palette";
import {
  computeMascotPointerPhysics,
  formatLanguagePairGlyphs,
  sparklePath,
  starPoints,
  type HibiTranslatorMood,
} from "@/lib/mascot/hibiMascotEngine";
import { useI18n } from "@/lib/i18n/useI18n";

interface AnimeBurstParticle {
  id: number;
  kind: "petal" | "star" | "sparkle" | "heart" | "glyph";
  glyph?: string;
  color: string;
  angle: number;
  distance: number;
  size: number;
  rotate: number;
  delay: number;
}

export interface HibiTranslateMotionProps {
  mood?: HibiTranslatorMood;
  size?: number;
  sticker?: boolean;
  interactive?: boolean;
  trackWindowPointer?: boolean;
  sourceLangCode?: string;
  targetLangCode?: string;
  celebrateSeq?: number;
  className?: string;
  alt?: string;
  title?: string;
  onPet?: (nextCombo: number) => void;
  onClick?: () => void;
}

function buildAnimeBurst(seed: number, fromGlyph: string, toGlyph: string): AnimeBurstParticle[] {
  const specs: Omit<AnimeBurstParticle, "id">[] = [
    { kind: "petal", color: "#F9A8D4", angle: -148, distance: 124, size: 1.0, rotate: -52, delay: 0 },
    { kind: "star", color: "#FDE68A", angle: -118, distance: 138, size: 1.08, rotate: 48, delay: 0.02 },
    { kind: "glyph", glyph: fromGlyph, color: HIBI_COLORS.translate, angle: -95, distance: 146, size: 1.0, rotate: -14, delay: 0.01 },
    { kind: "heart", color: HIBI_COLORS.live, angle: -72, distance: 142, size: 0.94, rotate: 16, delay: 0.03 },
    { kind: "glyph", glyph: toGlyph, color: HIBI_COLORS.translateSoft, angle: -44, distance: 132, size: 0.96, rotate: 22, delay: 0.02 },
    { kind: "sparkle", color: HIBI_COLORS.matcha, angle: -20, distance: 116, size: 0.92, rotate: 64, delay: 0.04 },
    { kind: "star", color: "#DDD6FE", angle: -168, distance: 112, size: 0.85, rotate: -40, delay: 0.05 },
  ];
  return specs.map((spec, idx) => ({ ...spec, id: seed * 10 + idx }));
}

/**
 * High-craft Framer Motion (motion/react) interactive anime rig for the Hibi translator mascot.
 * Faithfully preserves the signature round mochi silhouette, purple glasses, magnifying glass,
 * floating あ→A badge, and live die-cut white sticker border across all 9 reactive moods.
 */
export function HibiTranslateMotion({
  mood = "idle",
  size = 116,
  sticker = true,
  interactive = true,
  trackWindowPointer = false,
  sourceLangCode = "auto",
  targetLangCode = "pt",
  celebrateSeq = 0,
  className = "",
  alt,
  title,
  onPet,
  onClick,
}: HibiTranslateMotionProps) {
  const { t } = useI18n();
  const resolvedAlt = alt ?? t("ui_mascot.animated_alt");
  const uid = useId().replace(/:/g, "");
  const clipId = `hibi-tr-clip-${uid}`;
  const stickerFilterId = `hibi-tr-sticker-${uid}`;
  const auraGradId = `hibi-tr-aura-${uid}`;
  const scanGradId = `hibi-tr-scan-${uid}`;

  const prefersReducedMotion = useReducedMotion();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [boingScope, animateBoing] = useAnimate<SVGGElement>();

  const [isHovered, setIsHovered] = useState(false);
  const [isPressed, setIsPressed] = useState(false);
  const [localCelebrate, setLocalCelebrate] = useState(false);
  const [particles, setParticles] = useState<AnimeBurstParticle[]>([]);

  const petComboRef = useRef(0);
  const petResetTimerRef = useRef<number | null>(null);
  const happyTimerRef = useRef<number | null>(null);
  const burstTimersRef = useRef<number[]>([]);
  const burstIdRef = useRef(0);
  const boingDirRef = useRef(1);
  const lastCelebrateSeqRef = useRef(celebrateSeq);

  const pairGlyphs = useMemo(
    () => formatLanguagePairGlyphs(sourceLangCode, targetLangCode),
    [sourceLangCode, targetLangCode]
  );

  const effectiveMood: HibiTranslatorMood = localCelebrate ? "celebrate" : mood;
  const isHappy = effectiveMood === "celebrate";
  const isSleeping = effectiveMood === "sleep";
  const isScanning = effectiveMood === "ocr" || effectiveMood === "translating";
  const isListening = effectiveMood === "listening";
  const isSpeaking = effectiveMood === "speaking";
  const isTyping = effectiveMood === "typing";
  const isError = effectiveMood === "error";

  // Spring-driven pointer physics (zero React re-renders on mouse move)
  const rawGazeX = useMotionValue(0);
  const rawGazeY = useMotionValue(0);
  const rawTilt = useMotionValue(0);
  const rawGlintX = useMotionValue(0);
  const rawBadgeX = useMotionValue(0);
  const rawBadgeY = useMotionValue(0);

  const gazeX = useSpring(rawGazeX, { stiffness: 280, damping: 22, mass: 0.55 });
  const gazeY = useSpring(rawGazeY, { stiffness: 280, damping: 22, mass: 0.55 });
  const headTilt = useSpring(rawTilt, { stiffness: 220, damping: 18, mass: 0.7 });
  const glintX = useSpring(rawGlintX, { stiffness: 260, damping: 24, mass: 0.5 });
  const badgeX = useSpring(rawBadgeX, { stiffness: 190, damping: 16, mass: 0.8 });
  const badgeY = useSpring(rawBadgeY, { stiffness: 190, damping: 16, mass: 0.8 });

  useEffect(() => {
    return () => {
      if (happyTimerRef.current !== null) window.clearTimeout(happyTimerRef.current);
      if (petResetTimerRef.current !== null) window.clearTimeout(petResetTimerRef.current);
      burstTimersRef.current.forEach((id) => window.clearTimeout(id));
      burstTimersRef.current = [];
    };
  }, []);

  // When typing, Hibi glances eagerly toward the left source textarea
  useEffect(() => {
    if (prefersReducedMotion) return;
    if (isTyping && !isHovered) {
      rawGazeX.set(-3.8);
      rawGazeY.set(0.6);
      rawTilt.set(-5.2);
      return;
    }
    if (!isHovered && !trackWindowPointer) {
      rawGazeX.set(0);
      rawGazeY.set(0);
      rawTilt.set(0);
      rawGlintX.set(0);
      rawBadgeX.set(0);
      rawBadgeY.set(0);
    }
  }, [
    isHovered,
    isTyping,
    prefersReducedMotion,
    rawBadgeX,
    rawBadgeY,
    rawGazeX,
    rawGazeY,
    rawGlintX,
    rawTilt,
    trackWindowPointer,
  ]);

  const applyPointerPosition = useCallback(
    (clientX: number, clientY: number) => {
      if (prefersReducedMotion || isSleeping) return;
      const el = wrapRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height * 0.54;
      const physics = computeMascotPointerPhysics(
        clientX - cx,
        clientY - cy,
        rect.width,
        rect.height
      );
      rawGazeX.set(physics.gazeX);
      rawGazeY.set(physics.gazeY);
      rawTilt.set(isTyping ? Math.min(-1.5, physics.tiltDeg * 0.65) : physics.tiltDeg);
      rawGlintX.set(physics.glintX);
      rawBadgeX.set(physics.badgeX);
      rawBadgeY.set(physics.badgeY);
    },
    [
      isSleeping,
      isTyping,
      prefersReducedMotion,
      rawBadgeX,
      rawBadgeY,
      rawGazeX,
      rawGazeY,
      rawGlintX,
      rawTilt,
    ]
  );

  // Optional window-wide cursor gaze tracking (passive, zero state updates)
  useEffect(() => {
    if (!interactive || !trackWindowPointer || prefersReducedMotion) return;
    let rafId = 0;
    const onMove = (ev: PointerEvent) => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        applyPointerPosition(ev.clientX, ev.clientY);
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [applyPointerPosition, interactive, prefersReducedMotion, trackWindowPointer]);

  const fireBoingBurst = useCallback(
    (withHappyState: boolean) => {
      if (withHappyState) {
        setLocalCelebrate(true);
        if (happyTimerRef.current !== null) window.clearTimeout(happyTimerRef.current);
        happyTimerRef.current = window.setTimeout(() => {
          setLocalCelebrate(false);
        }, 780);
      }

      if (prefersReducedMotion) return;

      const dir = boingDirRef.current;
      boingDirRef.current = -dir;

      if (boingScope.current) {
        void animateBoing(
          boingScope.current,
          {
            y: [7, -26, 4, -7, 0],
            scaleX: [1.18, 0.84, 1.09, 0.97, 1],
            scaleY: [0.8, 1.22, 0.9, 1.04, 1],
            rotate: [0, dir * 10, -dir * 4.5, 0],
          },
          {
            duration: 0.64,
            times: [0, 0.28, 0.56, 0.8, 1],
            ease: [0.34, 1.56, 0.64, 1],
          }
        );
      }

      const seed = ++burstIdRef.current;
      const batch = buildAnimeBurst(seed, pairGlyphs.fromGlyph, pairGlyphs.toGlyph);
      setParticles((prev) => [...prev.slice(-14), ...batch]);
      const tId = window.setTimeout(() => {
        setParticles((prev) => prev.filter((item) => !batch.some((b) => b.id === item.id)));
      }, 820);
      burstTimersRef.current.push(tId);
    },
    [animateBoing, boingScope, pairGlyphs.fromGlyph, pairGlyphs.toGlyph, prefersReducedMotion]
  );

  // React to external celebration sequences (e.g. translation finished / copied / favorited)
  useEffect(() => {
    if (celebrateSeq !== lastCelebrateSeqRef.current) {
      lastCelebrateSeqRef.current = celebrateSeq;
      if (celebrateSeq > 0) {
        fireBoingBurst(true);
      }
    }
  }, [celebrateSeq, fireBoingBurst]);

  const handleActivate = useCallback(() => {
    if (!interactive) return;
    petComboRef.current += 1;
    const nextCombo = petComboRef.current;

    if (petResetTimerRef.current !== null) window.clearTimeout(petResetTimerRef.current);
    petResetTimerRef.current = window.setTimeout(() => {
      petComboRef.current = 0;
    }, 3200);

    fireBoingBurst(true);
    onPet?.(nextCombo);
    onClick?.();
  }, [fireBoingBurst, interactive, onClick, onPet]);

  const ambientBodyAnimate = useMemo(() => {
    if (prefersReducedMotion) return { y: 0, scaleX: 1, scaleY: 1, rotate: 0 };
    if (isHappy) return { y: [0, -6, 0], scaleX: [1, 0.96, 1], scaleY: [1, 1.05, 1], rotate: 0 };
    if (isScanning) {
      return {
        y: [1, -6, 1],
        scaleX: [1.02, 0.98, 1.02],
        scaleY: [0.98, 1.03, 0.98],
        rotate: [-2.5, 2.5, -2.5],
      };
    }
    if (isListening || isSpeaking) {
      return {
        y: [1, -5.5, 1],
        scaleX: [1.025, 0.975, 1.025],
        scaleY: [0.975, 1.035, 0.975],
        rotate: [-4.5, 4.5, -4.5],
      };
    }
    if (isSleeping) {
      return {
        y: [3, 5, 3],
        scaleX: [1.04, 1.07, 1.04],
        scaleY: [0.94, 0.91, 0.94],
        rotate: [2, 3.5, 2],
      };
    }
    if (isError) {
      return {
        y: [0, -2, 0],
        scaleX: 1,
        scaleY: 1,
        rotate: [5, 8.5, 5],
      };
    }
    if (isTyping) {
      return {
        y: [0, -3.5, 0],
        scaleX: [1.01, 0.99, 1.01],
        scaleY: [0.99, 1.02, 0.99],
        rotate: [-4.5, -2.5, -4.5],
      };
    }
    return {
      y: [1.5, -4.5, 1.5],
      scaleX: [1.015, 0.985, 1.015],
      scaleY: [0.985, 1.02, 0.985],
      rotate: [-1.2, 1.2, -1.2],
    };
  }, [isError, isHappy, isListening, isScanning, isSleeping, isSpeaking, isTyping, prefersReducedMotion]);

  const ambientDuration = isScanning
    ? 1.1
    : isListening || isSpeaking
      ? 0.95
      : isSleeping
        ? 3.4
        : isTyping
          ? 1.6
          : 2.6;

  return (
    <motion.div
      ref={wrapRef}
      role={interactive ? "button" : "img"}
      tabIndex={interactive ? 0 : undefined}
      aria-label={resolvedAlt}
      title={title ?? (interactive ? t("ui_mascot.click_to_interact") : undefined)}
      data-hibi-mood={effectiveMood}
      data-hibi-rig="motion-anime"
      data-interactive={interactive ? "true" : "false"}
      className={`relative inline-flex select-none items-center justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--hibi-accent)] ${
        interactive ? "cursor-pointer" : ""
      } ${className}`.trim()}
      style={{ width: size, height: size }}
      onHoverStart={() => {
        if (interactive) setIsHovered(true);
      }}
      onHoverEnd={() => {
        setIsHovered(false);
        setIsPressed(false);
        if (!trackWindowPointer) {
          rawGazeX.set(0);
          rawGazeY.set(0);
          rawTilt.set(0);
          rawGlintX.set(0);
          rawBadgeX.set(0);
          rawBadgeY.set(0);
        }
      }}
      onPointerMove={(e) => {
        if (interactive && !trackWindowPointer) {
          applyPointerPosition(e.clientX, e.clientY);
        }
      }}
      onPointerDown={() => {
        if (interactive) setIsPressed(true);
      }}
      onPointerUp={() => setIsPressed(false)}
      onPointerCancel={() => setIsPressed(false)}
      onClick={handleActivate}
      onKeyDown={(e) => {
        if (interactive && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          handleActivate();
        }
      }}
    >
      <motion.svg
        viewBox="0 0 256 256"
        width={size}
        height={size}
        fill="none"
        aria-hidden="true"
        className="overflow-visible"
        animate={
          prefersReducedMotion || !interactive
            ? undefined
            : isPressed
              ? { scale: 0.92, y: 3 }
              : isHovered
                ? { scale: 1.07, y: -3 }
                : { scale: 1, y: 0 }
        }
        transition={{ type: "spring", stiffness: 460, damping: 19, mass: 0.6 }}
      >
        <defs>
          <clipPath id={clipId}>
            <path d={MOCHI_BODY_PATH} />
          </clipPath>

          {/* True live die-cut white sticker border + soft ambient shadow */}
          <filter id={stickerFilterId} x="-28%" y="-28%" width="156%" height="156%">
            <feMorphology in="SourceAlpha" result="DILATED" operator="dilate" radius="6.5" />
            <feFlood floodColor="#FFFFFF" floodOpacity="1" result="WHITE" />
            <feComposite in="WHITE" in2="DILATED" operator="in" result="OUTLINE" />
            <feDropShadow
              in="OUTLINE"
              dx="0"
              dy="5"
              stdDeviation="4.5"
              floodColor="#1B1630"
              floodOpacity="0.32"
              result="SHADOWED"
            />
            <feMerge>
              <feMergeNode in="SHADOWED" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>

          <radialGradient id={auraGradId} cx="50%" cy="54%" r="54%">
            <stop
              offset="0%"
              stopColor={isError ? "#F59E0B" : isListening ? "#C084FC" : HIBI_COLORS.translate}
              stopOpacity="0.52"
            />
            <stop offset="65%" stopColor={HIBI_COLORS.translateSoft} stopOpacity="0.16" />
            <stop offset="100%" stopColor={HIBI_COLORS.translate} stopOpacity="0" />
          </radialGradient>

          <linearGradient id={scanGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#DDD6FE" stopOpacity="0.72" />
            <stop offset="100%" stopColor="#8B7CFF" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Soft mood aura */}
        <motion.circle
          cx="128"
          cy="140"
          r="98"
          fill={`url(#${auraGradId})`}
          style={{ transformOrigin: "128px 140px" }}
          animate={
            prefersReducedMotion
              ? { opacity: isHovered || isScanning || isListening || isHappy ? 0.36 : 0.14 }
              : isHappy || isScanning || isListening
                ? { opacity: [0.42, 0.72, 0.42], scale: [0.96, 1.12, 0.96] }
                : isHovered
                  ? { opacity: 0.46, scale: 1.04 }
                  : { opacity: 0.16, scale: 0.88 }
          }
          transition={
            isHappy || isScanning || isListening
              ? { duration: 1.4, repeat: Infinity, ease: "easeInOut" }
              : { type: "spring", stiffness: 280, damping: 22 }
          }
        />

        {/* Ground contact shadow that squashes with jump height */}
        <motion.ellipse
          cx="128"
          cy="222"
          rx="48"
          ry="7.5"
          fill="#1B1630"
          style={{ transformOrigin: "128px 222px" }}
          animate={
            prefersReducedMotion
              ? { opacity: 0.2 }
              : isHappy
                ? { scaleX: [1, 0.72, 1], opacity: [0.22, 0.1, 0.22] }
                : { scaleX: [1.02, 0.92, 1.02], opacity: [0.22, 0.15, 0.22] }
          }
          transition={{ duration: ambientDuration, repeat: Infinity, ease: "easeInOut" }}
        />

        {/* Anime click / celebration radial particle burst */}
        <AnimatePresence>
          {particles.map((p) => {
            const rad = (p.angle * Math.PI) / 180;
            const tx = Math.cos(rad) * p.distance;
            const ty = Math.sin(rad) * p.distance;
            return (
              <motion.g
                key={p.id}
                initial={{ x: 128, y: 126, scale: 0.15, opacity: 1, rotate: 0 }}
                animate={{
                  x: 128 + tx,
                  y: 126 + ty,
                  scale: [0.25, p.size * 1.22, p.size * 0.7],
                  opacity: [1, 1, 0],
                  rotate: p.rotate,
                }}
                exit={{ opacity: 0, scale: 0 }}
                transition={{
                  duration: 0.72,
                  delay: p.delay,
                  ease: [0.22, 1, 0.36, 1],
                }}
                style={{ pointerEvents: "none" }}
              >
                {p.kind === "petal" && (
                  <path
                    d="M 0 -13 C 6 -9 10 -1 5 7 C 2.5 9.5 0.8 7.5 0 5.5 C -0.8 7.5 -2.5 9.5 -5 7 C -10 -1 -6 -9 0 -13 Z"
                    fill={p.color}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.8"
                    strokeLinejoin="round"
                  />
                )}
                {p.kind === "star" && (
                  <polygon
                    points={starPoints(0, 0, 12.5)}
                    fill={p.color}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.6"
                    strokeLinejoin="round"
                  />
                )}
                {p.kind === "sparkle" && (
                  <path
                    d={sparklePath(0, 0, 12.5)}
                    fill={p.color}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.6"
                    strokeLinejoin="round"
                  />
                )}
                {p.kind === "heart" && (
                  <path
                    d="M 0 10 C -11 2 -14 -7 -7 -12 C -2.5 -15 0 -10 0 -7 C 0 -10 2.5 -15 7 -12 C 14 -7 11 2 0 10 Z"
                    fill={p.color}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.6"
                    strokeLinejoin="round"
                  />
                )}
                {p.kind === "glyph" && (
                  <text
                    x="0"
                    y="6"
                    textAnchor="middle"
                    fill={p.color}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="3.5"
                    paintOrder="stroke"
                    fontSize="18"
                    fontWeight="800"
                    fontFamily="Plus Jakarta Sans, sans-serif"
                  >
                    {p.glyph}
                  </text>
                )}
              </motion.g>
            );
          })}
        </AnimatePresence>

        {/* Main Die-Cut Sticker Group */}
        <g filter={sticker ? `url(#${stickerFilterId})` : undefined}>
          {/* Pointer tilt + hover anticipation layer */}
          <motion.g
            style={{
              transformOrigin: "128px 186px",
              rotate: isSleeping || isHappy ? 0 : headTilt,
            }}
          >
            {/* Imperative squash-and-stretch boing layer */}
            <g ref={boingScope} style={{ transformOrigin: "128px 196px" }}>
              {/* Mood ambient choreography layer */}
              <motion.g
                style={{ transformOrigin: "128px 196px" }}
                animate={ambientBodyAnimate}
                transition={{
                  duration: ambientDuration,
                  repeat: prefersReducedMotion ? 0 : Infinity,
                  ease: "easeInOut",
                }}
              >
                {/* Cozy headphones behind/around ears when listening or speaking */}
                {(isListening || isSpeaking) && (
                  <g>
                    <path
                      d="M 55 128 C 51 44 205 44 201 128"
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="14"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 55 128 C 51 44 205 44 201 128"
                      stroke={HIBI_COLORS.translate}
                      strokeWidth="7.5"
                      strokeLinecap="round"
                    />
                  </g>
                )}

                {/* Tiny mochi feet */}
                <motion.ellipse
                  cx="101"
                  cy="204"
                  rx="12"
                  ry="7.2"
                  fill={HIBI_COLORS.mochiShadowWarm}
                  stroke={HIBI_COLORS.plumInk}
                  strokeWidth="5.5"
                  style={{ transformOrigin: "101px 204px" }}
                  animate={
                    prefersReducedMotion || !isHappy
                      ? { y: 0, rotate: 0 }
                      : { y: [0, -5, 0], rotate: [0, -14, 0] }
                  }
                  transition={{ duration: 0.45, repeat: isHappy ? Infinity : 0 }}
                />
                <motion.ellipse
                  cx="155"
                  cy="204"
                  rx="12"
                  ry="7.2"
                  fill={HIBI_COLORS.mochiShadowWarm}
                  stroke={HIBI_COLORS.plumInk}
                  strokeWidth="5.5"
                  style={{ transformOrigin: "155px 204px" }}
                  animate={
                    prefersReducedMotion || !isHappy
                      ? { y: 0, rotate: 0 }
                      : { y: [0, -5, 0], rotate: [0, 14, 0] }
                  }
                  transition={{ duration: 0.45, delay: 0.08, repeat: isHappy ? Infinity : 0 }}
                />

                {/* Raised celebration paws */}
                {isHappy && (
                  <g>
                    <path
                      d="M 68 134 C 46 116 42 93 56 89 C 66 86 76 101 75 119"
                      fill={HIBI_COLORS.mochiCream}
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="6"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 188 134 C 210 116 214 93 200 89 C 190 86 180 101 181 119"
                      fill={HIBI_COLORS.mochiCream}
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="6"
                      strokeLinecap="round"
                    />
                  </g>
                )}

                {/* Mochi body shell */}
                <path d={MOCHI_BODY_PATH} fill={HIBI_COLORS.mochiCream} />
                <g clipPath={`url(#${clipId})`}>
                  <path
                    d="M 52 175 Q 128 193 204 175 L 204 214 L 52 214 Z"
                    fill={HIBI_COLORS.mochiShadow}
                    opacity="0.92"
                  />
                  <ellipse
                    cx="98"
                    cy="94"
                    rx="16"
                    ry="7.5"
                    transform="rotate(-20 98 94)"
                    fill="#FFFFFF"
                    opacity="0.76"
                  />
                </g>
                <path
                  d={MOCHI_BODY_PATH}
                  fill="none"
                  stroke={HIBI_COLORS.plumInk}
                  strokeWidth="6.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />

                {/* Ear inner blush */}
                <ellipse
                  cx="93"
                  cy="74"
                  rx="6.2"
                  ry="6.8"
                  transform="rotate(-14 93 74)"
                  fill={HIBI_COLORS.earBlush}
                />
                <ellipse
                  cx="163"
                  cy="74"
                  rx="6.2"
                  ry="6.8"
                  transform="rotate(14 163 74)"
                  fill={HIBI_COLORS.earBlush}
                />

                {/* Headphone earcups when listening / speaking */}
                {(isListening || isSpeaking) && (
                  <g>
                    <rect
                      x="43"
                      y="116"
                      width="24"
                      height="46"
                      rx="12"
                      fill={HIBI_COLORS.translate}
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="5"
                    />
                    <rect
                      x="48"
                      y="124"
                      width="11"
                      height="30"
                      rx="5.5"
                      fill={HIBI_COLORS.translateSoft}
                    />
                    <rect
                      x="189"
                      y="116"
                      width="24"
                      height="46"
                      rx="12"
                      fill={HIBI_COLORS.translate}
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="5"
                    />
                    <rect
                      x="197"
                      y="124"
                      width="11"
                      height="30"
                      rx="5.5"
                      fill={HIBI_COLORS.translateSoft}
                    />
                  </g>
                )}

                {/* Rosy cheeks — warm up on hover/celebrate/sleep */}
                <motion.ellipse
                  cx="77"
                  cy="160"
                  rx="12.5"
                  ry="7.2"
                  fill={HIBI_COLORS.cheekRose}
                  style={{ transformOrigin: "77px 160px" }}
                  animate={{
                    opacity: isHappy ? 0.85 : isHovered || isSleeping ? 0.68 : 0.48,
                    scale: isHappy ? 1.16 : isHovered ? 1.08 : 1,
                  }}
                  transition={{ duration: 0.2 }}
                />
                <motion.ellipse
                  cx="179"
                  cy="160"
                  rx="12.5"
                  ry="7.2"
                  fill={HIBI_COLORS.cheekRose}
                  style={{ transformOrigin: "179px 160px" }}
                  animate={{
                    opacity: isHappy ? 0.85 : isHovered || isSleeping ? 0.68 : 0.48,
                    scale: isHappy ? 1.16 : isHovered ? 1.08 : 1,
                  }}
                  transition={{ duration: 0.2 }}
                />

                {/* Eyes: joyful ^ ^ on celebrate, peaceful curved arcs on sleep, blinking pointer-tracking eyes otherwise */}
                {isHappy ? (
                  <g
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="4.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  >
                    <path d="M 88 147 Q 98 134 108 147" />
                    <path d="M 148 147 Q 158 134 168 147" />
                  </g>
                ) : isSleeping ? (
                  <g
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="3.8"
                    strokeLinecap="round"
                    fill="none"
                  >
                    <path d="M 89 144 Q 98 151 107 144" />
                    <path d="M 149 144 Q 158 151 167 144" />
                  </g>
                ) : (
                  <motion.g
                    style={{ transformOrigin: "128px 144px" }}
                    animate={
                      prefersReducedMotion
                        ? undefined
                        : { scaleY: [1, 1, 0.08, 1, 0.08, 1, 1] }
                    }
                    transition={{
                      duration: 3.8,
                      times: [0, 0.22, 0.25, 0.29, 0.32, 0.36, 1],
                      repeat: prefersReducedMotion ? 0 : Infinity,
                      ease: "easeInOut",
                    }}
                  >
                    <motion.g
                      style={{
                        x: gazeX,
                        y: gazeY,
                        transformOrigin: "128px 144px",
                      }}
                      animate={{ scale: isHovered || isScanning ? 1.06 : 1 }}
                      transition={{ type: "spring", stiffness: 360, damping: 20 }}
                    >
                      <ellipse cx="98" cy="144" rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
                      <circle cx="95.3" cy="140.4" r="3.2" fill="#FFFFFF" />
                      <circle cx="100.8" cy="148.1" r="1.45" fill="#FFFFFF" opacity="0.95" />

                      <ellipse cx="158" cy="144" rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
                      <circle cx="155.3" cy="140.4" r="3.2" fill="#FFFFFF" />
                      <circle cx="160.8" cy="148.1" r="1.45" fill="#FFFFFF" opacity="0.95" />
                    </motion.g>
                  </motion.g>
                )}

                {/* Determined eyebrows in OCR / confused in error */}
                {isScanning && (
                  <g stroke={HIBI_COLORS.plumInk} strokeWidth="3" strokeLinecap="round">
                    <path d="M 88 122 L 106 126" />
                    <path d="M 168 122 L 150 126" />
                  </g>
                )}
                {isError && (
                  <g stroke={HIBI_COLORS.plumInk} strokeWidth="3" strokeLinecap="round">
                    <path d="M 90 125 L 105 121" />
                    <path d="M 166 125 L 151 121" />
                  </g>
                )}

                {/* Signature purple round glasses with live specular lens glint */}
                <motion.g
                  style={{ transformOrigin: "128px 144px" }}
                  animate={
                    prefersReducedMotion
                      ? undefined
                      : isHappy
                        ? { y: [0, -2.5, 0] }
                        : isScanning
                          ? { y: -1.5 }
                          : { y: 0 }
                  }
                  transition={{ duration: 0.45, repeat: isHappy ? Infinity : 0 }}
                >
                  <g
                    fill="none"
                    stroke={HIBI_COLORS.translate}
                    strokeWidth="4.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="98" cy="144" r="17.5" fill="#DDD6FE" fillOpacity="0.2" />
                    <circle cx="158" cy="144" r="17.5" fill="#DDD6FE" fillOpacity="0.2" />
                    <path d="M 115.5 144 Q 128 139 140.5 144" />
                    <path d="M 80.5 142 L 66 138" />
                    <path d="M 175.5 142 L 190 138" />
                  </g>
                  <g fill="none" stroke={HIBI_COLORS.plumInk} strokeWidth="1.9" opacity="0.88">
                    <circle cx="98" cy="144" r="19.2" />
                    <circle cx="158" cy="144" r="19.2" />
                  </g>

                  {/* Specular white glint on lenses reacting to cursor & hover */}
                  <motion.g
                    style={{ x: glintX }}
                    animate={{
                      opacity: isHovered || isScanning ? 0.85 : 0.42,
                    }}
                    transition={{ duration: 0.25 }}
                  >
                    <path
                      d="M 87 137 L 95 131"
                      stroke="#FFFFFF"
                      strokeWidth="3"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 147 137 L 155 131"
                      stroke="#FFFFFF"
                      strokeWidth="3"
                      strokeLinecap="round"
                    />
                  </motion.g>
                </motion.g>

                {/* Mouth expressions */}
                {isHappy ? (
                  <path
                    d="M 121 153 Q 128 163 135 153 Z"
                    fill={HIBI_COLORS.live}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.9"
                    strokeLinejoin="round"
                  />
                ) : isSpeaking ? (
                  <motion.ellipse
                    cx="128"
                    cy="156"
                    rx="4.6"
                    ry="4.2"
                    fill={HIBI_COLORS.live}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.8"
                    animate={
                      prefersReducedMotion ? undefined : { scaleY: [0.65, 1.25, 0.75, 1.15, 0.65] }
                    }
                    style={{ transformOrigin: "128px 156px" }}
                    transition={{ duration: 0.65, repeat: Infinity, ease: "easeInOut" }}
                  />
                ) : isError ? (
                  <path
                    d="M 121.5 155 Q 124.7 152 128 155 Q 131.3 158 134.5 155"
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="3.1"
                    strokeLinecap="round"
                  />
                ) : isSleeping ? (
                  <circle
                    cx="128"
                    cy="155"
                    r="3.2"
                    fill={HIBI_COLORS.cheekRose}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.5"
                  />
                ) : (
                  <path
                    d="M 122 154 Q 125 158.8 128 155 Q 131 158.8 134 154"
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {/* Cozy lavender blanket when sleeping */}
                {isSleeping && (
                  <g>
                    <path
                      d="M 56 168 Q 128 180 200 168 C 202 190 182 208 128 208 C 74 208 54 190 56 168 Z"
                      fill={HIBI_COLORS.translateSoft}
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="5.2"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M 59 168 Q 128 180 197 168 L 197 177 Q 128 188 59 177 Z"
                      fill="#FFFFFF"
                      opacity="0.72"
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="3.4"
                      strokeLinejoin="round"
                    />
                  </g>
                )}

                {/* Left paw (hidden during raised celebrate arms or blanket) */}
                {!isHappy && !isSleeping && (
                  <motion.path
                    d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174"
                    fill={HIBI_COLORS.mochiCream}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    style={{ transformOrigin: "78px 172px" }}
                    animate={
                      prefersReducedMotion
                        ? undefined
                        : isTyping
                          ? { rotate: [-6, 8, -6] }
                          : isHovered
                            ? { rotate: -10 }
                            : { rotate: 0 }
                    }
                    transition={{
                      duration: isTyping ? 0.5 : 0.25,
                      repeat: isTyping ? Infinity : 0,
                    }}
                  />
                )}

                {/* Signature Lavender Magnifying Glass (orbits & shines on OCR/Translating) */}
                {!isSleeping && (
                  <motion.g
                    style={{ transformOrigin: "194px 172px" }}
                    animate={
                      prefersReducedMotion
                        ? undefined
                        : isScanning
                          ? {
                              rotate: [-26, 12, -26],
                              x: [-8, 3, -8],
                              y: [-16, -8, -16],
                            }
                          : isTyping
                            ? { rotate: [-18, -8, -18], x: -6, y: -7 }
                            : isHappy
                              ? { rotate: [-16, 14, -16], y: -12 }
                              : isHovered
                                ? { rotate: -14, y: -6 }
                                : { rotate: [-5, 7, -5], y: [0, -3, 0] }
                    }
                    transition={{
                      duration: isScanning ? 1.15 : isTyping ? 1.4 : 3.2,
                      repeat: prefersReducedMotion || isHovered ? 0 : Infinity,
                      ease: "easeInOut",
                    }}
                  >
                    {/* Active OCR / Translate light scan cone */}
                    {isScanning && !prefersReducedMotion && (
                      <motion.path
                        d="M 186 156 L 146 130 L 146 186 Z"
                        fill={`url(#${scanGradId})`}
                        animate={{ opacity: [0.35, 0.85, 0.35] }}
                        transition={{ duration: 0.9, repeat: Infinity, ease: "easeInOut" }}
                      />
                    )}
                    <line
                      x1="206"
                      y1="176"
                      x2="219"
                      y2="200"
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="9.5"
                      strokeLinecap="round"
                    />
                    <line
                      x1="206"
                      y1="176"
                      x2="219"
                      y2="200"
                      stroke={HIBI_COLORS.translate}
                      strokeWidth="4.5"
                      strokeLinecap="round"
                    />
                    <circle
                      cx="198"
                      cy="162"
                      r="15.5"
                      fill={HIBI_COLORS.translateSoft}
                      fillOpacity="0.92"
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="5"
                    />
                    <path
                      d="M 190 155 Q 195 151 201 152"
                      stroke="#FFFFFF"
                      strokeWidth="3"
                      strokeLinecap="round"
                    />
                    {!isHappy && (
                      <ellipse
                        cx="188"
                        cy="175"
                        rx="9"
                        ry="7.5"
                        fill={HIBI_COLORS.mochiCream}
                        stroke={HIBI_COLORS.plumInk}
                        strokeWidth="4.5"
                      />
                    )}
                  </motion.g>
                )}

                {/* Error sweatdrop */}
                {isError && (
                  <motion.g
                    animate={prefersReducedMotion ? undefined : { y: [0, 5, 0] }}
                    transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
                  >
                    <path
                      d="M 185 114 C 185 114 178 124 178 129 A 7 7 0 0 0 192 129 C 192 124 185 114 185 114 Z"
                      fill={HIBI_COLORS.water}
                      stroke={HIBI_COLORS.plumInk}
                      strokeWidth="3.2"
                    />
                    <circle cx="183" cy="128" r="1.8" fill="#FFFFFF" />
                  </motion.g>
                )}
              </motion.g>
            </g>
          </motion.g>

          {/* Floating live あ→A language pair badge with parallax & translate flip */}
          <motion.g
            style={{
              x: badgeX,
              y: badgeY,
              transformOrigin: "54px 82px",
            }}
          >
            <motion.g
              style={{ transformOrigin: "54px 82px" }}
              animate={
                prefersReducedMotion
                  ? { y: 0 }
                  : isScanning
                    ? { y: [-5, 2, -5], scale: [1, 1.09, 1], rotate: [-4, 4, -4] }
                    : isHappy
                      ? { y: [-10, -2, -10], scale: 1.1, rotate: -6 }
                      : isHovered
                        ? { y: -6, scale: 1.08, rotate: -4 }
                        : { y: [0, -6, 0], rotate: [-2, 2, -2] }
              }
              transition={{
                duration: isScanning ? 0.95 : 2.8,
                repeat: prefersReducedMotion || isHovered ? 0 : Infinity,
                ease: "easeInOut",
              }}
            >
              <rect
                x="22"
                y="67"
                width="64"
                height="29"
                rx="11"
                fill={isError ? "#F59E0B" : HIBI_COLORS.translate}
                stroke={HIBI_COLORS.plumInk}
                strokeWidth="4"
              />
              <text
                x="54"
                y="86"
                textAnchor="middle"
                fill="#FFFFFF"
                fontSize={pairGlyphs.compactLabel.length > 4 ? "12.5" : "14"}
                fontWeight="800"
                letterSpacing="-0.02em"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                {pairGlyphs.compactLabel}
              </text>
            </motion.g>
          </motion.g>
        </g>

        {/* Mood floating ambient accents outside sticker silhouette */}
        {isListening && !prefersReducedMotion && (
          <g stroke={HIBI_COLORS.translate} strokeWidth="3.8" strokeLinecap="round" fill="none">
            {[0, 1, 2].map((idx) => (
              <motion.path
                key={idx}
                d={`M ${216 + idx * 10} ${118 - idx * 8} Q ${226 + idx * 11} 138 ${216 + idx * 10} ${158 + idx * 8}`}
                animate={{ opacity: [0.15, 0.95, 0.15], scale: [0.92, 1.06, 0.92] }}
                transition={{
                  duration: 1.05,
                  delay: idx * 0.18,
                  repeat: Infinity,
                  ease: "easeInOut",
                }}
                style={{ transformOrigin: "216px 138px" }}
              />
            ))}
          </g>
        )}

        {isSpeaking && !prefersReducedMotion && (
          <motion.g
            fill={HIBI_COLORS.translateSoft}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="2.6"
            strokeLinejoin="round"
            animate={{ y: [4, -10, 4], opacity: [0.7, 1, 0.7] }}
            transition={{ duration: 1.3, repeat: Infinity, ease: "easeInOut" }}
          >
            <ellipse cx="204" cy="74" rx="5.5" ry="4.2" transform="rotate(-18 204 74)" />
            <path d="M 209 73 L 209 52 L 222 48 L 222 69" fill="none" strokeWidth="3.4" />
            <ellipse cx="217" cy="70" rx="5.5" ry="4.2" transform="rotate(-18 217 70)" />
          </motion.g>
        )}

        {isSleeping && (
          <motion.g
            stroke={HIBI_COLORS.translateSoft}
            strokeWidth="3.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            animate={prefersReducedMotion ? undefined : { y: [4, -10, 4], opacity: [0.45, 1, 0.45] }}
            transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
          >
            <path d="M 182 68 L 194 68 L 182 82 L 194 82" />
            <path d="M 201 50 L 211 50 L 201 61 L 211 61" strokeWidth="3" />
          </motion.g>
        )}

        {(isHovered || isScanning) && !isSleeping && (
          <motion.g
            style={{ transformOrigin: "204px 74px" }}
            initial={{ opacity: 0, scale: 0.4 }}
            animate={
              prefersReducedMotion
                ? { opacity: 1, scale: 1 }
                : { opacity: [0.6, 1, 0.6], scale: [0.85, 1.2, 0.85], rotate: [0, 35, 0] }
            }
            transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
          >
            <path
              d={sparklePath(204, 74, 9)}
              fill={HIBI_COLORS.mediaSoft}
              stroke={HIBI_COLORS.plumInk}
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
          </motion.g>
        )}
      </motion.svg>
    </motion.div>
  );
}

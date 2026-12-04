import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AnimatePresence,
  motion,
  useAnimate,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "motion/react";
import { HIBI_COLORS, MOCHI_PEEK_PATH } from "@brand/palette";
import { useI18n } from "@/lib/i18n/useI18n";
import { sparklePath, starPoints } from "@/lib/mascot/hibiMascotEngine";

interface BurstParticle {
  id: number;
  kind: "petal" | "star" | "sparkle" | "heart";
  color: string;
  angle: number;
  distance: number;
  size: number;
  rotate: number;
  delay: number;
}

export interface SidebarPeekMotionProps {
  size?: number;
  className?: string;
  alt?: string;
  onClick?: () => void;
}

function createBurstParticles(seed: number): BurstParticle[] {
  const specs: Omit<BurstParticle, "id">[] = [
    { kind: "petal", color: "#F9A8D4", angle: -135, distance: 126, size: 1, rotate: -48, delay: 0 },
    { kind: "star", color: "#FDE68A", angle: -108, distance: 142, size: 1.05, rotate: 52, delay: 0.03 },
    { kind: "heart", color: HIBI_COLORS.live, angle: -86, distance: 148, size: 0.95, rotate: -14, delay: 0.01 },
    { kind: "sparkle", color: HIBI_COLORS.matcha, angle: -66, distance: 138, size: 0.95, rotate: 45, delay: 0.04 },
    { kind: "petal", color: HIBI_COLORS.translateSoft, angle: -42, distance: 124, size: 0.95, rotate: 54, delay: 0.02 },
    { kind: "star", color: "#FEF08A", angle: -154, distance: 108, size: 0.8, rotate: -60, delay: 0.05 },
  ];
  return specs.map((spec, idx) => ({
    ...spec,
    id: seed * 10 + idx,
  }));
}

/**
 * Interactive Hyperframes/Motion-choreographed sidebar peek mascot.
 * Combines the 2.4s Hibi hyperframes breathing & double-blink cadence with
 * spring-driven hover peek-up, pointer gaze tracking, and click squash-and-stretch celebration burst.
 */
export function SidebarPeekMotion({
  size = 44,
  className = "",
  alt,
  onClick,
}: SidebarPeekMotionProps) {
  const { t } = useI18n();
  const resolvedAlt = alt ?? t("ui_windows.mascote_hibi_espiando");
  const uid = useId().replace(/:/g, "");
  const clipId = `hibi-sidebar-peek-clip-${uid}`;
  const glowId = `hibi-sidebar-peek-glow-${uid}`;

  const prefersReducedMotion = useReducedMotion();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [boingScope, animateBoing] = useAnimate<SVGGElement>();
  const happyTimerRef = useRef<number | null>(null);
  const burstTimersRef = useRef<number[]>([]);
  const burstIdRef = useRef(0);
  const boingDirRef = useRef(1);

  const [isHovered, setIsHovered] = useState(false);
  const [isPressed, setIsPressed] = useState(false);
  const [isHappy, setIsHappy] = useState(false);
  const [particles, setParticles] = useState<BurstParticle[]>([]);

  // Smooth spring-interpolated pointer gaze & curious head tilt (Remotion-like spring physics)
  const rawGazeX = useMotionValue(0);
  const rawGazeY = useMotionValue(0);
  const rawTilt = useMotionValue(0);

  const gazeX = useSpring(rawGazeX, { stiffness: 320, damping: 24, mass: 0.5 });
  const gazeY = useSpring(rawGazeY, { stiffness: 320, damping: 24, mass: 0.5 });
  const headTilt = useSpring(rawTilt, { stiffness: 280, damping: 20, mass: 0.6 });

  useEffect(() => {
    return () => {
      if (happyTimerRef.current !== null) {
        window.clearTimeout(happyTimerRef.current);
      }
      burstTimersRef.current.forEach((id) => window.clearTimeout(id));
      burstTimersRef.current = [];
    };
  }, []);

  const updatePointerGaze = useCallback(
    (clientX: number, clientY: number) => {
      if (prefersReducedMotion) return;
      const el = wrapRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height * 0.55;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const dist = Math.hypot(dx, dy) || 1;
      const strength = Math.min(1, dist / 28);
      rawGazeX.set((dx / dist) * 5.2 * strength);
      rawGazeY.set((dy / dist) * 3.4 * strength);
      rawTilt.set(Math.max(-6, Math.min(6, (dx / (rect.width / 2)) * 5.5)));
    },
    [prefersReducedMotion, rawGazeX, rawGazeY, rawTilt]
  );

  const resetPointerGaze = useCallback(() => {
    rawGazeX.set(0);
    rawGazeY.set(0);
    rawTilt.set(0);
  }, [rawGazeX, rawGazeY, rawTilt]);

  const triggerCelebrate = useCallback(() => {
    setIsHappy(true);

    if (happyTimerRef.current !== null) {
      window.clearTimeout(happyTimerRef.current);
    }
    happyTimerRef.current = window.setTimeout(() => {
      setIsHappy(false);
    }, 680);

    if (!prefersReducedMotion) {
      const dir = boingDirRef.current;
      boingDirRef.current = -dir;

      if (boingScope.current) {
        void animateBoing(
          boingScope.current,
          {
            y: [6, -24, 3, -6, 0],
            scaleX: [1.18, 0.85, 1.09, 0.97, 1],
            scaleY: [0.8, 1.2, 0.91, 1.04, 1],
            rotate: [0, dir * 9, -dir * 4, 0],
          },
          {
            duration: 0.62,
            times: [0, 0.28, 0.58, 0.8, 1],
            ease: [0.34, 1.56, 0.64, 1],
          }
        );
      }

      const seed = ++burstIdRef.current;
      const nextBatch = createBurstParticles(seed);
      setParticles((prev) => [...prev.slice(-12), ...nextBatch]);
      const removeTimer = window.setTimeout(() => {
        setParticles((prev) => prev.filter((p) => !nextBatch.some((b) => b.id === p.id)));
      }, 760);
      burstTimersRef.current.push(removeTimer);
    }

    onClick?.();
  }, [animateBoing, boingScope, onClick, prefersReducedMotion]);

  return (
    <motion.div
      ref={wrapRef}
      role="button"
      tabIndex={0}
      aria-label={resolvedAlt}
      title={t("ui_mascot.hibi_clique_para_dar_oi")}
      data-hibi-state={isHappy ? "celebrate" : "peek"}
      data-interactive="true"
      className={`hibi-chibi-wrap relative inline-flex cursor-pointer select-none items-center justify-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--hibi-accent)] ${className}`.trim()}
      style={{ width: size, height: size }}
      onHoverStart={() => setIsHovered(true)}
      onHoverEnd={() => {
        setIsHovered(false);
        setIsPressed(false);
        resetPointerGaze();
      }}
      onPointerMove={(e) => updatePointerGaze(e.clientX, e.clientY)}
      onPointerDown={() => setIsPressed(true)}
      onPointerUp={() => setIsPressed(false)}
      onPointerCancel={() => setIsPressed(false)}
      onClick={triggerCelebrate}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          triggerCelebrate();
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
          prefersReducedMotion
            ? undefined
            : isPressed
              ? { scale: 0.94, y: 2 }
              : isHovered
                ? { scale: 1.08, y: -3 }
                : { scale: 1, y: 0 }
        }
        transition={{ type: "spring", stiffness: 460, damping: 20, mass: 0.65 }}
      >
        <defs>
          <clipPath id={clipId}>
            <path d={MOCHI_PEEK_PATH} />
          </clipPath>
          <radialGradient id={glowId} cx="50%" cy="55%" r="55%">
            <stop offset="0%" stopColor={HIBI_COLORS.translateSoft} stopOpacity="0.65" />
            <stop offset="65%" stopColor={HIBI_COLORS.cheekRose} stopOpacity="0.22" />
            <stop offset="100%" stopColor={HIBI_COLORS.translate} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Soft pastel aura that blooms on hover/click */}
        <motion.circle
          cx="128"
          cy="142"
          r="92"
          fill={`url(#${glowId})`}
          initial={false}
          animate={
            prefersReducedMotion
              ? { opacity: isHovered || isHappy ? 0.35 : 0 }
              : isHappy
                ? { opacity: 0.72, scale: 1.18 }
                : isHovered
                  ? { opacity: 0.48, scale: 1.02 }
                  : { opacity: 0, scale: 0.76 }
          }
          style={{ transformOrigin: "128px 142px" }}
          transition={{ type: "spring", stiffness: 320, damping: 22 }}
        />

        {/* Click radial particle burst (sakura petals, golden stars, sparkles, heart) */}
        <AnimatePresence>
          {particles.map((p) => {
            const rad = (p.angle * Math.PI) / 180;
            const tx = Math.cos(rad) * p.distance;
            const ty = Math.sin(rad) * p.distance;
            return (
              <motion.g
                key={p.id}
                initial={{ x: 128, y: 122, scale: 0.15, opacity: 1, rotate: 0 }}
                animate={{
                  x: 128 + tx,
                  y: 122 + ty,
                  scale: [0.25, p.size * 1.25, p.size * 0.75],
                  opacity: [1, 1, 0],
                  rotate: p.rotate,
                }}
                exit={{ opacity: 0, scale: 0 }}
                transition={{
                  duration: 0.68,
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
                    points={starPoints(0, 0, 13)}
                    fill={p.color}
                    stroke={HIBI_COLORS.plumInk}
                    strokeWidth="2.6"
                    strokeLinejoin="round"
                  />
                )}
                {p.kind === "sparkle" && (
                  <path
                    d={sparklePath(0, 0, 13)}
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
              </motion.g>
            );
          })}
        </AnimatePresence>

        {/* Hover peek-up + pointer tilt layer */}
        <motion.g
          style={{
            transformOrigin: "128px 188px",
            rotate: isHovered && !isHappy ? headTilt : 0,
          }}
          animate={
            prefersReducedMotion
              ? { y: isHovered ? -4 : 0 }
              : isPressed
                ? { y: 5, scaleX: 1.12, scaleY: 0.86 }
                : isHovered
                  ? { y: -14, scaleX: 1.02, scaleY: 1.03 }
                  : { y: 0, scaleX: 1, scaleY: 1 }
          }
          transition={{ type: "spring", stiffness: 420, damping: 18, mass: 0.65 }}
        >
          {/* Imperative click squash-and-stretch boing layer (zero remounting) */}
          <g ref={boingScope} style={{ transformOrigin: "128px 188px" }}>
            {/* Ambient 2.4s Hyperframes breathing cadence (matches brand-assets/hyperframes peek) */}
            <motion.g
              style={{ transformOrigin: "128px 188px" }}
              animate={
                prefersReducedMotion || isHovered || isHappy
                  ? { y: 0, scaleX: 1, scaleY: 1 }
                  : {
                      y: [2, -5, 2],
                      scaleX: [1.015, 0.985, 1.015],
                      scaleY: [0.985, 1.02, 0.985],
                    }
              }
              transition={{
                duration: 2.4,
                repeat: prefersReducedMotion || isHovered || isHappy ? 0 : Infinity,
                ease: "easeInOut",
              }}
            >
            {/* Mochi Peek Body */}
            <path d={MOCHI_PEEK_PATH} fill={HIBI_COLORS.mochiCream} />
            <g clipPath={`url(#${clipId})`}>
              <path
                d="M 55 168 Q 128 180 201 168 L 201 196 L 55 196 Z"
                fill={HIBI_COLORS.mochiShadow}
                opacity="0.92"
              />
              <ellipse
                cx="98"
                cy="100"
                rx="15"
                ry="7"
                transform="rotate(-20 98 100)"
                fill="#FFFFFF"
                opacity="0.72"
              />
            </g>
            <path
              d={MOCHI_PEEK_PATH}
              fill="none"
              stroke={HIBI_COLORS.plumInk}
              strokeWidth="6.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Ear inner blush */}
            <ellipse
              cx="93"
              cy="80"
              rx="6.2"
              ry="6.8"
              transform="rotate(-14 93 80)"
              fill={HIBI_COLORS.earBlush}
            />
            <ellipse
              cx="163"
              cy="80"
              rx="6.2"
              ry="6.8"
              transform="rotate(14 163 80)"
              fill={HIBI_COLORS.earBlush}
            />

            {/* Rosy cheeks — warm up on hover and celebrate */}
            <motion.ellipse
              cx="77"
              cy="162"
              rx="12.5"
              ry="7.2"
              fill={HIBI_COLORS.cheekRose}
              style={{ transformOrigin: "77px 162px" }}
              animate={{
                opacity: isHappy ? 0.88 : isHovered ? 0.74 : 0.5,
                scale: isHappy ? 1.18 : isHovered ? 1.1 : 1,
              }}
              transition={{ duration: 0.22 }}
            />
            <motion.ellipse
              cx="179"
              cy="162"
              rx="12.5"
              ry="7.2"
              fill={HIBI_COLORS.cheekRose}
              style={{ transformOrigin: "179px 162px" }}
              animate={{
                opacity: isHappy ? 0.88 : isHovered ? 0.74 : 0.5,
                scale: isHappy ? 1.18 : isHovered ? 1.1 : 1,
              }}
              transition={{ duration: 0.22 }}
            />

            {/* Eyes: Joyful ^ ^ arcs on click, pointer-tracking + Hyperframes double-blink otherwise */}
            {isHappy ? (
              <motion.g
                initial={{ scale: 0.8, opacity: 0.4 }}
                animate={{ scale: 1, opacity: 1 }}
                style={{ transformOrigin: "128px 146px" }}
                transition={{ type: "spring", stiffness: 520, damping: 20 }}
                stroke={HIBI_COLORS.plumInk}
                strokeWidth="4.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              >
                <path d="M 88 149 Q 98 136 108 149" />
                <path d="M 148 149 Q 158 136 168 149" />
              </motion.g>
            ) : (
              <motion.g
                style={{ transformOrigin: "128px 147px" }}
                animate={
                  prefersReducedMotion
                    ? undefined
                    : {
                        scaleY: [1, 1, 0.08, 1, 0.08, 1, 1],
                      }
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
                    transformOrigin: "128px 147px",
                  }}
                  animate={{ scale: isHovered ? 1.07 : 1 }}
                  transition={{ type: "spring", stiffness: 360, damping: 20 }}
                >
                  <ellipse cx="98" cy="147" rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
                  <circle cx="95.3" cy="143.4" r="3.2" fill="#FFFFFF" />
                  <circle cx="100.8" cy="151.1" r="1.45" fill="#FFFFFF" opacity="0.95" />
                  <ellipse cx="158" cy="147" rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
                  <circle cx="155.3" cy="143.4" r="3.2" fill="#FFFFFF" />
                  <circle cx="160.8" cy="151.1" r="1.45" fill="#FFFFFF" opacity="0.95" />
                </motion.g>
              </motion.g>
            )}

            {/* Mouth: cute :3 at rest, bright happy smile on click */}
            {isHappy ? (
              <motion.path
                d="M 121 154 Q 128 164 135 154 Z"
                fill={HIBI_COLORS.live}
                stroke={HIBI_COLORS.plumInk}
                strokeWidth="2.9"
                strokeLinejoin="round"
                initial={{ scale: 0.7 }}
                animate={{ scale: 1 }}
                style={{ transformOrigin: "128px 156px" }}
                transition={{ type: "spring", stiffness: 520, damping: 18 }}
              />
            ) : (
              <path
                d="M 122 156 Q 125 160.8 128 157 Q 131 160.8 134 156"
                stroke={HIBI_COLORS.plumInk}
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            </motion.g>
          </g>
        </motion.g>

        {/* Lavender ledge bar */}
        <rect
          x="44"
          y="186"
          width="168"
          height="14"
          rx="7"
          fill={HIBI_COLORS.translateSoft}
          stroke={HIBI_COLORS.plumInk}
          strokeWidth="5.2"
        />
        <rect x="52" y="189" width="152" height="4" rx="2" fill="#FFFFFF" opacity="0.55" />

        {/* Left paw — taps excitedly on hover & pops up on click */}
        <motion.g
          style={{ transformOrigin: "88px 187px" }}
          animate={
            prefersReducedMotion
              ? undefined
              : isHappy
                ? { y: [0, -16, 0], rotate: [0, -16, 0] }
                : isHovered
                  ? { y: -3.5, rotate: -6 }
                  : { y: 0, rotate: 0 }
          }
          transition={
            isHappy
              ? { duration: 0.45, ease: [0.34, 1.56, 0.64, 1] }
              : { type: "spring", stiffness: 420, damping: 18 }
          }
        >
          <ellipse
            cx="88"
            cy="187"
            rx="13.5"
            ry="9"
            fill={HIBI_COLORS.mochiCream}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="5.5"
          />
          <ellipse cx="88" cy="187.5" rx="6" ry="3.8" fill={HIBI_COLORS.earBlush} opacity="0.85" />
        </motion.g>

        {/* Right paw — taps excitedly on hover & pops up on click */}
        <motion.g
          style={{ transformOrigin: "168px 187px" }}
          animate={
            prefersReducedMotion
              ? undefined
              : isHappy
                ? { y: [0, -16, 0], rotate: [0, 16, 0] }
                : isHovered
                  ? { y: -3.5, rotate: 6 }
                  : { y: 0, rotate: 0 }
          }
          transition={
            isHappy
              ? { duration: 0.45, delay: 0.04, ease: [0.34, 1.56, 0.64, 1] }
              : { type: "spring", stiffness: 420, damping: 18 }
          }
        >
          <ellipse
            cx="168"
            cy="187"
            rx="13.5"
            ry="9"
            fill={HIBI_COLORS.mochiCream}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="5.5"
          />
          <ellipse cx="168" cy="187.5" rx="6" ry="3.8" fill={HIBI_COLORS.earBlush} opacity="0.85" />
        </motion.g>

        {/* Signature floating lavender sparkle (spins & pops on hover/click) */}
        <motion.g
          style={{ transformOrigin: "194px 96px" }}
          animate={
            prefersReducedMotion
              ? undefined
              : isHappy
                ? { y: -12, scale: 1.4, rotate: 90 }
                : isHovered
                  ? { y: -9, scale: 1.25, rotate: 45 }
                  : { y: [0, -5, 0], scale: 1, rotate: 0 }
          }
          transition={
            isHovered || isHappy
              ? { type: "spring", stiffness: 360, damping: 16 }
              : { duration: 2.4, repeat: Infinity, ease: "easeInOut" }
          }
        >
          <path
            d={sparklePath(194, 96, 8.5)}
            fill={HIBI_COLORS.translateSoft}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="2.6"
            strokeLinejoin="round"
          />
        </motion.g>

        {/* Secondary golden star that twinkles into view on hover */}
        <motion.g
          style={{ transformOrigin: "58px 88px" }}
          initial={false}
          animate={
            prefersReducedMotion
              ? { opacity: isHovered || isHappy ? 1 : 0 }
              : isHovered || isHappy
                ? { opacity: 1, scale: isHappy ? 1.25 : 1, y: -6, rotate: 18 }
                : { opacity: 0, scale: 0.2, y: 4, rotate: -20 }
          }
          transition={{ type: "spring", stiffness: 420, damping: 18 }}
        >
          <path
            d={sparklePath(58, 88, 7)}
            fill={HIBI_COLORS.mediaSoft}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="2.4"
            strokeLinejoin="round"
          />
        </motion.g>
      </motion.svg>
    </motion.div>
  );
}

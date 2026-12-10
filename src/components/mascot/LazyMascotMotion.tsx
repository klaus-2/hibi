import { Suspense, lazy, useEffect, useState } from "react";
import { HibiChibi } from "@brand/HibiChibi";
import type { HibiPose } from "@brand/types";
import type { HibiTranslateMotionProps } from "./HibiTranslateMotion";
import type { SidebarPeekMotionProps } from "./SidebarPeekMotion";
import type { HibiTranslatorMood } from "@/lib/mascot/hibiMascotEngine";

const HibiTranslateMotionAsync = lazy(() =>
  import("./HibiTranslateMotion").then((m) => ({ default: m.HibiTranslateMotion }))
);

const SidebarPeekMotionAsync = lazy(() =>
  import("./SidebarPeekMotion").then((m) => ({ default: m.SidebarPeekMotion }))
);

let motionHydratedGlobally = false;

function useDeferredMotionHydration(delayMs = 180): {
  hydrated: boolean;
  hydrateNow: () => void;
} {
  const [hydrated, setHydrated] = useState(motionHydratedGlobally);

  useEffect(() => {
    if (hydrated) return;
    let cancelled = false;
    const activate = () => {
      if (cancelled) return;
      motionHydratedGlobally = true;
      setHydrated(true);
    };

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      const idleId = window.requestIdleCallback(activate, { timeout: delayMs + 400 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(idleId);
      };
    }

    const timer = globalThis.setTimeout(activate, delayMs);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, [delayMs, hydrated]);

  const hydrateNow = () => {
    motionHydratedGlobally = true;
    setHydrated(true);
  };

  return { hydrated, hydrateNow };
}

function resolveStaticPoseForMood(mood: HibiTranslatorMood | undefined): HibiPose {
  if (mood === "error") return "confused";
  if (mood === "celebrate") return "celebrate";
  if (mood === "translating" || mood === "listening" || mood === "speaking" || mood === "ocr") {
    return "live";
  }
  return "idle";
}

export function LazyHibiTranslateMotion(props: HibiTranslateMotionProps) {
  const { hydrated, hydrateNow } = useDeferredMotionHydration(160);
  const size = props.size ?? 116;
  const fallback = (
    <span
      onPointerEnter={hydrateNow}
      onClick={() => {
        hydrateNow();
        props.onClick?.();
      }}
      className={`inline-flex shrink-0 items-center justify-center ${props.className ?? ""}`}
      style={{ width: size, height: size }}
      title={props.title}
    >
      <HibiChibi
        state={resolveStaticPoseForMood(props.mood)}
        size={size}
        sticker={props.sticker}
        staticPose
        alt={props.alt}
      />
    </span>
  );

  if (!hydrated) return fallback;

  return (
    <Suspense fallback={fallback}>
      <HibiTranslateMotionAsync {...props} />
    </Suspense>
  );
}

export function LazySidebarPeekMotion(props: SidebarPeekMotionProps) {
  const { hydrated, hydrateNow } = useDeferredMotionHydration(240);
  const size = props.size ?? 44;
  const fallback = (
    <span
      onPointerEnter={hydrateNow}
      onClick={hydrateNow}
      className={`inline-flex shrink-0 items-center justify-center ${props.className ?? ""}`}
      style={{ width: size, height: size }}
    >
      <HibiChibi state="peek" size={size} staticPose alt={props.alt} />
    </span>
  );

  if (!hydrated) return fallback;

  return (
    <Suspense fallback={fallback}>
      <SidebarPeekMotionAsync {...props} />
    </Suspense>
  );
}

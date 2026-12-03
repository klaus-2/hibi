import {
  AbsoluteFill,
  Sequence,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { HIBI_COLORS, MOCHI_BODY_PATH } from "@brand/palette";
import {
  formatLanguagePairGlyphs,
  getLocalizedMascotMoodLabel,
  sampleRemotionKeyframes,
  type HibiTranslatorMood,
} from "@/lib/mascot/hibiMascotEngine";
import {
  HIBI_GENERATED_MASCOT_ASSETS,
  getLocalizedMascotAssets,
  type HibiGeneratedMascotAsset,
} from "./hibiMascotAssets";
import { useI18n } from "@/lib/i18n/useI18n";

export type HibiRemotionCompositionMode = "showreel" | "mood-loop";

export interface HibiMascotCompositionProps {
  mode: HibiRemotionCompositionMode;
  mood: HibiTranslatorMood;
  sourceLangCode: string;
  targetLangCode: string;
}

const SHOWREEL_SCENE_FRAMES = 72; // 1.2s per scene @ 60fps -> 360 frames total (6s)
export const HIBI_REMOTION_FPS = 60;
export const HIBI_REMOTION_DURATION_FRAMES =
  HIBI_GENERATED_MASCOT_ASSETS.length * SHOWREEL_SCENE_FRAMES;

function RemotionVectorMascot({
  mood,
  sourceLangCode,
  targetLangCode,
}: {
  mood: HibiTranslatorMood;
  sourceLangCode: string;
  targetLangCode: string;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const sample = sampleRemotionKeyframes(frame, fps, mood);
  const entrance = spring({
    frame,
    fps,
    config: { damping: 14, stiffness: 180, mass: 0.7 },
  });

  const pair = formatLanguagePairGlyphs(sourceLangCode, targetLangCode);
  const isHappy = mood === "celebrate";
  const isSleeping = mood === "sleep";
  const isScanning = mood === "ocr" || mood === "translating";
  const isListening = mood === "listening" || mood === "speaking";
  const isError = mood === "error";

  const entryScale = interpolate(entrance, [0, 1], [0.76, 1]);
  const entryY = interpolate(entrance, [0, 1], [28, 0]);
  const scanX = interpolate(sample.scanSweepProgress, [0, 1], [150, 212]);

  return (
    <svg
      viewBox="0 0 256 256"
      width={214}
      height={214}
      fill="none"
      style={{
        overflow: "visible",
        transform: `translateY(${entryY}px) scale(${entryScale})`,
      }}
    >
      <defs>
        <clipPath id="remotion-mochi-clip">
          <path d={MOCHI_BODY_PATH} />
        </clipPath>
        <filter id="remotion-sticker" x="-28%" y="-28%" width="156%" height="156%">
          <feMorphology in="SourceAlpha" result="DILATED" operator="dilate" radius="6.5" />
          <feFlood floodColor="#FFFFFF" floodOpacity="1" result="WHITE" />
          <feComposite in="WHITE" in2="DILATED" operator="in" result="OUTLINE" />
          <feDropShadow
            in="OUTLINE"
            dx="0"
            dy="6"
            stdDeviation="5"
            floodColor="#141024"
            floodOpacity="0.4"
            result="SHADOWED"
          />
          <feMerge>
            <feMergeNode in="SHADOWED" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Contact shadow synced with jump height */}
      <ellipse
        cx="128"
        cy="222"
        rx={interpolate(sample.bodyY, [-20, 4], [34, 52], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })}
        ry="7.5"
        fill="#0D0B18"
        opacity="0.34"
      />

      <g filter="url(#remotion-sticker)">
        <g
          transform={`translate(128 196) translate(0 ${sample.bodyY}) rotate(${sample.bodyRotateDeg}) scale(${sample.bodyScaleX} ${sample.bodyScaleY}) translate(-128 -196)`}
        >
          {isListening && (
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

          {/* Feet */}
          <ellipse
            cx="101"
            cy="204"
            rx="12"
            ry="7.2"
            fill={HIBI_COLORS.mochiShadowWarm}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="5.5"
          />
          <ellipse
            cx="155"
            cy="204"
            rx="12"
            ry="7.2"
            fill={HIBI_COLORS.mochiShadowWarm}
            stroke={HIBI_COLORS.plumInk}
            strokeWidth="5.5"
          />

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

          {/* Body shell */}
          <path d={MOCHI_BODY_PATH} fill={HIBI_COLORS.mochiCream} />
          <g clipPath="url(#remotion-mochi-clip)">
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
              opacity="0.78"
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

          <ellipse cx="93" cy="74" rx="6.2" ry="6.8" transform="rotate(-14 93 74)" fill={HIBI_COLORS.earBlush} />
          <ellipse cx="163" cy="74" rx="6.2" ry="6.8" transform="rotate(14 163 74)" fill={HIBI_COLORS.earBlush} />

          {isListening && (
            <g>
              <rect x="43" y="116" width="24" height="46" rx="12" fill={HIBI_COLORS.translate} stroke={HIBI_COLORS.plumInk} strokeWidth="5" />
              <rect x="48" y="124" width="11" height="30" rx="5.5" fill={HIBI_COLORS.translateSoft} />
              <rect x="189" y="116" width="24" height="46" rx="12" fill={HIBI_COLORS.translate} stroke={HIBI_COLORS.plumInk} strokeWidth="5" />
              <rect x="197" y="124" width="11" height="30" rx="5.5" fill={HIBI_COLORS.translateSoft} />
            </g>
          )}

          <ellipse cx="77" cy="160" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity={isHappy ? 0.85 : 0.55} />
          <ellipse cx="179" cy="160" rx="12.5" ry="7.2" fill={HIBI_COLORS.cheekRose} opacity={isHappy ? 0.85 : 0.55} />

          {/* Eyes */}
          {isHappy ? (
            <g stroke={HIBI_COLORS.plumInk} strokeWidth="4.4" strokeLinecap="round" fill="none">
              <path d="M 88 147 Q 98 134 108 147" />
              <path d="M 148 147 Q 158 134 168 147" />
            </g>
          ) : isSleeping ? (
            <g stroke={HIBI_COLORS.plumInk} strokeWidth="3.8" strokeLinecap="round" fill="none">
              <path d="M 89 144 Q 98 151 107 144" />
              <path d="M 149 144 Q 158 151 167 144" />
            </g>
          ) : (
            <g transform={`translate(128 144) scale(1 ${sample.blinkScaleY}) translate(-128 -144)`}>
              <ellipse cx="98" cy="144" rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
              <circle cx="95.3" cy="140.4" r="3.2" fill="#FFFFFF" />
              <circle cx="100.8" cy="148.1" r="1.45" fill="#FFFFFF" />
              <ellipse cx="158" cy="144" rx="8.8" ry="10.6" fill={HIBI_COLORS.plumInk} />
              <circle cx="155.3" cy="140.4" r="3.2" fill="#FFFFFF" />
              <circle cx="160.8" cy="148.1" r="1.45" fill="#FFFFFF" />
            </g>
          )}

          {/* Purple round glasses */}
          <g fill="none" stroke={HIBI_COLORS.translate} strokeWidth="4.4" strokeLinecap="round">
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

          {/* Mouth */}
          {isHappy ? (
            <path d="M 121 153 Q 128 163 135 153 Z" fill={HIBI_COLORS.live} stroke={HIBI_COLORS.plumInk} strokeWidth="2.9" />
          ) : isError ? (
            <path d="M 121.5 155 Q 124.7 152 128 155 Q 131.3 158 134.5 155" stroke={HIBI_COLORS.plumInk} strokeWidth="3.1" strokeLinecap="round" />
          ) : (
            <path d="M 122 154 Q 125 158.8 128 155 Q 131 158.8 134 154" stroke={HIBI_COLORS.plumInk} strokeWidth="3.2" strokeLinecap="round" />
          )}

          {!isHappy && !isSleeping && (
            <path
              d="M 73 166 C 85 162 93 170 88 178 C 83 184 72 181 70 174"
              fill={HIBI_COLORS.mochiCream}
              stroke={HIBI_COLORS.plumInk}
              strokeWidth="4.5"
              strokeLinecap="round"
            />
          )}

          {isSleeping && (
            <path
              d="M 56 168 Q 128 180 200 168 C 202 190 182 208 128 208 C 74 208 54 190 56 168 Z"
              fill={HIBI_COLORS.translateSoft}
              stroke={HIBI_COLORS.plumInk}
              strokeWidth="5.2"
            />
          )}

          {/* Pivoting magnifying glass */}
          {!isSleeping && (
            <g
              transform={`translate(194 172) translate(0 ${sample.lensLiftY}) rotate(${sample.lensAngleDeg}) translate(-194 -172)`}
            >
              {isScanning && (
                <circle
                  cx={scanX}
                  cy="162"
                  r="10"
                  fill="#DDD6FE"
                  opacity="0.45"
                />
              )}
              <line x1="206" y1="176" x2="219" y2="200" stroke={HIBI_COLORS.plumInk} strokeWidth="9.5" strokeLinecap="round" />
              <line x1="206" y1="176" x2="219" y2="200" stroke={HIBI_COLORS.translate} strokeWidth="4.5" strokeLinecap="round" />
              <circle cx="198" cy="162" r="15.5" fill={HIBI_COLORS.translateSoft} fillOpacity="0.92" stroke={HIBI_COLORS.plumInk} strokeWidth="5" />
              <path d="M 190 155 Q 195 151 201 152" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" />
              {!isHappy && (
                <ellipse cx="188" cy="175" rx="9" ry="7.5" fill={HIBI_COLORS.mochiCream} stroke={HIBI_COLORS.plumInk} strokeWidth="4.5" />
              )}
            </g>
          )}
        </g>

        {/* Floating あ→A badge */}
        <g transform={`translate(0 ${sample.badgeY})`}>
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
            fontSize={pair.compactLabel.length > 4 ? "12.5" : "14"}
            fontWeight="800"
            fontFamily="Plus Jakarta Sans, sans-serif"
          >
            {pair.compactLabel}
          </text>
        </g>
      </g>
    </svg>
  );
}

function ShowreelAssetScene({
  asset,
  index,
}: {
  asset: HibiGeneratedMascotAsset;
  index: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const enter = spring({
    frame,
    fps,
    config: { damping: 14, stiffness: 170, mass: 0.72 },
  });
  const exit = interpolate(
    frame,
    [SHOWREEL_SCENE_FRAMES - 10, SHOWREEL_SCENE_FRAMES],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  const bobY = Math.sin((frame / fps) * Math.PI * 2.1) * 7;
  const tilt = Math.sin((frame / fps) * Math.PI * 1.4 + index) * 3.5;
  const scale = interpolate(enter, [0, 1], [0.78, 1]) * interpolate(exit, [0, 1], [0.92, 1]);
  const textY = interpolate(enter, [0, 1], [18, 0]);

  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at 50% 42%, ${asset.accentHex}2e 0%, #161522 64%, #100F17 100%)`,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px 28px 68px",
        opacity: exit,
      }}
    >
      <div
        style={{
          width: 192,
          height: 192,
          borderRadius: 24,
          overflow: "hidden",
          transform: `translateY(${bobY}px) rotate(${tilt}deg) scale(${scale})`,
          boxShadow: `0 20px 44px rgba(8, 7, 16, 0.55), 0 0 0 1px rgba(255,255,255,0.08)`,
          backgroundColor: "#161522",
        }}
      >
        <img
          src={asset.src}
          alt={asset.title}
          referrerPolicy="no-referrer"
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
          }}
        />
      </div>

      <div
        style={{
          marginTop: 14,
          textAlign: "center",
          transform: `translateY(${textY}px)`,
          opacity: enter,
        }}
      >
        <div
          style={{
            color: "#F8F7FC",
            fontSize: 18,
            fontWeight: 700,
            letterSpacing: "-0.015em",
            fontFamily: "Plus Jakarta Sans, sans-serif",
          }}
        >
          {asset.title}
        </div>
        <div
          style={{
            marginTop: 3,
            color: "#A9A4C4",
            fontSize: 12.5,
            fontFamily: "Plus Jakarta Sans, sans-serif",
          }}
        >
          {asset.caption}
        </div>
      </div>
    </AbsoluteFill>
  );
}

/**
 * Real Remotion composition rendered inside @remotion/player.
 * Supports multi-scene generated asset showreel (<Sequence>) and deterministic 60fps vector mood loops.
 */
export function HibiMascotComposition({
  mode,
  mood,
  sourceLangCode,
  targetLangCode,
}: HibiMascotCompositionProps) {
  const { t } = useI18n();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  if (mode === "showreel") {
    const localizedAssets = getLocalizedMascotAssets(t);
    return (
      <AbsoluteFill style={{ backgroundColor: "#161522" }}>
        {localizedAssets.map((asset, idx) => (
          <Sequence
            key={asset.id}
            from={idx * SHOWREEL_SCENE_FRAMES}
            durationInFrames={SHOWREEL_SCENE_FRAMES}
          >
            <ShowreelAssetScene asset={asset} index={idx} />
          </Sequence>
        ))}
      </AbsoluteFill>
    );
  }

  const haloPulse = 0.22 + Math.sin((frame / fps) * Math.PI * 1.4) * 0.08;

  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at 50% 44%, rgba(139, 124, 255, ${haloPulse.toFixed(2)}) 0%, #161522 65%, #100F17 100%)`,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px 24px 66px",
      }}
    >
      <RemotionVectorMascot
        mood={mood}
        sourceLangCode={sourceLangCode}
        targetLangCode={targetLangCode}
      />
      <div
        style={{
          marginTop: 6,
          textAlign: "center",
          fontFamily: "Plus Jakarta Sans, sans-serif",
        }}
      >
        <div style={{ color: "#F8F7FC", fontSize: 16, fontWeight: 700 }}>
          {getLocalizedMascotMoodLabel(mood)}
        </div>
        <div style={{ color: "#A9A4C4", fontSize: 12, marginTop: 2 }}>
          {t("ui_mascot.composicao_remotion_60_fps_frame")} {frame + 1}
        </div>
      </div>
    </AbsoluteFill>
  );
}

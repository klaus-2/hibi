import { useMemo, useState } from "react";
import {
  HIBI_COLORS,
  HibiAppIcon,
  HibiChibi,
  HibiIllustration,
  HibiLoader,
  HibiLogo,
  HibiModuleIcon,
  HibiStamp,
  HibiTrayIcon,
  type HibiEmptyStateScene,
  type HibiModuleIconName,
  type HibiOnboardingScene,
  type HibiPose,
  type HibiStampName,
  type HibiTrayVariant,
} from "@hibi-brand/index";

type BgMode = "dark" | "light" | "wallpaper";
type HudTab = "translate" | "media" | "live" | "water";

const POSES: { id: HibiPose; label: string; desc: string }[] = [
  { id: "idle", label: "Idle", desc: "Respiração + folhinha" },
  { id: "wave", label: "Wave", desc: "Boas-vindas / aceno" },
  { id: "peek", label: "Peek (HUD)", desc: "Espiando sobre a borda" },
  { id: "translate", label: "Translate", desc: "Óculos + lupa あ→A" },
  { id: "media", label: "Media", desc: "Over-ear + notas ♪" },
  { id: "live", label: "Live", desc: "Penlight + olhos ★" },
  { id: "water", label: "Water", desc: "Copo Ramune + gotas" },
  { id: "sleep", label: "Sleep / DND", desc: "Cobertor + bolha zZz" },
  { id: "confused", label: "Confused", desc: "Empty state / erro ?" },
  { id: "celebrate", label: "Celebrate", desc: "Meta batida + confete" },
];

const MODULE_ICONS: HibiModuleIconName[] = [
  "translate",
  "manga-lens",
  "media",
  "live",
  "water",
  "hud",
  "plugins",
  "settings",
  "shortcuts",
  "theme",
];

const TRAY_VARIANTS: { id: HibiTrayVariant; label: string }[] = [
  { id: "light", label: "Light (Barra Escura)" },
  { id: "dark", label: "Dark (Barra Clara)" },
  { id: "live", label: "Live Ativa" },
  { id: "water", label: "Lembrete Água" },
  { id: "translate", label: "Manga OCR" },
];

const ONBOARDING_LIST: HibiOnboardingScene[] = [
  "step-1-welcome",
  "step-2-translate",
  "step-3-routine",
  "step-4-ready",
];

const EMPTY_LIST: HibiEmptyStateScene[] = ["no-lives", "no-history", "offline"];

const STAMP_LIST: HibiStampName[] = [
  "hydrated-hero",
  "manga-owl",
  "vibe-master",
  "first-in-chat",
  "zen-focus",
  "hibi-founder",
];

const PALETTE_SWATCHES: { name: string; hex: string }[] = [
  { name: "Mochi Cream", hex: HIBI_COLORS.mochiCream },
  { name: "Mochi Shadow", hex: HIBI_COLORS.mochiShadow },
  { name: "Plum Ink", hex: HIBI_COLORS.plumInk },
  { name: "Cheek Rose", hex: HIBI_COLORS.cheekRose },
  { name: "Dark UI", hex: HIBI_COLORS.darkCanvas },
  { name: "Light UI", hex: HIBI_COLORS.lightCanvas },
  { name: "Translate Pop", hex: HIBI_COLORS.translate },
  { name: "Translate Soft", hex: HIBI_COLORS.translateSoft },
  { name: "Media Peach", hex: HIBI_COLORS.media },
  { name: "Media Yuzu", hex: HIBI_COLORS.mediaSoft },
  { name: "Live Sakura", hex: HIBI_COLORS.live },
  { name: "Live Soft", hex: HIBI_COLORS.liveSoft },
  { name: "Water Ramune", hex: HIBI_COLORS.water },
  { name: "Water Soft", hex: HIBI_COLORS.waterSoft },
  { name: "Matcha", hex: HIBI_COLORS.matcha },
];

const ANIMATED_POSES: ("idle" | "peek" | "water" | "media")[] = [
  "idle",
  "peek",
  "water",
  "media",
];

export function App() {
  const [bgMode, setBgMode] = useState<BgMode>("dark");
  const [selectedPose, setSelectedPose] = useState<HibiPose>("peek");
  const [sticker, setSticker] = useState(true);
  const [interactive, setInteractive] = useState(true);
  const [mascotSize, setMascotSize] = useState(160);
  const [hudTab, setHudTab] = useState<HudTab>("translate");
  const [waterCups, setWaterCups] = useState(6);
  const [mediaPlaying, setMediaPlaying] = useState(true);
  const [taskbarTheme, setTaskbarTheme] = useState<"dark" | "light">("dark");
  const [copiedHex, setCopiedHex] = useState<string | null>(null);

  const hudMascotPose: HibiPose = useMemo(() => {
    if (hudTab === "water" && waterCups >= 8) return "celebrate";
    return "peek";
  }, [hudTab, waterCups]);

  const animatedGifUrls = useMemo(
    () => ({
      idle: new URL("../../export/animated/hibi-idle.gif", import.meta.url).href,
      peek: new URL("../../export/animated/hibi-peek.gif", import.meta.url).href,
      water: new URL("../../export/animated/hibi-water.gif", import.meta.url).href,
      media: new URL("../../export/animated/hibi-media.gif", import.meta.url).href,
    }),
    []
  );

  const copyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
    } catch {
      // ignore clipboard restrictions in headless contexts
    }
    setCopiedHex(hex);
    window.setTimeout(() => setCopiedHex(null), 1600);
  };

  return (
    <div className="studio-shell" data-bg={bgMode}>
      <div style={{ maxWidth: 1240, margin: "0 auto", padding: "28px 20px 64px" }}>
        {/* Header Bar */}
        <header
          className="studio-card"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            marginBottom: 24,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <HibiLogo variant={bgMode === "light" ? "horizontal-light" : "horizontal-dark"} width={210} />
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, opacity: 0.78 }}>
                Kawaii Pop Brand Studio &amp; Component Playground
              </div>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <span style={{ fontSize: 12, fontWeight: 700, opacity: 0.75, marginRight: 4 }}>Fundo:</span>
            <button
              type="button"
              className="studio-btn"
              data-active={bgMode === "dark"}
              onClick={() => setBgMode("dark")}
            >
              Modo Escuro
            </button>
            <button
              type="button"
              className="studio-btn"
              data-active={bgMode === "light"}
              onClick={() => setBgMode("light")}
            >
              Modo Claro
            </button>
            <button
              type="button"
              className="studio-btn"
              data-active={bgMode === "wallpaper"}
              onClick={() => setBgMode("wallpaper")}
            >
              Wallpaper Desktop
            </button>
          </div>
        </header>

        {/* Section 1: Real Floating Micro-HUD Preview */}
        <section className="studio-card" style={{ marginBottom: 24 }}>
          <h2 style={{ margin: "0 0 6px", fontSize: 18 }}>Preview do Micro-HUD Flutuante (Pose Peek)</h2>
          <p style={{ margin: "0 0 24px", fontSize: 13, opacity: 0.75 }}>
            Passe o mouse para os olhinhos do Hibi acompanharem você e clique nele para dar um pulinho <em>boing</em>.
          </p>

          <div
            style={{
              position: "relative",
              margin: "56px auto 12px",
              maxWidth: 560,
              borderRadius: 28,
              border: "3px solid #2A2338",
              background: bgMode === "light" ? "#FFFDF7" : "rgba(27,25,38,0.92)",
              color: bgMode === "light" ? "#2A2338" : "#FFFDF7",
              padding: "26px 20px 20px",
              boxShadow: "0 20px 50px rgba(42,35,56,0.28)",
            }}
          >
            {/* Hibi peeking cleanly over top edge of the HUD pill */}
            <div style={{ position: "absolute", top: -90, left: "50%", transform: "translateX(-50%)" }}>
              <HibiChibi state={hudMascotPose} size={118} sticker interactive />
            </div>

            {/* HUD Module Tabs */}
            <div style={{ display: "flex", justifyContent: "center", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
              {(
                [
                  { id: "translate", label: "Translate", color: HIBI_COLORS.translate },
                  { id: "media", label: "Media", color: HIBI_COLORS.media },
                  { id: "live", label: "Live", color: HIBI_COLORS.live },
                  { id: "water", label: "Water", color: HIBI_COLORS.water },
                ] as { id: HudTab; label: string; color: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHudTab(tab.id)}
                  style={{
                    borderRadius: 999,
                    padding: "7px 15px",
                    fontSize: 13,
                    fontWeight: 800,
                    cursor: "pointer",
                    border: "2px solid #2A2338",
                    background: hudTab === tab.id ? tab.color : "transparent",
                    color: hudTab === tab.id ? "#FFFFFF" : "inherit",
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {hudTab === "translate" && (
              <div style={{ display: "flex", alignItems: "center", gap: 14, justifyContent: "space-between", flexWrap: "wrap" }}>
                <HibiModuleIcon name="manga-lens" size={44} />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontSize: 12, opacity: 0.72, fontWeight: 700 }}>Manga Vision OCR • JP → PT</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>「おはよう！今日もいい日だね」 → “Bom dia! Hoje também vai ser um ótimo dia”</div>
                </div>
              </div>
            )}

            {hudTab === "media" && (
              <div style={{ display: "flex", alignItems: "center", gap: 14, justifyContent: "space-between" }}>
                <HibiModuleIcon name="media" size={44} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, opacity: 0.72, fontWeight: 700 }}>Lo-fi Shibuya Rain • Hibi Media</div>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>{mediaPlaying ? "Tocando agora — 01:42 / 03:18" : "Pausado"}</div>
                </div>
                <button type="button" className="studio-btn" onClick={() => setMediaPlaying((p) => !p)}>
                  {mediaPlaying ? "Pausar" : "Tocar"}
                </button>
              </div>
            )}

            {hudTab === "live" && (
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <HibiModuleIcon name="live" size={44} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, color: HIBI_COLORS.live, fontWeight: 800 }}>● AO VIVO AGORA</div>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>SakuraCh entrou ao vivo: “Desenhando mangá kawaii!”</div>
                </div>
              </div>
            )}

            {hudTab === "water" && (
              <div style={{ display: "flex", alignItems: "center", gap: 14, justifyContent: "space-between" }}>
                <HibiModuleIcon name="water" size={44} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, opacity: 0.72, fontWeight: 700 }}>Meta Diária Ramune</div>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>
                    {waterCups} / 8 copos ({waterCups >= 8 ? "Meta batida!" : "Hora de beber água"})
                  </div>
                </div>
                <button
                  type="button"
                  className="studio-btn"
                  onClick={() => setWaterCups((c) => (c >= 8 ? 1 : c + 1))}
                >
                  +1 Copo
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Section 2: Chibi Mascot Playground (10 Poses) */}
        <section className="studio-card" style={{ marginBottom: 24 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
            <div>
              <h2 style={{ margin: "0 0 4px", fontSize: 18 }}>Playground do Mascote Chibi (10 Poses)</h2>
              <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>
                Estado atual: <strong>{selectedPose}</strong> • Olhos a 57% de altura, 2 brilhos e contorno ameixa #2A2338
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700 }}>
                <input type="checkbox" checked={sticker} onChange={(e) => setSticker(e.target.checked)} />
                Adesivo (Sticker)
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700 }}>
                <input type="checkbox" checked={interactive} onChange={(e) => setInteractive(e.target.checked)} />
                Interativo (Mouse + Boing)
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 700 }}>
                Tamanho ({mascotSize}px)
                <input
                  type="range"
                  min={64}
                  max={256}
                  step={8}
                  value={mascotSize}
                  onChange={(e) => setMascotSize(Number(e.target.value))}
                />
              </label>
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(240px, 320px) 1fr",
              gap: 20,
              alignItems: "center",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                minHeight: 280,
                borderRadius: 20,
                border: "1.5px dashed rgba(139,124,255,0.4)",
                padding: 16,
              }}
            >
              <HibiChibi
                state={selectedPose}
                size={mascotSize}
                sticker={sticker}
                interactive={interactive}
              />
              <div style={{ marginTop: 12, display: "flex", gap: 16, alignItems: "center" }}>
                <HibiLoader variant="hop" size={44} />
                <HibiLoader variant="pill" size={48} />
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(145px, 1fr))", gap: 10 }}>
              {POSES.map((p) => {
                const active = selectedPose === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPose(p.id)}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 4,
                      padding: 10,
                      borderRadius: 18,
                      cursor: "pointer",
                      border: active ? `2.5px solid ${HIBI_COLORS.translate}` : "1.5px solid rgba(139,124,255,0.25)",
                      background: active ? "rgba(139,124,255,0.16)" : "transparent",
                      color: "inherit",
                    }}
                  >
                    <HibiChibi state={p.id} size={76} sticker={sticker} staticPose={p.id !== selectedPose} />
                    <span style={{ fontSize: 12, fontWeight: 800 }}>{p.label}</span>
                    <span style={{ fontSize: 10.5, opacity: 0.72 }}>{p.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Animated HyperFrames GIF Strip */}
          <div style={{ marginTop: 22 }}>
            <h3 style={{ margin: "0 0 10px", fontSize: 14, opacity: 0.85 }}>
              Stickers Animados Transparentes (Renderizados com HyperFrames + FFmpeg PaletteGen)
            </h3>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12 }}>
              {ANIMATED_POSES.map((pose) => (
                <div
                  key={pose}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    padding: 12,
                    borderRadius: 16,
                    border: "1px solid rgba(139,124,255,0.25)",
                  }}
                >
                  <img
                    src={animatedGifUrls[pose]}
                    alt={`Hibi animated ${pose}`}
                    width={112}
                    height={112}
                  />
                  <span style={{ fontSize: 12, fontWeight: 700, marginTop: 6 }}>hibi-{pose}.gif</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Section 3: App Icons, System Tray 16px Simulator & 10 Module Icons */}
        <section className="studio-card" style={{ marginBottom: 24 }}>
          <h2 style={{ margin: "0 0 14px", fontSize: 18 }}>Ícones do App, Simulador de Barra de Tarefas (16px) e Módulos</h2>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 20 }}>
            <div>
              <h3 style={{ margin: "0 0 10px", fontSize: 14 }}>Ícones Principais (Light &amp; Dark)</h3>
              <div style={{ display: "flex", gap: 16, alignItems: "flex-end", flexWrap: "wrap" }}>
                <HibiAppIcon variant="light" size={96} />
                <HibiAppIcon variant="light" size={48} />
                <HibiAppIcon variant="dark" size={96} />
                <HibiAppIcon variant="dark" size={48} />
              </div>
              <div style={{ marginTop: 18 }}>
                <HibiLogo variant={bgMode === "light" ? "vertical-light" : "vertical-dark"} width={140} />
              </div>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <h3 style={{ margin: 0, fontSize: 14 }}>Simulador System Tray Windows (16x16 real + 4x lupa)</h3>
                <button
                  type="button"
                  className="studio-btn"
                  onClick={() => setTaskbarTheme((t) => (t === "dark" ? "light" : "dark"))}
                >
                  Barra: {taskbarTheme === "dark" ? "Escura" : "Clara"}
                </button>
              </div>
              <div
                style={{
                  borderRadius: 14,
                  padding: "12px 16px",
                  background: taskbarTheme === "dark" ? "#0d1017" : "#eef2f8",
                  color: taskbarTheme === "dark" ? "#f8fafc" : "#1e293b",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  border: "1px solid rgba(148,163,184,0.3)",
                }}
              >
                <span style={{ fontSize: 12, opacity: 0.7 }}>Bandeja (16×16px)</span>
                <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
                  {TRAY_VARIANTS.map((v) => (
                    <span key={v.id} title={v.label} style={{ display: "inline-flex", alignItems: "center" }}>
                      <HibiTrayIcon variant={v.id} size={16} />
                    </span>
                  ))}
                  <span style={{ fontSize: 11, opacity: 0.8 }}>18:30</span>
                </div>
              </div>

              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 14 }}>
                {TRAY_VARIANTS.map((v) => (
                  <div
                    key={v.id}
                    style={{
                      padding: 8,
                      borderRadius: 12,
                      background: v.id === "dark" ? "#FFFDF7" : "#161421",
                      color: v.id === "dark" ? "#2A2338" : "#FFFDF7",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 4,
                      border: "1px solid rgba(139,124,255,0.28)",
                    }}
                  >
                    <div className="pixel-preview">
                      <HibiTrayIcon variant={v.id} size={48} />
                    </div>
                    <span style={{ fontSize: 10.5, fontWeight: 700 }}>{v.id}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <h3 style={{ margin: "20px 0 10px", fontSize: 14 }}>10 Ícones Duotone Kawaii Rounded</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(98px, 1fr))", gap: 10 }}>
            {MODULE_ICONS.map((m) => (
              <div
                key={m}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 6,
                  padding: 10,
                  borderRadius: 16,
                  border: "1px solid rgba(139,124,255,0.24)",
                }}
              >
                <HibiModuleIcon name={m} size={40} />
                <span style={{ fontSize: 11, fontWeight: 700 }}>{m}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Section 4: Onboarding, Empty States, Hanko Stamps & Swatches */}
        <section className="studio-card" style={{ marginBottom: 24 }}>
          <h2 style={{ margin: "0 0 14px", fontSize: 18 }}>Ilustrações de Onboarding, Empty States &amp; Selos Hanko</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14, marginBottom: 20 }}>
            {ONBOARDING_LIST.map((scene) => (
              <div key={scene} style={{ textAlign: "center" }}>
                <HibiIllustration name={scene} width={280} className="max-w-full" />
                <div style={{ fontSize: 12, fontWeight: 700, marginTop: 6 }}>{scene}</div>
              </div>
            ))}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14, marginBottom: 24 }}>
            {EMPTY_LIST.map((scene) => (
              <div key={scene} style={{ textAlign: "center" }}>
                <HibiIllustration name={scene} width={220} className="max-w-full" />
                <div style={{ fontSize: 12, fontWeight: 700, marginTop: 6 }}>{scene}</div>
              </div>
            ))}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(145px, 1fr))", gap: 12 }}>
            {STAMP_LIST.map((stamp) => (
              <div key={stamp} style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                <HibiStamp name={stamp} size={136} />
                <span style={{ fontSize: 11.5, fontWeight: 700, marginTop: 4 }}>{stamp}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Section 5: Click-to-copy Palette */}
        <section className="studio-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Paleta Japanese Pop (clique para copiar Hex)</h2>
            {copiedHex && (
              <span
                style={{
                  borderRadius: 999,
                  padding: "4px 12px",
                  background: HIBI_COLORS.matcha,
                  color: HIBI_COLORS.plumInk,
                  fontSize: 12,
                  fontWeight: 800,
                }}
              >
                Copiado: {copiedHex}
              </span>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>
            {PALETTE_SWATCHES.map((sw) => (
              <button
                key={sw.name}
                type="button"
                onClick={() => void copyHex(sw.hex)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: 10,
                  borderRadius: 16,
                  border: "1.5px solid rgba(139,124,255,0.28)",
                  background: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                  textAlign: "left",
                }}
              >
                <span
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 9,
                    background: sw.hex,
                    border: "2px solid #2A2338",
                    flexShrink: 0,
                  }}
                />
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800 }}>{sw.name}</div>
                  <div style={{ fontSize: 11, opacity: 0.72, fontFamily: "monospace" }}>{sw.hex}</div>
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

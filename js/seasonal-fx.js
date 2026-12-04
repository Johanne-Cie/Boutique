// Animations discrètes des catégories spéciales (ex. Noël).
// Chaque section `[data-special-fx="neige|scintillement|reflet"]` reçoit son effet.
//
// Principes :
//  - l'effet ne tourne que quand la section est à l'écran et l'onglet visible (aucun calcul inutile) ;
//  - il se dessine derrière les cartes (blanches et opaques) : on ne le voit que sur les côtés et entre elles ;
//  - « réduire les animations » (réglage du système) est respecté : image fixe ou rien ;
//  - la carte est redessinée à chaque changement du catalogue (temps réel) : l'état des particules est
//    conservé par catégorie pour que l'animation ne « saute » pas.

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const mounted = new Map();   // section -> { destroy }
const memory = new Map();    // idCatégorie -> particules (survivent aux re-rendus)

/** (Re)branche les effets sur les sections spéciales présentes dans `root`. */
export function mountSpecialEffects(root) {
  for (const [section, fx] of mounted) {
    if (!root.contains(section)) { fx.destroy(); mounted.delete(section); }
  }
  root.querySelectorAll("section[data-special-fx]").forEach((section) => {
    if (mounted.has(section)) return;
    const kind = section.dataset.specialFx;
    const fx = kind === "neige" ? canvasEffect(section, snow)
      : kind === "scintillement" ? canvasEffect(section, sparkles)
      : null; // « reflet » : tout est en CSS (styles.css), « aucune » : rien
    if (fx) mounted.set(section, fx);
  });
}

// ---------------------------------------------------------------------------
// Socle commun : un <canvas> pleine largeur derrière la section, animé à l'écran seulement
// ---------------------------------------------------------------------------
function canvasEffect(section, painter) {
  const layer = document.createElement("div");
  layer.className = "fx-layer";
  layer.setAttribute("aria-hidden", "true");
  const canvas = document.createElement("canvas");
  layer.appendChild(canvas);
  section.prepend(layer);

  const ctx = canvas.getContext("2d");
  const key = section.dataset.catSection;
  let w = 0, h = 0, dpr = 1, raf = 0, last = 0, visible = false, holes = [];

  const state = memory.get(key) || painter.create();
  memory.set(key, state);

  // Zones des cartes et du titre (relatives au calque) : les scintillements les évitent
  function measureHoles() {
    const box = layer.getBoundingClientRect();
    holes = [...section.querySelectorAll(".row-card, .special-head > *")].map((c) => {
      const r = c.getBoundingClientRect();
      return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
    });
  }

  function resize() {
    const r = layer.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = Math.max(1, Math.round(r.width));
    h = Math.max(1, Math.round(r.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    measureHoles();
    painter.fit(state, w, h, holes);
    if (reducedMotion.matches || !visible) painter.draw(ctx, state, w, h, 0, true);
  }

  function frame(t) {
    raf = 0;
    if (!visible || document.hidden || reducedMotion.matches) return;
    const dt = last ? Math.min(t - last, 50) : 16; // pas de saut après une pause
    last = t;
    painter.step(state, w, h, dt, holes);
    painter.draw(ctx, state, w, h, t, false);
    raf = requestAnimationFrame(frame);
  }
  const start = () => { if (!raf && visible && !document.hidden && !reducedMotion.matches) { last = 0; raf = requestAnimationFrame(frame); } };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };

  const io = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    layer.classList.toggle("is-on", visible);
    visible ? start() : stop();
  }, { rootMargin: "80px 0px" });
  io.observe(section);

  const ro = new ResizeObserver(() => { resize(); start(); });
  ro.observe(section);

  const onVis = () => (document.hidden ? stop() : start());
  const onMotion = () => { resize(); reducedMotion.matches ? stop() : start(); };
  document.addEventListener("visibilitychange", onVis);
  reducedMotion.addEventListener?.("change", onMotion);

  resize();

  return {
    destroy() {
      stop();
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      reducedMotion.removeEventListener?.("change", onMotion);
      layer.remove();
    }
  };
}

const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------------------
// Neige légère : flocons fins, peu nombreux, qui tombent lentement en ondulant
// ---------------------------------------------------------------------------
const snow = {
  create: () => ({ flakes: [] }),

  fit(state, w, h) {
    // Densité modérée : ~1 flocon pour 9 000 px², plafonnée (mobile plus léger)
    const target = Math.min(Math.round((w * h) / 9000), w < 700 ? 60 : 150);
    const f = state.flakes;
    while (f.length < target) f.push(snow.flake(w, h, true));
    f.length = target;
    for (const k of f) { if (k.x > w) k.x = Math.random() * w; if (k.y > h) k.y = Math.random() * h; }
  },

  flake(w, h, anywhere) {
    const r = Math.pow(Math.random(), 2) * 2.6 + 1;         // surtout de petits flocons
    return {
      x: Math.random() * w,
      y: anywhere ? Math.random() * h : -r * 2,
      r,
      vy: 0.012 + r * 0.011,                                   // px / ms : les gros tombent un peu plus vite
      sway: rand(6, 18),                                       // amplitude de l'ondulation
      phase: Math.random() * Math.PI * 2,
      freq: rand(0.0004, 0.0009),
      a: rand(0.55, 1)
    };
  },

  step(state, w, h, dt) {
    for (const k of state.flakes) {
      k.y += k.vy * dt;
      k.phase += k.freq * dt;
      if (k.y - k.r > h) Object.assign(k, snow.flake(w, h, false));
    }
  },

  draw(ctx, state, w, h) {
    ctx.clearRect(0, 0, w, h);
    for (const k of state.flakes) {
      const x = k.x + Math.sin(k.phase) * k.sway;
      // Sur fond crème, un flocon blanc serait invisible : cœur blanc, contour bleu-gris très doux
      const g = ctx.createRadialGradient(x, k.y, 0, x, k.y, k.r * 1.6);
      g.addColorStop(0, `rgba(255,255,255,${k.a})`);
      g.addColorStop(0.35, `rgba(150,170,190,${k.a})`);
      g.addColorStop(1, "rgba(150,170,190,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, k.y, k.r * 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
};

// ---------------------------------------------------------------------------
// Scintillements dorés : petites lueurs fixes qui s'allument et s'éteignent doucement,
// placées hors des cartes (marges et espaces entre elles), comme une guirlande très discrète
// ---------------------------------------------------------------------------
const sparkles = {
  create: () => ({ dots: [], w: 0, h: 0 }),

  fit(state, w, h, holes) {
    if (state.w === w && state.h === h && state.dots.length) return;
    state.w = w; state.h = h;
    const target = Math.min(Math.round((w * h) / 22000), w < 700 ? 24 : 60);
    const inHole = (x, y) => holes.some((c) => x > c.x - 6 && x < c.x + c.w + 6 && y > c.y - 6 && y < c.y + c.h + 6);
    const dots = [];
    for (let i = 0; dots.length < target && i < target * 40; i++) {
      const x = Math.random() * w, y = Math.random() * h;
      if (inHole(x, y)) continue;
      dots.push({
        x, y,
        r: rand(0.8, 1.8),
        star: Math.random() < 0.18,                            // quelques-unes en fine étoile à 4 branches
        period: rand(2600, 5200),
        offset: Math.random() * 6000
      });
    }
    state.dots = dots;
  },

  step() { /* tout dépend du temps : rien à mettre à jour */ },

  draw(ctx, state, w, h, t, still) {
    ctx.clearRect(0, 0, w, h);
    for (const d of state.dots) {
      // Allumage en douceur, puis longue extinction : jamais de clignotement sec
      const p = still ? 0.6 : (Math.sin(((t + d.offset) / d.period) * Math.PI * 2) + 1) / 2;
      const a = Math.pow(p, 2.2) * 0.85;
      if (a < 0.02) continue;
      const glow = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r * 5);
      glow.addColorStop(0, `rgba(214,178,112,${a * 0.55})`);
      glow.addColorStop(1, "rgba(214,178,112,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r * 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(176,137,72,${a})`;
      if (d.star) {
        const l = d.r * 4.5 * (0.7 + p * 0.3);
        ctx.beginPath();
        ctx.moveTo(d.x, d.y - l); ctx.quadraticCurveTo(d.x, d.y, d.x + l, d.y);
        ctx.quadraticCurveTo(d.x, d.y, d.x, d.y + l); ctx.quadraticCurveTo(d.x, d.y, d.x - l, d.y);
        ctx.quadraticCurveTo(d.x, d.y, d.x, d.y - l);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
};

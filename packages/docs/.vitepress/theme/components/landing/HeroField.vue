<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

const canvasRef = ref<HTMLCanvasElement | null>(null);

interface SignalNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseRadius: number;
  phase: number;
  tier: 'core' | 'relay' | 'edge';
}

interface Packet {
  from: number;
  to: number;
  t: number;
  speed: number;
  arcOffset: number;
}

let rafId = 0;
let observer: IntersectionObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let themeObserver: MutationObserver | null = null;
let isVisible = true;
let isDark = true;
let reducedMotion = false;

const pointer = { x: -9999, y: -9999, active: false, smoothX: -9999, smoothY: -9999 };

onMounted(() => {
  const canvas = canvasRef.value;
  if (!canvas || typeof window === 'undefined') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  isDark = document.documentElement.classList.contains('dark');

  let width = 0;
  let height = 0;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let nodes: SignalNode[] = [];
  let packets: Packet[] = [];

  const seedScene = () => {
    const count = width < 720 ? 18 : 34;
    nodes = [];
    for (let i = 0; i < count; i++) {
      const ratio = i / count;
      const tier: SignalNode['tier'] = i < 4 ? 'core' : i < 14 ? 'relay' : 'edge';
      const angle = ratio * Math.PI * 2 + (i % 3) * 0.4;
      const rx = width * (tier === 'core' ? 0.2 : tier === 'relay' ? 0.36 : 0.46);
      const ry = height * (tier === 'core' ? 0.24 : tier === 'relay' ? 0.36 : 0.44);
      const cx = width * 0.52 + Math.cos(angle) * rx * (0.65 + (i % 5) * 0.08);
      const cy = height * 0.42 + Math.sin(angle) * ry * (0.6 + (i % 4) * 0.1);
      nodes.push({
        x: Math.max(36, Math.min(width - 36, cx)),
        y: Math.max(36, Math.min(height - 36, cy)),
        vx: (Math.cos(i * 1.7) * 0.18) * (tier === 'edge' ? 1.2 : 0.7),
        vy: (Math.sin(i * 2.3) * 0.16) * (tier === 'edge' ? 1.2 : 0.7),
        baseRadius: tier === 'core' ? 3.2 : tier === 'relay' ? 2.1 : 1.4,
        phase: i * 0.9,
        tier,
      });
    }

    packets = [];
    const packetCount = width < 720 ? 7 : 15;
    for (let i = 0; i < packetCount; i++) {
      const from = i % Math.max(1, nodes.length);
      const to = (from + 3 + (i % 5)) % Math.max(1, nodes.length);
      packets.push({
        from,
        to,
        t: (i / packetCount) % 1,
        speed: 0.0028 + (i % 4) * 0.0009,
        arcOffset: (i % 2 === 0 ? 1 : -1) * (18 + (i % 3) * 14),
      });
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(320, rect.width);
    height = Math.max(360, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seedScene();
    drawFrame(0);
  };

  const drawFrame = (now: number) => {
    ctx.clearRect(0, 0, width, height);

    // Smooth pointer interpolation
    if (pointer.active) {
      if (pointer.smoothX < -1000) {
        pointer.smoothX = pointer.x;
        pointer.smoothY = pointer.y;
      } else {
        pointer.smoothX += (pointer.x - pointer.smoothX) * 0.12;
        pointer.smoothY += (pointer.y - pointer.smoothY) * 0.12;
      }
    }

    const accentRgb = isDark ? '77, 163, 255' : '0, 113, 227';
    const cyanRgb = isDark ? '56, 217, 245' : '2, 132, 199';
    const gridRgb = isDark ? '255, 255, 255' : '15, 23, 42';

    // 1. Subtle architectural perspective grid dots
    const spacing = width < 720 ? 52 : 58;
    const cols = Math.ceil(width / spacing);
    const rows = Math.ceil(height / spacing);
    for (let gx = 0; gx <= cols; gx++) {
      for (let gy = 0; gy <= rows; gy++) {
        const px = gx * spacing;
        const py = gy * spacing;
        const edgeFade = Math.max(0, 1 - py / (height * 0.98));
        if (edgeFade <= 0.04) continue;
        let alpha = (isDark ? 0.11 : 0.085) * edgeFade;
        let radius = 1;
        if (pointer.active) {
          const dx = px - pointer.smoothX;
          const dy = py - pointer.smoothY;
          const dist = Math.hypot(dx, dy);
          if (dist < 180) {
            const boost = 1 - dist / 180;
            alpha += boost * (isDark ? 0.35 : 0.25);
            radius = 1 + boost * 1.4;
          }
        }
        ctx.fillStyle = `rgba(${gridRgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Pointer volumetric cobalt aura
    if (pointer.active && pointer.smoothX > -1000) {
      const grad = ctx.createRadialGradient(
        pointer.smoothX,
        pointer.smoothY,
        0,
        pointer.smoothX,
        pointer.smoothY,
        280,
      );
      grad.addColorStop(0, `rgba(${accentRgb}, ${isDark ? 0.16 : 0.1})`);
      grad.addColorStop(0.5, `rgba(${cyanRgb}, ${isDark ? 0.05 : 0.035})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }

    // 3. Update & connect nodes
    if (!reducedMotion) {
      for (const n of nodes) {
        n.x += n.vx;
        n.y += n.vy;
        if (n.x < 28 || n.x > width - 28) n.vx *= -1;
        if (n.y < 28 || n.y > height - 48) n.vy *= -1;

        if (pointer.active) {
          const dx = pointer.smoothX - n.x;
          const dy = pointer.smoothY - n.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 20 && dist < 210) {
            const pull = (1 - dist / 210) * 0.06;
            n.x += (dx / dist) * pull;
            n.y += (dy / dist) * pull;
          }
        }
      }
    }

    const maxDist = width < 720 ? 150 : 215;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist > maxDist) continue;
        const strength = (1 - dist / maxDist) * (isDark ? 0.24 : 0.18);
        ctx.strokeStyle = `rgba(${accentRgb}, ${strength.toFixed(3)})`;
        ctx.lineWidth = a.tier === 'core' || b.tier === 'core' ? 1.15 : 0.75;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    // Pointer magnetic link lines
    if (pointer.active && pointer.smoothX > -1000) {
      for (const n of nodes) {
        const dist = Math.hypot(n.x - pointer.smoothX, n.y - pointer.smoothY);
        if (dist < 185) {
          const strength = (1 - dist / 185) * (isDark ? 0.36 : 0.26);
          ctx.strokeStyle = `rgba(${cyanRgb}, ${strength.toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(pointer.smoothX, pointer.smoothY);
          ctx.stroke();
        }
      }
    }

    // 4. Curved signal arcs + glowing traveling packets
    for (const p of packets) {
      const a = nodes[p.from];
      const b = nodes[p.to];
      if (!a || !b) continue;
      if (!reducedMotion) {
        p.t += p.speed;
        if (p.t >= 1) {
          p.t = 0;
          p.from = p.to;
          p.to = (p.to + 2 + Math.floor((now * 0.01 + p.from) % 7)) % nodes.length;
        }
      }

      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5 + p.arcOffset;

      // Subtle guide curve
      ctx.strokeStyle = `rgba(${accentRgb}, ${isDark ? 0.08 : 0.06})`;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
      ctx.stroke();

      // Traveling luminous packet along quadratic bezier
      const t = p.t;
      const inv = 1 - t;
      const px = inv * inv * a.x + 2 * inv * t * mx + t * t * b.x;
      const py = inv * inv * a.y + 2 * inv * t * my + t * t * b.y;

      const glow = ctx.createRadialGradient(px, py, 0, px, py, 10);
      glow.addColorStop(0, `rgba(${cyanRgb}, ${isDark ? 0.9 : 0.78})`);
      glow.addColorStop(0.4, `rgba(${accentRgb}, ${isDark ? 0.35 : 0.24})`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(px, py, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isDark ? '#e6f4ff' : '#005fc2';
      ctx.beginPath();
      ctx.arc(px, py, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Render nodes with subtle breathing ring
    for (const n of nodes) {
      const pulse = reducedMotion ? 0 : Math.sin(now * 0.0022 + n.phase) * 0.5 + 0.5;
      const r = n.baseRadius + pulse * (n.tier === 'core' ? 0.9 : 0.4);

      if (n.tier === 'core') {
        ctx.strokeStyle = `rgba(${accentRgb}, ${(0.18 + pulse * 0.22).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 5 + pulse * 4, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle =
        n.tier === 'core'
          ? `rgba(${cyanRgb}, ${isDark ? 0.92 : 0.85})`
          : `rgba(${accentRgb}, ${isDark ? 0.62 : 0.52})`;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const loop = (now: number) => {
    if (isVisible && !reducedMotion) {
      drawFrame(now);
      rafId = window.requestAnimationFrame(loop);
    } else {
      rafId = 0;
    }
  };

  const startLoop = () => {
    if (reducedMotion || rafId || !isVisible) return;
    rafId = window.requestAnimationFrame(loop);
  };

  const onPointerMove = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x >= 0 && y >= 0 && x <= rect.width && y <= rect.height) {
      pointer.x = x;
      pointer.y = y;
      pointer.active = true;
    } else {
      pointer.active = false;
    }
  };

  const onPointerLeave = () => {
    pointer.active = false;
  };

  resize();
  startLoop();

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerleave', onPointerLeave, { passive: true });

  resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(canvas);

  observer = new IntersectionObserver(
    (entries) => {
      isVisible = Boolean(entries[0]?.isIntersecting);
      if (isVisible) startLoop();
    },
    { threshold: 0.02 },
  );
  observer.observe(canvas);

  themeObserver = new MutationObserver(() => {
    const nextDark = document.documentElement.classList.contains('dark');
    if (nextDark !== isDark) {
      isDark = nextDark;
      drawFrame(performance.now());
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });

  onBeforeUnmount(() => {
    if (rafId) window.cancelAnimationFrame(rafId);
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerleave', onPointerLeave);
    observer?.disconnect();
    resizeObserver?.disconnect();
    themeObserver?.disconnect();
  });
});
</script>

<template>
  <canvas ref="canvasRef" class="xl-hero-canvas" aria-hidden="true" />
</template>

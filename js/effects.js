const FINE_POINTER = '(hover: hover) and (pointer: fine)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const MAX_TILT = 10;

let cursorControl = null;

export function initEffects() {
  if (typeof window === 'undefined') return;
  if (window.matchMedia(REDUCED_MOTION).matches) return;
  if (!window.matchMedia(FINE_POINTER).matches) return;
  initCardTilt();
  cursorControl = initCustomCursor();
}

export function setCursorSuppressed(suppressed) {
  cursorControl?.setSuppressed(suppressed);
}

function initCardTilt() {
  const card = document.querySelector('.art-card');
  if (!card) return;

  let frame = null;
  let pending = null;

  const reset = () => {
    pending = null;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    card.classList.remove('is-tilting');
    card.style.setProperty('--tilt-x', '0deg');
    card.style.setProperty('--tilt-y', '0deg');
  };

  const apply = () => {
    frame = null;
    if (!pending) return;
    const rect = card.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(1, (pending.x - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (pending.y - rect.top) / rect.height));
    const rotateY = (x - 0.5) * MAX_TILT * 2;
    const rotateX = (0.5 - y) * MAX_TILT * 2;
    card.style.setProperty('--tilt-x', `${rotateX.toFixed(2)}deg`);
    card.style.setProperty('--tilt-y', `${rotateY.toFixed(2)}deg`);
  };

  const onMove = (event) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    pending = { x: event.clientX, y: event.clientY };
    card.classList.add('is-tilting');
    if (frame) return;
    frame = requestAnimationFrame(apply);
  };

  card.addEventListener('pointerenter', (event) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    card.classList.add('is-tilting');
  });
  card.addEventListener('pointermove', onMove);
  card.addEventListener('pointerleave', reset);
  card.addEventListener('pointercancel', reset);
}

function initCustomCursor() {
  const arrow = document.createElement('div');
  arrow.className = 'cursor';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.innerHTML = `
    <svg class="cursor-arrow" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M4.2 2.5 L28.8 13.7 L17.1 17.2 L13.2 29.4 Z"
            fill="currentColor"
            stroke="var(--accent-ink)"
            stroke-width="1.9"
            stroke-linejoin="round"></path>
    </svg>
  `;

  const trail = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  trail.setAttribute('class', 'cursor-trail');
  trail.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const gradient = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
  gradient.setAttribute('id', 'cursor-tail-gradient');
  gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
  const tailStop = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
  tailStop.setAttribute('offset', '0');
  tailStop.setAttribute('stop-color', 'currentColor');
  tailStop.setAttribute('stop-opacity', '0');
  const headStop = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
  headStop.setAttribute('offset', '1');
  headStop.setAttribute('stop-color', 'currentColor');
  headStop.setAttribute('stop-opacity', '0.9');
  gradient.append(tailStop, headStop);
  defs.append(gradient);
  const streak = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  streak.setAttribute('class', 'cursor-trail-streak');
  streak.setAttribute('fill', 'url(#cursor-tail-gradient)');
  trail.append(defs, streak);

  document.body.append(trail, arrow);
  document.documentElement.classList.add('custom-cursor-enabled');

  const target = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const trailPoint = { x: target.x, y: target.y };
  let visible = false;
  let suppressed = false;
  let overNativeControl = false;
  let expanded = false;
  let overCard = false;
  let pressed = false;
  let frame = null;

  const syncClasses = () => {
    const hidden = suppressed || overNativeControl;
    arrow.classList.toggle('is-hidden', hidden);
    trail.classList.toggle('is-hidden', hidden);
    arrow.classList.toggle('is-expanded', expanded && !hidden);
    arrow.classList.toggle('is-card', overCard && !hidden);
    arrow.classList.toggle('is-pressed', pressed && !hidden);
  };

  const render = () => {
    frame = null;
    trailPoint.x += (target.x - trailPoint.x) * 0.2;
    trailPoint.y += (target.y - trailPoint.y) * 0.2;
    const dx = target.x - trailPoint.x;
    const dy = target.y - trailPoint.y;
    const distance = Math.hypot(dx, dy);
    if (distance > 0.6) {
      const dirX = dx / distance;
      const dirY = dy / distance;
      const length = Math.min(64, distance * 0.98);
      const tailX = target.x - dirX * length;
      const tailY = target.y - dirY * length;
      const perpX = -dirY;
      const perpY = dirX;
      const tailWidth = 1.1;
      const headWidth = 3.2;
      streak.setAttribute(
        'd',
        `M ${(tailX + perpX * tailWidth).toFixed(2)} ${(tailY + perpY * tailWidth).toFixed(2)} ` +
        `L ${(target.x + perpX * headWidth).toFixed(2)} ${(target.y + perpY * headWidth).toFixed(2)} ` +
        `L ${(target.x - perpX * headWidth).toFixed(2)} ${(target.y - perpY * headWidth).toFixed(2)} ` +
        `L ${(tailX - perpX * tailWidth).toFixed(2)} ${(tailY - perpY * tailWidth).toFixed(2)} Z`,
      );
      gradient.setAttribute('x1', tailX.toFixed(2));
      gradient.setAttribute('y1', tailY.toFixed(2));
      gradient.setAttribute('x2', target.x.toFixed(2));
      gradient.setAttribute('y2', target.y.toFixed(2));
      streak.style.opacity = String(Math.min(0.88, distance / 55));
    } else {
      streak.style.opacity = '0';
    }
    if (visible && distance > 0.15) frame = requestAnimationFrame(render);
  };

  const startTrail = () => {
    if (!visible || frame) return;
    frame = requestAnimationFrame(render);
  };

  const show = () => {
    if (visible) return;
    visible = true;
    arrow.classList.add('is-visible');
    trail.classList.add('is-visible');
  };

  const hide = () => {
    visible = false;
    arrow.classList.remove('is-visible');
    trail.classList.remove('is-visible');
    if (frame) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    syncClasses();
  };

  const onMove = (event) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    target.x = event.clientX;
    target.y = event.clientY;
    arrow.style.transform = `translate3d(${target.x - 4.2}px, ${target.y - 2.5}px, 0)`;

    const element = event.target instanceof Element ? event.target : null;
    overNativeControl = Boolean(
      element?.closest('input, textarea, select, [contenteditable="true"]'),
    );
    overCard = Boolean(element?.closest('.art-card'));
    expanded = Boolean(
      element?.closest('.art-card, .choice, button, a, [role="button"], .dropzone'),
    );
    syncClasses();
    show();
    startTrail();
  };

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerdown', () => {
    pressed = true;
    syncClasses();
  });
  window.addEventListener('pointerup', () => {
    pressed = false;
    syncClasses();
  });
  window.addEventListener('pointercancel', () => {
    pressed = false;
    syncClasses();
  });
  window.addEventListener('blur', hide);
  document.addEventListener('mouseout', (event) => {
    if (!event.relatedTarget) hide();
  });
  document.documentElement.addEventListener('mouseleave', hide);

  const setSuppressed = (value) => {
    suppressed = Boolean(value);
    document.documentElement.classList.toggle('cursor-suppressed', suppressed);
    syncClasses();
  };

  syncClasses();
  return { setSuppressed };
}

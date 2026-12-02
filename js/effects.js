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
  const cursor = document.createElement('div');
  cursor.className = 'cursor';
  cursor.setAttribute('aria-hidden', 'true');
  cursor.innerHTML = `
    <svg class="cursor-arrow" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M4.2 2.5 L28.8 13.7 L17.1 17.2 L13.2 29.4 Z"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linejoin="round"
            stroke-linecap="round"></path>
    </svg>
  `;

  document.body.append(cursor);
  document.documentElement.classList.add('custom-cursor-enabled');

  let visible = false;
  let suppressed = false;
  let overNativeControl = false;
  let expanded = false;
  let overCard = false;
  let pressed = false;

  const syncClasses = () => {
    const hidden = suppressed || overNativeControl;
    cursor.classList.toggle('is-hidden', hidden);
    cursor.classList.toggle('is-expanded', expanded && !hidden);
    cursor.classList.toggle('is-card', overCard && !hidden);
    cursor.classList.toggle('is-pressed', pressed && !hidden);
  };

  const show = () => {
    if (visible) return;
    visible = true;
    cursor.classList.add('is-visible');
  };

  const hide = () => {
    visible = false;
    cursor.classList.remove('is-visible');
    syncClasses();
  };

  const onMove = (event) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    cursor.style.transform = `translate3d(${event.clientX - 4.2}px, ${event.clientY - 2.5}px, 0)`;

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

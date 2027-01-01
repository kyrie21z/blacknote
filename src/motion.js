export const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const FLIP_OPEN_DURATION_MS = 320;
export const FLIP_CLOSE_DURATION_MS = 260;
export const FALLBACK_OPEN_DURATION_MS = 220;
export const FALLBACK_CLOSE_DURATION_MS = 180;
export const MICRO_PULSE_DURATION_MS = 250;
export const FLIP_MIN_SCALE = 0.12;
export const FLIP_MAX_SCALE = 2.5;
export const VIEWPORT_MARGIN_PX = 120;

const DEFAULT_ORIGIN = 'center center';

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function isValidRect(rect) {
  if (!rect || typeof rect !== 'object') return false;
  const { left, top, width, height } = rect;
  return (
    Number.isFinite(left) &&
    Number.isFinite(top) &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  );
}

export function isRectNearViewport(rect, viewport, margin = VIEWPORT_MARGIN_PX) {
  if (!isValidRect(rect)) return false;
  if (!viewport || typeof viewport !== 'object') return false;
  const { width: vw, height: vh } = viewport;
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? margin : VIEWPORT_MARGIN_PX;
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  return (
    right >= -safeMargin &&
    rect.left <= vw + safeMargin &&
    bottom >= -safeMargin &&
    rect.top <= vh + safeMargin
  );
}

export function computeFlipTransform(fromRect, toRect, options = {}) {
  if (!isValidRect(fromRect) || !isValidRect(toRect)) {
    return {
      valid: false,
      dx: 0,
      dy: 0,
      scaleX: 1,
      scaleY: 1,
      origin: DEFAULT_ORIGIN,
      transform: '',
    };
  }
  const minScale = Number.isFinite(options.minScale) && options.minScale > 0
    ? options.minScale
    : FLIP_MIN_SCALE;
  const maxScale = Number.isFinite(options.maxScale) && options.maxScale >= minScale
    ? options.maxScale
    : FLIP_MAX_SCALE;

  const fromCenterX = fromRect.left + fromRect.width / 2;
  const fromCenterY = fromRect.top + fromRect.height / 2;
  const toCenterX = toRect.left + toRect.width / 2;
  const toCenterY = toRect.top + toRect.height / 2;

  const dx = fromCenterX - toCenterX;
  const dy = fromCenterY - toCenterY;
  const rawScaleX = fromRect.width / toRect.width;
  const rawScaleY = fromRect.height / toRect.height;

  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(rawScaleX) || !Number.isFinite(rawScaleY)) {
    return {
      valid: false,
      dx: 0,
      dy: 0,
      scaleX: 1,
      scaleY: 1,
      origin: DEFAULT_ORIGIN,
      transform: '',
    };
  }

  const scaleX = clampNumber(rawScaleX, minScale, maxScale);
  const scaleY = clampNumber(rawScaleY, minScale, maxScale);
  const transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;

  return {
    valid: true,
    dx,
    dy,
    scaleX,
    scaleY,
    origin: DEFAULT_ORIGIN,
    transform,
  };
}

export function computeTabIndicatorGeometry(containerRect, tabRect) {
  if (!isValidRect(containerRect) || !isValidRect(tabRect)) {
    return { visible: false, left: 0, width: 0 };
  }
  const rawLeft = tabRect.left - containerRect.left;
  const rawRight = rawLeft + tabRect.width;
  const clampedLeft = clampNumber(rawLeft, 0, containerRect.width);
  const clampedRight = clampNumber(rawRight, clampedLeft, containerRect.width);
  const width = clampedRight - clampedLeft;
  if (!Number.isFinite(width) || width <= 0) {
    return { visible: false, left: 0, width: 0 };
  }
  return {
    visible: true,
    left: Math.round(clampedLeft * 100) / 100,
    width: Math.round(width * 100) / 100,
  };
}

export function resolveMotionPreference(matchMediaFn) {
  const fn = arguments.length === 0
    ? (typeof globalThis !== 'undefined' && typeof globalThis.matchMedia === 'function'
      ? globalThis.matchMedia.bind(globalThis)
      : null)
    : matchMediaFn;
  if (typeof fn !== 'function') return false;
  try {
    const result = fn('(prefers-reduced-motion: reduce)');
    return Boolean(result && result.matches);
  } catch {
    return false;
  }
}

export function createFlipTransitionController() {
  let token = 0;
  let phase = 'idle';
  let cleanups = [];

  function runCleanups() {
    if (cleanups.length === 0) return;
    const pending = cleanups;
    cleanups = [];
    for (let i = 0; i < pending.length; i += 1) {
      try {
        pending[i]();
      } catch {
        // Ignore cleanup errors so remaining cleanups still run.
      }
    }
  }

  return {
    begin(nextPhase = 'opening', onCancel) {
      runCleanups();
      token += 1;
      phase = nextPhase;
      if (typeof onCancel === 'function') {
        cleanups.push(onCancel);
      }
      return { token, phase };
    },
    addCleanup(targetToken, fn) {
      if (targetToken === token && typeof fn === 'function') {
        cleanups.push(fn);
        return true;
      }
      return false;
    },
    isCurrent(checkToken) {
      return checkToken === token;
    },
    complete(checkToken, nextPhase = 'idle') {
      if (checkToken !== token) return false;
      runCleanups();
      phase = nextPhase;
      return true;
    },
    cancel(nextPhase = 'idle') {
      runCleanups();
      token += 1;
      phase = nextPhase;
      return { token, phase };
    },
    getState() {
      return { token, phase };
    },
  };
}

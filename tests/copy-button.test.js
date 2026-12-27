import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, extractPlainSummary, escapeHtml, estimateReadingTime, formatReadingTime } from '../src/markdown.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

function createHarness({ navigator = {}, execCommandImpl = () => true } = {}) {
  const createdElements = [];
  const execCommands = [];
  const timers = [];
  const clearedTimers = [];
  const unhandledErrors = [];
  let nextTimerId = 1;

  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  function makeElement(tagName, textContent = '') {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tagName).toUpperCase(),
      value: '',
      textContent,
      style: {},
      parentElement: null,
      children: [],
      selected: false,
      removed: false,
      removeCount: 0,
      selectCount: 0,
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      hasAttribute(name) {
        return attrs.has(name);
      },
      setAttribute(name, value) {
        attrs.set(name, String(value));
      },
      addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(handler);
      },
      async click() {
        const handlers = listeners.get('click') || [];
        for (const handler of handlers) {
          await handler.call(el, { type: 'click', target: el });
        }
      },
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      select() {
        el.selected = true;
        el.selectCount += 1;
      },
      remove() {
        el.removed = true;
        el.removeCount += 1;
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx !== -1) el.parentElement.children.splice(idx, 1);
          el.parentElement = null;
        }
      },
      classList: {
        add() {},
        remove() {},
        contains() { return false; },
        toggle() { return false; },
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    return el;
  }

  const body = makeElement('body');
  const stubEl = makeElement('div');
  const document = {
    body,
    getElementById() { return stubEl; },
    createElement(tag) {
      const el = makeElement(tag);
      createdElements.push(el);
      return el;
    },
    addEventListener() {},
    execCommand(command) {
      execCommands.push(command);
      return execCommandImpl(command);
    },
  };

  const context = vm.createContext({
    document,
    window: { scrollTo() {}, document },
    navigator,
    URLSearchParams,
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.push({ id, fn, delay });
      return id;
    },
    clearTimeout(id) {
      if (id !== undefined) clearedTimers.push(id);
    },
    console,
    fetch: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { authenticated: false, user: null, presetTags: [], recommendedTags: [], tags: [], notes: [], total: 0 };
      },
    }),
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
  });

  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );
  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  function getTextareas() {
    return createdElements.filter((el) => el.tagName === 'TEXTAREA');
  }

  function cleanup() {
    process.off('unhandledRejection', onUnhandled);
  }

  return {
    bindCopyButton: context.bindCopyButton,
    body,
    makeElement,
    getTextareas,
    execCommands,
    timers,
    clearedTimers,
    unhandledErrors,
    cleanup,
  };
}

test('bindCopyButton: navigator.clipboard.writeText success shows 已复制 without textarea', async () => {
  const written = [];
  const h = createHarness({
    navigator: {
      clipboard: {
        async writeText(text) {
          written.push(text);
        },
      },
    },
  });

  try {
    const button = h.makeElement('button', '复制');
    const codeEl = h.makeElement('code', 'console.log(1);');
    h.bindCopyButton(button, codeEl, '复制');

    await button.click();

    assert.deepEqual(written, ['console.log(1);']);
    assert.equal(button.textContent, '已复制');
    assert.equal(h.getTextareas().length, 0, 'must not create temporary textarea when writeText succeeds');
    assert.equal(h.execCommands.length, 0, 'must not call execCommand when writeText succeeds');
    assert.equal(h.timers.length, 1);
    assert.equal(h.timers[0].delay, 1600);
    h.timers[0].fn();
    assert.equal(button.textContent, '复制');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('bindCopyButton: writeText reject or sync throw falls back to execCommand=true and removes textarea', async () => {
  for (const mode of ['reject', 'sync-throw']) {
    const h = createHarness({
      navigator: {
        clipboard: {
          writeText() {
            if (mode === 'reject') return Promise.reject(new Error('permission denied'));
            throw new Error('clipboard unavailable');
          },
        },
      },
      execCommandImpl: () => true,
    });

    try {
      const button = h.makeElement('button', '复制');
      const codeEl = h.makeElement('code', `const mode = "${mode}";`);
      h.bindCopyButton(button, codeEl, '复制');

      await button.click();

      assert.equal(button.textContent, '已复制', `expected 已复制 for ${mode}`);
      assert.deepEqual(h.execCommands, ['copy'], `expected execCommand fallback for ${mode}`);
      const textareas = h.getTextareas();
      assert.equal(textareas.length, 1, `expected one temporary textarea for ${mode}`);
      assert.equal(textareas[0].value, `const mode = "${mode}";`);
      assert.equal(textareas[0].style.position, 'fixed');
      assert.equal(textareas[0].style.opacity, '0');
      assert.equal(textareas[0].selected, true);
      assert.equal(textareas[0].removed, true);
      assert.equal(h.body.children.length, 0, `textarea must be removed from body for ${mode}`);
      assert.equal(h.unhandledErrors.length, 0);
    } finally {
      h.cleanup();
    }
  }
});

test('bindCopyButton: writeText reject with execCommand=false shows 复制失败 and removes textarea', async () => {
  const h = createHarness({
    navigator: {
      clipboard: {
        writeText() {
          return Promise.reject(new Error('denied'));
        },
      },
    },
    execCommandImpl: () => false,
  });

  try {
    const button = h.makeElement('button', '复制代码');
    const codeEl = h.makeElement('code', 'secret');
    h.bindCopyButton(button, codeEl, '复制代码');

    await button.click();

    assert.equal(button.textContent, '复制失败');
    assert.deepEqual(h.execCommands, ['copy']);
    const textareas = h.getTextareas();
    assert.equal(textareas.length, 1);
    assert.equal(textareas[0].removed, true);
    assert.equal(h.body.children.length, 0);
    assert.equal(h.timers.at(-1).delay, 1600);
    h.timers.at(-1).fn();
    assert.equal(button.textContent, '复制代码');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('bindCopyButton: missing navigator.clipboard uses fallback and respects execCommand return value', async () => {
  for (const [execResult, expectedLabel] of [[true, '已复制'], [false, '复制失败']]) {
    const h = createHarness({
      navigator: {},
      execCommandImpl: () => execResult,
    });

    try {
      const button = h.makeElement('button', '复制');
      const codeEl = h.makeElement('code', 'fallback-code');
      h.bindCopyButton(button, codeEl, '复制');

      await button.click();

      assert.equal(button.textContent, expectedLabel);
      assert.deepEqual(h.execCommands, ['copy']);
      const textareas = h.getTextareas();
      assert.equal(textareas.length, 1);
      assert.equal(textareas[0].value, 'fallback-code');
      assert.equal(textareas[0].selected, true);
      assert.equal(textareas[0].removed, true);
      assert.equal(h.body.children.length, 0);
      assert.equal(h.unhandledErrors.length, 0);
    } finally {
      h.cleanup();
    }
  }
});

test('bindCopyButton: execCommand throw still removes textarea in finally and shows 复制失败', async () => {
  const h = createHarness({
    navigator: {},
    execCommandImpl() {
      throw new Error('execCommand exploded');
    },
  });

  try {
    const button = h.makeElement('button', '复制');
    const codeEl = h.makeElement('code', 'boom');
    h.bindCopyButton(button, codeEl, '复制');

    await button.click();

    assert.equal(button.textContent, '复制失败');
    assert.deepEqual(h.execCommands, ['copy']);
    const textareas = h.getTextareas();
    assert.equal(textareas.length, 1);
    assert.equal(textareas[0].removed, true, 'textarea must be removed even when execCommand throws');
    assert.equal(h.body.children.length, 0, 'body must not retain leaked textarea');
    assert.equal(h.timers.length, 1);
    assert.equal(h.timers[0].delay, 1600);
    h.timers[0].fn();
    assert.equal(button.textContent, '复制');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

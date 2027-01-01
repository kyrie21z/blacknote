import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  renderMarkdown,
  extractPlainSummary,
  escapeHtml,
  estimateReadingTime,
  formatReadingTime,
} from '../src/markdown.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

function createShortcutHarness() {
  const elementsById = new Map();
  const documentListeners = new Map();
  const unhandledErrors = [];
  const fetchCalls = [];
  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  function parseAttributes(attrString) {
    const attrs = new Map();
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = attrRe.exec(attrString)) !== null) {
      attrs.set(match[1], match[2] ?? match[3] ?? match[4] ?? '');
    }
    return attrs;
  }

  function makeElement(tagName, initialAttrs = {}) {
    const attrs = new Map(Object.entries(initialAttrs));
    const listeners = new Map();
    const classes = new Set((attrs.get('class') || '').split(/\s+/).filter(Boolean));
    let innerHtml = '';
    const el = {
      tagName: tagName.toUpperCase(),
      value: '',
      hidden: attrs.has('hidden'),
      disabled: false,
      scrollTop: 0,
      textContent: '',
      get innerHTML() { return innerHtml; },
      set innerHTML(html) {
        innerHtml = String(html ?? '');
        const childTagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
        let childMatch;
        while ((childMatch = childTagRe.exec(innerHtml)) !== null) {
          const childAttrs = Object.fromEntries(parseAttributes(childMatch[2]));
          const child = makeElement(childMatch[1], childAttrs);
          if (child.id) elementsById.set(child.id, child);
        }
      },
      style: {},
      dataset: {},
      parentElement: null,
      children: [],
      focusCount: 0,
      isContentEditable: false,
      get id() { return attrs.get('id') || ''; },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      hasAttribute(name) { return attrs.has(name); },
      setAttribute(name, val) {
        attrs.set(name, String(val));
        if (name === 'hidden') el.hidden = true;
      },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === 'hidden') el.hidden = false;
      },
      addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(handler);
      },
      dispatchEvent(event) {
        const evt = {
          type: event.type,
          key: '',
          target: el,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          isComposing: false,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          ...event,
        };
        const handlers = listeners.get(evt.type) || [];
        for (const handler of handlers) {
          handler.call(el, evt);
        }
        return evt;
      },
      focus() {
        el.focusCount += 1;
      },
      classList: {
        add(...names) { names.forEach((n) => n && classes.add(n)); },
        remove(...names) { names.forEach((n) => classes.delete(n)); },
        contains(name) { return classes.has(name); },
        toggle(name, force) {
          const next = force === undefined ? !classes.has(name) : Boolean(force);
          if (next) classes.add(name);
          else classes.delete(name);
          return next;
        },
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
    };
    return el;
  }

  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    const attrs = Object.fromEntries(parseAttributes(match[2]));
    const el = makeElement(match[1], attrs);
    elementsById.set(el.id, el);
  }

  const body = makeElement('body');
  const document = {
    body,
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return makeElement(tag); },
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(handler);
    },
    dispatchKeydown(event) {
      const evt = {
        type: 'keydown',
        key: '',
        target: body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...event,
      };
      const handlers = documentListeners.get('keydown') || [];
      for (const handler of handlers) {
        handler.call(document, evt);
      }
      return evt;
    },
    execCommand() { return true; },
  };

  const context = vm.createContext({
    document,
    window: { scrollTo() {}, document },
    navigator: {},
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    fetch: async (url) => {
      fetchCalls.push(String(url));
      if (url === '/api/auth/me') {
        return { ok: true, status: 200, async json() { return { authenticated: false, user: null }; } };
      }
      if (url === '/api/tags') {
        return { ok: true, status: 200, async json() { return { presetTags: [], recommendedTags: [], tags: [] }; } };
      }
      return { ok: true, status: 200, async json() { return { notes: [], total: 0 }; } };
    },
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

  return {
    context,
    document,
    body,
    fetchCalls,
    unhandledErrors,
    makeElement,
    async flush() {
      for (let i = 0; i < 6; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    cleanup() {
      process.off('unhandledRejection', onUnhandled);
    },
  };
}

test('isEditableTarget detects form controls and contentEditable targets accurately', async () => {
  const h = createShortcutHarness();
  try {
    await h.flush();
    const { isEditableTarget } = h.context;
    assert.equal(isEditableTarget(null), false);
    assert.equal(isEditableTarget({ tagName: 'DIV' }), false);
    assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
    assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
    assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
    assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
    assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(
      isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? '' : null) }),
      true
    );
    assert.equal(
      isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'true' : null) }),
      true
    );
    assert.equal(
      isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'plaintext-only' : null) }),
      true
    );
    assert.equal(
      isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'false' : null) }),
      false
    );

    // Child inside contenteditable="true" ancestor
    const editableAncestor = {
      tagName: 'DIV',
      getAttribute: (n) => (n === 'contenteditable' ? 'true' : null),
    };
    assert.equal(
      isEditableTarget({
        tagName: 'SPAN',
        isContentEditable: false,
        getAttribute: () => null,
        closest: (sel) => (sel === '[contenteditable]' ? editableAncestor : null),
      }),
      true
    );

    // Child inside nested contenteditable="false" ancestor
    const nonEditableAncestor = {
      tagName: 'DIV',
      getAttribute: (n) => (n === 'contenteditable' ? 'false' : null),
    };
    assert.equal(
      isEditableTarget({
        tagName: 'SPAN',
        isContentEditable: false,
        getAttribute: () => null,
        closest: (sel) => (sel === '[contenteditable]' ? nonEditableAncestor : null),
      }),
      false
    );
  } finally {
    h.cleanup();
  }
});

test('document keydown "/" focuses #search-input and calls preventDefault() when eligible', async () => {
  const h = createShortcutHarness();
  try {
    await h.flush();
    const searchInput = h.document.getElementById('search-input');

    const evt = h.document.dispatchKeydown({ key: '/', target: h.body });
    assert.equal(evt.defaultPrevented, true);
    assert.equal(searchInput.focusCount, 1);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('document keydown "/" does not trigger in editable elements, with modifiers, during IME composition, or with open modal', async () => {
  const h = createShortcutHarness();
  try {
    await h.flush();
    const searchInput = h.document.getElementById('search-input');

    const blockedTargets = [
      h.makeElement('input'),
      h.makeElement('textarea'),
      h.makeElement('select'),
      Object.assign(h.makeElement('div'), { isContentEditable: true }),
      (() => {
        const div = h.makeElement('div');
        div.setAttribute('contenteditable', 'true');
        return div;
      })(),
      (() => {
        const span = h.makeElement('span');
        const editableParent = h.makeElement('div');
        editableParent.setAttribute('contenteditable', '');
        span.closest = (sel) => (sel === '[contenteditable]' ? editableParent : null);
        return span;
      })(),
    ];

    for (const target of blockedTargets) {
      const evt = h.document.dispatchKeydown({ key: '/', target });
      assert.equal(evt.defaultPrevented, false, `expected / blocked for ${target.tagName}`);
    }

    for (const modifiers of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { isComposing: true },
    ]) {
      const evt = h.document.dispatchKeydown({ key: '/', target: h.body, ...modifiers });
      assert.equal(evt.defaultPrevented, false, `expected / blocked for ${JSON.stringify(modifiers)}`);
    }

    // Open modal blocks '/'
    h.context.openModal('auth');
    const modalEvt = h.document.dispatchKeydown({ key: '/', target: h.body });
    assert.equal(modalEvt.defaultPrevented, false);

    assert.equal(searchInput.focusCount, 0);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('Escape closes open modal even when focus is inside modal input or textarea', async () => {
  const h = createShortcutHarness();
  try {
    await h.flush();

    h.context.openModal('compose');
    assert.equal(h.document.getElementById('compose-modal').hidden, false);

    const composeInput = h.document.getElementById('compose-title');
    const evt1 = h.document.dispatchKeydown({ key: 'Escape', target: composeInput });
    assert.equal(evt1.defaultPrevented, true);
    assert.equal(h.document.getElementById('compose-modal').hidden, true);
    assert.equal(h.document.body.classList.contains('modal-open'), false);

    h.context.openModal('compose');
    const composeTextarea = h.document.getElementById('compose-content');
    const evt2 = h.document.dispatchKeydown({ key: 'Escape', target: composeTextarea });
    assert.equal(evt2.defaultPrevented, true);
    assert.equal(h.document.getElementById('compose-modal').hidden, true);

    h.context.openModal('auth');
    const authPassword = h.document.getElementById('auth-password');
    const evt3 = h.document.dispatchKeydown({ key: 'Escape', target: authPassword });
    assert.equal(evt3.defaultPrevented, true);
    assert.equal(h.document.getElementById('auth-modal').hidden, true);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('Escape without open modal preserves #search-input clearSearch behavior', async () => {
  const h = createShortcutHarness();
  try {
    await h.flush();
    const searchInput = h.document.getElementById('search-input');
    const searchClear = h.document.getElementById('search-clear');

    searchInput.value = 'transformers';
    searchClear.hidden = false;

    const docEvt = h.document.dispatchKeydown({ key: 'Escape', target: searchInput });
    assert.equal(docEvt.defaultPrevented, false);

    searchInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
    await h.flush();

    assert.equal(searchInput.value, '');
    assert.equal(searchClear.hidden, true);
    assert.ok(h.fetchCalls.some((u) => u.startsWith('/api/notes?sort=for_you')));
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

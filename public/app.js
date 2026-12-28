import { renderMarkdown, extractPlainSummary, escapeHtml, estimateReadingTime, formatReadingTime } from '/shared/markdown.js';

const PRESET_FALLBACK = ['LLM', 'Systems', 'Algorithms', 'Papers'];
const RECOMMENDED_FALLBACK = ['LLM', 'Systems', 'Algorithms', 'Papers', 'PyTorch', 'Distributed', 'Compiler', 'CUDA'];

const $ = (id) => document.getElementById(id);

const state = {
  authenticated: false,
  user: null,
  notes: [],
  total: 0,
  sort: 'latest',
  activeTag: '',
  searchQuery: '',
  presetTags: [...PRESET_FALLBACK],
  recommendedTags: [...RECOMMENDED_FALLBACK],
  tags: [],
  pendingCompose: false,
  activeModal: null,
  detailNote: null,
  detailSeq: 0,
  loadSeq: 0,
  comments: [],
  commentsNoteId: null,
  commentsLoading: false,
  commentsError: '',
  commentsSeq: 0,
  replyTarget: null,
  commentSubmitting: false,
  commentLikeInFlight: new Set(),
  commentDeleteInFlight: new Set(),
  pendingDetailNoteId: null,
  authMode: 'login',
  composeMode: 'write',
  composeTags: [],
  likeInFlight: new Set(),
};

const els = {
  authArea: $('auth-area'),
  searchInput: $('search-input'),
  searchClear: $('search-clear'),
  tagBar: $('tag-bar'),
  notesGrid: $('notes-grid'),
  feedMeta: $('feed-meta'),
  detailModal: $('detail-modal'),
  authModal: $('auth-modal'),
  composeModal: $('compose-modal'),
};

function escapeAttr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

function safeText(value) {
  return escapeHtml(String(value == null ? '' : value));
}

function formatCommentContent(text) {
  return safeText(text).replace(/\r?\n/g, '<br>');
}

function normalizeCommentCount(value) {
  return Math.max(0, Number(value) || 0);
}

function getAvatarInitial(username) {
  const trimmed = String(username == null ? '' : username).trim();
  if (!trimmed) return '?';
  const chars = Array.from(trimmed);
  return safeText(chars[0].toUpperCase());
}

function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getNoteReadingTimeText(note) {
  const content = note && typeof note.content === 'string' && note.content.trim()
    ? note.content
    : (note && note.summary) || '';
  return formatReadingTime(estimateReadingTime(content));
}

function heartSvg() {
  return '<svg class="heart-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"></path></svg>';
}

function commentSvg() {
  return '<svg class="comment-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>';
}

async function api(url, options = {}) {
  const { headers, ...rest } = options;
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...rest,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  });
  let data = {};
  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }
  return { ok: response.ok, status: response.status, data };
}

function formatServerError(data, fallback) {
  const messages = [];
  if (data && data.error) messages.push(String(data.error));
  if (data && data.errors && typeof data.errors === 'object') {
    Object.values(data.errors).forEach((value) => {
      if (Array.isArray(value)) value.forEach((v) => v && messages.push(String(v)));
      else if (value) messages.push(String(value));
    });
  }
  return messages.length ? messages.join('；') : fallback;
}

/* ---------- Header & Auth State ---------- */
function renderHeaderAuth() {
  if (state.authenticated && state.user) {
    els.authArea.innerHTML =
      `<span class="user-badge" data-testid="current-user">@${safeText(state.user.username)}</span>` +
      '<button class="btn btn-ghost" type="button" data-testid="logout-btn" id="logout-btn">退出登录</button>';
    $('logout-btn').addEventListener('click', handleLogout);
  } else {
    els.authArea.innerHTML =
      '<button class="btn btn-ghost" type="button" data-testid="open-auth-btn" id="open-auth-btn">登录 / 注册</button>';
    $('open-auth-btn').addEventListener('click', () => {
      state.pendingCompose = false;
      state.pendingDetailNoteId = null;
      openAuthModal();
    });
  }
}

async function loadAuth() {
  try {
    const { ok, data } = await api('/api/auth/me');
    if (ok) {
      state.authenticated = Boolean(data.authenticated);
      state.user = data.user || null;
    }
  } catch (_) {
    state.authenticated = false;
    state.user = null;
  }
  renderHeaderAuth();
}

async function handleLogout() {
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' });
  } catch (_) {
    // Clear local session state regardless of network result.
  }
  state.authenticated = false;
  state.user = null;
  state.pendingCompose = false;
  state.pendingDetailNoteId = null;
  renderHeaderAuth();
  if (state.activeModal === 'compose') {
    closeModal();
    await loadNotes();
    return;
  }
  const activeDetailId = (state.activeModal === 'detail' && state.detailNote) ? String(state.detailNote.id) : null;
  if (activeDetailId) {
    clearReplyTarget();
    await Promise.all([loadNotes(), fetchDetail(activeDetailId), loadComments(activeDetailId)]);
  } else {
    await loadNotes();
  }
}

/* ---------- Search, Sort & Tags ---------- */
let searchTimer = null;

function updateSearchClear() {
  els.searchClear.hidden = els.searchInput.value.length === 0;
}

function applySearch(raw) {
  const query = String(raw || '').trim();
  if (query === state.searchQuery) return;
  state.searchQuery = query;
  loadNotes();
}

function clearSearch() {
  clearTimeout(searchTimer);
  els.searchInput.value = '';
  updateSearchClear();
  state.searchQuery = '';
  loadNotes();
}

function renderSortTabs() {
  const latest = $('sort-latest');
  const popular = $('sort-popular');
  const isLatest = state.sort === 'latest';
  latest.classList.toggle('is-active', isLatest);
  latest.setAttribute('aria-pressed', String(isLatest));
  popular.classList.toggle('is-active', !isLatest);
  popular.setAttribute('aria-pressed', String(!isLatest));
}

function setSort(sort) {
  if (state.sort === sort) return;
  state.sort = sort;
  renderSortTabs();
  loadNotes();
}

function renderTagBar() {
  const names = [];
  const add = (raw) => {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) return;
    if (!names.some((existing) => existing.toLowerCase() === name.toLowerCase())) names.push(name);
  };
  state.presetTags.forEach(add);
  (state.tags || []).forEach((entry) => add(typeof entry === 'string' ? entry : entry && entry.name));
  if (state.activeTag) add(state.activeTag);

  const allActive = !state.activeTag;
  let html = `<button class="tag-chip${allActive ? ' is-active' : ''}" type="button" data-testid="tag-chip-all" data-tag="" aria-pressed="${allActive}">全部</button>`;
  names.forEach((name) => {
    const active = state.activeTag.toLowerCase() === name.toLowerCase();
    html += `<button class="tag-chip${active ? ' is-active' : ''}" type="button" data-testid="tag-chip-${escapeAttr(name)}" data-tag="${escapeAttr(name)}" aria-pressed="${active}">${safeText(name)}</button>`;
  });
  els.tagBar.innerHTML = html;
}

async function loadTags() {
  try {
    const { ok, data } = await api('/api/tags');
    if (ok) {
      if (Array.isArray(data.presetTags)) state.presetTags = data.presetTags;
      if (Array.isArray(data.recommendedTags)) state.recommendedTags = data.recommendedTags;
      if (Array.isArray(data.tags)) state.tags = data.tags;
    }
  } catch (_) {
    // Keep fallback tag lists.
  }
  renderTagBar();
}

/* ---------- Notes Feed ---------- */
async function loadNotes() {
  const seq = ++state.loadSeq;
  const params = new URLSearchParams();
  params.set('sort', state.sort);
  if (state.activeTag) params.set('tag', state.activeTag);
  if (state.searchQuery) params.set('q', state.searchQuery);

  let result;
  try {
    result = await api(`/api/notes?${params.toString()}`);
  } catch (_) {
    if (seq === state.loadSeq) renderErrorState('加载笔记失败，请刷新页面重试');
    return;
  }
  if (seq !== state.loadSeq) return;
  if (!result.ok) {
    renderErrorState(result.data && result.data.error ? result.data.error : '加载笔记失败');
    return;
  }
  state.notes = Array.isArray(result.data.notes) ? result.data.notes : [];
  state.total = typeof result.data.total === 'number' ? result.data.total : state.notes.length;
  renderNotes();
}

function renderErrorState(message) {
  els.feedMeta.textContent = '';
  els.notesGrid.innerHTML =
    '<div class="empty-state" data-testid="empty-state">' +
    '<div class="empty-mark">ERROR</div>' +
    `<p class="empty-title">${safeText(message)}</p>` +
    '<p class="empty-desc">请稍后重试。</p>' +
    '<button class="btn btn-outline" type="button" id="reset-filters-btn" data-testid="reset-filters-btn">清除筛选 / 重置搜索</button>' +
    '</div>';
  $('reset-filters-btn').addEventListener('click', resetFilters);
}

function renderEmptyState() {
  const query = state.searchQuery;
  const tag = state.activeTag;
  let title = '暂无笔记';
  let desc = '还没有笔记，点击右上角「发布笔记」写下第一篇。';
  if (query && tag) {
    title = '未找到匹配的笔记';
    desc = `没有同时匹配「${query}」与标签「${tag}」的笔记，试试调整筛选条件。`;
  } else if (query) {
    title = `没有找到与「${query}」相关的笔记`;
    desc = '试试其他关键词，或清除搜索查看全部笔记。';
  } else if (tag) {
    title = `标签「${tag}」下暂无笔记`;
    desc = '试试其他标签，或返回全部笔记。';
  }
  return (
    '<div class="empty-state" data-testid="empty-state">' +
    '<div class="empty-mark">NO RESULTS</div>' +
    `<h2 class="empty-title">${safeText(title)}</h2>` +
    `<p class="empty-desc">${safeText(desc)}</p>` +
    '<button class="btn btn-outline" type="button" id="reset-filters-btn" data-testid="reset-filters-btn">清除筛选 / 重置搜索</button>' +
    '</div>'
  );
}

function renderCard(note) {
  const rawTags = Array.isArray(note.tags) ? note.tags.filter((t) => typeof t === 'string' && t.trim()) : [];
  const orderedTags = rawTags.slice();
  const activeLower = state.activeTag.toLowerCase();
  if (state.activeTag) {
    const matchIndex = orderedTags.findIndex((t) => t.toLowerCase() === activeLower);
    if (matchIndex !== -1) {
      const [matched] = orderedTags.splice(matchIndex, 1);
      orderedTags.unshift(matched);
    }
  }
  const visibleTags = orderedTags.slice(0, 3);
  const extraCount = orderedTags.length - visibleTags.length;
  const tagsHtml = visibleTags.map((tag) => {
    const active = state.activeTag && tag.toLowerCase() === activeLower;
    return `<span class="note-tag${active ? ' is-active' : ''}"${active ? ' aria-pressed="true"' : ''}>${safeText(tag)}</span>`;
  }).join('') + (extraCount > 0 ? `<span class="note-tag-more">+${extraCount}</span>` : '');

  const liked = Boolean(note.liked);
  const summary = safeText(extractPlainSummary(note.summary || note.content || ''));
  const readingTime = safeText(getNoteReadingTimeText(note));
  const count = Math.max(0, Number(note.likeCount) || 0);
  const commentCount = normalizeCommentCount(note.commentCount);

  return (
    `<article class="note-card" data-testid="note-card" data-note-id="${escapeAttr(note.id)}" tabindex="0" aria-label="查看笔记：${escapeAttr(note.title)}">` +
    `<h2 class="note-card-title">${safeText(note.title)}</h2>` +
    `<p class="note-card-summary">${summary}</p>` +
    `<div class="note-card-tags">${tagsHtml}</div>` +
    '<div class="note-card-footer">' +
    '<div class="card-byline">' +
    `<span class="card-author">@${safeText(note.authorUsername)}</span>` +
    '<span class="meta-dot" aria-hidden="true">·</span>' +
    `<time class="card-time">${formatTime(note.createdAt)}</time>` +
    '<span class="meta-dot" aria-hidden="true">·</span>' +
    `<span class="card-reading-time" data-testid="card-reading-time">${readingTime}</span>` +
    '</div>' +
    '<div class="card-footer-actions">' +
    `<span class="card-comment-meta" aria-label="评论数 ${commentCount}">${commentSvg()}<span class="comment-count" data-testid="card-comment-count">${commentCount}</span></span>` +
    `<button class="like-btn" type="button" data-testid="card-like-btn" aria-pressed="${liked}" aria-label="${liked ? '取消点赞' : '点赞'}">` +
    `${heartSvg()}<span class="like-count">${count}</span>` +
    '</button>' +
    '</div>' +
    '</div>' +
    '</article>'
  );
}

function renderNotes() {
  els.feedMeta.textContent = `${state.total} 篇笔记 · ${state.sort === 'latest' ? '最新' : '热门'}`;
  if (state.notes.length === 0) {
    els.notesGrid.innerHTML = renderEmptyState();
    $('reset-filters-btn').addEventListener('click', resetFilters);
    return;
  }
  els.notesGrid.innerHTML = state.notes.map(renderCard).join('');
}

function resetFilters() {
  state.activeTag = '';
  state.searchQuery = '';
  els.searchInput.value = '';
  updateSearchClear();
  renderTagBar();
  loadNotes();
}

/* ---------- Modal Shell ---------- */
function openModal(name) {
  ['detail', 'auth', 'compose'].forEach((key) => {
    $(`${key}-modal`).hidden = key !== name;
  });
  state.activeModal = name;
  document.body.classList.add('modal-open');
}

function closeModal() {
  ['detail', 'auth', 'compose'].forEach((key) => {
    $(`${key}-modal`).hidden = true;
  });
  state.activeModal = null;
  state.detailNote = null;
  state.comments = [];
  state.commentsNoteId = null;
  state.commentsLoading = false;
  state.commentsError = '';
  state.commentsSeq += 1;
  state.commentSubmitting = false;
  state.pendingCompose = false;
  state.pendingDetailNoteId = null;
  clearReplyTarget();
  setCommentError('');
  const commentInput = $('comment-input');
  if (commentInput) commentInput.value = '';
  const submitBtn = $('comment-submit');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '发送';
  }
  document.body.classList.remove('modal-open');
}

/* ---------- Code Copy Enhancement ---------- */
function bindCopyButton(button, codeEl, defaultLabel) {
  if (!button || !codeEl || button.getAttribute('data-copy-bound') === 'true') return;
  button.setAttribute('data-copy-bound', 'true');
  button.addEventListener('click', async () => {
    const codeText = codeEl.textContent || '';
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(codeText);
        copied = true;
      } catch (_) {
        copied = false;
      }
    }
    if (!copied) {
      const textarea = document.createElement('textarea');
      textarea.value = codeText;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      try {
        document.body.appendChild(textarea);
        textarea.select();
        copied = Boolean(document.execCommand('copy'));
      } catch (_) {
        copied = false;
      } finally {
        textarea.remove();
      }
    }
    button.textContent = copied ? '已复制' : '复制失败';
    clearTimeout(button._copyResetTimer);
    button._copyResetTimer = setTimeout(() => { button.textContent = defaultLabel; }, 1600);
  });
}

function enhanceCodeBlocks(container) {
  container.querySelectorAll('.code-block').forEach((block) => {
    const button = block.querySelector('[data-copy-code]');
    const pre = block.querySelector('pre');
    const codeEl = pre ? (pre.querySelector('code') || pre) : null;
    if (!button || !codeEl) return;
    if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', '复制代码');
    bindCopyButton(button, codeEl, '复制');
  });

  container.querySelectorAll('pre').forEach((pre) => {
    if (pre.closest('.code-block')) return;
    if (pre.querySelector('.code-copy-btn')) return;
    const codeEl = pre.querySelector('code') || pre;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-copy-btn';
    button.textContent = '复制代码';
    button.setAttribute('aria-label', '复制代码');
    bindCopyButton(button, codeEl, '复制代码');
    pre.appendChild(button);
  });
}

/* ---------- Note Detail Modal ---------- */
function syncLikeButton(button, liked, count) {
  if (!button) return;
  button.setAttribute('aria-pressed', String(Boolean(liked)));
  button.setAttribute('aria-label', liked ? '取消点赞' : '点赞');
  const countEl = button.querySelector('.like-count');
  if (countEl) countEl.textContent = String(Math.max(0, Number(count) || 0));
}

function syncDetailCommentCount(count) {
  const value = String(normalizeCommentCount(count));
  const countEl = $('detail-comment-count');
  if (countEl) countEl.textContent = value;
  const statEl = $('detail-comment-stat');
  if (statEl) statEl.textContent = value;
  const statWrapEl = $('detail-comment-stat-wrap');
  if (statWrapEl) statWrapEl.setAttribute('aria-label', `评论数 ${value}`);
}

function applyCommentCountToViews(noteId, count) {
  const key = String(noteId);
  const nextCount = normalizeCommentCount(count);
  state.notes.forEach((note) => {
    if (String(note.id) === key) {
      note.commentCount = nextCount;
    }
  });
  if (state.detailNote && String(state.detailNote.id) === key) {
    state.detailNote.commentCount = nextCount;
    syncDetailCommentCount(nextCount);
  } else if (state.commentsNoteId !== null && String(state.commentsNoteId) === key) {
    syncDetailCommentCount(nextCount);
  }
  const card = Array.from(els.notesGrid.querySelectorAll('[data-note-id]'))
    .find((el) => el.dataset.noteId === key);
  if (card) {
    const countSpan = card.querySelector('[data-testid="card-comment-count"]');
    if (countSpan) countSpan.textContent = String(nextCount);
    const metaSpan = card.querySelector('.card-comment-meta');
    if (metaSpan) metaSpan.setAttribute('aria-label', `评论数 ${nextCount}`);
  }
}

function renderDetail(note, loading = false) {
  const titleEl = $('detail-title');
  const authorEl = $('detail-author');
  const timeEl = $('detail-time');
  const readingTimeEl = $('detail-reading-time');
  const tagsEl = $('detail-tags');
  const bodyEl = $('detail-body');
  const likeBtn = $('detail-like-btn');

  if (!note) {
    titleEl.textContent = '';
    authorEl.textContent = '';
    timeEl.textContent = '';
    readingTimeEl.textContent = '';
    tagsEl.innerHTML = '';
    bodyEl.innerHTML = loading ? '<p class="detail-loading">加载笔记中...</p>' : '<p class="detail-loading">无法加载该笔记</p>';
    syncLikeButton(likeBtn, false, 0);
    syncDetailCommentCount(0);
    return;
  }

  titleEl.textContent = note.title || '';
  authorEl.textContent = `@${note.authorUsername || ''}`;
  timeEl.textContent = formatTime(note.createdAt);
  readingTimeEl.textContent = getNoteReadingTimeText(note);
  const activeLower = state.activeTag.toLowerCase();
  const detailTags = Array.isArray(note.tags) ? note.tags.filter((t) => typeof t === 'string' && t.trim()) : [];
  tagsEl.innerHTML = detailTags.map((tag) => {
    const active = state.activeTag && tag.toLowerCase() === activeLower;
    return `<span class="note-tag${active ? ' is-active' : ''}"${active ? ' aria-pressed="true"' : ''}>${safeText(tag)}</span>`;
  }).join('');
  bodyEl.innerHTML = renderMarkdown(note.content || '');
  enhanceCodeBlocks(bodyEl);
  syncLikeButton(likeBtn, note.liked, note.likeCount);
  syncDetailCommentCount(note.commentCount);
}

function openDetail(id) {
  const key = String(id);
  const cached = state.notes.find((n) => String(n.id) === key);
  state.detailNote = cached ? { ...cached } : null;
  state.comments = [];
  state.commentsNoteId = key;
  state.commentsError = '';
  state.commentSubmitting = false;
  clearReplyTarget();
  setCommentError('');
  const commentInput = $('comment-input');
  if (commentInput) commentInput.value = '';
  const submitBtn = $('comment-submit');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '发送';
  }
  openModal('detail');
  const scrollEl = $('detail-scroll');
  if (scrollEl) scrollEl.scrollTop = 0;
  renderDetail(state.detailNote, !cached);
  fetchDetail(key);
  loadComments(key);
}

async function fetchDetail(id) {
  const seq = ++state.detailSeq;
  let result;
  try {
    result = await api(`/api/notes/${encodeURIComponent(id)}`);
  } catch (_) {
    if (seq === state.detailSeq && state.activeModal === 'detail' && !state.detailNote) {
      renderDetail(null, false);
    }
    return;
  }
  if (seq !== state.detailSeq || state.activeModal !== 'detail') return;
  if (!result.ok || !result.data.note) {
    if (!state.detailNote) renderDetail(null, false);
    return;
  }
  const fresh = result.data.note;
  state.detailNote = fresh;
  const index = state.notes.findIndex((n) => String(n.id) === String(id));
  if (index !== -1) state.notes[index] = { ...state.notes[index], ...fresh };
  renderDetail(fresh, false);
}

/* ---------- Comments ---------- */
function setCommentError(message) {
  const el = $('comment-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function renderReplyBar() {
  const bar = $('comment-reply-bar');
  const target = $('comment-reply-target');
  if (!bar || !target) return;
  if (state.replyTarget && state.replyTarget.authorUsername) {
    target.textContent = `回复 @${state.replyTarget.authorUsername}`;
    bar.hidden = false;
  } else {
    target.textContent = '';
    bar.hidden = true;
  }
}

function clearReplyTarget() {
  state.replyTarget = null;
  renderReplyBar();
}

function requireAuthForComment(notice = '请先登录后再发表评论', noteId = null) {
  const targetId = noteId != null
    ? String(noteId)
    : (state.detailNote ? String(state.detailNote.id) : state.commentsNoteId);
  state.pendingDetailNoteId = targetId || null;
  state.pendingCompose = false;
  openAuthModal(notice);
}

function findCommentById(commentId) {
  const key = String(commentId);
  for (let i = 0; i < state.comments.length; i += 1) {
    const comment = state.comments[i];
    if (String(comment.id) === key) {
      return { comment, parent: null, index: i, isReply: false };
    }
    const replies = Array.isArray(comment.replies) ? comment.replies : [];
    for (let j = 0; j < replies.length; j += 1) {
      if (String(replies[j].id) === key) {
        return { comment: replies[j], parent: comment, index: j, isReply: true };
      }
    }
  }
  return null;
}

function renderCommentItem(comment, isReply = false) {
  const key = String(comment.id);
  const author = String(comment.authorUsername || '');
  const replyTo = String(comment.replyToUsername || '');
  const liked = Boolean(comment.liked);
  const likeCount = normalizeCommentCount(comment.likeCount);
  const deleting = state.commentDeleteInFlight.has(key);
  const canDelete = Boolean(comment.canDelete);
  const replyBadge = (isReply && replyTo)
    ? `<span class="comment-reply-badge">回复 @${safeText(replyTo)}</span>`
    : '';
  const deleteBtn = canDelete
    ? `<button class="comment-action-btn comment-delete-btn" type="button" data-testid="comment-delete-btn" aria-label="删除评论"${deleting ? ' disabled' : ''}>${deleting ? '删除中...' : '删除'}</button>`
    : '';

  return (
    `<div class="comment-item${isReply ? ' is-reply' : ''}" data-testid="comment-item" data-comment-id="${escapeAttr(comment.id)}">` +
    `<div class="comment-avatar" aria-hidden="true">${getAvatarInitial(author)}</div>` +
    '<div class="comment-main">' +
    '<div class="comment-header">' +
    `<span class="comment-author">@${safeText(author)}</span>` +
    `<time class="comment-time">${safeText(formatTime(comment.createdAt))}</time>` +
    '</div>' +
    `<p class="comment-content">${replyBadge}${formatCommentContent(comment.content)}</p>` +
    '<div class="comment-actions">' +
    `<button class="comment-action-btn comment-like-btn" type="button" data-testid="comment-like-btn" aria-pressed="${liked}" aria-label="${liked ? '取消点赞评论' : '点赞评论'}">${heartSvg()}<span class="comment-like-count">${likeCount}</span></button>` +
    '<button class="comment-action-btn comment-reply-btn" type="button" data-testid="comment-reply-btn" aria-label="回复评论">回复</button>' +
    deleteBtn +
    '</div>' +
    '</div>' +
    '</div>'
  );
}

function renderComments() {
  const listEl = $('comments-list');
  if (!listEl) return;

  if (state.commentsLoading) {
    listEl.innerHTML = '<div class="comments-state" data-testid="comments-loading">加载评论中...</div>';
    return;
  }
  if (state.commentsError) {
    listEl.innerHTML =
      '<div class="comments-state" data-testid="comments-error">' +
      `<div>${safeText(state.commentsError)}</div>` +
      '<div class="comments-state-actions">' +
      '<button class="btn btn-outline" type="button" id="comments-retry-btn" data-testid="comments-retry-btn">重试</button>' +
      '</div>' +
      '</div>';
    return;
  }
  if (!Array.isArray(state.comments) || state.comments.length === 0) {
    listEl.innerHTML = '<div class="comments-state" data-testid="comments-empty">暂无评论，来写下第一条吧</div>';
    return;
  }

  listEl.innerHTML = state.comments.map((comment) => {
    const replies = Array.isArray(comment.replies) ? comment.replies : [];
    const repliesHtml = replies.length
      ? `<div class="comment-replies" data-testid="comment-replies">${replies.map((reply) => renderCommentItem(reply, true)).join('')}</div>`
      : '';
    return (
      `<div class="comment-thread" data-testid="comment-thread" data-thread-id="${escapeAttr(comment.id)}">` +
      renderCommentItem(comment, false) +
      repliesHtml +
      '</div>'
    );
  }).join('');
}

async function loadComments(noteId) {
  const key = String(noteId);
  const seq = ++state.commentsSeq;
  state.commentsNoteId = key;
  state.commentsLoading = true;
  state.commentsError = '';
  renderComments();

  let result;
  try {
    result = await api(`/api/notes/${encodeURIComponent(key)}/comments`);
  } catch (_) {
    if (seq !== state.commentsSeq || state.activeModal !== 'detail' || state.commentsNoteId !== key) return;
    state.commentsLoading = false;
    state.commentsError = '加载评论失败，请稍后重试';
    renderComments();
    return;
  }
  if (seq !== state.commentsSeq || state.activeModal !== 'detail' || state.commentsNoteId !== key) return;
  if (!result.ok) {
    state.commentsLoading = false;
    state.commentsError = formatServerError(result.data, '加载评论失败');
    renderComments();
    return;
  }
  state.commentsLoading = false;
  state.commentsError = '';
  state.comments = Array.isArray(result.data.comments) ? result.data.comments : [];
  if (result.data.commentCount !== undefined) {
    applyCommentCountToViews(key, result.data.commentCount);
  }
  renderComments();
}

function startReply(commentId) {
  if (!state.authenticated) {
    requireAuthForComment('请先登录后再发表评论');
    return;
  }
  const found = findCommentById(commentId);
  if (!found) return;
  state.replyTarget = {
    id: found.comment.id,
    rootId: found.comment.rootId || found.comment.id,
    authorUsername: found.comment.authorUsername || '',
  };
  setCommentError('');
  renderReplyBar();
  const input = $('comment-input');
  if (input && typeof input.focus === 'function') input.focus();
}

async function submitComment(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  if (state.commentSubmitting) return;
  const noteId = state.detailNote ? String(state.detailNote.id) : state.commentsNoteId;
  if (!noteId) return;

  if (!state.authenticated) {
    requireAuthForComment('请先登录后再发表评论', noteId);
    return;
  }

  const input = $('comment-input');
  const content = input ? input.value.trim() : '';
  if (!content) {
    setCommentError('请输入评论内容');
    if (input && typeof input.focus === 'function') input.focus();
    return;
  }
  if (content.length > 1000) {
    setCommentError('评论最多 1000 个字符');
    if (input && typeof input.focus === 'function') input.focus();
    return;
  }

  const parentId = state.replyTarget ? state.replyTarget.id : null;
  const submitBtn = $('comment-submit');
  state.commentSubmitting = true;
  setCommentError('');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '发送中...';
  }

  try {
    const result = await api(`/api/notes/${encodeURIComponent(noteId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content, parentId }),
    });
    if (!result.ok) {
      if (result.status === 401 || /登录|认证|auth/i.test((result.data && result.data.error) || '')) {
        requireAuthForComment('请先登录后再发表评论', noteId);
        return;
      }
      setCommentError(formatServerError(result.data, '发表评论失败，请稍后重试'));
      return;
    }

    const activeKey = state.detailNote ? String(state.detailNote.id) : state.commentsNoteId;
    if (activeKey !== noteId) return;

    const created = result.data && result.data.comment;
    if (created) {
      if (created.parentId === null || created.parentId === undefined) {
        state.comments = [
          { ...created, replies: Array.isArray(created.replies) ? created.replies : [] },
          ...state.comments,
        ];
      } else {
        const rootKey = String(created.rootId || (state.replyTarget && state.replyTarget.rootId) || created.parentId);
        const root = state.comments.find((c) => String(c.id) === rootKey);
        if (root) {
          if (!Array.isArray(root.replies)) root.replies = [];
          root.replies.push(created);
        } else {
          await loadComments(noteId);
        }
      }
    }

    if (input) input.value = '';
    clearReplyTarget();
    state.commentsLoading = false;
    state.commentsError = '';
    renderComments();
    if (result.data && result.data.commentCount !== undefined) {
      applyCommentCountToViews(noteId, result.data.commentCount);
    }
  } catch (_) {
    setCommentError('网络请求失败，请稍后重试');
  } finally {
    state.commentSubmitting = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '发送';
    }
  }
}

async function toggleCommentLike(commentId) {
  if (!state.authenticated) {
    requireAuthForComment('请先登录后再点赞评论');
    return;
  }
  const key = String(commentId);
  if (state.commentLikeInFlight.has(key)) return;
  const found = findCommentById(key);
  if (!found) return;

  const target = found.comment;
  const prevLiked = Boolean(target.liked);
  const prevCount = normalizeCommentCount(target.likeCount);
  const nextLiked = !prevLiked;
  const nextCount = Math.max(0, prevCount + (nextLiked ? 1 : -1));

  target.liked = nextLiked;
  target.likeCount = nextCount;
  renderComments();

  state.commentLikeInFlight.add(key);
  try {
    const result = await api(`/api/comments/${encodeURIComponent(key)}/like`, {
      method: 'POST',
      body: '{}',
    });
    if (!result.ok) {
      target.liked = prevLiked;
      target.likeCount = prevCount;
      renderComments();
      const msg = (result.data && result.data.error) || '';
      if (result.status === 401 || /登录|认证|auth/i.test(msg)) {
        requireAuthForComment('请先登录后再点赞评论');
      } else {
        setCommentError(formatServerError(result.data, '点赞失败，请稍后重试'));
      }
      return;
    }
    target.liked = Boolean(result.data.liked);
    target.likeCount = normalizeCommentCount(result.data.likeCount);
    renderComments();
  } catch (_) {
    target.liked = prevLiked;
    target.likeCount = prevCount;
    renderComments();
    setCommentError('网络请求失败，请稍后重试');
  } finally {
    state.commentLikeInFlight.delete(key);
  }
}

async function deleteComment(commentId) {
  if (!state.authenticated) {
    requireAuthForComment('请先登录后再操作');
    return;
  }
  const key = String(commentId);
  if (state.commentDeleteInFlight.has(key)) return;
  const found = findCommentById(key);
  if (!found) return;
  if (!found.comment.canDelete) {
    setCommentError('无权删除该评论');
    return;
  }

  const targetNoteId = state.commentsNoteId || (state.detailNote ? String(state.detailNote.id) : null);
  let resultNoteId = targetNoteId;

  state.commentDeleteInFlight.add(key);
  setCommentError('');
  renderComments();

  try {
    const result = await api(`/api/comments/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
    resultNoteId = (result.data && result.data.noteId != null)
      ? String(result.data.noteId)
      : targetNoteId;
    const isStillViewing = state.activeModal === 'detail' && resultNoteId != null && state.commentsNoteId === resultNoteId;

    if (!result.ok) {
      if (!isStillViewing) return;
      if (result.status === 401 || /登录|认证|auth/i.test((result.data && result.data.error) || '')) {
        requireAuthForComment('请先登录后再操作', resultNoteId);
        return;
      }
      setCommentError(formatServerError(
        result.data,
        result.status === 403 ? '无权删除该评论' : '删除评论失败，请稍后重试'
      ));
      return;
    }

    if (isStillViewing) {
      if (!found.isReply) {
        const removedRootId = String(found.comment.id);
        state.comments = state.comments.filter((c) => String(c.id) !== removedRootId);
        if (
          state.replyTarget &&
          (String(state.replyTarget.id) === removedRootId || String(state.replyTarget.rootId) === removedRootId)
        ) {
          clearReplyTarget();
        }
      } else if (found.parent && Array.isArray(found.parent.replies)) {
        found.parent.replies = found.parent.replies.filter((r) => String(r.id) !== key);
        if (state.replyTarget && String(state.replyTarget.id) === key) {
          clearReplyTarget();
        }
      }
    }

    if (resultNoteId != null && result.data && result.data.commentCount !== undefined) {
      applyCommentCountToViews(resultNoteId, result.data.commentCount);
    }
  } catch (_) {
    if (state.activeModal === 'detail' && resultNoteId != null && state.commentsNoteId === resultNoteId) {
      setCommentError('网络请求失败，请稍后重试');
    }
  } finally {
    state.commentDeleteInFlight.delete(key);
    if (state.activeModal === 'detail' && resultNoteId != null && state.commentsNoteId === resultNoteId) {
      renderComments();
    }
  }
}

/* ---------- Likes ---------- */
function applyLikeToViews(key, liked, count) {
  state.notes.forEach((note) => {
    if (String(note.id) === key) {
      note.liked = Boolean(liked);
      note.likeCount = Math.max(0, Number(count) || 0);
    }
  });
  if (state.detailNote && String(state.detailNote.id) === key) {
    state.detailNote.liked = Boolean(liked);
    state.detailNote.likeCount = Math.max(0, Number(count) || 0);
  }
  if (state.detailNote && String(state.detailNote.id) === key) {
    syncLikeButton($('detail-like-btn'), liked, count);
  }
  const card = Array.from(els.notesGrid.querySelectorAll('[data-note-id]'))
    .find((el) => el.dataset.noteId === key);
  if (card) syncLikeButton(card.querySelector('.like-btn'), liked, count);
}

async function toggleLike(id) {
  const key = String(id);
  if (state.likeInFlight.has(key)) return;
  const current = (state.detailNote && String(state.detailNote.id) === key)
    ? state.detailNote
    : state.notes.find((n) => String(n.id) === key);
  if (!current) return;

  const prevLiked = Boolean(current.liked);
  const prevCount = Math.max(0, Number(current.likeCount) || 0);
  const nextLiked = !prevLiked;
  const nextCount = Math.max(0, prevCount + (nextLiked ? 1 : -1));

  applyLikeToViews(key, nextLiked, nextCount);
  state.likeInFlight.add(key);
  try {
    const result = await api(`/api/notes/${encodeURIComponent(key)}/like`, { method: 'POST', body: '{}' });
    if (!result.ok) {
      applyLikeToViews(key, prevLiked, prevCount);
      const msg = (result.data && result.data.error) || '';
      if (result.status === 401 || /登录|认证|auth/i.test(msg)) {
        openAuthModal('请先登录后再点赞');
      }
      return;
    }
    applyLikeToViews(key, result.data.liked, result.data.likeCount);
  } catch (_) {
    applyLikeToViews(key, prevLiked, prevCount);
  } finally {
    state.likeInFlight.delete(key);
  }
}

/* ---------- Auth Modal ---------- */
function setAuthError(message) {
  const el = $('auth-error');
  el.textContent = message || '';
  el.hidden = !message;
}

function setAuthNotice(message) {
  const el = $('auth-notice');
  el.textContent = message || '';
  el.hidden = !message;
}

function setAuthMode(mode) {
  state.authMode = mode === 'register' ? 'register' : 'login';
  const isLogin = state.authMode === 'login';
  $('auth-tab-login').classList.toggle('is-active', isLogin);
  $('auth-tab-login').setAttribute('aria-pressed', String(isLogin));
  $('auth-tab-register').classList.toggle('is-active', !isLogin);
  $('auth-tab-register').setAttribute('aria-pressed', String(!isLogin));
  $('auth-submit').textContent = isLogin ? '登录' : '注册';
  $('auth-password').setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
  setAuthError('');
}

function openAuthModal(notice = '') {
  setAuthMode(state.authMode);
  setAuthNotice(notice);
  openModal('auth');
  $('auth-username').focus();
}

async function submitAuth(event) {
  event.preventDefault();
  const username = $('auth-username').value.trim();
  const password = $('auth-password').value;
  setAuthError('');
  if (!username) {
    setAuthError('请输入用户名');
    $('auth-username').focus();
    return;
  }
  if (!password) {
    setAuthError('请输入密码');
    $('auth-password').focus();
    return;
  }

  const isRegister = state.authMode === 'register';
  const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login';
  const submitBtn = $('auth-submit');
  submitBtn.disabled = true;
  submitBtn.textContent = isRegister ? '注册中...' : '登录中...';
  try {
    const result = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (!result.ok) {
      setAuthError(formatServerError(
        result.data,
        isRegister ? '注册失败，请检查用户名和密码' : '登录失败，请检查用户名和密码'
      ));
      return;
    }
    state.user = result.data.user || { id: null, username };
    state.authenticated = true;
    $('auth-password').value = '';
    setAuthNotice('');
    setAuthError('');
    renderHeaderAuth();
    const shouldCompose = state.pendingCompose;
    const returnDetailId = state.pendingDetailNoteId;
    state.pendingCompose = false;
    state.pendingDetailNoteId = null;
    closeModal();
    await loadNotes();
    if (shouldCompose) openComposeModal();
    else if (returnDetailId) openDetail(returnDetailId);
  } catch (_) {
    setAuthError('网络请求失败，请稍后重试');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = state.authMode === 'register' ? '注册' : '登录';
  }
}

/* ---------- Compose Modal ---------- */
function hasTag(tags, name) {
  return tags.some((t) => t.toLowerCase() === name.toLowerCase());
}

function setFieldError(errorId, message, inputId) {
  const el = $(errorId);
  el.textContent = message || '';
  el.hidden = !message;
  if (inputId) $(inputId).classList.toggle('is-invalid', Boolean(message));
}

function setComposeErrors(errors = {}) {
  setFieldError('compose-title-error', errors.title, 'compose-title');
  setFieldError('compose-content-error', errors.content, 'compose-content');
  setFieldError('compose-tags-error', errors.tags);
}

function setComposeFormError(message) {
  const el = $('compose-error');
  el.textContent = message || '';
  el.hidden = !message;
}

function renderRecommendedTags() {
  const recommended = state.recommendedTags.length ? state.recommendedTags : RECOMMENDED_FALLBACK;
  $('compose-recommended-tags').innerHTML = recommended.map((tag) => {
    const selected = hasTag(state.composeTags, tag);
    return `<button class="recommend-chip${selected ? ' is-selected' : ''}" type="button" data-tag="${escapeAttr(tag)}" aria-pressed="${selected}">${safeText(tag)}</button>`;
  }).join('');
}

function renderComposeTags() {
  $('compose-selected-tags').innerHTML = state.composeTags.map((tag, index) =>
    `<span class="selected-tag" data-tag="${escapeAttr(tag)}">${safeText(tag)}` +
    `<button class="selected-tag-remove" type="button" data-tag-index="${index}" aria-label="移除标签 ${escapeAttr(tag)}">×</button></span>`
  ).join('');
  $('compose-tags-counter').textContent = `${state.composeTags.length} / 8`;
}

function toggleRecommendedTag(tag) {
  const existing = state.composeTags.find((t) => t.toLowerCase() === tag.toLowerCase());
  if (existing) {
    state.composeTags = state.composeTags.filter((t) => t !== existing);
    setFieldError('compose-tags-error', '');
  } else {
    if (state.composeTags.length >= 8) {
      setFieldError('compose-tags-error', '最多选择 8 个标签');
      return;
    }
    state.composeTags.push(tag);
    setFieldError('compose-tags-error', '');
  }
  renderRecommendedTags();
  renderComposeTags();
}

function addCustomTag() {
  const input = $('compose-custom-tag-input');
  const tag = input.value.trim();
  if (!tag) {
    setFieldError('compose-tags-error', '请输入自定义标签');
    return;
  }
  if (tag.length > 24) {
    setFieldError('compose-tags-error', '单个标签最多 24 个字符');
    return;
  }
  if (hasTag(state.composeTags, tag)) {
    setFieldError('compose-tags-error', '该标签已添加');
    return;
  }
  if (state.composeTags.length >= 8) {
    setFieldError('compose-tags-error', '最多选择 8 个标签');
    return;
  }
  state.composeTags.push(tag);
  input.value = '';
  setFieldError('compose-tags-error', '');
  renderRecommendedTags();
  renderComposeTags();
}

function updateComposePreview() {
  const preview = $('compose-preview');
  const markdown = $('compose-content').value.trim();
  if (markdown) {
    preview.classList.remove('is-empty');
    preview.innerHTML = renderMarkdown(markdown);
    enhanceCodeBlocks(preview);
  } else {
    preview.classList.add('is-empty');
    preview.textContent = '暂无内容可预览';
  }
}

function setComposeMode(mode) {
  state.composeMode = mode === 'preview' ? 'preview' : 'write';
  const isWrite = state.composeMode === 'write';
  $('compose-mode-write').classList.toggle('is-active', isWrite);
  $('compose-mode-write').setAttribute('aria-pressed', String(isWrite));
  $('compose-mode-preview').classList.toggle('is-active', !isWrite);
  $('compose-mode-preview').setAttribute('aria-pressed', String(!isWrite));
  $('compose-content').hidden = !isWrite;
  $('compose-preview').hidden = isWrite;
  if (!isWrite) updateComposePreview();
}

function clearComposeDraft() {
  $('compose-title').value = '';
  $('compose-content').value = '';
  $('compose-custom-tag-input').value = '';
  $('compose-title-counter').textContent = '0 / 120';
  $('compose-content-counter').textContent = '0 / 20000';
  state.composeTags = [];
  setComposeErrors({});
  setComposeFormError('');
  setComposeMode('write');
  renderRecommendedTags();
  renderComposeTags();
}

function openComposeModal() {
  if (!state.authenticated || !state.user) {
    state.pendingCompose = true;
    openAuthModal('请先登录后再发布笔记');
    return;
  }
  $('compose-author').textContent = `发布作者：@${state.user.username}`;
  renderRecommendedTags();
  renderComposeTags();
  setComposeErrors({});
  setComposeFormError('');
  openModal('compose');
  $('compose-title').focus();
}

async function submitCompose(event) {
  event.preventDefault();
  const title = $('compose-title').value.trim();
  const content = $('compose-content').value.trim();
  const tags = state.composeTags.slice();
  const errors = {};
  if (!title) errors.title = '请输入标题';
  else if (title.length > 120) errors.title = '标题最多 120 个字符';
  if (!content) errors.content = '请输入正文内容';
  else if (content.length > 20000) errors.content = '正文最多 20000 个字符';
  if (tags.length < 1) errors.tags = '请至少添加 1 个标签';
  else if (tags.length > 8) errors.tags = '最多添加 8 个标签';
  else if (tags.some((t) => t.length > 24)) errors.tags = '单个标签最多 24 个字符';
  setComposeErrors(errors);
  setComposeFormError('');
  if (Object.keys(errors).length) return;

  const submitBtn = $('compose-submit');
  submitBtn.disabled = true;
  submitBtn.textContent = '发布中...';
  try {
    const result = await api('/api/notes', {
      method: 'POST',
      body: JSON.stringify({ title, content, tags }),
    });
    if (!result.ok) {
      const serverErrors = (result.data && result.data.errors && typeof result.data.errors === 'object')
        ? result.data.errors
        : {};
      setComposeErrors({
        title: serverErrors.title,
        content: serverErrors.content,
        tags: serverErrors.tags,
      });
      const fieldErrorsShown = Boolean(serverErrors.title || serverErrors.content || serverErrors.tags);
      if (!fieldErrorsShown) {
        setComposeFormError(
          (result.data && result.data.error) ||
          (result.status === 401 ? '登录状态已失效，请重新登录' : '发布失败，请稍后重试')
        );
      }
      return;
    }

    clearComposeDraft();
    closeModal();
    state.activeTag = '';
    state.searchQuery = '';
    state.sort = 'latest';
    els.searchInput.value = '';
    updateSearchClear();
    renderSortTabs();
    await Promise.all([loadTags(), loadNotes()]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (_) {
    setComposeFormError('网络请求失败，请稍后重试');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '发布';
  }
}

/* ---------- Keyboard Shortcuts ---------- */
function isEditableTarget(target) {
  if (!target) return false;
  const tagName = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (target.isContentEditable === true) {
    return true;
  }
  const hasEditableAttr = (el) => {
    if (!el || typeof el.getAttribute !== 'function') return false;
    const raw = el.getAttribute('contenteditable');
    if (raw === null || raw === undefined) return false;
    const value = String(raw).toLowerCase();
    return value === '' || value === 'true' || value === 'plaintext-only';
  };
  if (hasEditableAttr(target)) {
    return true;
  }
  if (typeof target.closest === 'function') {
    const editableAncestor = target.closest('[contenteditable]');
    if (editableAncestor && hasEditableAttr(editableAncestor)) {
      return true;
    }
  }
  return false;
}

function resolveGlobalKeyAction(event, activeModal) {
  if (!event) return null;
  if (event.key === 'Escape') {
    return activeModal ? 'close-modal' : null;
  }
  if (event.key === '/') {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
      return null;
    }
    if (activeModal) return null;
    if (isEditableTarget(event.target)) return null;
    return 'focus-search';
  }
  return null;
}

/* ---------- Static Event Bindings ---------- */
function bindStaticListeners() {
  $('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    resetFilters();
  });

  $('open-compose-btn').addEventListener('click', () => {
    state.pendingDetailNoteId = null;
    if (!state.authenticated) {
      state.pendingCompose = true;
      openAuthModal('请先登录后再发布笔记');
    } else {
      openComposeModal();
    }
  });

  els.searchInput.addEventListener('input', () => {
    updateSearchClear();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(els.searchInput.value), 250);
  });
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      applySearch(els.searchInput.value);
    } else if (e.key === 'Escape' && !state.activeModal) {
      clearSearch();
    }
  });
  els.searchClear.addEventListener('click', () => {
    clearSearch();
    els.searchInput.focus();
  });

  $('sort-latest').addEventListener('click', () => setSort('latest'));
  $('sort-popular').addEventListener('click', () => setSort('popular'));

  els.tagBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.tag-chip');
    if (!chip) return;
    const tag = chip.dataset.tag || '';
    state.activeTag = (tag && state.activeTag.toLowerCase() !== tag.toLowerCase()) ? tag : '';
    renderTagBar();
    loadNotes();
  });

  els.notesGrid.addEventListener('click', (e) => {
    const likeBtn = e.target.closest('.like-btn');
    if (likeBtn) {
      e.stopPropagation();
      const card = likeBtn.closest('[data-note-id]');
      if (card) toggleLike(card.dataset.noteId);
      return;
    }
    const card = e.target.closest('[data-testid="note-card"]');
    if (card) openDetail(card.dataset.noteId);
  });
  els.notesGrid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.like-btn')) return;
    const card = e.target.closest('[data-testid="note-card"]');
    if (card && e.target === card) {
      e.preventDefault();
      openDetail(card.dataset.noteId);
    }
  });

  ['detail', 'auth', 'compose'].forEach((name) => {
    const overlay = $(`${name}-modal`);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });
  });
  $('detail-close-btn').addEventListener('click', closeModal);
  $('detail-like-btn').addEventListener('click', () => {
    if (state.detailNote) toggleLike(state.detailNote.id);
  });

  const commentsList = $('comments-list');
  if (commentsList) {
    commentsList.addEventListener('click', (e) => {
      if (e.target.closest('#comments-retry-btn')) {
        if (state.commentsNoteId) loadComments(state.commentsNoteId);
        return;
      }
      const likeBtn = e.target.closest('.comment-like-btn');
      if (likeBtn) {
        const item = likeBtn.closest('[data-comment-id]');
        if (item) toggleCommentLike(item.dataset.commentId);
        return;
      }
      const replyBtn = e.target.closest('.comment-reply-btn');
      if (replyBtn) {
        const item = replyBtn.closest('[data-comment-id]');
        if (item) startReply(item.dataset.commentId);
        return;
      }
      const deleteBtn = e.target.closest('.comment-delete-btn');
      if (deleteBtn) {
        const item = deleteBtn.closest('[data-comment-id]');
        if (item) deleteComment(item.dataset.commentId);
      }
    });
  }
  const commentReplyCancel = $('comment-reply-cancel');
  if (commentReplyCancel) {
    commentReplyCancel.addEventListener('click', clearReplyTarget);
  }
  const commentInput = $('comment-input');
  if (commentInput) {
    commentInput.addEventListener('focus', () => {
      if (!state.authenticated && state.activeModal === 'detail') {
        requireAuthForComment('请先登录后再发表评论');
      }
    });
    commentInput.addEventListener('click', () => {
      if (!state.authenticated && state.activeModal === 'detail') {
        requireAuthForComment('请先登录后再发表评论');
      }
    });
    commentInput.addEventListener('input', () => {
      if (commentInput.value.trim()) setCommentError('');
    });
  }
  const commentForm = $('comment-form');
  if (commentForm) {
    commentForm.addEventListener('submit', submitComment);
  }

  $('auth-close-btn').addEventListener('click', closeModal);
  $('auth-tab-login').addEventListener('click', () => setAuthMode('login'));
  $('auth-tab-register').addEventListener('click', () => setAuthMode('register'));
  $('auth-form').addEventListener('submit', submitAuth);

  $('compose-close-btn').addEventListener('click', closeModal);
  $('compose-cancel-btn').addEventListener('click', closeModal);
  $('compose-mode-write').addEventListener('click', () => setComposeMode('write'));
  $('compose-mode-preview').addEventListener('click', () => setComposeMode('preview'));
  $('compose-title').addEventListener('input', () => {
    $('compose-title-counter').textContent = `${$('compose-title').value.length} / 120`;
    if ($('compose-title').value.trim()) setFieldError('compose-title-error', '', 'compose-title');
  });
  $('compose-content').addEventListener('input', () => {
    $('compose-content-counter').textContent = `${$('compose-content').value.length} / 20000`;
    if ($('compose-content').value.trim()) setFieldError('compose-content-error', '', 'compose-content');
    if (state.composeMode === 'preview') updateComposePreview();
  });
  $('compose-recommended-tags').addEventListener('click', (e) => {
    const chip = e.target.closest('.recommend-chip');
    if (chip) toggleRecommendedTag(chip.dataset.tag);
  });
  $('compose-add-tag-btn').addEventListener('click', addCustomTag);
  $('compose-custom-tag-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCustomTag();
    }
  });
  $('compose-selected-tags').addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.selected-tag-remove');
    if (!removeBtn) return;
    const index = Number(removeBtn.dataset.tagIndex);
    if (Number.isInteger(index) && index >= 0 && index < state.composeTags.length) {
      state.composeTags.splice(index, 1);
      setFieldError('compose-tags-error', '');
      renderComposeTags();
      renderRecommendedTags();
    }
  });
  $('compose-form').addEventListener('submit', submitCompose);

  document.addEventListener('keydown', (e) => {
    const action = resolveGlobalKeyAction(e, state.activeModal);
    if (action === 'close-modal') {
      e.preventDefault();
      closeModal();
    } else if (action === 'focus-search') {
      e.preventDefault();
      els.searchInput.focus();
    }
  });
}

async function init() {
  bindStaticListeners();
  renderHeaderAuth();
  renderSortTabs();
  renderTagBar();
  updateSearchClear();
  await Promise.all([loadAuth(), loadTags(), loadNotes()]);
}

init();

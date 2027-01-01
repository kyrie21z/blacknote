import { renderMarkdown, extractPlainSummary, escapeHtml, estimateReadingTime, formatReadingTime, normalizeCodeLanguage, highlightCodeHtml, createHeadingSlug } from '/shared/markdown.js';

const PRESET_FALLBACK = ['LLM', 'Systems', 'Algorithms', 'Papers'];
const RECOMMENDED_FALLBACK = ['LLM', 'Systems', 'Algorithms', 'Papers', 'PyTorch', 'Distributed', 'Compiler', 'CUDA'];
const DRAFT_KEY_PREFIX = 'blacknote_draft_v1:';
const SEARCH_HISTORY_KEY_PREFIX = 'blacknote_search_history_v1:';
const THEME_STORAGE_KEY = 'blacknote_theme';
const SEARCH_HISTORY_MAX = 10;
const FEED_PAGE_SIZE = 20;
const MAX_NOTE_IMAGES = 9;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const NOTIF_PAGE_SIZE = 20;
const NOTIF_POLL_INTERVAL_MS = 60000;
const NOTIF_HIGHLIGHT_DURATION_MS = 2400;
const REALTIME_CHANNEL_NAME = 'blacknote_realtime';
const REALTIME_BACKOFF_INITIAL_MS = 1000;
const REALTIME_BACKOFF_MAX_MS = 30000;
const REALTIME_SEEN_LIMIT = 500;
const MENTION_DEBOUNCE_MS = 80;
const MENTION_LIMIT = 8;
const REALTIME_TAB_ID = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const NOTIF_TYPE_LABELS = {
  note_like: '点赞',
  note_bookmark: '收藏',
  comment: '评论',
  reply: '回复',
  follow: '关注',
};
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

const memorySearchHistory = new Map();
let notifHighlightTimer = null;

const $ = (id) => document.getElementById(id);

function createPaginationState() {
  return {
    limit: FEED_PAGE_SIZE,
    offset: 0,
    total: 0,
    hasMore: false,
    nextOffset: null,
    loadingMore: false,
  };
}

const state = {
  authenticated: false,
  user: null,
  notes: [],
  total: 0,
  sort: 'for_you',
  feed: 'discover',
  followingCount: null,
  pagination: createPaginationState(),
  masonryColHeights: [],
  activeTag: '',
  searchQuery: '',
  searchDropdownOpen: false,
  hotTags: [],
  viewMode: 'feed',
  bookmarkFolders: [],
  totalBookmarked: 0,
  activeFolderId: null,
  bookmarkInFlight: new Set(),
  pendingBookmarksView: false,
  pendingBookmarkNoteId: null,
  pendingFollowUserId: null,
  bookmarkModalNoteId: null,
  bookmarkModalSelectedIds: new Set(),
  bookmarkModalSaving: false,
  presetTags: [...PRESET_FALLBACK],
  recommendedTags: [...RECOMMENDED_FALLBACK],
  tags: [],
  pendingCompose: false,
  pendingQuoteNote: null,
  pendingContinueFromNote: null,
  composeQuoteNote: null,
  composeThreadValue: '',
  composeThreadFallbackLabel: '',
  composeUserThreads: [],
  composeRecentNotes: [],
  composeThreadsSeq: 0,
  activeModal: null,
  detailNote: null,
  detailSourceNoteId: null,
  detailImages: [],
  detailImageIndex: 0,
  zenMode: false,
  typoPopoverOpen: false,
  readingTypography: { fontSize: 'md', lineHeight: 'normal' },
  lightboxOpen: false,
  detailSeq: 0,
  revisionsOpen: false,
  revisionsNoteId: null,
  revisionsLoading: false,
  revisionsError: '',
  revisionsList: [],
  revisionsCurrentNumber: 1,
  revisionsTotal: 0,
  revisionsCanRollback: false,
  revisionsSelectedId: null,
  revisionsCompareMode: 'prev',
  revisionsDiffLoading: false,
  revisionsDiffError: '',
  revisionsDiffData: null,
  revisionsRollbackInFlight: false,
  revisionsSeq: 0,
  revisionsDiffSeq: 0,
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
  composeImages: [],
  composeUploading: false,
  editUploadedImageIds: new Set(),
  editingNoteId: null,
  deleteConfirmOpen: false,
  deleteNoteInFlight: false,
  likeInFlight: new Set(),
  lastMasonryCols: 0,
  profileModalOpen: false,
  profileUserId: null,
  profileData: null,
  profileTab: 'posts',
  profileNotes: [],
  profilePagination: createPaginationState(),
  profileLoading: false,
  profileError: '',
  profileSeq: 0,
  profileFollowInFlight: false,
  profileMutatedFollow: false,
  notifUnreadCount: 0,
  notifItems: [],
  notifFilter: 'all',
  notifTotal: 0,
  notifHasMore: false,
  notifOffset: 0,
  notifLimit: NOTIF_PAGE_SIZE,
  notifLoading: false,
  notifLoadingMore: false,
  notifError: '',
  notifSeq: 0,
  notifUnreadSeq: 0,
  notifInFlightRead: new Set(),
  notifReadAllInFlight: false,
  notifPollTimer: null,
  pendingHighlightCommentId: null,
  theme: 'light',
  detailTocExpanded: true,
  detailTocHeadings: [],
  exportCardOpen: false,
  exportCardTheme: 'light',
  exportCardLayout: 'summary',
  exportCardBusy: false,
  exportCardSpec: null,
  exportCardFilename: '',
  commandPaletteOpen: false,
  commandPaletteQuery: '',
  commandPaletteItems: [],
  commandPaletteResults: [],
  commandPaletteActiveIndex: 0,
  commandPaletteReturnFocus: null,
  commandPaletteMru: [],
  commandPaletteLoading: false,
  pendingDmOpen: false,
  pendingDmPeer: null,
  profileBlockInFlight: false,
  composePollEnabled: false,
  composePollQuestion: '',
  composePollOptions: ['', ''],
  composePollDuration: 7,
  pollVoteInFlight: new Set(),
  cnComposeOpen: false,
  cnComposeSubmitting: false,
  cnVoteInFlight: new Set(),
  cnRespondOpenId: null,
  cnRespondSubmitting: false,
  cnDeleteInFlight: new Set(),
  dmModalOpen: false,
  dmUnreadCount: 0,
  dmUnreadSeq: 0,
  dmConversations: [],
  dmConvsLoading: false,
  dmConvsSeq: 0,
  dmActivePeerId: null,
  dmActivePeer: null,
  dmMessages: [],
  dmHasMore: false,
  dmIsBlockedByMe: false,
  dmHasBlockedMe: false,
  dmMsgsLoading: false,
  dmMsgsLoadingMore: false,
  dmMsgsSeq: 0,
  dmSending: false,
  dmBlockInFlight: false,
  dmError: '',
  dmMobileThreadView: false,
  realtimeSource: null,
  realtimeReconnectTimer: null,
  realtimeRetryDelayMs: REALTIME_BACKOFF_INITIAL_MS,
  realtimeLastEventId: null,
  realtimeChannel: null,
  realtimeSeenEventIds: new Set(),
  mentionOpen: false,
  mentionInputEl: null,
  mentionTrigger: '',
  mentionQuery: '',
  mentionTokenStart: 0,
  mentionTokenEnd: 0,
  mentionHasFromPrefix: false,
  mentionItems: [],
  mentionActiveIndex: 0,
  mentionSeq: 0,
  mentionDebounceTimer: null,
  mentionAbortController: null,
};

const els = {
  authArea: $('auth-area'),
  openNotificationsBtn: $('open-notifications-btn'),
  notifUnreadDot: $('notif-unread-dot'),
  notifUnreadCount: $('notif-unread-count'),
  openDmBtn: $('open-dm-btn'),
  dmUnreadDot: $('dm-unread-dot'),
  dmUnreadCount: $('dm-unread-count'),
  dmModal: $('dm-modal'),
  mentionAutocomplete: $('mention-autocomplete'),
  notificationsModal: $('notifications-modal'),
  notifFilterAll: $('notif-filter-all'),
  notifFilterUnread: $('notif-filter-unread'),
  notifReadAllBtn: $('notif-read-all-btn'),
  notificationsError: $('notifications-error'),
  notificationsList: $('notifications-list'),
  notificationsPagination: $('notifications-pagination'),
  notifLoadMoreBtn: $('notif-load-more-btn'),
  notifEndHint: $('notif-end-hint'),
  searchInput: $('search-input'),
  searchClear: $('search-clear'),
  searchDropdown: $('search-dropdown'),
  searchHistorySection: $('search-history-section'),
  searchHistoryList: $('search-history-list'),
  hotTagsSection: $('hot-tags-section'),
  hotTagsList: $('hot-tags-list'),
  feedDiscoverBtn: $('feed-discover-btn'),
  feedFollowingBtn: $('feed-following-btn'),
  sortTabs: $('sort-tabs'),
  tagBar: $('tag-bar'),
  bookmarkFolderBar: $('bookmark-folder-bar'),
  bookmarkFolderChips: $('bookmark-folder-chips'),
  notesGrid: $('notes-grid'),
  feedPagination: $('feed-pagination'),
  loadMoreBtn: $('load-more-btn'),
  feedEndHint: $('feed-end-hint'),
  feedMeta: $('feed-meta'),
  detailModal: $('detail-modal'),
  authModal: $('auth-modal'),
  composeModal: $('compose-modal'),
  bookmarkModal: $('bookmark-modal'),
  lightboxModal: $('lightbox-modal'),
  profileModal: $('profile-modal'),
  commandPaletteModal: $('command-palette-modal'),
  commandPaletteBtn: $('open-command-palette-btn'),
  commandPaletteInput: $('command-palette-input'),
  commandPaletteList: $('command-palette-list'),
  bookmarkToast: $('bookmark-toast'),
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

function formatDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDraftClock(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isNoteEdited(note) {
  if (!note || !note.updatedAt || !note.createdAt) return false;
  const createdMs = Date.parse(note.createdAt);
  const updatedMs = Date.parse(note.updatedAt);
  if (!Number.isNaN(createdMs) && !Number.isNaN(updatedMs)) {
    return updatedMs !== createdMs;
  }
  return String(note.updatedAt) !== String(note.createdAt);
}

function canMutateNote(note, field) {
  if (!state.authenticated || !note || !state.user) return false;
  if (typeof note[field] === 'boolean') return note[field];
  if (note.authorId != null && state.user.id != null) {
    return Number(note.authorId) === Number(state.user.id);
  }
  return false;
}

/* ---------- Images Normalization ---------- */
function normalizeImageItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id);
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!Number.isInteger(id) || id <= 0 || !url) return null;
  const width = Math.max(1, Number(raw.width) || 4);
  const height = Math.max(1, Number(raw.height) || 3);
  return {
    id,
    url,
    filename: typeof raw.filename === 'string' ? raw.filename : '',
    mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : '',
    size: Math.max(0, Number(raw.size) || 0),
    width,
    height,
    position: Math.max(0, Number(raw.position) || 0),
    isSeed: Boolean(raw.isSeed),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  };
}

function normalizeNoteImages(note) {
  if (!note || !Array.isArray(note.images)) return [];
  const out = [];
  note.images.forEach((item) => {
    const normalized = normalizeImageItem(item);
    if (normalized) out.push(normalized);
  });
  return out;
}

/* ---------- Draft Storage ---------- */
function getDraftStorage() {
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}

function getDraftStorageKey() {
  if (!state.authenticated || !state.user || state.user.id == null) return null;
  return `${DRAFT_KEY_PREFIX}${state.user.id}`;
}

function isDraftMeaningful(draft) {
  if (!draft || typeof draft !== 'object') return false;
  const title = typeof draft.title === 'string' ? draft.title.trim() : '';
  const content = typeof draft.content === 'string' ? draft.content.trim() : '';
  const tags = Array.isArray(draft.tags) ? draft.tags.filter((t) => typeof t === 'string' && t.trim()) : [];
  const images = Array.isArray(draft.images) ? draft.images.map(normalizeImageItem).filter(Boolean) : [];
  return Boolean(title || content || tags.length || images.length);
}

function readSavedDraft() {
  const storage = getDraftStorage();
  const key = getDraftStorageKey();
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!isDraftMeaningful(parsed)) return null;
    const images = Array.isArray(parsed.images)
      ? parsed.images.map(normalizeImageItem).filter(Boolean)
      : [];
    const draft = {
      title: typeof parsed.title === 'string' ? parsed.title : '',
      content: typeof parsed.content === 'string' ? parsed.content : '',
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.filter((t) => typeof t === 'string' && t.trim())
        : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
    if (images.length > 0) draft.images = images;
    return draft;
  } catch (_) {
    return null;
  }
}

function removeSavedDraft() {
  const storage = getDraftStorage();
  const key = getDraftStorageKey();
  if (storage && key) {
    try {
      storage.removeItem(key);
    } catch (_) {
      // Ignore storage errors.
    }
  }
  updateDraftBadge();
}

function setComposeDraftBar(statusText) {
  const bar = $('compose-draft-bar');
  const status = $('compose-draft-status');
  if (!bar || !status) return;
  if (statusText && !state.editingNoteId) {
    status.textContent = statusText;
    bar.hidden = false;
  } else {
    status.textContent = '';
    bar.hidden = true;
  }
}

function updateDraftBadge() {
  const badge = $('compose-draft-badge');
  if (!badge) return;
  badge.hidden = !readSavedDraft();
}

function saveComposeDraft() {
  if (state.editingNoteId || !state.authenticated || !state.user || state.user.id == null) return;
  const titleEl = $('compose-title');
  const contentEl = $('compose-content');
  const title = titleEl ? titleEl.value : '';
  const content = contentEl ? contentEl.value : '';
  const tags = state.composeTags.slice();
  const images = state.composeImages.slice();

  if (!title.trim() && !content.trim() && tags.length === 0 && images.length === 0) {
    removeSavedDraft();
    setComposeDraftBar('');
    return;
  }

  const updatedAt = new Date().toISOString();
  const payload = { title, content, tags, updatedAt };
  if (images.length > 0) {
    payload.images = images;
  }
  const storage = getDraftStorage();
  const key = getDraftStorageKey();
  if (storage && key) {
    try {
      storage.setItem(key, JSON.stringify(payload));
    } catch (_) {
      // Ignore storage errors.
    }
  }
  const clock = formatDraftClock(updatedAt);
  setComposeDraftBar(clock ? `已自动保存草稿 ${clock}` : '已自动保存草稿');
  updateDraftBadge();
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

function bookmarkSvg() {
  return '<svg class="bookmark-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>';
}

function folderTriggerSvg() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>';
}

function normalizeBookmarkCount(value) {
  return Math.max(0, Number(value) || 0);
}

function normalizeFolderIds(ids) {
  if (!Array.isArray(ids)) return [];
  const seen = new Set();
  const out = [];
  ids.forEach((id) => {
    const num = Number(id);
    if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      out.push(num);
    }
  });
  return out;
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
      state.pendingBookmarksView = false;
      state.pendingBookmarkNoteId = null;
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
  updateDraftBadge();
  if (state.authenticated && state.user) {
    renderNotificationsBadge();
    renderDmBadge();
    startNotifPolling();
    await loadUnreadCount();
    loadDmUnreadCount();
  } else {
    resetNotificationsState();
    resetDmState();
  }
}

function resetUserScopedState() {
  state.followingCount = null;
  state.bookmarkFolders = [];
  state.totalBookmarked = 0;
  state.activeFolderId = null;
  state.pagination = createPaginationState();
  state.masonryColHeights = [];
  state.profileSeq += 1;
  state.profileModalOpen = false;
  state.profileUserId = null;
  state.profileData = null;
  state.profileTab = 'posts';
  state.profileNotes = [];
  state.profilePagination = createPaginationState();
  state.profileLoading = false;
  state.profileError = '';
  state.profileFollowInFlight = false;
  state.profileBlockInFlight = false;
  state.profileMutatedFollow = false;
  const profileModal = els.profileModal || $('profile-modal');
  if (profileModal) profileModal.hidden = true;
  resetNotificationsState();
  resetDmState();
  closeMentionAutocomplete();
  closeSearchDropdown();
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
  state.pendingBookmarksView = false;
  state.pendingBookmarkNoteId = null;
  state.pendingFollowUserId = null;
  state.pendingDmOpen = false;
  state.pendingDmPeer = null;
  state.editingNoteId = null;
  state.editUploadedImageIds = new Set();
  state.composeImages = [];
  state.cnComposeOpen = false;
  state.cnRespondOpenId = null;
  state.notes = [];
  state.total = 0;
  resetUserScopedState();
  state.feed = 'discover';
  state.viewMode = 'feed';
  clearComposeFormFields();
  setComposeHeading(false);
  setComposeDraftBar('');
  hideDeleteConfirm();
  hideFolderInlineForm();
  hideBookmarkToast();
  closeLightbox();
  closeBookmarkModal();
  closeCommandPalette({ restoreFocus: false });
  updateViewModeUI();
  renderHeaderAuth();
  renderSearchDropdown();
  updateDraftBadge();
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

/* ---------- Search History & Hot Tags ---------- */
function getSearchHistoryKey() {
  const scope = (state.authenticated && state.user && state.user.id != null)
    ? String(state.user.id)
    : 'guest';
  return `${SEARCH_HISTORY_KEY_PREFIX}${scope}`;
}

function normalizeSearchHistoryList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
    if (out.length >= SEARCH_HISTORY_MAX) break;
  }
  return out;
}

function readSearchHistory() {
  const key = getSearchHistoryKey();
  const storage = getDraftStorage();
  if (storage) {
    try {
      const raw = storage.getItem(key);
      if (raw == null) return memorySearchHistory.has(key) ? memorySearchHistory.get(key).slice() : [];
      const parsed = JSON.parse(raw);
      const list = normalizeSearchHistoryList(parsed);
      memorySearchHistory.set(key, list.slice());
      return list;
    } catch (_) {
      // Fall back to in-memory history.
    }
  }
  return memorySearchHistory.has(key) ? memorySearchHistory.get(key).slice() : [];
}

function writeSearchHistory(list) {
  const key = getSearchHistoryKey();
  const normalized = normalizeSearchHistoryList(list);
  memorySearchHistory.set(key, normalized.slice());
  const storage = getDraftStorage();
  if (storage) {
    try {
      storage.setItem(key, JSON.stringify(normalized));
    } catch (_) {
      // Keep in-memory fallback only.
    }
  }
  return normalized;
}

function recordSearchHistory(rawTerm) {
  const term = String(rawTerm || '').trim();
  if (!term) return;
  const existing = readSearchHistory().filter((item) => item.toLowerCase() !== term.toLowerCase());
  writeSearchHistory([term, ...existing].slice(0, SEARCH_HISTORY_MAX));
  if (state.searchDropdownOpen) renderSearchDropdown();
}

function clearSearchHistory() {
  const key = getSearchHistoryKey();
  memorySearchHistory.delete(key);
  const storage = getDraftStorage();
  if (storage) {
    try {
      storage.removeItem(key);
    } catch (_) {
      // Ignore storage errors.
    }
  }
  renderSearchDropdown();
}

function renderSearchDropdown() {
  const dropdown = els.searchDropdown || $('search-dropdown');
  const historySection = els.searchHistorySection || $('search-history-section');
  const historyList = els.searchHistoryList || $('search-history-list');
  const hotSection = els.hotTagsSection || $('hot-tags-section');
  const hotList = els.hotTagsList || $('hot-tags-list');
  if (!dropdown) return;

  const history = readSearchHistory();
  const hotTags = Array.isArray(state.hotTags) ? state.hotTags : [];

  if (historySection && historyList) {
    historySection.hidden = history.length === 0;
    historyList.innerHTML = history.map((term) =>
      `<button class="search-history-chip" type="button" data-testid="search-history-item" data-query="${escapeAttr(term)}">${safeText(term)}</button>`
    ).join('');
  }

  if (hotSection && hotList) {
    hotSection.hidden = hotTags.length === 0;
    const activeLower = state.activeTag.toLowerCase();
    hotList.innerHTML = hotTags.map((tag) => {
      const name = typeof tag === 'string' ? tag.trim() : String((tag && tag.name) || '').trim();
      if (!name) return '';
      const count = tag && typeof tag === 'object' ? Math.max(0, Number(tag.count) || 0) : 0;
      const active = Boolean(state.activeTag && name.toLowerCase() === activeLower);
      const countHtml = count > 0 ? `<span class="hot-tag-count">${count}</span>` : '';
      return (
        `<button class="hot-tag-item${active ? ' is-active' : ''}" type="button" data-testid="hot-tag-item" data-tag="${escapeAttr(name)}" aria-pressed="${active}">` +
        `#${safeText(name)}${countHtml}</button>`
      );
    }).join('');
  }

  const hasDslHints = Boolean($('search-dsl-hints'));
  const hasContent = history.length > 0 || hotTags.length > 0 || hasDslHints;
  dropdown.hidden = !state.searchDropdownOpen || !hasContent;
}

function openSearchDropdown() {
  state.searchDropdownOpen = true;
  renderSearchDropdown();
}

function closeSearchDropdown() {
  state.searchDropdownOpen = false;
  const dropdown = els.searchDropdown || $('search-dropdown');
  if (dropdown) dropdown.hidden = true;
}

/* ---------- Search, Sort & Tags ---------- */
let searchTimer = null;

function updateSearchClear() {
  els.searchClear.hidden = els.searchInput.value.length === 0;
}

function applySearch(raw, { recordHistory = false, force = false } = {}) {
  const query = String(raw || '').trim();
  if (recordHistory && query) {
    recordSearchHistory(query);
  }
  if (!force && query === state.searchQuery) return;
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
  const discoverBtn = els.feedDiscoverBtn || $('feed-discover-btn');
  const followingBtn = els.feedFollowingBtn || $('feed-following-btn');
  const bookmarksBtn = $('view-bookmarks-btn');
  const forYou = $('sort-for-you');
  const latest = $('sort-latest');
  const popular = $('sort-popular');
  const inDiscover = state.feed === 'discover';
  const inFollowing = state.feed === 'following';
  const inBookmarks = state.feed === 'bookmarks';
  const isForYou = !inBookmarks && state.sort === 'for_you';
  const isLatest = !inBookmarks && state.sort === 'latest';
  const isPopular = !inBookmarks && state.sort === 'popular';

  if (discoverBtn) {
    discoverBtn.classList.toggle('is-active', inDiscover);
    discoverBtn.setAttribute('aria-pressed', String(inDiscover));
  }
  if (followingBtn) {
    followingBtn.classList.toggle('is-active', inFollowing);
    followingBtn.setAttribute('aria-pressed', String(inFollowing));
  }
  if (bookmarksBtn) {
    bookmarksBtn.classList.toggle('is-active', inBookmarks);
    bookmarksBtn.setAttribute('aria-pressed', String(inBookmarks));
  }
  if (forYou) {
    forYou.classList.toggle('is-active', isForYou);
    forYou.classList.toggle('active', isForYou);
    forYou.setAttribute('aria-pressed', String(isForYou));
  }
  if (latest) {
    latest.classList.toggle('is-active', isLatest);
    latest.classList.toggle('active', isLatest);
    latest.setAttribute('aria-pressed', String(isLatest));
  }
  if (popular) {
    popular.classList.toggle('is-active', isPopular);
    popular.classList.toggle('active', isPopular);
    popular.setAttribute('aria-pressed', String(isPopular));
  }
}

function updateViewModeUI() {
  const inBookmarks = state.feed === 'bookmarks';
  state.viewMode = inBookmarks ? 'bookmarks' : 'feed';
  const sortTabs = els.sortTabs || $('sort-tabs');
  if (sortTabs) sortTabs.hidden = inBookmarks;
  if (els.bookmarkFolderBar) els.bookmarkFolderBar.hidden = !inBookmarks;
  if (els.tagBar) els.tagBar.hidden = inBookmarks;
  renderSortTabs();
  syncAllTabIndicators();
}

function setSort(sort) {
  if (state.feed === 'bookmarks') {
    state.feed = 'discover';
    state.viewMode = 'feed';
    state.sort = sort;
    hideFolderInlineForm();
    updateViewModeUI();
    loadNotes();
    return;
  }
  if (state.sort === sort) return;
  state.sort = sort;
  renderSortTabs();
  syncAllTabIndicators();
  loadNotes();
}

function switchToFeedView() {
  state.feed = 'discover';
  state.viewMode = 'feed';
  hideFolderInlineForm();
  updateViewModeUI();
  loadNotes();
}

function switchToFollowingView() {
  state.feed = 'following';
  state.viewMode = 'feed';
  hideFolderInlineForm();
  updateViewModeUI();
  loadNotes();
}

async function switchToBookmarksView() {
  if (!state.authenticated) {
    state.pendingCompose = false;
    state.pendingDetailNoteId = null;
    state.pendingBookmarkNoteId = null;
    state.pendingFollowUserId = null;
    state.pendingBookmarksView = true;
    openAuthModal('请先登录后再查看我的收藏');
    return;
  }
  state.feed = 'bookmarks';
  state.viewMode = 'bookmarks';
  hideFolderInlineForm();
  updateViewModeUI();
  renderBookmarkFolderBar();
  await Promise.all([loadBookmarkFolders(), loadNotes()]);
}

/* ---------- Bookmark Folders Bar ---------- */
function setFolderInlineError(message) {
  const el = $('folder-inline-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function showFolderInlineForm() {
  const form = $('folder-inline-form');
  const input = $('folder-inline-input');
  if (!form) return;
  form.hidden = false;
  setFolderInlineError('');
  if (input) {
    input.value = '';
    if (typeof input.focus === 'function') input.focus();
  }
}

function hideFolderInlineForm() {
  const form = $('folder-inline-form');
  const input = $('folder-inline-input');
  if (form) form.hidden = true;
  if (input) input.value = '';
  setFolderInlineError('');
}

function renderBookmarkFolderBar() {
  const container = els.bookmarkFolderChips;
  if (!container) return;
  const allActive = state.activeFolderId === null;
  let html =
    `<button class="folder-chip${allActive ? ' is-active' : ''}" type="button" data-testid="bookmark-folder-chip-all" data-folder-id="" aria-pressed="${allActive}">` +
    `全部收藏 <span class="folder-chip-count">${normalizeBookmarkCount(state.totalBookmarked)}</span></button>`;

  (state.bookmarkFolders || []).forEach((folder) => {
    const id = Number(folder.id);
    const active = state.activeFolderId !== null && Number(state.activeFolderId) === id;
    const count = normalizeBookmarkCount(folder.noteCount);
    const deleteBtn = folder.isDefault
      ? ''
      : `<button class="folder-chip-delete" type="button" data-testid="delete-folder-btn" data-folder-id="${escapeAttr(id)}" aria-label="删除收藏夹">×</button>`;
    html +=
      `<span class="folder-chip-wrap${active ? ' is-active' : ''}">` +
      `<button class="folder-chip${active ? ' is-active' : ''}" type="button" data-testid="bookmark-folder-chip" data-folder-id="${escapeAttr(id)}" aria-pressed="${active}">` +
      `${safeText(folder.name)} <span class="folder-chip-count">${count}</span></button>` +
      deleteBtn +
      '</span>';
  });

  html += '<button class="folder-new-btn" type="button" id="new-folder-btn" data-testid="new-folder-btn">+ 新建收藏夹</button>';
  container.innerHTML = html;
}

async function loadBookmarkFolders() {
  if (!state.authenticated) return { ok: false, status: 401 };
  let result;
  try {
    result = await api('/api/bookmarks/folders');
  } catch (_) {
    return { ok: false, status: 0 };
  }
  if (!result.ok) {
    if (result.status === 401) {
      state.authenticated = false;
      state.user = null;
      renderHeaderAuth();
      state.pendingBookmarksView = true;
      state.viewMode = 'feed';
      updateViewModeUI();
      closeBookmarkModal();
      openAuthModal('请先登录后再查看我的收藏');
    }
    return result;
  }
  state.bookmarkFolders = Array.isArray(result.data.folders) ? result.data.folders : [];
  state.totalBookmarked = normalizeBookmarkCount(result.data.totalBookmarked);
  if (
    state.activeFolderId !== null &&
    !state.bookmarkFolders.some((f) => Number(f.id) === Number(state.activeFolderId))
  ) {
    state.activeFolderId = null;
  }
  renderBookmarkFolderBar();
  if (state.bookmarkModalNoteId !== null) {
    renderBookmarkModalFolders(false);
  }
  return result;
}

async function submitInlineFolder(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const input = $('folder-inline-input');
  const submitBtn = $('folder-inline-submit');
  const name = input ? input.value.trim() : '';
  if (!name) {
    setFolderInlineError('请输入收藏夹名称');
    if (input && typeof input.focus === 'function') input.focus();
    return;
  }
  if (name.length > 30) {
    setFolderInlineError('收藏夹名称最多 30 个字符');
    return;
  }
  setFolderInlineError('');
  if (submitBtn) submitBtn.disabled = true;
  try {
    const result = await api('/api/bookmarks/folders', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    if (!result.ok) {
      if (result.status === 401) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        openAuthModal('请先登录后再查看我的收藏');
        return;
      }
      setFolderInlineError(formatServerError(result.data, '创建收藏夹失败'));
      return;
    }
    if (result.data && result.data.folder) {
      state.bookmarkFolders = [...state.bookmarkFolders, result.data.folder];
    }
    hideFolderInlineForm();
    renderBookmarkFolderBar();
  } catch (_) {
    setFolderInlineError('网络请求失败，请稍后重试');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function deleteBookmarkFolder(folderId) {
  const targetId = Number(folderId);
  if (!Number.isInteger(targetId) || targetId <= 0) return;
  try {
    const result = await api(`/api/bookmarks/folders/${encodeURIComponent(targetId)}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      if (result.status === 401) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        openAuthModal('请先登录后再查看我的收藏');
        return;
      }
      showBookmarkToast(formatServerError(result.data, '删除收藏夹失败'));
      return;
    }
    state.bookmarkFolders = state.bookmarkFolders.filter((f) => Number(f.id) !== targetId);
    if (state.activeFolderId !== null && Number(state.activeFolderId) === targetId) {
      state.activeFolderId = null;
    }
    renderBookmarkFolderBar();
    await Promise.all([loadBookmarkFolders(), loadNotes()]);
    showBookmarkToast('已删除收藏夹');
  } catch (_) {
    showBookmarkToast('网络请求失败，请稍后重试');
  }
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
      if (Array.isArray(data.hotTags)) {
        state.hotTags = data.hotTags.filter((t) => t && Number(t.count) > 0).slice(0, 10);
      } else if (Array.isArray(data.tags)) {
        state.hotTags = data.tags
          .filter((t) => t && Number(t.count) > 0)
          .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0) || String(a.name).localeCompare(String(b.name)))
          .slice(0, 10);
      }
    }
  } catch (_) {
    // Keep fallback tag lists.
  }
  renderTagBar();
  if (state.searchDropdownOpen) renderSearchDropdown();
}

/* ---------- Notes Feed & Pagination ---------- */
function renderPagination() {
  const wrap = els.feedPagination || $('feed-pagination');
  const loadMoreBtn = els.loadMoreBtn || $('load-more-btn');
  const endHint = els.feedEndHint || $('feed-end-hint');
  if (!wrap) return;

  const isGuestFollowing = state.feed === 'following' && !state.authenticated;
  if (isGuestFollowing || state.notes.length === 0) {
    wrap.hidden = true;
    if (loadMoreBtn) loadMoreBtn.hidden = true;
    if (endHint) endHint.hidden = true;
    return;
  }

  wrap.hidden = false;
  const hasMore = Boolean(state.pagination.hasMore);
  const loadingMore = Boolean(state.pagination.loadingMore);
  if (loadMoreBtn) {
    loadMoreBtn.hidden = !hasMore;
    loadMoreBtn.disabled = loadingMore;
    loadMoreBtn.textContent = loadingMore ? '加载中...' : '加载更多';
  }
  if (endHint) {
    endHint.hidden = hasMore || state.notes.length === 0;
  }
}

function updateFeedMetaText() {
  if (!els.feedMeta) return;
  if (state.feed === 'bookmarks') {
    const activeFolder = state.activeFolderId !== null
      ? state.bookmarkFolders.find((f) => Number(f.id) === Number(state.activeFolderId))
      : null;
    const scopeLabel = activeFolder ? activeFolder.name : '全部收藏';
    els.feedMeta.textContent = `${state.total} 篇收藏 · ${scopeLabel}`;
  } else if (state.feed === 'following') {
    if (!state.authenticated) {
      els.feedMeta.textContent = '关注动态';
    } else {
      const sortLabel = state.sort === 'for_you' ? '为你推荐' : (state.sort === 'popular' ? '热门' : '最新');
      els.feedMeta.textContent = `${state.total} 篇关注动态 · ${sortLabel}`;
    }
  } else {
    const sortLabel = state.sort === 'for_you' ? '为你推荐' : (state.sort === 'popular' ? '热门' : '最新');
    els.feedMeta.textContent = `${state.total} 篇笔记 · ${sortLabel}`;
  }
}

async function loadNotes({ append = false } = {}) {
  const inBookmarks = state.feed === 'bookmarks';
  const inFollowing = state.feed === 'following';

  if (inFollowing && !state.authenticated) {
    state.loadSeq += 1;
    state.notes = [];
    state.total = 0;
    state.followingCount = null;
    state.pagination = createPaginationState();
    renderNotes();
    return;
  }

  if (append) {
    if (state.pagination.loadingMore || !state.pagination.hasMore || state.pagination.nextOffset == null) {
      return;
    }
    state.pagination.loadingMore = true;
    renderPagination();
  }

  const seq = append ? state.loadSeq : ++state.loadSeq;
  const offset = append ? Number(state.pagination.nextOffset) || 0 : 0;
  const limit = state.pagination.limit || FEED_PAGE_SIZE;
  const params = new URLSearchParams();
  let endpoint;

  if (inBookmarks) {
    if (state.activeFolderId !== null) params.set('folderId', String(state.activeFolderId));
    if (state.searchQuery) params.set('q', state.searchQuery);
    if (append) {
      params.set('limit', String(limit));
      params.set('offset', String(offset));
    }
    const qs = params.toString();
    endpoint = qs ? `/api/bookmarks?${qs}` : '/api/bookmarks';
  } else {
    params.set('sort', state.sort);
    params.set('feed', inFollowing ? 'following' : 'discover');
    if (state.activeTag) params.set('tag', state.activeTag);
    if (state.searchQuery) params.set('q', state.searchQuery);
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    endpoint = `/api/notes?${params.toString()}`;
  }

  let result;
  try {
    result = await api(endpoint);
  } catch (_) {
    if (seq !== state.loadSeq) return;
    if (append) {
      state.pagination.loadingMore = false;
      renderPagination();
      showBookmarkToast('加载更多失败，请稍后重试');
    } else {
      state.pagination = createPaginationState();
      renderErrorState(inBookmarks ? '加载收藏失败，请刷新页面重试' : '加载笔记失败，请刷新页面重试');
    }
    return;
  }
  if (seq !== state.loadSeq) return;

  if (!result.ok) {
    if (append) {
      state.pagination.loadingMore = false;
      renderPagination();
      showBookmarkToast(formatServerError(result.data, '加载更多失败'));
      return;
    }
    if (inBookmarks && result.status === 401) {
      state.authenticated = false;
      state.user = null;
      state.feed = 'discover';
      state.viewMode = 'feed';
      state.pendingBookmarksView = true;
      state.pagination = createPaginationState();
      renderHeaderAuth();
      updateViewModeUI();
      openAuthModal('请先登录后再查看我的收藏');
      return;
    }
    if (inFollowing && result.status === 401) {
      state.authenticated = false;
      state.user = null;
      state.notes = [];
      state.total = 0;
      state.followingCount = null;
      state.pagination = createPaginationState();
      renderHeaderAuth();
      renderNotes();
      return;
    }
    state.pagination = createPaginationState();
    renderErrorState(result.data && result.data.error ? result.data.error : (inBookmarks ? '加载收藏失败' : '加载笔记失败'));
    return;
  }

  const incoming = Array.isArray(result.data.notes) ? result.data.notes : [];
  const nextTotal = typeof result.data.total === 'number' ? result.data.total : incoming.length;
  const hasMore = Boolean(result.data.hasMore);
  const nextOffset = result.data.nextOffset != null ? Number(result.data.nextOffset) : null;
  if (typeof result.data.followingCount === 'number') {
    state.followingCount = result.data.followingCount;
  } else if (!inFollowing) {
    state.followingCount = null;
  }

  if (append) {
    const existingIds = new Set(state.notes.map((n) => String(n.id)));
    const uniqueNew = incoming.filter((n) => n && !existingIds.has(String(n.id)));
    state.notes = [...state.notes, ...uniqueNew];
    state.total = nextTotal;
    state.pagination = {
      limit: Number(result.data.limit) || limit,
      offset,
      total: nextTotal,
      hasMore,
      nextOffset,
      loadingMore: false,
    };
    updateFeedMetaText();
    if (uniqueNew.length > 0) {
      appendNotesToMasonry(uniqueNew);
    }
    renderPagination();
    return;
  }

  state.notes = incoming;
  state.total = nextTotal;
  state.pagination = {
    limit: Number(result.data.limit) || limit,
    offset: Number(result.data.offset) || 0,
    total: nextTotal,
    hasMore,
    nextOffset,
    loadingMore: false,
  };
  renderNotes();
}

/* ---------- Masonry Layout ---------- */
function getMasonryColumnCount() {
  const width = Number(typeof window !== 'undefined' && window ? window.innerWidth : 0) || 1280;
  if (width >= 1024) return 4;
  if (width >= 640) return 3;
  return 2;
}

function estimateCardHeight(note) {
  const images = normalizeNoteImages(note);
  if (images.length > 0) {
    const cover = images[0];
    const ratio = cover.width > 0 ? cover.height / cover.width : 0.75;
    const clampedRatio = Math.max(0.5, Math.min(1.65, ratio));
    return clampedRatio + 0.36;
  }
  const titleLen = String((note && note.title) || '').length;
  const summaryLen = extractPlainSummary((note && (note.summary || note.content)) || '').length;
  if (summaryLen > 90 || titleLen > 28) return 1.15;
  if (summaryLen > 40 || titleLen > 16) return 1.05;
  return 0.95;
}

function distributeMasonryColumns(notes, colCount) {
  const count = Math.max(1, Number(colCount) || 1);
  const columns = Array.from({ length: count }, () => []);
  const heights = Array.from({ length: count }, () => 0);
  notes.forEach((note) => {
    let minIdx = 0;
    for (let i = 1; i < count; i += 1) {
      if (heights[i] < heights[minIdx]) minIdx = i;
    }
    columns[minIdx].push(note);
    heights[minIdx] += estimateCardHeight(note);
  });
  return { columns, heights };
}

function appendNotesToMasonry(newNotes) {
  if (!Array.isArray(newNotes) || newNotes.length === 0) return;
  const colEls = Array.from(els.notesGrid.querySelectorAll('[data-testid="masonry-col"]'));
  const colCount = getMasonryColumnCount();
  const canAppend =
    colEls.length > 0 &&
    colEls.length === colCount &&
    colEls.length === state.lastMasonryCols &&
    state.masonryColHeights.length === colEls.length &&
    colEls.every((el) => typeof el.insertAdjacentHTML === 'function');

  if (!canAppend) {
    renderNotes();
    return;
  }

  newNotes.forEach((note) => {
    let minIdx = 0;
    for (let i = 1; i < state.masonryColHeights.length; i += 1) {
      if (state.masonryColHeights[i] < state.masonryColHeights[minIdx]) minIdx = i;
    }
    colEls[minIdx].insertAdjacentHTML('beforeend', renderCard(note));
    state.masonryColHeights[minIdx] += estimateCardHeight(note);
  });
}

function renderErrorState(message) {
  els.feedMeta.textContent = '';
  els.notesGrid.classList.add('is-empty');
  state.masonryColHeights = [];
  els.notesGrid.innerHTML =
    '<div class="empty-state" data-testid="empty-state">' +
    '<div class="empty-mark">ERROR</div>' +
    `<p class="empty-title">${safeText(message)}</p>` +
    '<p class="empty-desc">请稍后重试。</p>' +
    '<button class="btn btn-outline" type="button" id="reset-filters-btn" data-testid="reset-filters-btn">清除筛选 / 重置搜索</button>' +
    '</div>';
  const resetBtn = $('reset-filters-btn');
  if (resetBtn) resetBtn.addEventListener('click', resetFilters);
  renderPagination();
}

function renderEmptyState() {
  if (state.feed === 'following') {
    if (!state.authenticated) {
      return (
        '<div class="empty-state" data-testid="empty-state">' +
        '<div class="empty-mark">FOLLOWING</div>' +
        '<h2 class="empty-title">登录后查看你关注的作者动态</h2>' +
        '<p class="empty-desc">登录后即可浏览已关注作者的最新笔记与热门内容。</p>' +
        '<button class="btn btn-primary" type="button" id="following-login-btn" data-testid="following-login-btn">登录 / 注册</button>' +
        '</div>'
      );
    }
    if (state.searchQuery || state.activeTag) {
      return (
        '<div class="empty-state" data-testid="empty-state">' +
        '<div class="empty-mark">NO RESULTS</div>' +
        '<h2 class="empty-title">未找到匹配的关注动态</h2>' +
        '<p class="empty-desc">试试调整搜索关键词或标签筛选。</p>' +
        '<button class="btn btn-outline" type="button" id="reset-filters-btn" data-testid="reset-filters-btn">清除筛选 / 重置搜索</button>' +
        '</div>'
      );
    }
    if (state.followingCount === 0) {
      return (
        '<div class="empty-state" data-testid="empty-state">' +
        '<div class="empty-mark">FOLLOWING</div>' +
        '<h2 class="empty-title">还没有关注任何作者</h2>' +
        '<p class="empty-desc">在笔记卡片或详情页点击作者名，即可访问主页并关注。</p>' +
        '<button class="btn btn-outline" type="button" id="following-discover-btn" data-testid="following-discover-btn">去发现页看看</button>' +
        '</div>'
      );
    }
    return (
      '<div class="empty-state" data-testid="empty-state">' +
      '<div class="empty-mark">FOLLOWING</div>' +
      '<h2 class="empty-title">关注的作者暂未发布笔记</h2>' +
      '<p class="empty-desc">稍后再来看看，或前往发现页浏览更多内容。</p>' +
      '<button class="btn btn-outline" type="button" id="following-discover-btn" data-testid="following-discover-btn">去发现页看看</button>' +
      '</div>'
    );
  }
  if (state.feed === 'bookmarks') {
    let title = '还没有收藏的笔记';
    let desc = '发现值得保存的技术笔记时，点击书签图标即可收藏。';
    if (state.searchQuery) {
      title = `没有找到与「${state.searchQuery}」相关的收藏`;
      desc = '试试其他关键词，或返回浏览全部笔记。';
    } else if (state.activeFolderId !== null) {
      title = '该收藏夹暂无笔记';
      desc = '在笔记卡片或详情页点击收藏图标，将其归入此收藏夹。';
    }
    return (
      '<div class="empty-state" data-testid="empty-state">' +
      '<div class="empty-mark">BOOKMARKS</div>' +
      `<h2 class="empty-title">${safeText(title)}</h2>` +
      `<p class="empty-desc">${safeText(desc)}</p>` +
      '<button class="btn btn-outline" type="button" id="browse-all-notes-btn" data-testid="browse-all-notes-btn">浏览全部笔记</button>' +
      '</div>'
    );
  }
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

function renderQuotedNoteCard(quotedNote) {
  if (!quotedNote || typeof quotedNote !== 'object') return '';
  if (quotedNote.deleted) {
    const tombstone = safeText(quotedNote.tombstoneText || '原笔记已被作者删除');
    return (
      '<div class="quoted-note-card is-tombstone" data-testid="quoted-note-tombstone" aria-disabled="true">' +
      '<span class="quoted-note-header"><span class="quoted-note-kicker">引用</span></span>' +
      `<p class="quoted-note-tombstone-text">${tombstone}</p>` +
      '</div>'
    );
  }
  const qAuthor = safeText(quotedNote.authorUsername || '');
  const qTitle = safeText(quotedNote.title || '');
  const qSummary = safeText(extractPlainSummary(quotedNote.summary || quotedNote.content || ''));
  return (
    `<button type="button" class="quoted-note-card" data-testid="quoted-note-card" data-quoted-note-id="${escapeAttr(quotedNote.id)}" aria-label="查看引用笔记：${escapeAttr(quotedNote.title || '')}">` +
    '<span class="quoted-note-header">' +
    '<span class="quoted-note-kicker">引用</span>' +
    (qAuthor ? `<span class="quoted-note-author">@${qAuthor}</span>` : '') +
    '</span>' +
    `<span class="quoted-note-title">${qTitle}</span>` +
    (qSummary ? `<span class="quoted-note-summary">${qSummary}</span>` : '') +
    '</button>'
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

  const recommendReasonRaw = String(note.recommendReason || note.recommend_reason || '').trim();
  const showRecommend = state.sort === 'for_you' && state.feed !== 'bookmarks' && Boolean(recommendReasonRaw);
  const threadCount = Math.max(0, Number(note.threadCount) || 0);
  const publishedCnCount = Math.max(
    0,
    Number(note.communityNoteSummary && note.communityNoteSummary.publishedCount) || 0
  );
  const metaBadges = [];
  if (showRecommend) {
    metaBadges.push(`<span class="note-meta-pill note-recommend-badge" data-testid="recommend-reason">${safeText(recommendReasonRaw)}</span>`);
  }
  if (threadCount > 1) {
    metaBadges.push(`<span class="note-meta-pill note-thread-badge" data-testid="thread-badge">Thread · ${threadCount} 篇</span>`);
  }
  if (publishedCnCount > 0) {
    const cnLabel = publishedCnCount > 1 ? `社区勘误 · ${publishedCnCount}` : '社区勘误';
    metaBadges.push(`<span class="note-meta-pill note-cn-badge" data-testid="community-note-badge">${safeText(cnLabel)}</span>`);
  }
  const metaBadgesHtml = metaBadges.length > 0
    ? `<div class="note-card-meta-badges">${metaBadges.join('')}</div>`
    : '';
  const quotedHtml = note.quotedNote ? renderQuotedNoteCard(note.quotedNote) : '';
  const pollHtml = renderPollCardHtml(note.id, note.poll, { compact: true });

  const images = normalizeNoteImages(note);
  const hasImages = images.length > 0;
  const liked = Boolean(note.liked);
  const bookmarked = Boolean(note.bookmarked);
  const summaryRaw = extractPlainSummary(note.summary || note.content || '');
  const summary = safeText(summaryRaw);
  const readingTime = safeText(getNoteReadingTimeText(note));
  const count = Math.max(0, Number(note.likeCount) || 0);
  const bookmarkCount = normalizeBookmarkCount(note.bookmarkCount);
  const commentCount = normalizeCommentCount(note.commentCount);

  let coverHtml = '';
  let titleHtml = '';
  if (hasImages) {
    const cover = images[0];
    const w = Math.max(1, Number(cover.width) || 4);
    const h = Math.max(1, Number(cover.height) || 3);
    const multiBadge = images.length > 1
      ? `<span class="note-multi-badge" data-testid="note-multi-image-badge">1/${images.length}</span>`
      : '';
    coverHtml =
      `<div class="note-cover-wrap" style="aspect-ratio: ${w}/${h};">` +
      `<img class="note-cover-img" src="${escapeAttr(cover.url)}" width="${w}" height="${h}" loading="lazy" alt="${escapeAttr(note.title)}">` +
      multiBadge +
      '</div>';
    titleHtml = `<h2 class="note-card-title">${safeText(note.title)}</h2>`;
  } else {
    const primaryTag = orderedTags.length > 0 ? orderedTags[0] : '';
    const kicker = primaryTag ? `BLACKNOTE / ${primaryTag}` : 'BLACKNOTE / NOTE';
    const numericId = Math.abs(Number(note.id) || 0);
    const isDark = numericId % 4 === 2;
    const isTall = summaryRaw.length > 80;
    const excerptHtml = summary
      ? `<p class="note-text-cover-excerpt">${summary}</p>`
      : '';
    coverHtml =
      `<div class="note-text-cover${isDark ? ' is-dark' : ''}${isTall ? ' is-tall' : ''}" data-testid="note-text-cover">` +
      `<span class="note-text-cover-kicker">${safeText(kicker)}</span>` +
      `<h2 class="note-text-cover-title">${safeText(note.title)}</h2>` +
      excerptHtml +
      '</div>';
  }

  return (
    `<article class="note-card${hasImages ? ' has-image' : ' is-text-only'}" data-testid="note-card" data-note-id="${escapeAttr(note.id)}" tabindex="0" aria-label="查看笔记：${escapeAttr(note.title)}">` +
    coverHtml +
    '<div class="note-card-body">' +
    metaBadgesHtml +
    titleHtml +
    quotedHtml +
    pollHtml +
    `<div class="note-card-tags">${tagsHtml}</div>` +
    '<div class="note-card-footer">' +
    '<div class="card-byline">' +
    `<button class="card-author card-author-btn" type="button" data-testid="card-author-btn" data-author-id="${escapeAttr(note.authorId != null ? note.authorId : '')}" aria-label="查看作者 @${escapeAttr(note.authorUsername)} 的主页">@${safeText(note.authorUsername)}</button>` +
    '<span class="meta-dot" aria-hidden="true">·</span>' +
    `<time class="card-time note-date">${formatTime(note.createdAt)}</time>` +
    '<span class="meta-dot" aria-hidden="true">·</span>' +
    `<span class="card-reading-time" data-testid="card-reading-time">${readingTime}</span>` +
    '</div>' +
    '<div class="card-footer-actions">' +
    `<span class="card-comment-meta" aria-label="评论数 ${commentCount}">${commentSvg()}<span class="comment-count" data-testid="card-comment-count">${commentCount}</span></span>` +
    `<button class="like-btn" type="button" data-testid="card-like-btn" aria-pressed="${liked}" aria-label="${liked ? '取消点赞' : '点赞'}">` +
    `${heartSvg()}<span class="like-count">${count}</span>` +
    '</button>' +
    `<button class="bookmark-btn${bookmarked ? ' is-bookmarked' : ''}" type="button" data-testid="bookmark-btn" data-note-id="${escapeAttr(note.id)}" aria-pressed="${bookmarked}" aria-label="${bookmarked ? '取消收藏' : '收藏笔记'}">` +
    `${bookmarkSvg()}<span class="bookmark-count">${bookmarkCount}</span>` +
    '</button>' +
    `<button class="bookmark-folder-trigger" type="button" data-testid="bookmark-folder-trigger" data-note-id="${escapeAttr(note.id)}" aria-label="选择收藏夹" title="选择收藏夹">${folderTriggerSvg()}</button>` +
    '</div>' +
    '</div>' +
    '</div>' +
    '</article>'
  );
}

function renderNotes() {
  updateFeedMetaText();
  if (state.notes.length === 0) {
    els.notesGrid.classList.add('is-empty');
    state.lastMasonryCols = 0;
    state.masonryColHeights = [];
    els.notesGrid.innerHTML = renderEmptyState();
    const loginBtn = $('following-login-btn');
    if (loginBtn) {
      loginBtn.addEventListener('click', () => {
        state.pendingCompose = false;
        state.pendingDetailNoteId = null;
        state.pendingBookmarksView = false;
        state.pendingBookmarkNoteId = null;
        state.pendingFollowUserId = null;
        openAuthModal('请先登录后查看关注动态');
      });
    }
    const discoverBtn = $('following-discover-btn');
    if (discoverBtn) discoverBtn.addEventListener('click', switchToFeedView);
    const browseBtn = $('browse-all-notes-btn');
    if (browseBtn) browseBtn.addEventListener('click', switchToFeedView);
    const resetBtn = $('reset-filters-btn');
    if (resetBtn) resetBtn.addEventListener('click', resetFilters);
    renderPagination();
    return;
  }
  els.notesGrid.classList.remove('is-empty');
  const colCount = getMasonryColumnCount();
  state.lastMasonryCols = colCount;
  const { columns, heights } = distributeMasonryColumns(state.notes, colCount);
  state.masonryColHeights = heights;
  els.notesGrid.innerHTML = columns.map((colNotes, idx) =>
    `<div class="masonry-col" data-testid="masonry-col" data-masonry-col="${idx}">${colNotes.map(renderCard).join('')}</div>`
  ).join('');
  renderPagination();
}

function resetFilters() {
  state.feed = 'discover';
  state.viewMode = 'feed';
  state.activeFolderId = null;
  state.activeTag = '';
  state.searchQuery = '';
  els.searchInput.value = '';
  hideFolderInlineForm();
  closeSearchDropdown();
  updateSearchClear();
  updateViewModeUI();
  renderTagBar();
  loadNotes();
}

/* ---------- Theme Controller ---------- */
function readSavedTheme() {
  const storage = getDraftStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch (_) {
    return null;
  }
  return null;
}

function getSystemPreferredTheme() {
  try {
    if (typeof window !== 'undefined' && window && typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      if (mql && mql.matches) return 'dark';
    }
  } catch (_) {
    // Fall back to light theme.
  }
  return 'light';
}

function resolveInitialTheme() {
  return readSavedTheme() || getSystemPreferredTheme();
}

function applyTheme(theme, { persist = false } = {}) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  state.theme = normalized;

  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    if (typeof root.setAttribute === 'function') {
      root.setAttribute('data-theme', normalized);
    }
    if (root.style) {
      root.style.colorScheme = normalized;
    }
  }

  const toggleBtn = $('theme-toggle-btn');
  if (toggleBtn && typeof toggleBtn.setAttribute === 'function') {
    const isDark = normalized === 'dark';
    toggleBtn.setAttribute('aria-pressed', String(isDark));
    toggleBtn.setAttribute('aria-label', isDark ? '切换到纸白主题' : '切换到墨黑主题');
  }
  const toggleLabel = $('theme-toggle-label');
  if (toggleLabel) {
    toggleLabel.textContent = normalized === 'dark' ? '纸白' : '墨黑';
  }

  if (persist) {
    const storage = getDraftStorage();
    if (storage) {
      try {
        storage.setItem(THEME_STORAGE_KEY, normalized);
      } catch (_) {
        // Ignore storage errors.
      }
    }
  }
}

let systemThemeBound = false;

function bindSystemThemeListener() {
  if (systemThemeBound) return;
  try {
    if (typeof window !== 'undefined' && window && typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      if (mql && typeof mql.addEventListener === 'function') {
        systemThemeBound = true;
        mql.addEventListener('change', (e) => {
          if (readSavedTheme() !== null) return;
          applyTheme(e && e.matches ? 'dark' : 'light', { persist: false });
        });
      }
    }
  } catch (_) {
    // Ignore matchMedia listener errors.
  }
}

/* ---------- Wave 1: Motion & Micro-interaction Engine ---------- */
const MOTION_FALLBACK_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const MOTION_FALLBACK_OPEN_MS = 320;
const MOTION_FALLBACK_CLOSE_MS = 260;
const MOTION_FALLBACK_SOFT_OPEN_MS = 220;
const MOTION_FALLBACK_SOFT_CLOSE_MS = 180;
const MOTION_FALLBACK_PULSE_MS = 250;
const MOTION_FALLBACK_MIN_SCALE = 0.12;
const MOTION_FALLBACK_MAX_SCALE = 2.5;
const MOTION_FALLBACK_MARGIN_PX = 120;

let motionMod = null;
let motionModPromise = null;
let lastDetailTriggerEl = null;
let carouselSlideTimer = null;
let tabResizeRafId = null;
const microPulseTimers = new WeakMap();

function getMotionSync() {
  if (motionMod) return motionMod;
  if (typeof globalThis !== 'undefined' && globalThis.__blacknoteMotion) {
    motionMod = globalThis.__blacknoteMotion;
    return motionMod;
  }
  return null;
}

function ensureMotionModule() {
  const cached = getMotionSync();
  if (cached) return Promise.resolve(cached);
  if (!motionModPromise) {
    motionModPromise = import('/shared/motion.js')
      .then((mod) => {
        motionMod = mod;
        return mod;
      })
      .catch(() => {
        motionModPromise = null;
        return null;
      });
  }
  return motionModPromise;
}

function getMotionConstants() {
  const mod = getMotionSync();
  return {
    easing: (mod && typeof mod.FLIP_EASING === 'string') ? mod.FLIP_EASING : MOTION_FALLBACK_EASING,
    openMs: (mod && Number.isFinite(mod.FLIP_OPEN_DURATION_MS)) ? mod.FLIP_OPEN_DURATION_MS : MOTION_FALLBACK_OPEN_MS,
    closeMs: (mod && Number.isFinite(mod.FLIP_CLOSE_DURATION_MS)) ? mod.FLIP_CLOSE_DURATION_MS : MOTION_FALLBACK_CLOSE_MS,
    softOpenMs: (mod && Number.isFinite(mod.FALLBACK_OPEN_DURATION_MS)) ? mod.FALLBACK_OPEN_DURATION_MS : MOTION_FALLBACK_SOFT_OPEN_MS,
    softCloseMs: (mod && Number.isFinite(mod.FALLBACK_CLOSE_DURATION_MS)) ? mod.FALLBACK_CLOSE_DURATION_MS : MOTION_FALLBACK_SOFT_CLOSE_MS,
    pulseMs: (mod && Number.isFinite(mod.MICRO_PULSE_DURATION_MS)) ? mod.MICRO_PULSE_DURATION_MS : MOTION_FALLBACK_PULSE_MS,
    minScale: (mod && Number.isFinite(mod.FLIP_MIN_SCALE)) ? mod.FLIP_MIN_SCALE : MOTION_FALLBACK_MIN_SCALE,
    maxScale: (mod && Number.isFinite(mod.FLIP_MAX_SCALE)) ? mod.FLIP_MAX_SCALE : MOTION_FALLBACK_MAX_SCALE,
    marginPx: (mod && Number.isFinite(mod.VIEWPORT_MARGIN_PX)) ? mod.VIEWPORT_MARGIN_PX : MOTION_FALLBACK_MARGIN_PX,
  };
}

function isValidRectSafe(rect) {
  const mod = getMotionSync();
  if (mod && typeof mod.isValidRect === 'function') {
    return mod.isValidRect(rect);
  }
  return Boolean(
    rect &&
    typeof rect === 'object' &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function isRectNearViewportSafe(rect, viewport, margin) {
  const mod = getMotionSync();
  const safeMargin = Number.isFinite(margin) ? margin : getMotionConstants().marginPx;
  if (mod && typeof mod.isRectNearViewport === 'function') {
    return mod.isRectNearViewport(rect, viewport, safeMargin);
  }
  if (!isValidRectSafe(rect) || !viewport || !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) {
    return false;
  }
  return (
    rect.left + rect.width >= -safeMargin &&
    rect.left <= viewport.width + safeMargin &&
    rect.top + rect.height >= -safeMargin &&
    rect.top <= viewport.height + safeMargin
  );
}

function computeFlipTransformSafe(fromRect, toRect) {
  const mod = getMotionSync();
  const constants = getMotionConstants();
  if (mod && typeof mod.computeFlipTransform === 'function') {
    return mod.computeFlipTransform(fromRect, toRect, {
      minScale: constants.minScale,
      maxScale: constants.maxScale,
    });
  }
  if (!isValidRectSafe(fromRect) || !isValidRectSafe(toRect)) {
    return { valid: false, dx: 0, dy: 0, scaleX: 1, scaleY: 1, origin: 'center center', transform: '' };
  }
  const dx = (fromRect.left + fromRect.width / 2) - (toRect.left + toRect.width / 2);
  const dy = (fromRect.top + fromRect.height / 2) - (toRect.top + toRect.height / 2);
  const scaleX = Math.min(constants.maxScale, Math.max(constants.minScale, fromRect.width / toRect.width));
  const scaleY = Math.min(constants.maxScale, Math.max(constants.minScale, fromRect.height / toRect.height));
  return {
    valid: true,
    dx,
    dy,
    scaleX,
    scaleY,
    origin: 'center center',
    transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`,
  };
}

function computeTabIndicatorGeometrySafe(containerRect, tabRect) {
  const mod = getMotionSync();
  if (mod && typeof mod.computeTabIndicatorGeometry === 'function') {
    return mod.computeTabIndicatorGeometry(containerRect, tabRect);
  }
  if (!isValidRectSafe(containerRect) || !isValidRectSafe(tabRect)) {
    return { visible: false, left: 0, width: 0 };
  }
  const rawLeft = tabRect.left - containerRect.left;
  const rawRight = rawLeft + tabRect.width;
  const clampedLeft = Math.max(0, Math.min(containerRect.width, rawLeft));
  const clampedRight = Math.max(clampedLeft, Math.min(containerRect.width, rawRight));
  const width = clampedRight - clampedLeft;
  if (!Number.isFinite(width) || width <= 0) return { visible: false, left: 0, width: 0 };
  return {
    visible: true,
    left: Math.round(clampedLeft * 100) / 100,
    width: Math.round(width * 100) / 100,
  };
}

function resolveReducedMotion() {
  const mm = (typeof window !== 'undefined' && window && typeof window.matchMedia === 'function')
    ? window.matchMedia.bind(window)
    : null;
  const mod = getMotionSync();
  if (mod && typeof mod.resolveMotionPreference === 'function') {
    return mod.resolveMotionPreference(mm);
  }
  if (!mm) return false;
  try {
    const result = mm('(prefers-reduced-motion: reduce)');
    return Boolean(result && result.matches);
  } catch (_) {
    return false;
  }
}

function createFlipControllerFallback() {
  let token = 0;
  let phase = 'idle';
  let cleanups = [];
  function flush() {
    if (cleanups.length === 0) return;
    const list = cleanups;
    cleanups = [];
    for (let i = 0; i < list.length; i += 1) {
      try { list[i](); } catch (_) {}
    }
  }
  return {
    begin(nextPhase = 'opening', onCancel) {
      flush();
      token += 1;
      phase = nextPhase;
      if (typeof onCancel === 'function') cleanups.push(onCancel);
      return { token, phase };
    },
    addCleanup(targetToken, fn) {
      if (targetToken === token && typeof fn === 'function') {
        cleanups.push(fn);
        return true;
      }
      return false;
    },
    isCurrent(checkToken) { return checkToken === token; },
    complete(checkToken, nextPhase = 'idle') {
      if (checkToken !== token) return false;
      flush();
      phase = nextPhase;
      return true;
    },
    cancel(nextPhase = 'idle') {
      flush();
      token += 1;
      phase = nextPhase;
      return { token, phase };
    },
    getState() { return { token, phase }; },
  };
}

const detailFlipController = (() => {
  const mod = getMotionSync();
  if (mod && typeof mod.createFlipTransitionController === 'function') {
    return mod.createFlipTransitionController();
  }
  return createFlipControllerFallback();
})();

function getRafFn() {
  if (typeof window !== 'undefined' && window && typeof window.requestAnimationFrame === 'function') {
    return window.requestAnimationFrame.bind(window);
  }
  return null;
}

function getCancelRafFn() {
  if (typeof window !== 'undefined' && window && typeof window.cancelAnimationFrame === 'function') {
    return window.cancelAnimationFrame.bind(window);
  }
  return null;
}

function canAnimateFlip() {
  return Boolean(getRafFn()) && !resolveReducedMotion();
}

function safeGetRect(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  try {
    const rect = el.getBoundingClientRect();
    return isValidRectSafe(rect) ? rect : null;
  } catch (_) {
    return null;
  }
}

function getViewportSize() {
  const width = (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0)
    ? window.innerWidth
    : (typeof document !== 'undefined' && document.documentElement && Number.isFinite(document.documentElement.clientWidth) ? document.documentElement.clientWidth : 0);
  const height = (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0)
    ? window.innerHeight
    : (typeof document !== 'undefined' && document.documentElement && Number.isFinite(document.documentElement.clientHeight) ? document.documentElement.clientHeight : 0);
  return { width, height };
}

function forceElementReflow(el) {
  if (!el) return;
  try {
    if (typeof el.getBoundingClientRect === 'function') el.getBoundingClientRect();
    else void el.offsetWidth;
  } catch (_) {
    // Ignore reflow errors in minimal sandboxes.
  }
}

function getDetailPanelEl(detailModal) {
  if (!detailModal) return null;
  if (typeof detailModal.querySelector === 'function') {
    return detailModal.querySelector('.detail-panel');
  }
  return null;
}

function cleanupDetailFlipStyles(detailModal = $('detail-modal')) {
  if (detailModal && detailModal.classList) {
    detailModal.classList.remove('is-entering', 'is-closing');
  }
  const panel = getDetailPanelEl(detailModal);
  if (panel && panel.style) {
    panel.style.transform = '';
    panel.style.transformOrigin = '';
    panel.style.transition = '';
    panel.style.opacity = '';
    panel.style.willChange = '';
  }
}

function findVisibleSourceCard(noteId) {
  if (noteId == null || !els.notesGrid || typeof els.notesGrid.querySelectorAll !== 'function') return null;
  const key = String(noteId);
  const cards = Array.from(els.notesGrid.querySelectorAll('[data-note-id]'));
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i];
    if (card && card.dataset && String(card.dataset.noteId) === key) {
      return card;
    }
  }
  return null;
}

function restoreDetailTriggerFocus(triggerEl) {
  if (!triggerEl || typeof triggerEl.focus !== 'function') return;
  if (state.activeModal || state.profileModalOpen || state.lightboxOpen || state.bookmarkModalNoteId !== null || state.exportCardOpen || state.commandPaletteOpen) {
    return;
  }
  if (typeof triggerEl.isConnected === 'boolean' && !triggerEl.isConnected) return;
  if (triggerEl.hidden) return;
  try {
    triggerEl.focus({ preventScroll: true });
  } catch (_) {
    try { triggerEl.focus(); } catch (__) {}
  }
}

function triggerMicroPulse(el) {
  if (!el || !el.classList || resolveReducedMotion()) return;
  const prevTimer = microPulseTimers.get(el);
  if (prevTimer != null) {
    clearTimeout(prevTimer);
    microPulseTimers.delete(el);
  }
  el.classList.remove('is-pulsing');
  forceElementReflow(el);
  el.classList.add('is-pulsing');
  const duration = getMotionConstants().pulseMs + 40;
  const timer = setTimeout(() => {
    microPulseTimers.delete(el);
    if (el.classList) el.classList.remove('is-pulsing');
  }, duration);
  microPulseTimers.set(el, timer);
}

function syncTabIndicator(containerEl, activeSelector) {
  if (!containerEl || typeof containerEl.querySelector !== 'function') return;
  const indicator = containerEl.querySelector('.tab-slide-indicator');
  if (!indicator) return;
  const activeTab = containerEl.querySelector(activeSelector);
  const containerRect = safeGetRect(containerEl);
  const tabRect = (activeTab && !activeTab.hidden) ? safeGetRect(activeTab) : null;
  if (!containerRect || !tabRect) {
    if (indicator.classList) indicator.classList.remove('is-visible');
    if (containerEl.classList) containerEl.classList.remove('has-indicator');
    return;
  }
  const geom = computeTabIndicatorGeometrySafe(containerRect, tabRect);
  if (!geom.visible) {
    if (indicator.classList) indicator.classList.remove('is-visible');
    if (containerEl.classList) containerEl.classList.remove('has-indicator');
    return;
  }
  if (indicator.style && typeof indicator.style.setProperty === 'function') {
    indicator.style.setProperty('--tab-indicator-x', `${geom.left}px`);
    indicator.style.setProperty('--tab-indicator-w', `${geom.width}px`);
  }
  if (indicator.classList) indicator.classList.add('is-visible');
  if (containerEl.classList) containerEl.classList.add('has-indicator');
}

function syncAllTabIndicators() {
  const feedTabs = $('feed-tabs');
  if (feedTabs) syncTabIndicator(feedTabs, '.feed-tab.is-active');
  const sortTabs = els.sortTabs || $('sort-tabs');
  if (sortTabs && !sortTabs.hidden) {
    syncTabIndicator(sortTabs, '.sort-tab.is-active');
  }
  const profileTabs = (typeof document !== 'undefined' && typeof document.querySelector === 'function')
    ? document.querySelector('.profile-tabs')
    : null;
  if (profileTabs && state.profileModalOpen) {
    syncTabIndicator(profileTabs, '.profile-tab.is-active');
  }
}

/* ---------- Deep-Link URL & Clipboard Helpers ---------- */
let copyNoteLinkTimer = null;
let copyNoteLinkNoteId = null;

function normalizeValidNoteId(noteId) {
  if (noteId === null || noteId === undefined) return null;
  const trimmed = String(noteId).trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function parseNoteIdFromSearch(search) {
  const rawSearch = typeof search === 'string' ? search : '';
  let hasParam = false;
  let raw = null;
  if (typeof URLSearchParams === 'function') {
    try {
      const params = new URLSearchParams(rawSearch);
      if (params.has('note')) {
        hasParam = true;
        raw = params.get('note');
      }
    } catch (_) {
      hasParam = false;
      raw = null;
    }
  } else {
    const query = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch;
    if (query) {
      const pairs = query.split('&');
      for (let i = 0; i < pairs.length; i += 1) {
        const pair = pairs[i];
        if (!pair) continue;
        const eqIdx = pair.indexOf('=');
        const rawKey = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
        let key = rawKey;
        try {
          key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        } catch (_) {
          key = rawKey;
        }
        if (key === 'note') {
          hasParam = true;
          const rawVal = eqIdx === -1 ? '' : pair.slice(eqIdx + 1);
          try {
            raw = decodeURIComponent(rawVal.replace(/\+/g, ' '));
          } catch (_) {
            raw = rawVal;
          }
          break;
        }
      }
    }
  }
  if (!hasParam) {
    return { hasParam: false, valid: false, noteId: null, raw: null };
  }
  const validId = normalizeValidNoteId(raw);
  if (validId !== null) {
    return { hasParam: true, valid: true, noteId: validId, raw };
  }
  return { hasParam: true, valid: false, noteId: null, raw };
}

function buildNoteDeepLinkUrl(noteId, loc) {
  const id = String(noteId == null ? '' : noteId).trim();
  const targetLoc = loc || (typeof window !== 'undefined' ? window.location : null);
  const rawOrigin = targetLoc && typeof targetLoc.origin === 'string' ? targetLoc.origin.trim() : '';
  const hasValidOrigin = Boolean(rawOrigin && rawOrigin !== 'null');
  const rawPathname = targetLoc && typeof targetLoc.pathname === 'string' && targetLoc.pathname
    ? targetLoc.pathname
    : '/';
  const normalizedPath = rawPathname.startsWith('/') ? rawPathname : `/${rawPathname}`;
  if (hasValidOrigin) {
    return `${rawOrigin}${normalizedPath}?note=${encodeURIComponent(id)}`;
  }
  return `${normalizedPath}?note=${encodeURIComponent(id)}`;
}

function syncUrlNoteParam(noteId) {
  try {
    if (typeof window === 'undefined' || !window.location || !window.history) return;
    if (typeof window.history.replaceState !== 'function') return;
    if (typeof URLSearchParams !== 'function') return;
    const loc = window.location;
    const pathname = typeof loc.pathname === 'string' && loc.pathname ? loc.pathname : '/';
    const currentSearch = typeof loc.search === 'string' ? loc.search : '';
    const hash = typeof loc.hash === 'string' ? loc.hash : '';
    const params = new URLSearchParams(currentSearch);
    if (noteId === null) {
      if (!params.has('note')) return;
      params.delete('note');
    } else {
      const validId = normalizeValidNoteId(noteId);
      if (validId === null) return;
      params.set('note', String(validId));
    }
    const queryStr = params.toString();
    const nextSearch = queryStr ? `?${queryStr}` : '';
    const currentUrl = `${pathname}${currentSearch}${hash}`;
    const nextUrl = `${pathname}${nextSearch}${hash}`;
    if (nextUrl === currentUrl) return;
    const historyState = window.history.state !== undefined ? window.history.state : null;
    window.history.replaceState(historyState, '', nextUrl);
  } catch (_) {
    // No-op safely when location/history APIs are unavailable or restricted.
  }
}

async function copyTextWithFallback(text) {
  const value = String(text == null ? '' : text);
  if (
    typeof navigator !== 'undefined' &&
    navigator &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      // Fall through to execCommand fallback.
    }
  }
  if (
    typeof document === 'undefined' ||
    !document ||
    typeof document.createElement !== 'function' ||
    !document.body ||
    typeof document.body.appendChild !== 'function'
  ) {
    return false;
  }
  const textarea = document.createElement('textarea');
  if (typeof textarea.setAttribute === 'function') {
    textarea.setAttribute('readonly', '');
  }
  textarea.readOnly = true;
  textarea.value = value;
  if (textarea.style) {
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
  }
  let copied = false;
  try {
    document.body.appendChild(textarea);
    if (typeof textarea.select === 'function') {
      textarea.select();
    }
    if (typeof document.execCommand === 'function') {
      copied = Boolean(document.execCommand('copy'));
    }
  } catch (_) {
    copied = false;
  } finally {
    if (typeof textarea.remove === 'function') {
      textarea.remove();
    } else if (textarea.parentNode && typeof textarea.parentNode.removeChild === 'function') {
      textarea.parentNode.removeChild(textarea);
    }
  }
  return copied;
}

function resetCopyNoteLinkButton({ hide = false } = {}) {
  if (copyNoteLinkTimer != null) {
    clearTimeout(copyNoteLinkTimer);
    copyNoteLinkTimer = null;
  }
  copyNoteLinkNoteId = null;
  const btn = $('copy-note-link-btn');
  if (!btn) return;
  btn.textContent = '复制链接';
  if (btn.classList) btn.classList.remove('is-copied');
  if (hide) btn.hidden = true;
}

async function handleCopyNoteLink() {
  const activeDetailNote = state.detailNote;
  if (!activeDetailNote || activeDetailNote.id == null) return;
  const targetId = String(activeDetailNote.id);
  const btn = $('copy-note-link-btn');
  const deepLink = buildNoteDeepLinkUrl(activeDetailNote.id);
  const copied = await copyTextWithFallback(deepLink);
  if (copied) {
    const stillSameNote = Boolean(state.detailNote && String(state.detailNote.id) === targetId);
    if (stillSameNote) {
      if (btn) {
        btn.textContent = '已复制';
        if (btn.classList) btn.classList.add('is-copied');
      }
      copyNoteLinkNoteId = targetId;
      if (copyNoteLinkTimer != null) clearTimeout(copyNoteLinkTimer);
      copyNoteLinkTimer = setTimeout(() => {
        copyNoteLinkTimer = null;
        copyNoteLinkNoteId = null;
        const currentBtn = $('copy-note-link-btn');
        if (!currentBtn) return;
        currentBtn.textContent = '复制链接';
        if (currentBtn.classList) currentBtn.classList.remove('is-copied');
      }, 1800);
    }
    showBookmarkToast('已复制笔记链接');
  } else {
    showBookmarkToast('复制失败，请手动复制地址栏链接');
  }
}

/* ---------- Modal Shell ---------- */
function openModal(name) {
  const wasDetail = state.activeModal === 'detail';
  detailFlipController.cancel(name === 'detail' ? 'open' : 'idle');
  cleanupDetailFlipStyles();
  ['detail', 'auth', 'compose', 'notifications'].forEach((key) => {
    const modal = $(`${key}-modal`);
    if (modal) modal.hidden = key !== name;
  });
  state.activeModal = name;
  if (wasDetail && name !== 'detail') {
    resetCopyNoteLinkButton({ hide: true });
    syncUrlNoteParam(null);
  }
  document.body.classList.add('modal-open');
  syncNotificationEntryExpanded();
}

function finalizeCloseModal({ restoreFocus = false, triggerEl = null } = {}) {
  ['detail', 'auth', 'compose', 'notifications'].forEach((key) => {
    const modal = $(`${key}-modal`);
    if (modal) modal.hidden = true;
  });
  cleanupDetailFlipStyles();
  const wasDetail = state.activeModal === 'detail';
  const wasCompose = state.activeModal === 'compose';
  state.activeModal = null;
  syncNotificationEntryExpanded();
  state.detailNote = null;
  state.detailSourceNoteId = null;
  state.detailImages = [];
  state.detailImageIndex = 0;
  resetCopyNoteLinkButton({ hide: true });
  resetRevisionsPanel({ hideButton: true });
  resetDetailReadingControls({ hideControls: true });
  if (wasDetail) {
    syncUrlNoteParam(null);
  }
  closeLightbox();
  renderDetailCarousel();
  state.comments = [];
  state.commentsNoteId = null;
  state.commentsLoading = false;
  state.commentsError = '';
  state.commentsSeq += 1;
  state.commentSubmitting = false;
  state.pendingCompose = false;
  state.pendingDetailNoteId = null;
  state.pendingQuoteNote = null;
  state.pendingContinueFromNote = null;
  const wasEditing = state.editingNoteId != null;
  state.editingNoteId = null;
  if (wasEditing) {
    cleanupEditUploadedImages();
    clearComposeFormFields();
    setComposeHeading(false);
    setComposeDraftBar('');
  } else if (wasCompose) {
    resetComposeRelations();
  }
  hideDeleteConfirm();
  clearDetailToc();
  closeExportCardModal();
  clearReplyTarget();
  state.cnComposeOpen = false;
  state.cnRespondOpenId = null;
  setCommentError('');
  const commentInput = $('comment-input');
  if (commentInput) commentInput.value = '';
  const submitBtn = $('comment-submit');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '发送';
  }
  closeMentionAutocomplete();
  syncBodyModalOpenClass();
  const focusTarget = restoreFocus ? (triggerEl || lastDetailTriggerEl) : null;
  lastDetailTriggerEl = null;
  if (restoreFocus && focusTarget) {
    restoreDetailTriggerFocus(focusTarget);
  }
}

function startDetailOpenTransition(detailModal, firstRect) {
  const raf = getRafFn();
  const panel = getDetailPanelEl(detailModal);
  if (!raf || !detailModal || !panel || !panel.style) return;
  const lastRect = safeGetRect(panel);
  if (!lastRect) return;

  const constants = getMotionConstants();
  const flip = firstRect ? computeFlipTransformSafe(firstRect, lastRect) : null;
  const useFlip = Boolean(flip && flip.valid);
  const duration = useFlip ? constants.openMs : constants.softOpenMs;

  let rafId = null;
  let fallbackTimer = null;
  let onEnd = null;
  let active = true;

  const detach = () => {
    active = false;
    if (rafId != null) {
      const cancelRaf = getCancelRafFn();
      if (cancelRaf) cancelRaf(rafId);
      rafId = null;
    }
    if (fallbackTimer != null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (onEnd && typeof panel.removeEventListener === 'function') {
      panel.removeEventListener('transitionend', onEnd);
    }
    onEnd = null;
  };

  const run = detailFlipController.begin('opening', () => {
    detach();
    cleanupDetailFlipStyles(detailModal);
  });

  if (detailModal.classList) {
    detailModal.classList.remove('is-closing');
    detailModal.classList.add('is-entering');
  }
  panel.style.transition = 'none';
  panel.style.transformOrigin = 'center center';
  panel.style.willChange = 'transform, opacity';
  if (useFlip) {
    panel.style.transform = flip.transform;
    panel.style.opacity = '0.88';
  } else {
    panel.style.transform = 'translate3d(0, 0, 0) scale(0.95)';
    panel.style.opacity = '0';
  }

  forceElementReflow(panel);

  const finish = () => {
    if (!active || !detailFlipController.isCurrent(run.token)) return;
    detach();
    cleanupDetailFlipStyles(detailModal);
    detailFlipController.complete(run.token, 'open');
  };

  if (typeof panel.addEventListener === 'function') {
    onEnd = (e) => {
      if (e && e.target && e.target !== panel) return;
      if (e && e.propertyName && e.propertyName !== 'transform') return;
      finish();
    };
    panel.addEventListener('transitionend', onEnd);
  }
  fallbackTimer = setTimeout(finish, duration + 90);

  rafId = raf(() => {
    rafId = null;
    if (!active || !detailFlipController.isCurrent(run.token)) return;
    if (detailModal.classList) detailModal.classList.remove('is-entering');
    panel.style.transition = `transform ${duration}ms ${constants.easing}, opacity ${duration}ms ${constants.easing}`;
    panel.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
    panel.style.opacity = '1';
  });
}

function startDetailCloseTransition(detailModal) {
  const raf = getRafFn();
  const panel = getDetailPanelEl(detailModal);
  if (!raf || !detailModal || !panel || !panel.style) return false;
  const panelRect = safeGetRect(panel);
  if (!panelRect) return false;

  const sourceId = state.detailSourceNoteId;
  const sourceCard = sourceId ? findVisibleSourceCard(sourceId) : null;
  const targetRect = sourceCard ? safeGetRect(sourceCard) : null;
  const useFlip = Boolean(targetRect && isRectNearViewportSafe(targetRect, getViewportSize()));
  const flip = useFlip ? computeFlipTransformSafe(targetRect, panelRect) : null;
  const hasFlip = Boolean(flip && flip.valid);

  const constants = getMotionConstants();
  const duration = hasFlip ? constants.closeMs : constants.softCloseMs;
  const triggerToRestore = sourceCard || lastDetailTriggerEl;

  let rafId = null;
  let fallbackTimer = null;
  let onEnd = null;
  let active = true;

  const detach = () => {
    active = false;
    if (rafId != null) {
      const cancelRaf = getCancelRafFn();
      if (cancelRaf) cancelRaf(rafId);
      rafId = null;
    }
    if (fallbackTimer != null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (onEnd && typeof panel.removeEventListener === 'function') {
      panel.removeEventListener('transitionend', onEnd);
    }
    onEnd = null;
  };

  closeLightbox();
  hideDeleteConfirm();
  closeExportCardModal();

  const run = detailFlipController.begin('closing', () => {
    detach();
    cleanupDetailFlipStyles(detailModal);
  });

  if (detailModal.classList) {
    detailModal.classList.remove('is-entering');
    detailModal.classList.add('is-closing');
  }
  panel.style.transition = 'none';
  panel.style.transformOrigin = 'center center';
  panel.style.willChange = 'transform, opacity';
  panel.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
  panel.style.opacity = '1';

  forceElementReflow(panel);

  const finish = () => {
    if (!active || !detailFlipController.isCurrent(run.token)) return;
    detach();
    detailFlipController.complete(run.token, 'idle');
    finalizeCloseModal({ restoreFocus: true, triggerEl: triggerToRestore });
  };

  if (typeof panel.addEventListener === 'function') {
    onEnd = (e) => {
      if (e && e.target && e.target !== panel) return;
      if (e && e.propertyName && e.propertyName !== 'transform') return;
      finish();
    };
    panel.addEventListener('transitionend', onEnd);
  }
  fallbackTimer = setTimeout(finish, duration + 90);

  rafId = raf(() => {
    rafId = null;
    if (!active || !detailFlipController.isCurrent(run.token)) return;
    panel.style.transition = `transform ${duration}ms ${constants.easing}, opacity ${duration}ms ${constants.easing}`;
    if (hasFlip) {
      panel.style.transform = flip.transform;
      panel.style.opacity = '0.2';
    } else {
      panel.style.transform = 'translate3d(0, 0, 0) scale(0.95)';
      panel.style.opacity = '0';
    }
  });
  return true;
}

function closeDetail(options = {}) {
  const detailModal = $('detail-modal');
  const isDetailOpen = Boolean(state.activeModal === 'detail' || (detailModal && !detailModal.hidden));
  if (isDetailOpen) {
    closeModal(options);
    return;
  }
  resetCopyNoteLinkButton({ hide: true });
  resetRevisionsPanel({ hideButton: true });
  resetDetailReadingControls({ hideControls: true });
  syncUrlNoteParam(null);
}

function closeModal(options) {
  const isImmediate = Boolean(options && options.immediate === true);
  const detailModal = $('detail-modal');
  const isDetailOpen = state.activeModal === 'detail' && detailModal && !detailModal.hidden;
  const currentPhase = detailFlipController.getState().phase;

  if (isDetailOpen) {
    resetCopyNoteLinkButton({ hide: true });
    resetRevisionsPanel({ hideButton: true });
    resetDetailReadingControls({ hideControls: true });
    syncUrlNoteParam(null);
  }

  if (isDetailOpen && !isImmediate && currentPhase !== 'closing' && canAnimateFlip()) {
    if (startDetailCloseTransition(detailModal)) {
      return;
    }
  }

  detailFlipController.cancel('idle');
  finalizeCloseModal({ restoreFocus: isDetailOpen && !isImmediate });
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
  if (!container || typeof container.querySelectorAll !== 'function') return;
  const canHighlight =
    typeof normalizeCodeLanguage === 'function' &&
    typeof highlightCodeHtml === 'function';

  container.querySelectorAll('.code-block').forEach((block) => {
    const button = block.querySelector('[data-copy-code]');
    const pre = block.querySelector('pre');
    const codeEl = pre ? (pre.querySelector('code') || pre) : null;
    if (!codeEl) return;

    const rawCodeText = String(codeEl.textContent || '');

    if (canHighlight && (!codeEl.getAttribute || codeEl.getAttribute('data-highlighted') !== 'true')) {
      const langEl = block.querySelector('.code-lang');
      const rawLang = langEl ? String(langEl.textContent || '').trim() : '';
      const canonicalLang = normalizeCodeLanguage(rawLang);
      if (canonicalLang) {
        codeEl.innerHTML = highlightCodeHtml(rawCodeText, canonicalLang);
        if (typeof codeEl.setAttribute === 'function') {
          codeEl.setAttribute('data-highlighted', 'true');
          codeEl.setAttribute('data-lang', canonicalLang);
        }
      }
    }

    const normalizedForLines = rawCodeText.replace(/\r\n/g, '\n');
    const strippedForLines = normalizedForLines.endsWith('\n')
      ? normalizedForLines.slice(0, -1)
      : normalizedForLines;
    const codeLines = strippedForLines.length > 0 ? strippedForLines.split('\n') : [];
    const hasLineNumbers = typeof block.querySelector === 'function' && Boolean(block.querySelector('.code-line-numbers'));
    if (
      codeLines.length >= 2 &&
      !hasLineNumbers &&
      pre &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function' &&
      pre.parentNode &&
      typeof pre.parentNode.insertBefore === 'function'
    ) {
      let bodyWrap = typeof block.querySelector === 'function'
        ? block.querySelector('.code-block-body')
        : null;
      if (!bodyWrap) {
        bodyWrap = document.createElement('div');
        bodyWrap.className = 'code-block-body';
        pre.parentNode.insertBefore(bodyWrap, pre);
        if (typeof bodyWrap.appendChild === 'function') {
          bodyWrap.appendChild(pre);
        }
      }
      const gutter = document.createElement('div');
      gutter.className = 'code-line-numbers';
      if (typeof gutter.setAttribute === 'function') {
        gutter.setAttribute('aria-hidden', 'true');
        gutter.setAttribute('data-testid', 'code-line-numbers');
      }
      gutter.innerHTML = codeLines.map((_, idx) => `<span>${idx + 1}</span>`).join('');
      if (typeof bodyWrap.insertBefore === 'function') {
        bodyWrap.insertBefore(gutter, pre);
      }
    }

    if (!button) return;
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

/* ---------- Detail TOC ---------- */
function setDetailTocExpanded(expanded) {
  state.detailTocExpanded = Boolean(expanded);
  const listEl = $('detail-toc-list');
  const toggleBtn = $('detail-toc-toggle');
  if (listEl) listEl.hidden = !state.detailTocExpanded;
  if (toggleBtn) {
    if (typeof toggleBtn.setAttribute === 'function') {
      toggleBtn.setAttribute('aria-expanded', String(state.detailTocExpanded));
    }
    toggleBtn.textContent = state.detailTocExpanded ? '收起' : '展开';
  }
}

function clearDetailToc() {
  state.detailTocHeadings = [];
  const tocEl = $('detail-toc');
  const listEl = $('detail-toc-list');
  if (tocEl) tocEl.hidden = true;
  if (listEl) listEl.innerHTML = '';
  setDetailTocExpanded(true);
}

function setActiveTocHeading(headingId) {
  const listEl = $('detail-toc-list');
  if (!listEl || typeof listEl.querySelectorAll !== 'function') return;
  const targetId = String(headingId || '');
  listEl.querySelectorAll('[data-testid="detail-toc-link"]').forEach((btn) => {
    const id = (btn.dataset && btn.dataset.headingId) ||
      (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-heading-id') : '');
    const active = Boolean(targetId && id === targetId);
    if (btn.classList && typeof btn.classList.toggle === 'function') {
      btn.classList.toggle('is-active', active);
    }
    if (active) {
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-current', 'true');
    } else if (typeof btn.removeAttribute === 'function') {
      btn.removeAttribute('aria-current');
    }
  });
}

function makeUniqueHeadingId(text, usedIds, headingEl) {
  const makeBase = (value) => {
    if (typeof createHeadingSlug === 'function') {
      return createHeadingSlug(value, usedIds);
    }
    const raw = String(value == null ? '' : value)
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}-]+/gu, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');
    const base = `doc-heading-${raw || 'section'}`;
    let candidate = base;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  };

  let id = makeBase(text);
  const collidesWithDom = (candidate) => {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return false;
    const existing = document.getElementById(candidate);
    return Boolean(existing && existing !== headingEl);
  };
  if (collidesWithDom(id)) {
    let suffix = 2;
    const stem = id;
    while (usedIds.has(`${stem}-${suffix}`) || collidesWithDom(`${stem}-${suffix}`)) {
      suffix += 1;
    }
    id = `${stem}-${suffix}`;
    usedIds.add(id);
  }
  return id;
}

function buildDetailToc(bodyEl) {
  const tocEl = $('detail-toc');
  const listEl = $('detail-toc-list');
  if (!tocEl || !listEl || !bodyEl || typeof bodyEl.querySelectorAll !== 'function') {
    clearDetailToc();
    return;
  }

  const rawHeadings = Array.from(bodyEl.querySelectorAll('h1, h2, h3') || []);
  const usedIds = new Set();
  const items = [];

  rawHeadings.forEach((heading) => {
    if (!heading) return;
    const tag = String(heading.tagName || '').toUpperCase();
    const level = tag === 'H1' ? 1 : (tag === 'H2' ? 2 : (tag === 'H3' ? 3 : 0));
    if (!level) return;
    const text = String(heading.textContent || '').trim();
    if (!text) return;
    const id = makeUniqueHeadingId(text, usedIds, heading);
    heading.id = id;
    if (typeof heading.setAttribute === 'function') heading.setAttribute('id', id);
    items.push({ level, text, id, el: heading });
  });

  if (items.length < 2) {
    clearDetailToc();
    return;
  }

  state.detailTocHeadings = items;
  listEl.innerHTML = items.map((item, idx) =>
    '<li class="detail-toc-item">' +
    `<button class="detail-toc-link toc-level-${item.level}${idx === 0 ? ' is-active' : ''}" type="button" data-testid="detail-toc-link" data-heading-id="${escapeAttr(item.id)}"${idx === 0 ? ' aria-current="true"' : ''}>` +
    `${safeText(item.text)}` +
    '</button>' +
    '</li>'
  ).join('');
  tocEl.hidden = false;
  setDetailTocExpanded(true);
}

function getDetailLayoutEl(detailScroll = $('detail-scroll')) {
  if (detailScroll && typeof detailScroll.closest === 'function') {
    const closest = detailScroll.closest('.detail-layout');
    if (closest) return closest;
  }
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    return document.querySelector('.detail-layout');
  }
  return null;
}

function getDetailScrollContainer() {
  const detailScroll = $('detail-scroll');
  if (!detailScroll) return getDetailLayoutEl(null);
  const computed =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(detailScroll)
      : null;
  if (computed && computed.overflowY === 'visible') {
    return getDetailLayoutEl(detailScroll) || detailScroll;
  }
  return detailScroll;
}

function updateActiveTocOnScroll() {
  const tocEl = $('detail-toc');
  const scrollEl = getDetailScrollContainer();
  if (!tocEl || tocEl.hidden || !scrollEl) return;
  const items = state.detailTocHeadings;
  if (!Array.isArray(items) || items.length === 0) return;

  const scrollTop = Number(scrollEl.scrollTop) || 0;
  const scrollHeight = Number(scrollEl.scrollHeight) || 0;
  const clientHeight = Number(scrollEl.clientHeight) || 0;
  if (scrollHeight > clientHeight + 2 && scrollTop + clientHeight >= scrollHeight - 2) {
    setActiveTocHeading(items[items.length - 1].id);
    return;
  }

  const hasRects = typeof scrollEl.getBoundingClientRect === 'function';
  const scrollRect = hasRects ? scrollEl.getBoundingClientRect() : null;
  let activeId = items[0].id;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const target = item.el || $(item.id);
    if (!target) continue;
    let passed = false;
    if (scrollRect && typeof target.getBoundingClientRect === 'function') {
      passed = target.getBoundingClientRect().top <= scrollRect.top + 48;
    } else {
      passed = (Number(target.offsetTop) || 0) <= scrollTop + 48;
    }
    if (passed) {
      activeId = item.id;
    } else {
      break;
    }
  }
  setActiveTocHeading(activeId);
}

/* ---------- F16: Immersive Zen Mode, Sticky Reading Progress & Typography ---------- */
const READING_TYPOGRAPHY_STORAGE_KEY = 'blacknote_reading_typography_v1';
const VALID_TYPO_FONT_SIZES = new Set(['sm', 'md', 'lg']);
const VALID_TYPO_LINE_HEIGHTS = new Set(['compact', 'normal', 'relaxed']);
const DEFAULT_READING_TYPOGRAPHY = Object.freeze({ fontSize: 'md', lineHeight: 'normal' });

function normalizeReadingTypography(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_READING_TYPOGRAPHY };
  }
  const fontSize = VALID_TYPO_FONT_SIZES.has(raw.fontSize) ? raw.fontSize : DEFAULT_READING_TYPOGRAPHY.fontSize;
  const lineHeight = VALID_TYPO_LINE_HEIGHTS.has(raw.lineHeight) ? raw.lineHeight : DEFAULT_READING_TYPOGRAPHY.lineHeight;
  return { fontSize, lineHeight };
}

function getReadingTypographyStorage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
      return localStorage;
    }
  } catch (_) {
    // Ignore storage access errors in restricted/private contexts.
  }
  return null;
}

function loadReadingTypography() {
  const storage = getReadingTypographyStorage();
  if (!storage) return { ...DEFAULT_READING_TYPOGRAPHY };
  try {
    const raw = storage.getItem(READING_TYPOGRAPHY_STORAGE_KEY);
    if (!raw || typeof raw !== 'string') return { ...DEFAULT_READING_TYPOGRAPHY };
    const parsed = JSON.parse(raw);
    return normalizeReadingTypography(parsed);
  } catch (_) {
    return { ...DEFAULT_READING_TYPOGRAPHY };
  }
}

function saveReadingTypography(prefs) {
  const normalized = normalizeReadingTypography(prefs);
  const storage = getReadingTypographyStorage();
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(READING_TYPOGRAPHY_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch (_) {
    return false;
  }
}

function syncTypographyButtonStates(prefs) {
  const sizeIds = {
    sm: 'typo-size-sm',
    md: 'typo-size-md',
    lg: 'typo-size-lg',
  };
  const leadingIds = {
    compact: 'typo-leading-compact',
    normal: 'typo-leading-normal',
    relaxed: 'typo-leading-relaxed',
  };
  const updateBtn = (btn, active) => {
    if (!btn) return;
    if (typeof btn.setAttribute === 'function') {
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (btn.classList && typeof btn.classList.toggle === 'function') {
      btn.classList.toggle('is-active', active);
    }
  };

  Object.entries(sizeIds).forEach(([key, id]) => {
    updateBtn($(id), prefs.fontSize === key);
  });
  Object.entries(leadingIds).forEach(([key, id]) => {
    updateBtn($(id), prefs.lineHeight === key);
  });

  const popover = $('detail-typo-popover');
  if (popover && typeof popover.querySelectorAll === 'function') {
    popover.querySelectorAll('[data-typo-size]').forEach((btn) => {
      const val = (btn.dataset && btn.dataset.typoSize) ||
        (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-typo-size') : '');
      if (val) updateBtn(btn, prefs.fontSize === val);
    });
    popover.querySelectorAll('[data-typo-leading]').forEach((btn) => {
      const val = (btn.dataset && btn.dataset.typoLeading) ||
        (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-typo-leading') : '');
      if (val) updateBtn(btn, prefs.lineHeight === val);
    });
  }
}

function applyReadingTypography(prefs, { persist = false } = {}) {
  const normalized = normalizeReadingTypography(prefs);
  state.readingTypography = normalized;
  const detailModal = $('detail-modal');
  const detailArticle = $('detail-article');
  [detailModal, detailArticle].forEach((el) => {
    if (el && typeof el.setAttribute === 'function') {
      el.setAttribute('data-font-size', normalized.fontSize);
      el.setAttribute('data-line-height', normalized.lineHeight);
    }
  });
  syncTypographyButtonStates(normalized);
  if (persist) {
    saveReadingTypography(normalized);
  }
  updateDetailReadingProgress();
  return normalized;
}

function setTypoPopoverOpen(open) {
  const next = Boolean(open);
  state.typoPopoverOpen = next;
  const popover = $('detail-typo-popover');
  const toggleBtn = $('toggle-typo-popover-btn');
  if (popover) popover.hidden = !next;
  if (toggleBtn && typeof toggleBtn.setAttribute === 'function') {
    toggleBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
  }
  return next;
}

function closeTypoPopover() {
  return setTypoPopoverOpen(false);
}

function toggleTypoPopover(force) {
  const next = typeof force === 'boolean' ? force : !state.typoPopoverOpen;
  return setTypoPopoverOpen(next);
}

function computeScrollProgress(scrollTop, scrollHeight, clientHeight) {
  const sh = Number(scrollHeight);
  if (!Number.isFinite(sh) || sh <= 0) return 0;
  const rawCh = Number(clientHeight);
  const ch = Number.isFinite(rawCh) && rawCh > 0 ? rawCh : 0;
  if (sh <= ch) return 100;
  const rawTop = Number(scrollTop);
  const top = Number.isFinite(rawTop) && rawTop > 0 ? rawTop : 0;
  const maxScroll = sh - ch;
  if (maxScroll <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((top / maxScroll) * 100)));
}

function formatReadingCountNumber(value) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function resolveNoteReadingMeta(note) {
  if (note && note.reading_meta && typeof note.reading_meta === 'object') {
    const charCount = Number(note.reading_meta.char_count);
    const wordCount = Number(note.reading_meta.word_count);
    const estMin = Number(note.reading_meta.estimated_minutes);
    if (Number.isFinite(wordCount) && wordCount >= 0 && Number.isFinite(estMin) && estMin >= 1) {
      return {
        char_count: Number.isFinite(charCount) && charCount >= 0 ? Math.floor(charCount) : Math.floor(wordCount),
        word_count: Math.floor(wordCount),
        estimated_minutes: Math.max(1, Math.ceil(estMin)),
      };
    }
  }
  const raw = note && typeof note.content === 'string' && note.content.trim()
    ? note.content
    : (note && typeof note.summary === 'string' ? note.summary : '');
  const stripped = raw
    .replace(/\r\n?/g, '\n')
    .replace(/^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, '')
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm, '')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, '')
    .replace(/^[ \t]{0,3}(?:[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/`+/g, '')
    .replace(/(\*\*|__|~~|\*)/g, '')
    .replace(/(^|[^\w])_+|_+([^\w]|$)/g, '$1$2')
    .replace(/\|/g, ' ');
  const charCount = stripped.replace(/\s+/g, '').length;
  const cjkMatches = stripped.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = stripped.replace(/[\u3400-\u9FFF\uF900-\uFAFF]/g, ' ');
  const latinMatches = nonCjk.match(/[A-Za-z0-9_+#.-]+/g);
  const latinCount = latinMatches
    ? latinMatches.reduce((acc, token) => acc + (/[A-Za-z0-9]/.test(token) ? 1 : 0), 0)
    : 0;
  const wordCount = cjkCount + latinCount;
  const estimatedMinutes = Math.max(1, Math.ceil(wordCount / 300));
  return {
    char_count: charCount,
    word_count: wordCount,
    estimated_minutes: estimatedMinutes,
  };
}

function formatReadingMetaLabel(note) {
  if (!note) return '';
  const meta = resolveNoteReadingMeta(note);
  return `预计阅读 ${meta.estimated_minutes} 分钟 · ${formatReadingCountNumber(meta.word_count)} 字`;
}

function updateDetailReadingProgress(explicitScrollEl = null) {
  const scrollEl = explicitScrollEl || getDetailScrollContainer() || $('detail-scroll');
  const scrollTop = scrollEl && scrollEl.scrollTop !== undefined ? scrollEl.scrollTop : 0;
  const scrollHeight = scrollEl && scrollEl.scrollHeight !== undefined ? scrollEl.scrollHeight : 0;
  const clientHeight = scrollEl && scrollEl.clientHeight !== undefined ? scrollEl.clientHeight : 0;
  const pct = computeScrollProgress(scrollTop, scrollHeight, clientHeight);
  const barEl = $('detail-reading-progress-bar');
  const pctEl = $('detail-reading-progress-pct');
  if (barEl && barEl.style) {
    barEl.style.width = `${pct}%`;
  }
  if (pctEl) {
    pctEl.textContent = `${pct}%`;
  }
  return pct;
}

function toggleZenMode(force) {
  const next = typeof force === 'boolean' ? force : !state.zenMode;
  state.zenMode = next;
  if (next && state.revisionsOpen) {
    closeRevisionsPanel();
  }
  const detailModal = $('detail-modal');
  if (detailModal) {
    if (detailModal.classList && typeof detailModal.classList.toggle === 'function') {
      detailModal.classList.toggle('is-zen-mode', next);
    }
    if (typeof detailModal.setAttribute === 'function' && typeof detailModal.removeAttribute === 'function') {
      if (next) {
        detailModal.setAttribute('data-zen', 'true');
      } else {
        detailModal.removeAttribute('data-zen');
      }
    }
  }
  const zenBtn = $('toggle-zen-mode-btn');
  if (zenBtn) {
    if (typeof zenBtn.setAttribute === 'function') {
      zenBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
      zenBtn.setAttribute('aria-label', next ? '退出禅模式' : '进入禅模式');
    }
    if (zenBtn.classList && typeof zenBtn.classList.toggle === 'function') {
      zenBtn.classList.toggle('is-active', next);
    }
    zenBtn.textContent = next ? '退出禅模式' : '禅模式';
  }
  updateDetailReadingProgress();
  updateActiveTocOnScroll();
  return next;
}

function resetDetailReadingControls({ hideControls = true } = {}) {
  closeTypoPopover();
  toggleZenMode(false);
  if (hideControls) {
    const typoBtn = $('toggle-typo-popover-btn');
    const zenBtn = $('toggle-zen-mode-btn');
    const progressEl = $('detail-reading-progress');
    const timeLabelEl = $('detail-reading-time-label');
    const pctEl = $('detail-reading-progress-pct');
    const barEl = $('detail-reading-progress-bar');
    if (typoBtn) typoBtn.hidden = true;
    if (zenBtn) zenBtn.hidden = true;
    if (progressEl) progressEl.hidden = true;
    if (timeLabelEl) timeLabelEl.textContent = '';
    if (pctEl) pctEl.textContent = '0%';
    if (barEl && barEl.style) barEl.style.width = '0%';
  }
}

function scrollDetailToHeading(headingId) {
  const scrollEl = getDetailScrollContainer();
  const found = (state.detailTocHeadings || []).find((item) => item.id === headingId);
  const target = (found && found.el) || $(headingId);
  if (!scrollEl || !target) return;

  const hasRects =
    typeof scrollEl.getBoundingClientRect === 'function' &&
    typeof target.getBoundingClientRect === 'function';
  const top = hasRects
    ? Math.max(0, (Number(scrollEl.scrollTop) || 0) + (target.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top) - 16)
    : Math.max(0, (Number(target.offsetTop) || 0) - 16);

  if (typeof scrollEl.scrollTo === 'function') {
    scrollEl.scrollTo({ top, behavior: 'smooth' });
  } else {
    scrollEl.scrollTop = top;
  }
  setActiveTocHeading(headingId);
}

/* ---------- Note Detail Modal ---------- */
function syncLikeButton(button, liked, count) {
  if (!button) return;
  button.setAttribute('aria-pressed', String(Boolean(liked)));
  button.setAttribute('aria-label', liked ? '取消点赞' : '点赞');
  const countEl = button.querySelector('.like-count');
  if (countEl) countEl.textContent = String(Math.max(0, Number(count) || 0));
}

function syncBookmarkButton(button, bookmarked, count) {
  if (!button) return;
  const active = Boolean(bookmarked);
  button.classList.toggle('is-bookmarked', active);
  button.setAttribute('aria-pressed', String(active));
  button.setAttribute('aria-label', active ? '取消收藏' : '收藏笔记');
  const countEl = button.querySelector('.bookmark-count');
  if (countEl) countEl.textContent = String(normalizeBookmarkCount(count));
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

function setDeleteError(message) {
  const el = $('detail-delete-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function hideDeleteConfirm() {
  state.deleteConfirmOpen = false;
  const confirmEl = $('detail-delete-confirm');
  if (confirmEl) confirmEl.hidden = true;
  setDeleteError('');
  const confirmBtn = $('detail-delete-confirm-btn');
  if (confirmBtn && !state.deleteNoteInFlight) {
    confirmBtn.disabled = false;
    confirmBtn.textContent = '确认删除';
  }
  const cancelBtn = $('detail-delete-cancel-btn');
  if (cancelBtn && !state.deleteNoteInFlight) {
    cancelBtn.disabled = false;
  }
}

function openDeleteConfirm() {
  const note = state.detailNote;
  if (!note || !canMutateNote(note, 'canDelete')) return;
  state.deleteConfirmOpen = true;
  setDeleteError('');
  const confirmEl = $('detail-delete-confirm');
  if (confirmEl) confirmEl.hidden = false;
  const cancelBtn = $('detail-delete-cancel-btn');
  if (cancelBtn && typeof cancelBtn.focus === 'function') cancelBtn.focus();
}

async function confirmDeleteNote() {
  if (state.deleteNoteInFlight) return;
  const note = state.detailNote;
  if (!note) return;
  if (!state.authenticated || !state.user) {
    hideDeleteConfirm();
    openAuthModal('请先登录后再删除笔记');
    return;
  }
  if (!canMutateNote(note, 'canDelete')) {
    setDeleteError('无权删除这篇笔记');
    return;
  }

  const noteId = String(note.id);
  const confirmBtn = $('detail-delete-confirm-btn');
  const cancelBtn = $('detail-delete-cancel-btn');
  state.deleteNoteInFlight = true;
  setDeleteError('');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = '删除中...';
  }
  if (cancelBtn) cancelBtn.disabled = true;

  try {
    const result = await api(`/api/notes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      if (result.status === 401) {
        setDeleteError(formatServerError(result.data, '登录状态已失效，请重新登录'));
        return;
      }
      setDeleteError(formatServerError(
        result.data,
        result.status === 403
          ? '无权删除这篇笔记'
          : (result.status === 404 ? '笔记不存在或已被删除' : '删除失败，请稍后重试')
      ));
      return;
    }

    state.notes = state.notes.filter((n) => String(n.id) !== noteId);
    if (typeof state.total === 'number' && state.total > 0) {
      state.total = Math.max(0, state.total - 1);
    }
    renderNotes();
    hideDeleteConfirm();
    hideBookmarkToast();
    if (String(state.bookmarkModalNoteId) === noteId) closeBookmarkModal();
    closeModal();
    if (state.viewMode === 'bookmarks') {
      await Promise.all([loadTags(), loadBookmarkFolders(), loadNotes()]);
    } else {
      await Promise.all([loadTags(), loadNotes()]);
    }
  } catch (_) {
    setDeleteError('网络请求失败，请稍后重试');
  } finally {
    state.deleteNoteInFlight = false;
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = '确认删除';
    }
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

/* ---------- Detail Image Carousel & Lightbox ---------- */
function renderDetailCarousel(animateDirection = null) {
  const carousel = $('detail-carousel');
  if (!carousel) return;
  const images = Array.isArray(state.detailImages) ? state.detailImages : [];
  if (images.length === 0) {
    carousel.hidden = true;
    return;
  }
  if (state.detailImageIndex < 0 || state.detailImageIndex >= images.length) {
    state.detailImageIndex = 0;
  }
  const current = images[state.detailImageIndex];
  const total = images.length;
  const isSingle = total <= 1;

  carousel.hidden = false;
  const imgEl = $('detail-carousel-img');
  if (imgEl) {
    imgEl.src = current.url;
    imgEl.setAttribute('src', current.url);
    const altText = state.detailNote && state.detailNote.title
      ? `${state.detailNote.title} - 图片 ${state.detailImageIndex + 1}`
      : `笔记配图 ${state.detailImageIndex + 1}`;
    imgEl.alt = altText;
    imgEl.setAttribute('alt', altText);
    if (imgEl.classList) {
      if (carouselSlideTimer != null) {
        clearTimeout(carouselSlideTimer);
        carouselSlideTimer = null;
      }
      imgEl.classList.remove('is-slide-next', 'is-slide-prev');
      if ((animateDirection === 'next' || animateDirection === 'prev') && !resolveReducedMotion()) {
        forceElementReflow(imgEl);
        imgEl.classList.add(`is-slide-${animateDirection}`);
        carouselSlideTimer = setTimeout(() => {
          carouselSlideTimer = null;
          if (imgEl.classList) imgEl.classList.remove('is-slide-next', 'is-slide-prev');
        }, 240);
      }
    }
  }
  const prevBtn = $('detail-carousel-prev');
  if (prevBtn) prevBtn.hidden = isSingle;
  const nextBtn = $('detail-carousel-next');
  if (nextBtn) nextBtn.hidden = isSingle;
  const counterEl = $('detail-carousel-counter');
  if (counterEl) {
    counterEl.hidden = isSingle;
    counterEl.textContent = `${state.detailImageIndex + 1} / ${total}`;
  }
  const dotsEl = $('detail-carousel-dots');
  if (dotsEl) {
    dotsEl.hidden = isSingle;
    if (!isSingle) {
      dotsEl.innerHTML = images.map((_, i) => {
        const active = i === state.detailImageIndex;
        return `<button class="carousel-dot${active ? ' is-active' : ''}" type="button" data-testid="detail-carousel-dot" data-carousel-index="${i}" role="tab" aria-selected="${active}" aria-label="查看第 ${i + 1} 张图片"></button>`;
      }).join('');
    } else {
      dotsEl.innerHTML = '';
    }
  }
}

function renderLightbox() {
  const modal = els.lightboxModal || $('lightbox-modal');
  if (!modal) return;
  const images = Array.isArray(state.detailImages) ? state.detailImages : [];
  if (!state.lightboxOpen || images.length === 0) {
    modal.hidden = true;
    return;
  }
  if (state.detailImageIndex < 0 || state.detailImageIndex >= images.length) {
    state.detailImageIndex = 0;
  }
  const current = images[state.detailImageIndex];
  const total = images.length;
  const isSingle = total <= 1;

  modal.hidden = false;
  const imgEl = $('lightbox-img');
  if (imgEl) {
    imgEl.src = current.url;
    imgEl.setAttribute('src', current.url);
    const altText = state.detailNote && state.detailNote.title
      ? `${state.detailNote.title} - 放大预览 ${state.detailImageIndex + 1}`
      : `放大预览图片 ${state.detailImageIndex + 1}`;
    imgEl.alt = altText;
    imgEl.setAttribute('alt', altText);
  }
  const prevBtn = $('lightbox-prev-btn');
  if (prevBtn) prevBtn.hidden = isSingle;
  const nextBtn = $('lightbox-next-btn');
  if (nextBtn) nextBtn.hidden = isSingle;
  const counterEl = $('lightbox-counter');
  if (counterEl) {
    counterEl.hidden = isSingle;
    counterEl.textContent = `${state.detailImageIndex + 1} / ${total}`;
  }
}

function setDetailImageIndex(nextIdx, direction = null) {
  const total = Array.isArray(state.detailImages) ? state.detailImages.length : 0;
  if (total === 0) return;
  const prevIdx = state.detailImageIndex;
  const rawNext = Number(nextIdx) || 0;
  const normalized = ((rawNext % total) + total) % total;
  let resolvedDir = direction;
  if (resolvedDir !== 'next' && resolvedDir !== 'prev') {
    if (normalized > prevIdx) resolvedDir = 'next';
    else if (normalized < prevIdx) resolvedDir = 'prev';
    else resolvedDir = null;
  }
  state.detailImageIndex = normalized;
  renderDetailCarousel(resolvedDir);
  if (state.lightboxOpen) {
    renderLightbox();
  }
}

function openLightbox() {
  if (!Array.isArray(state.detailImages) || state.detailImages.length === 0) return;
  state.lightboxOpen = true;
  renderLightbox();
  document.body.classList.add('modal-open');
}

function closeLightbox() {
  state.lightboxOpen = false;
  const modal = els.lightboxModal || $('lightbox-modal');
  if (modal) modal.hidden = true;
  if (!state.activeModal && state.bookmarkModalNoteId === null && !state.profileModalOpen) {
    document.body.classList.remove('modal-open');
  }
}

function renderDetailThreadChain(note) {
  const el = $('detail-thread-chain');
  if (!el) return;
  const items = Array.isArray(note && note.threadNotes) ? note.threadNotes : [];
  if (items.length <= 1) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const currentId = String(note.id);
  const rowsHtml = items.map((item, idx) => {
    const pos = item.threadPosition != null ? Number(item.threadPosition) : (idx + 1);
    const isCurrent = String(item.id) === currentId;
    const metaText = isCurrent ? '当前阅读' : formatDate(item.createdAt);
    return (
      `<li class="thread-chain-item${isCurrent ? ' is-current' : ''}">` +
      `<button type="button" class="thread-chain-btn${isCurrent ? ' is-current' : ''}" data-testid="thread-chain-item" data-thread-note-id="${escapeAttr(item.id)}"${isCurrent ? ' aria-current="page"' : ''}>` +
      `<span class="thread-step-badge">${safeText(pos)}</span>` +
      `<span class="thread-item-title">${safeText(item.title || '无标题')}</span>` +
      (metaText ? `<span class="thread-item-meta">${safeText(metaText)}</span>` : '') +
      '</button>' +
      '</li>'
    );
  }).join('');
  el.innerHTML =
    '<div class="thread-chain-head">' +
    `<span class="thread-chain-kicker">THREAD · ${items.length} 篇串联</span>` +
    '</div>' +
    `<ol class="thread-chain-list">${rowsHtml}</ol>`;
  el.hidden = false;
}

function renderDetailQuoteCard(note) {
  const el = $('detail-quote-card');
  if (!el) return;
  if (!note || !note.quotedNote) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.innerHTML = renderQuotedNoteCard(note.quotedNote);
  el.hidden = false;
}

function buildLinkGraphSvg(linkGraph) {
  if (!linkGraph || !linkGraph.hasLinks || !Array.isArray(linkGraph.nodes) || linkGraph.nodes.length === 0) {
    return '';
  }
  const width = Math.max(200, Number(linkGraph.width) || 560);
  const height = Math.max(120, Number(linkGraph.height) || 220);
  const nodes = linkGraph.nodes.map((n) => ({
    id: n.id,
    title: String(n.title || n.shortTitle || ''),
    shortTitle: String(n.shortTitle || n.title || ''),
    role: String(n.role || 'reference'),
    x: Number(n.x) || 0,
    y: Number(n.y) || 0,
    w: Math.max(40, Number(n.w) || 120),
    h: Math.max(22, Number(n.h) || 32),
  }));
  const nodeMap = new Map();
  nodes.forEach((n) => { nodeMap.set(String(n.id), n); });

  const edges = Array.isArray(linkGraph.edges) ? linkGraph.edges : [];
  const edgesHtml = edges.map((edge) => {
    const from = nodeMap.get(String(edge.fromId));
    const to = nodeMap.get(String(edge.toId));
    if (!from || !to) return '';
    let x1;
    let y1;
    let x2;
    let y2;
    let d;
    if (to.x >= from.x + from.w) {
      x1 = from.x + from.w;
      y1 = from.y + from.h / 2;
      x2 = to.x;
      y2 = to.y + to.h / 2;
      const dx = Math.max(18, (x2 - x1) * 0.45);
      d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    } else if (from.x >= to.x + to.w) {
      x1 = from.x;
      y1 = from.y + from.h / 2;
      x2 = to.x + to.w;
      y2 = to.y + to.h / 2;
      const dx = Math.max(18, (x1 - x2) * 0.45);
      d = `M ${x1} ${y1} C ${x1 - dx} ${y1}, ${x2 + dx} ${y2}, ${x2} ${y2}`;
    } else if (to.y + to.h <= from.y) {
      x1 = from.x + from.w / 2;
      y1 = from.y;
      x2 = to.x + to.w / 2;
      y2 = to.y + to.h;
      const dy = Math.max(14, (y1 - y2) * 0.45);
      d = `M ${x1} ${y1} C ${x1} ${y1 - dy}, ${x2} ${y2 + dy}, ${x2} ${y2}`;
    } else {
      x1 = from.x + from.w / 2;
      y1 = from.y + from.h;
      x2 = to.x + to.w / 2;
      y2 = to.y;
      const dy = Math.max(14, Math.abs(y2 - y1) * 0.45);
      d = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
    }
    const dir = edge.direction === 'mutual' ? 'mutual' : (edge.direction === 'in' ? 'in' : 'out');
    const markerAttr = dir === 'mutual' ? '' : ' marker-end="url(#bn-link-arrow)"';
    return `<path class="link-graph-edge is-${dir}" d="${d}"${markerAttr} />`;
  }).join('');

  const nodesHtml = nodes.map((node) => {
    const roleClass = node.role === 'center'
      ? 'is-center'
      : (node.role === 'mutual' ? 'is-mutual' : (node.role === 'backlink' ? 'is-backlink' : 'is-reference'));
    const cx = Math.round((node.x + node.w / 2) * 10) / 10;
    const cy = Math.round((node.y + node.h / 2) * 10) / 10;
    const isCenter = node.role === 'center';
    return (
      `<g class="link-graph-node ${roleClass}" data-testid="link-graph-node" data-note-id="${escapeAttr(node.id)}"${isCenter ? '' : ' role="button" tabindex="0"'} aria-label="${escapeAttr(node.title)}">` +
      `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="2" ry="2" />` +
      `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central">${safeText(node.shortTitle)}</text>` +
      '</g>'
    );
  }).join('');

  return (
    '<div class="link-graph-svg-wrap" data-testid="link-graph-svg-wrap">' +
    `<svg class="link-graph-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="笔记双链关系图">` +
    '<defs>' +
    '<marker id="bn-link-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
    '<path d="M 0 1 L 7 4 L 0 7 z" fill="currentColor" />' +
    '</marker>' +
    '</defs>' +
    `<g class="link-graph-edges">${edgesHtml}</g>` +
    `<g class="link-graph-nodes">${nodesHtml}</g>` +
    '</svg>' +
    '</div>'
  );
}

function renderDetailLinksSection(note) {
  const el = $('detail-links-section');
  if (!el) return;
  const references = Array.isArray(note && note.references) ? note.references : [];
  const backlinks = Array.isArray(note && note.backlinks) ? note.backlinks : [];
  if (references.length === 0 && backlinks.length === 0) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }

  const renderGroup = (title, items, testId) => {
    if (items.length === 0) return '';
    const rows = items.map((item) => (
      '<li>' +
      `<button type="button" class="detail-link-item" data-testid="${testId}" data-link-note-id="${escapeAttr(item.id)}">` +
      `<span class="detail-link-item-title">${safeText(item.title || `笔记 #${item.id}`)}</span>` +
      (item.authorUsername ? `<span class="detail-link-item-author">@${safeText(item.authorUsername)}</span>` : '') +
      '</button>' +
      '</li>'
    )).join('');
    return (
      '<div class="detail-links-group">' +
      `<h3 class="detail-links-group-title">${title}</h3>` +
      `<ul class="detail-links-items">${rows}</ul>` +
      '</div>'
    );
  };

  const svgHtml = buildLinkGraphSvg(note.linkGraph);
  const listsHtml =
    '<div class="detail-links-lists">' +
    renderGroup(`正向引用 · References (${references.length})`, references, 'detail-reference-item') +
    renderGroup(`反向链接 · Backlinks (${backlinks.length})`, backlinks, 'detail-backlink-item') +
    '</div>';

  el.innerHTML =
    '<div class="detail-links-header">' +
    '<span class="detail-links-kicker">LINKS · 双链关系</span>' +
    '</div>' +
    svgHtml +
    listsHtml;
  el.hidden = false;
}

async function handleWikiLinkClick(link) {
  if (!link) return;
  const ref = String((link.dataset && link.dataset.noteRef) || (typeof link.getAttribute === 'function' ? link.getAttribute('data-note-ref') : '') || '').trim();
  const kind = String((link.dataset && link.dataset.noteRefKind) || (typeof link.getAttribute === 'function' ? link.getAttribute('data-note-ref-kind') : '') || '').trim().toLowerCase();
  if (!ref) return;
  if (kind === 'id') {
    const numericId = Number(ref);
    if (Number.isInteger(numericId) && numericId > 0) {
      openNoteDetail(numericId);
      return;
    }
  }
  const lower = ref.toLowerCase();
  const localMatch = state.notes.find((n) => n && String(n.title || '').trim().toLowerCase() === lower);
  if (localMatch && localMatch.id != null) {
    openNoteDetail(localMatch.id);
    return;
  }
  try {
    const resolveKind = kind === 'id' ? 'id' : 'title';
    const res = await api(`/api/notes/resolve-ref?kind=${encodeURIComponent(resolveKind)}&ref=${encodeURIComponent(ref)}`);
    if (res && res.ok && res.data && res.data.note && res.data.note.id != null) {
      openNoteDetail(res.data.note.id);
      return;
    }
  } catch (_) {
    // Fall through to subtle toast
  }
  showBookmarkToast('未找到对应引用笔记');
}

/* ---------- F21 Tech Poll & Community Notes ---------- */
function normalizePollData(poll) {
  if (!poll || typeof poll !== 'object') return null;
  if (!Array.isArray(poll.options) || poll.options.length === 0) return null;
  return poll;
}

function formatPollExpiryStatus(poll) {
  if (!poll) return '';
  if (poll.isExpired) return '已截止';
  const expiresMs = Date.parse(String(poll.expiresAt || ''));
  if (!Number.isFinite(expiresMs)) return '进行中';
  const diffMs = expiresMs - Date.now();
  if (diffMs <= 0) return '已截止';
  const dayMs = 24 * 60 * 60 * 1000;
  const hourMs = 60 * 60 * 1000;
  if (diffMs >= dayMs) return `剩余 ${Math.ceil(diffMs / dayMs)} 天`;
  if (diffMs >= hourMs) return `剩余 ${Math.ceil(diffMs / hourMs)} 小时`;
  return '即将截止';
}

function renderPollCardHtml(noteId, rawPoll, options = {}) {
  const poll = normalizePollData(rawPoll);
  if (!poll) return '';
  const compact = Boolean(options && options.compact);
  const key = String(noteId);
  const totalVotes = Math.max(0, Number(poll.totalVotes) || 0);
  const expired = Boolean(poll.isExpired);
  const hasVoted = Boolean(poll.hasVoted);
  const showResults = hasVoted || expired;
  const userVotedOptionId = poll.userVotedOptionId != null ? Number(poll.userVotedOptionId) : null;
  const expiryText = formatPollExpiryStatus(poll);
  const statusText = expired ? '已截止' : (hasVoted ? '已投票' : expiryText);
  const statusClass = expired ? ' is-expired' : (hasVoted ? ' is-voted' : '');
  const inFlight = state.pollVoteInFlight.has(key);

  const optionsHtml = poll.options.map((opt) => {
    const optId = opt && opt.id != null ? opt.id : '';
    const label = safeText((opt && opt.label) || '');
    if (!showResults) {
      return (
        `<button class="poll-option-btn${compact ? ' is-compact' : ''}" type="button" ` +
        `data-testid="${compact ? 'card-poll-option-btn' : 'detail-poll-option-btn'}" ` +
        `data-poll-note-id="${escapeAttr(key)}" data-poll-option-id="${escapeAttr(optId)}"` +
        `${inFlight ? ' disabled' : ''}>` +
        `<span class="poll-option-label">${label}</span>` +
        '</button>'
      );
    }
    const pct = Math.max(0, Math.min(100, Math.round(Number(opt && opt.percentage) || 0)));
    const votes = Math.max(0, Number(opt && opt.votes) || 0);
    const isSelected = userVotedOptionId != null && Number(optId) === userVotedOptionId;
    const checkHtml = isSelected ? '<span class="poll-option-check" aria-label="已选项">✓</span>' : '';
    const statsHtml = compact
      ? `<span class="poll-option-pct">${pct}%</span>`
      : `<span class="poll-option-stats"><span class="poll-option-pct">${pct}%</span><span class="poll-option-votes">${votes} 票</span></span>`;
    return (
      `<div class="poll-option-result${compact ? ' is-compact' : ' is-detail'}${isSelected ? ' is-selected' : ''}" ` +
      `data-testid="${compact ? 'card-poll-option-result' : 'detail-poll-option-result'}" ` +
      `data-poll-option-id="${escapeAttr(optId)}">` +
      `<div class="poll-option-result-head"><span class="poll-option-label">${checkHtml}${label}</span>${statsHtml}</div>` +
      `<div class="poll-option-bar-track"><div class="poll-option-bar-fill" style="width: ${pct}%;"></div></div>` +
      '</div>'
    );
  }).join('');

  if (compact) {
    return (
      `<div class="note-poll-card is-compact note-poll-preview" data-testid="card-poll-preview" data-poll-note-id="${escapeAttr(key)}">` +
      '<div class="note-poll-head">' +
      '<span class="note-poll-kicker">投票</span>' +
      `<span class="poll-status-badge${statusClass}">${safeText(statusText)}</span>` +
      '</div>' +
      `<p class="note-poll-question">${safeText(poll.question || '')}</p>` +
      `<div class="note-poll-options">${optionsHtml}</div>` +
      '<div class="note-poll-foot">' +
      `<span class="note-poll-total">${totalVotes} 票</span>` +
      (!expired && hasVoted ? `<span class="meta-dot" aria-hidden="true">·</span><span>${safeText(expiryText)}</span>` : '') +
      '</div>' +
      '</div>'
    );
  }

  return (
    `<div class="note-poll-card is-detail" data-testid="detail-poll-card" data-poll-note-id="${escapeAttr(key)}">` +
    '<div class="note-poll-head">' +
    '<span class="note-poll-kicker">TECH POLL / 技术投票</span>' +
    '<div class="note-poll-head-meta">' +
    `<span class="poll-status-badge${statusClass}" data-testid="detail-poll-status">${safeText(statusText)}</span>` +
    `<span class="note-poll-total" data-testid="detail-poll-total">${totalVotes} 票</span>` +
    '</div>' +
    '</div>' +
    `<h3 class="poll-question" data-testid="detail-poll-question">${safeText(poll.question || '')}</h3>` +
    `<div class="note-poll-options">${optionsHtml}</div>` +
    '<div class="note-poll-foot">' +
    `<span>${safeText(expired ? '投票已截止' : (hasVoted ? `已参与投票 · ${expiryText}` : `点击选项参与投票 · ${expiryText}`))}</span>` +
    '</div>' +
    '</div>'
  );
}

function renderDetailPoll(note) {
  const section = $('detail-poll-section');
  if (!section) return;
  const poll = note ? normalizePollData(note.poll) : null;
  if (!poll) {
    section.hidden = true;
    section.innerHTML = '';
    return;
  }
  section.innerHTML = renderPollCardHtml(note.id, poll, { compact: false });
  section.hidden = false;
}

function syncCardPollDom(noteId, poll) {
  if (!els.notesGrid || typeof els.notesGrid.querySelectorAll !== 'function') return;
  const key = String(noteId);
  const cards = Array.from(els.notesGrid.querySelectorAll('[data-testid="note-card"][data-note-id]'))
    .filter((card) => String(card.dataset && card.dataset.noteId) === key);
  if (cards.length === 0) return;
  const nextHtml = renderPollCardHtml(key, poll, { compact: true });
  cards.forEach((card) => {
    const existing = typeof card.querySelector === 'function' ? card.querySelector('.note-poll-card') : null;
    if (!existing) return;
    if (!nextHtml) {
      if (typeof existing.remove === 'function') existing.remove();
      return;
    }
    if (typeof document !== 'undefined' && typeof document.createElement === 'function' && existing.parentNode && typeof existing.parentNode.replaceChild === 'function') {
      const tmp = document.createElement('div');
      tmp.innerHTML = nextHtml;
      const replacement = tmp.firstElementChild || (tmp.children && tmp.children[0]) || null;
      if (replacement) {
        existing.parentNode.replaceChild(replacement, existing);
      }
    }
  });
}

function syncPollAcrossStateAndDom(noteId, poll) {
  const key = String(noteId);
  const idx = state.notes.findIndex((n) => String(n.id) === key);
  if (idx !== -1) state.notes[idx] = { ...state.notes[idx], poll };
  const pIdx = state.profileNotes.findIndex((n) => String(n.id) === key);
  if (pIdx !== -1) state.profileNotes[pIdx] = { ...state.profileNotes[pIdx], poll };
  if (state.detailNote && String(state.detailNote.id) === key) {
    state.detailNote = { ...state.detailNote, poll };
    renderDetailPoll(state.detailNote);
  }
  syncCardPollDom(key, poll);
}

async function voteNotePoll(noteId, optionId) {
  const key = String(noteId || '');
  const numericOptionId = Number(optionId);
  if (!key || !Number.isInteger(numericOptionId) || numericOptionId <= 0) return;
  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再参与投票');
    return;
  }
  if (state.pollVoteInFlight.has(key)) return;
  state.pollVoteInFlight.add(key);
  if (state.detailNote && String(state.detailNote.id) === key) {
    renderDetailPoll(state.detailNote);
  }
  try {
    const result = await api(`/api/notes/${encodeURIComponent(key)}/poll/vote`, {
      method: 'POST',
      body: JSON.stringify({ optionId: numericOptionId }),
    });
    if (!result.ok) {
      if (result.status === 401) {
        openAuthModal('登录状态已失效，请重新登录');
        return;
      }
      if (result.data && result.data.poll) {
        syncPollAcrossStateAndDom(key, result.data.poll);
      }
      showBookmarkToast((result.data && result.data.error) || '投票失败，请稍后重试');
      return;
    }
    if (result.data && result.data.poll) {
      syncPollAcrossStateAndDom(key, result.data.poll);
    }
    showBookmarkToast('投票已提交');
  } catch (_) {
    showBookmarkToast('网络请求失败，请稍后重试');
  } finally {
    state.pollVoteInFlight.delete(key);
    if (state.detailNote && String(state.detailNote.id) === key) {
      renderDetailPoll(state.detailNote);
    }
    const existingNote = state.notes.find((n) => String(n.id) === key);
    if (existingNote && existingNote.poll) {
      syncCardPollDom(key, existingNote.poll);
    }
  }
}

function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : '';
}

function deriveCommunityNoteSummary(communityNotes) {
  if (!communityNotes || typeof communityNotes !== 'object') {
    return { publishedCount: 0, topPublishedNote: null };
  }
  const list = Array.isArray(communityNotes.notes) ? communityNotes.notes : [];
  const published = list.filter((item) => item && item.status === 'published');
  const top = published[0] || null;
  return {
    publishedCount: Number.isFinite(Number(communityNotes.publishedCount))
      ? Math.max(0, Number(communityNotes.publishedCount))
      : published.length,
    topPublishedNote: top
      ? {
          id: top.id,
          body: top.body || '',
          sourceUrl: top.sourceUrl || null,
          authorUsername: top.authorUsername || '',
          authorResponse: top.authorResponse || null,
          createdAt: top.createdAt || null,
        }
      : null,
  };
}

function syncCardCommunityNoteBadgeDom(noteId, summary) {
  if (!els.notesGrid || typeof els.notesGrid.querySelectorAll !== 'function') return;
  const key = String(noteId);
  const count = Math.max(0, Number(summary && summary.publishedCount) || 0);
  const cards = Array.from(els.notesGrid.querySelectorAll('[data-testid="note-card"][data-note-id]'))
    .filter((card) => String(card.dataset && card.dataset.noteId) === key);
  cards.forEach((card) => {
    const existingBadge = typeof card.querySelector === 'function' ? card.querySelector('.note-cn-badge') : null;
    if (count <= 0) {
      if (existingBadge && typeof existingBadge.remove === 'function') existingBadge.remove();
      return;
    }
    const label = count > 1 ? `社区勘误 · ${count}` : '社区勘误';
    if (existingBadge) {
      existingBadge.textContent = label;
      return;
    }
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    let badgesRow = typeof card.querySelector === 'function' ? card.querySelector('.note-card-meta-badges') : null;
    if (!badgesRow) {
      const body = typeof card.querySelector === 'function' ? card.querySelector('.note-card-body') : null;
      if (!body || typeof body.insertBefore !== 'function') return;
      badgesRow = document.createElement('div');
      badgesRow.className = 'note-card-meta-badges';
      body.insertBefore(badgesRow, body.firstChild || null);
    }
    const pill = document.createElement('span');
    pill.className = 'note-meta-pill note-cn-badge';
    if (typeof pill.setAttribute === 'function') pill.setAttribute('data-testid', 'community-note-badge');
    pill.textContent = label;
    if (typeof badgesRow.appendChild === 'function') badgesRow.appendChild(pill);
  });
}

function syncCommunityNotesAcrossStateAndDom(noteId, communityNotes) {
  const key = String(noteId);
  const summary = deriveCommunityNoteSummary(communityNotes);
  const idx = state.notes.findIndex((n) => String(n.id) === key);
  if (idx !== -1) state.notes[idx] = { ...state.notes[idx], communityNoteSummary: summary };
  const pIdx = state.profileNotes.findIndex((n) => String(n.id) === key);
  if (pIdx !== -1) state.profileNotes[pIdx] = { ...state.profileNotes[pIdx], communityNoteSummary: summary };
  if (state.detailNote && String(state.detailNote.id) === key) {
    state.detailNote = {
      ...state.detailNote,
      communityNotes,
      communityNoteSummary: summary,
    };
    renderDetailCommunityNotes(state.detailNote);
  }
  syncCardCommunityNoteBadgeDom(key, summary);
}

function renderCommunityNoteItemHtml(cn, options = {}) {
  const pending = Boolean(options && options.pending);
  const previewOnly = Boolean(options && options.previewOnly);
  const cnId = String(cn.id);
  const helpfulCount = Math.max(0, Number(cn.helpfulCount) || 0);
  const notHelpfulCount = Math.max(0, Number(cn.notHelpfulCount) || 0);
  const viewerVote = cn.viewerVote === 1 ? 1 : (cn.viewerVote === 0 ? 0 : null);
  const safeUrl = isSafeHttpUrl(cn.sourceUrl);
  const voteBusy = state.cnVoteInFlight.has(cnId);
  const deleteBusy = state.cnDeleteInFlight.has(cnId);
  const respondOpen = !previewOnly && Boolean(cn.canRespond) && String(state.cnRespondOpenId) === cnId;

  const headerTitle = pending
    ? '<span class="cn-card-title">待社区评议 · Pending Note</span><span class="cn-status-pill">需更多评议</span>'
    : '<span class="cn-card-title">社区勘误附注 · Community Note</span><span class="cn-consensus-pill">跨视角共识</span>';
  const authorMeta = cn.authorUsername
    ? `<span class="cn-card-meta">@${safeText(cn.authorUsername)}${cn.createdAt ? ` · ${formatTime(cn.createdAt)}` : ''}</span>`
    : '';
  const sourceHtml = safeUrl
    ? `<a class="cn-source-link" href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer" data-testid="cn-source-link">参考来源：${safeText(safeUrl)}</a>`
    : '';
  const authorResponseHtml = cn.authorResponse
    ? (
      '<div class="cn-author-response" data-testid="cn-author-response">' +
      '<span class="cn-author-response-label">作者回应</span>' +
      `<p class="cn-author-response-text">${safeText(cn.authorResponse)}</p>` +
      '</div>'
    )
    : '';

  const actionsHtml = previewOnly
    ? ''
    : (
      '<div class="cn-card-actions">' +
      `<button class="cn-vote-btn${viewerVote === 1 ? ' is-active' : ''}" type="button" data-testid="cn-vote-helpful" data-cn-action="vote" data-cn-id="${escapeAttr(cnId)}" data-helpful="true" aria-pressed="${viewerVote === 1}"${voteBusy ? ' disabled' : ''}>有帮助 (${helpfulCount})</button>` +
      `<button class="cn-vote-btn${viewerVote === 0 ? ' is-active' : ''}" type="button" data-testid="cn-vote-not-helpful" data-cn-action="vote" data-cn-id="${escapeAttr(cnId)}" data-helpful="false" aria-pressed="${viewerVote === 0}"${voteBusy ? ' disabled' : ''}>无帮助 (${notHelpfulCount})</button>` +
      (cn.canRespond
        ? `<button class="cn-inline-action" type="button" data-testid="cn-respond-toggle" data-cn-action="toggle-respond" data-cn-id="${escapeAttr(cnId)}">${cn.authorResponse ? '编辑作者回应' : '提交作者回应'}</button>`
        : '') +
      (cn.canDelete
        ? `<button class="cn-inline-action is-danger" type="button" data-testid="cn-delete-btn" data-cn-action="delete" data-cn-id="${escapeAttr(cnId)}"${deleteBusy ? ' disabled' : ''}>删除</button>`
        : '') +
      '</div>'
    );

  const respondFormHtml = respondOpen
    ? (
      `<form class="cn-respond-form" data-testid="cn-respond-form" data-cn-respond-form="${escapeAttr(cnId)}" novalidate>` +
      `<textarea class="field-textarea cn-respond-input" data-testid="cn-respond-input" maxlength="500" rows="2" placeholder="以原作者身份回应这条社区勘误（最多 500 字）...">${safeText(cn.authorResponse || '')}</textarea>` +
      '<div class="field-error cn-respond-error" role="alert" hidden></div>' +
      '<div class="cn-form-actions">' +
      `<button class="btn btn-outline cn-form-btn" type="button" data-cn-action="cancel-respond" data-cn-id="${escapeAttr(cnId)}">取消</button>` +
      `<button class="btn btn-primary cn-form-btn" type="submit" data-testid="cn-respond-submit"${state.cnRespondSubmitting ? ' disabled' : ''}>${state.cnRespondSubmitting ? '提交中...' : '保存回应'}</button>` +
      '</div>' +
      '</form>'
    )
    : '';

  return (
    `<div class="cn-card${pending ? ' is-pending' : ' is-published'}" data-testid="${pending ? 'community-note-pending-item' : 'community-note-item'}" data-cn-id="${escapeAttr(cnId)}">` +
    '<div class="cn-card-head">' +
    `<div class="cn-card-head-left">${headerTitle}</div>` +
    authorMeta +
    '</div>' +
    `<p class="cn-card-body">${safeText(cn.body || '')}</p>` +
    sourceHtml +
    authorResponseHtml +
    actionsHtml +
    respondFormHtml +
    '</div>'
  );
}

function renderDetailCommunityNotes(note) {
  const bannerEl = $('detail-community-notes-banner');
  const panelEl = $('detail-community-notes-panel');

  if (!note) {
    if (bannerEl) {
      bannerEl.hidden = true;
      bannerEl.innerHTML = '';
    }
    if (panelEl) {
      panelEl.hidden = true;
      panelEl.innerHTML = '';
    }
    return;
  }

  const cnBundle = note.communityNotes && typeof note.communityNotes === 'object' ? note.communityNotes : null;
  const allNotes = cnBundle && Array.isArray(cnBundle.notes) ? cnBundle.notes : [];
  const publishedNotes = allNotes.filter((item) => item && item.status === 'published');
  const pendingNotes = allNotes.filter((item) => item && item.status === 'needs_more_ratings');

  if (bannerEl) {
    if (publishedNotes.length > 0) {
      bannerEl.innerHTML = publishedNotes
        .map((cn) => renderCommunityNoteItemHtml(cn, { pending: false, previewOnly: false }))
        .join('');
      bannerEl.hidden = false;
    } else if (!cnBundle && note.communityNoteSummary && note.communityNoteSummary.topPublishedNote) {
      bannerEl.innerHTML = renderCommunityNoteItemHtml(note.communityNoteSummary.topPublishedNote, {
        pending: false,
        previewOnly: true,
      });
      bannerEl.hidden = false;
    } else {
      bannerEl.hidden = true;
      bannerEl.innerHTML = '';
    }
  }

  if (panelEl) {
    if (!state.authenticated || !state.user) {
      panelEl.hidden = true;
      panelEl.innerHTML = '';
      return;
    }
    const pubCount = cnBundle ? Math.max(0, Number(cnBundle.publishedCount) || publishedNotes.length) : 0;
    const pendCount = cnBundle ? Math.max(0, Number(cnBundle.pendingCount) || pendingNotes.length) : 0;
    const summaryText = (pubCount > 0 || pendCount > 0)
      ? `已发布 ${pubCount} · 待评议 ${pendCount}`
      : '尚无社区勘误附注';

    const pendingListHtml = pendingNotes.length > 0
      ? (
        '<div class="cn-pending-section" data-testid="cn-pending-list">' +
        `<div class="cn-pending-head">待社区评议（${pendingNotes.length}）· 跨视角多数认为有帮助后将置顶展示</div>` +
        pendingNotes.map((cn) => renderCommunityNoteItemHtml(cn, { pending: true, previewOnly: false })).join('') +
        '</div>'
      )
      : '';

    const composeFormHtml =
      `<form class="cn-compose-form" id="cn-compose-form" data-testid="cn-compose-form" novalidate${state.cnComposeOpen ? '' : ' hidden'}>` +
      '<div class="cn-compose-field">' +
      '<label class="field-label" for="cn-compose-body">补充事实勘误或上下文说明</label>' +
      '<textarea class="field-textarea" id="cn-compose-body" data-testid="cn-compose-body" maxlength="500" rows="3" placeholder="请保持中立、客观，补充可核验的技术事实或版本勘误（最多 500 字）..."></textarea>' +
      '</div>' +
      '<div class="cn-compose-field">' +
      '<label class="field-label" for="cn-compose-source-url">参考来源链接（可选）</label>' +
      '<input class="field-input" id="cn-compose-source-url" data-testid="cn-compose-source-url" type="url" maxlength="400" placeholder="https://..."> ' +
      '</div>' +
      '<div class="field-error" id="cn-compose-error" data-testid="cn-compose-error" role="alert" hidden></div>' +
      '<div class="cn-form-actions">' +
      '<button class="btn btn-outline cn-form-btn" type="button" id="cn-compose-cancel" data-testid="cn-compose-cancel">取消</button>' +
      `<button class="btn btn-primary cn-form-btn" type="submit" id="cn-compose-submit" data-testid="cn-compose-submit"${state.cnComposeSubmitting ? ' disabled' : ''}>${state.cnComposeSubmitting ? '提交中...' : '提交勘误附注'}</button>` +
      '</div>' +
      '</form>';

    panelEl.innerHTML =
      '<div class="cn-panel-head">' +
      '<div class="cn-panel-title-wrap">' +
      '<span class="cn-panel-kicker">COMMUNITY NOTES / 社区勘误附注</span>' +
      `<span class="cn-panel-summary">${safeText(summaryText)}</span>` +
      '</div>' +
      `<button class="btn btn-outline cn-compose-toggle" type="button" id="cn-compose-toggle" data-testid="cn-compose-toggle" aria-expanded="${state.cnComposeOpen}">${state.cnComposeOpen ? '收起表单' : '+ 补充社区勘误附注'}</button>` +
      '</div>' +
      composeFormHtml +
      pendingListHtml;
    panelEl.hidden = false;
  }
}

async function voteCommunityNote(cnId, helpful) {
  const key = String(cnId || '');
  if (!key) return;
  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再评议社区勘误');
    return;
  }
  if (state.cnVoteInFlight.has(key)) return;
  state.cnVoteInFlight.add(key);
  if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
  try {
    const result = await api(`/api/community-notes/${encodeURIComponent(key)}/vote`, {
      method: 'POST',
      body: JSON.stringify({ helpful: Boolean(helpful) }),
    });
    if (!result.ok) {
      if (result.status === 401) {
        openAuthModal('登录状态已失效，请重新登录');
        return;
      }
      showBookmarkToast((result.data && result.data.error) || '评议提交失败，请稍后重试');
      return;
    }
    if (result.data && result.data.communityNotes && state.detailNote) {
      syncCommunityNotesAcrossStateAndDom(state.detailNote.id, result.data.communityNotes);
    }
    showBookmarkToast('已记录评议');
  } catch (_) {
    showBookmarkToast('网络请求失败，请稍后重试');
  } finally {
    state.cnVoteInFlight.delete(key);
    if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
  }
}

async function submitCommunityNoteCreate(formEl) {
  if (!state.detailNote || !formEl) return;
  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再补充社区勘误');
    return;
  }
  if (state.cnComposeSubmitting) return;
  const bodyEl = formEl.querySelector('#cn-compose-body');
  const urlEl = formEl.querySelector('#cn-compose-source-url');
  const errEl = formEl.querySelector('#cn-compose-error');
  const body = bodyEl ? bodyEl.value.trim() : '';
  const sourceUrl = urlEl ? urlEl.value.trim() : '';
  const showErr = (msg) => {
    if (!errEl) return;
    errEl.textContent = msg || '';
    errEl.hidden = !msg;
  };
  if (!body) {
    showErr('请输入勘误附注内容');
    return;
  }
  if (body.length > 500) {
    showErr('勘误附注内容最多 500 个字符');
    return;
  }
  if (sourceUrl && !/^https?:\/\/\S+$/i.test(sourceUrl)) {
    showErr('参考来源链接必须以 http:// 或 https:// 开头');
    return;
  }
  showErr('');
  state.cnComposeSubmitting = true;
  const submitBtn = formEl.querySelector('#cn-compose-submit');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '提交中...';
  }
  try {
    const noteId = String(state.detailNote.id);
    const payload = sourceUrl ? { body, sourceUrl } : { body };
    const result = await api(`/api/notes/${encodeURIComponent(noteId)}/community-notes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!result.ok) {
      if (result.status === 401) {
        openAuthModal('登录状态已失效，请重新登录');
        return;
      }
      showErr((result.data && result.data.error) || '提交失败，请稍后重试');
      return;
    }
    state.cnComposeOpen = false;
    if (result.data && result.data.communityNotes) {
      syncCommunityNotesAcrossStateAndDom(noteId, result.data.communityNotes);
    }
    showBookmarkToast('已提交社区勘误，等待社区评议');
  } catch (_) {
    showErr('网络请求失败，请稍后重试');
  } finally {
    state.cnComposeSubmitting = false;
    if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
  }
}

async function submitCommunityNoteResponse(cnId, formEl) {
  const key = String(cnId || '');
  if (!key || !formEl || !state.detailNote) return;
  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再提交作者回应');
    return;
  }
  if (state.cnRespondSubmitting) return;
  const inputEl = formEl.querySelector('.cn-respond-input');
  const errEl = formEl.querySelector('.cn-respond-error');
  const response = inputEl ? inputEl.value.trim() : '';
  const showErr = (msg) => {
    if (!errEl) return;
    errEl.textContent = msg || '';
    errEl.hidden = !msg;
  };
  if (!response) {
    showErr('请输入作者回应内容');
    return;
  }
  if (response.length > 500) {
    showErr('作者回应最多 500 个字符');
    return;
  }
  showErr('');
  state.cnRespondSubmitting = true;
  const submitBtn = formEl.querySelector('[type="submit"]');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '提交中...';
  }
  try {
    const result = await api(`/api/community-notes/${encodeURIComponent(key)}/respond`, {
      method: 'POST',
      body: JSON.stringify({ response }),
    });
    if (!result.ok) {
      if (result.status === 401) {
        openAuthModal('登录状态已失效，请重新登录');
        return;
      }
      showErr((result.data && result.data.error) || '回应提交失败，请稍后重试');
      return;
    }
    state.cnRespondOpenId = null;
    if (result.data && result.data.communityNotes && state.detailNote) {
      syncCommunityNotesAcrossStateAndDom(state.detailNote.id, result.data.communityNotes);
    }
    showBookmarkToast('已保存作者回应');
  } catch (_) {
    showErr('网络请求失败，请稍后重试');
  } finally {
    state.cnRespondSubmitting = false;
    if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
  }
}

async function deleteCommunityNote(cnId) {
  const key = String(cnId || '');
  if (!key || !state.detailNote) return;
  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再执行操作');
    return;
  }
  if (state.cnDeleteInFlight.has(key)) return;
  state.cnDeleteInFlight.add(key);
  if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
  try {
    const result = await api(`/api/community-notes/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
    if (!result.ok) {
      if (result.status === 401) {
        openAuthModal('登录状态已失效，请重新登录');
        return;
      }
      showBookmarkToast((result.data && result.data.error) || '删除失败，请稍后重试');
      return;
    }
    if (String(state.cnRespondOpenId) === key) state.cnRespondOpenId = null;
    if (result.data && result.data.communityNotes && state.detailNote) {
      syncCommunityNotesAcrossStateAndDom(state.detailNote.id, result.data.communityNotes);
    }
    showBookmarkToast('已删除社区勘误附注');
  } catch (_) {
    showBookmarkToast('网络请求失败，请稍后重试');
  } finally {
    state.cnDeleteInFlight.delete(key);
    if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
  }
}

/* ---------- F14: Note Version History & Line-Level Diff ---------- */
function syncRevisionToggleButton(note) {
  const btn = $('toggle-revisions-btn');
  const badge = $('detail-revision-count-badge');
  if (!btn) return;
  if (!note) {
    btn.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('is-active');
    if (badge) badge.textContent = '1';
    return;
  }
  const count = Math.max(1, Number(note.revisionCount) || Number(state.revisionsTotal) || 1);
  if (badge) badge.textContent = String(count);
  btn.hidden = false;
  btn.setAttribute('aria-expanded', state.revisionsOpen ? 'true' : 'false');
  btn.classList.toggle('is-active', Boolean(state.revisionsOpen));
}

function syncRevisionsCompareButtons() {
  const prevBtn = $('revisions-compare-prev-btn');
  const curBtn = $('revisions-compare-current-btn');
  const isCurrent = state.revisionsCompareMode === 'current';
  if (prevBtn) {
    prevBtn.classList.toggle('is-active', !isCurrent);
    prevBtn.setAttribute('aria-pressed', isCurrent ? 'false' : 'true');
  }
  if (curBtn) {
    curBtn.classList.toggle('is-active', isCurrent);
    curBtn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
  }
}

function setRevisionsPanelError(message) {
  state.revisionsError = message || '';
  const el = $('revisions-panel-error');
  if (!el) return;
  el.textContent = state.revisionsError;
  el.hidden = !state.revisionsError;
}

function resetRevisionsPanel({ hideButton = false } = {}) {
  state.revisionsOpen = false;
  state.revisionsNoteId = null;
  state.revisionsLoading = false;
  state.revisionsError = '';
  state.revisionsList = [];
  state.revisionsCurrentNumber = 1;
  state.revisionsTotal = 0;
  state.revisionsCanRollback = false;
  state.revisionsSelectedId = null;
  state.revisionsCompareMode = 'prev';
  state.revisionsDiffLoading = false;
  state.revisionsDiffError = '';
  state.revisionsDiffData = null;
  state.revisionsRollbackInFlight = false;
  state.revisionsSeq += 1;
  state.revisionsDiffSeq += 1;

  const panel = $('detail-revisions-panel');
  if (panel) panel.hidden = true;
  const errEl = $('revisions-panel-error');
  if (errEl) {
    errEl.textContent = '';
    errEl.hidden = true;
  }
  const timelineEl = $('revisions-timeline');
  if (timelineEl) timelineEl.innerHTML = '';
  const diffEl = $('revisions-diff-view');
  if (diffEl) diffEl.innerHTML = '';

  const btn = $('toggle-revisions-btn');
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('is-active');
    if (hideButton) btn.hidden = true;
  }
  syncRevisionsCompareButtons();
}

function closeRevisionsPanel({ restoreFocus = false } = {}) {
  if (!state.revisionsOpen) return;
  state.revisionsOpen = false;
  const panel = $('detail-revisions-panel');
  if (panel) panel.hidden = true;
  const btn = $('toggle-revisions-btn');
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('is-active');
    if (restoreFocus && typeof btn.focus === 'function') {
      try {
        btn.focus();
      } catch (_) {
        // Ignore focus errors in virtual DOMs
      }
    }
  }
}

function openRevisionsPanel() {
  if (!state.detailNote) return;
  state.revisionsOpen = true;
  const panel = $('detail-revisions-panel');
  if (panel) panel.hidden = false;
  syncRevisionToggleButton(state.detailNote);
  syncRevisionsCompareButtons();
  loadNoteRevisions(state.detailNote.id);
}

function toggleRevisionsPanel() {
  if (state.revisionsOpen) {
    closeRevisionsPanel();
  } else {
    openRevisionsPanel();
  }
}

function renderRevisionsTimeline() {
  const container = $('revisions-timeline');
  if (!container) return;

  if (state.revisionsLoading && state.revisionsList.length === 0) {
    container.innerHTML = '<div class="revisions-diff-empty">正在加载版本历史...</div>';
    return;
  }
  if (state.revisionsList.length === 0) {
    container.innerHTML = '<div class="revisions-diff-empty">暂无历史版本记录</div>';
    return;
  }

  const compareCurrent = state.revisionsCompareMode === 'current';
  container.innerHTML = state.revisionsList
    .map((rev) => {
      const selected = String(rev.id) === String(state.revisionsSelectedId);
      const isCurrent = Boolean(rev.isCurrent || rev.revisionNumber === state.revisionsCurrentNumber);
      const added = compareCurrent
        ? Math.max(0, Number(rev.vsCurrent?.added_lines ?? rev.vsCurrentAddedLines) || 0)
        : Math.max(0, Number(rev.added_lines) || 0);
      const removed = compareCurrent
        ? Math.max(0, Number(rev.vsCurrent?.removed_lines ?? rev.vsCurrentRemovedLines) || 0)
        : Math.max(0, Number(rev.removed_lines) || 0);
      const editorLabel = rev.editorUsername ? `@${safeText(rev.editorUsername)}` : '@系统';
      const timeLabel = safeText(formatTime(rev.createdAt));
      return `
        <button
          type="button"
          class="revision-item${selected ? ' is-selected' : ''}"
          role="listitem"
          data-revision-id="${safeText(rev.id)}"
          data-revision-number="${safeText(rev.revisionNumber)}"
          data-testid="revision-item-${safeText(rev.revisionNumber)}"
          aria-current="${selected ? 'true' : 'false'}"
        >
          <span class="revision-item-top">
            <span class="revision-item-ver">v${safeText(rev.revisionNumber)}${isCurrent ? '<span class="revision-current-pill">当前</span>' : ''}</span>
            <span class="revision-item-stats">
              <span class="revision-stat-add">+${added}</span>
              <span class="revision-stat-remove">-${removed}</span>
            </span>
          </span>
          <span class="revision-item-meta">
            <span>${editorLabel}</span>
            <span aria-hidden="true">·</span>
            <span>${timeLabel}</span>
          </span>
          <span class="revision-item-title">${safeText(rev.title || '')}</span>
        </button>
      `;
    })
    .join('');
}

function renderRevisionDiffView() {
  const container = $('revisions-diff-view');
  if (!container) return;

  if (state.revisionsDiffLoading) {
    container.innerHTML = '<div class="revisions-diff-empty">正在计算行级差异...</div>';
    return;
  }
  if (state.revisionsDiffError) {
    container.innerHTML = `<div class="revisions-diff-empty">${safeText(state.revisionsDiffError)}</div>`;
    return;
  }
  const data = state.revisionsDiffData;
  if (!data || !data.revision) {
    container.innerHTML = '<div class="revisions-diff-empty">请选择左侧版本查看行级 Diff</div>';
    return;
  }

  const rev = data.revision;
  const baseRev = data.baseRevision;
  const isCurrent = Number(rev.revisionNumber) === Number(state.revisionsCurrentNumber);
  const compareTarget = data.compareTarget === 'current' ? 'current' : 'prev';

  let headingLabel = `v${rev.revisionNumber}`;
  if (compareTarget === 'current') {
    headingLabel = isCurrent
      ? `v${rev.revisionNumber}（当前版本）`
      : `v${rev.revisionNumber} → 当前版 v${state.revisionsCurrentNumber}`;
  } else if (baseRev && baseRev.revisionNumber != null) {
    headingLabel = `v${baseRev.revisionNumber} → v${rev.revisionNumber}`;
  } else {
    headingLabel = `初始版本 v${rev.revisionNumber}`;
  }

  const added = Math.max(0, Number(data.added_lines) || 0);
  const removed = Math.max(0, Number(data.removed_lines) || 0);
  const editorText = rev.editorUsername ? `@${safeText(rev.editorUsername)}` : '@系统';
  const timeText = safeText(formatTime(rev.createdAt));

  const showRollback = Boolean(state.revisionsCanRollback && !isCurrent);
  const rollbackBtnHtml = showRollback
    ? `<button type="button" class="btn btn-primary revision-rollback-btn" id="revision-rollback-btn" data-testid="revision-rollback-btn" data-revision-id="${safeText(rev.id)}"${state.revisionsRollbackInFlight ? ' disabled' : ''}>${state.revisionsRollbackInFlight ? '回滚中...' : '回滚为此版本'}</button>`
    : '';

  const metaParts = [];
  if (data.titleDiff && data.titleDiff.changed) {
    const beforeTitleHtml = data.titleDiff.before
      ? `<span class="revisions-meta-removed">${safeText(data.titleDiff.before)}</span><span aria-hidden="true">→</span>`
      : '';
    metaParts.push(`
      <div class="revisions-meta-diff-row" data-testid="revision-title-diff">
        <span class="revisions-meta-diff-key">TITLE</span>
        ${beforeTitleHtml}
        <span class="revisions-meta-added">${safeText(data.titleDiff.after || '')}</span>
      </div>
    `);
  }
  if (data.tagsDiff && data.tagsDiff.changed) {
    const removedPills = (data.tagsDiff.removed || [])
      .map((tag) => `<span class="revisions-tag-pill is-remove">-${safeText(tag)}</span>`)
      .join('');
    const addedPills = (data.tagsDiff.added || [])
      .map((tag) => `<span class="revisions-tag-pill is-add">+${safeText(tag)}</span>`)
      .join('');
    metaParts.push(`
      <div class="revisions-meta-diff-row" data-testid="revision-tags-diff">
        <span class="revisions-meta-diff-key">TAGS</span>
        ${removedPills}${addedPills}
      </div>
    `);
  }
  const metaHtml = metaParts.length > 0 ? `<div class="revisions-meta-diff">${metaParts.join('')}</div>` : '';

  const diff = data.diff || { hunks: [], lines: [], unchanged_lines: 0, changed: false };
  const hunks = Array.isArray(diff.hunks) ? diff.hunks : [];
  let diffBodyHtml = '';
  if (hunks.length === 0) {
    diffBodyHtml = `<div class="revisions-diff-unchanged">当前对比下正文无行级变更（共 ${Number(diff.unchanged_lines) || 0} 行一致）</div>`;
  } else {
    const showHunkHeaders = hunks.length > 1 || (hunks[0] && (hunks[0].oldStart > 1 || hunks[0].newStart > 1));
    const renderedHunks = hunks
      .map((hunk) => {
        const headerHtml = showHunkHeaders
          ? `<div class="diff-hunk-header">@@ -${Number(hunk.oldStart) || 0},${Number(hunk.oldLines) || 0} +${Number(hunk.newStart) || 0},${Number(hunk.newLines) || 0} @@</div>`
          : '';
        const linesHtml = (hunk.lines || [])
          .map((line) => {
            const type = line.type === 'add' ? 'add' : (line.type === 'remove' ? 'remove' : 'equal');
            const gutter = type === 'add' ? '+' : (type === 'remove' ? '-' : ' ');
            const oldNo = line.oldLine != null ? String(line.oldLine) : '';
            const newNo = line.newLine != null ? String(line.newLine) : '';
            return `<div class="diff-line is-${type}" data-diff-type="${type}"><span class="diff-ln diff-ln-old">${safeText(oldNo)}</span><span class="diff-ln diff-ln-new">${safeText(newNo)}</span><span class="diff-gutter" aria-hidden="true">${gutter}</span><span class="diff-line-text">${safeText(line.text)}</span></div>`;
          })
          .join('');
        return `${headerHtml}${linesHtml}`;
      })
      .join('');
    diffBodyHtml = `<div class="revisions-diff-scroll"><div class="revisions-diff-lines">${renderedHunks}</div></div>`;
  }

  container.innerHTML = `
    <div class="revisions-diff-head">
      <div class="revisions-diff-head-meta">
        <span class="revisions-diff-label">${safeText(headingLabel)}</span>
        <span class="revisions-diff-submeta">${editorText} · ${timeText} · <span class="revision-stat-add">+${added}</span> / <span class="revision-stat-remove">-${removed}</span></span>
      </div>
      ${rollbackBtnHtml}
    </div>
    ${metaHtml}
    ${diffBodyHtml}
  `;
}

async function loadNoteRevisions(noteId, { selectRevisionId = null } = {}) {
  const key = String(noteId);
  const seq = ++state.revisionsSeq;
  state.revisionsNoteId = key;
  state.revisionsLoading = true;
  setRevisionsPanelError('');
  renderRevisionsTimeline();

  let result;
  try {
    result = await api(`/api/notes/${encodeURIComponent(key)}/revisions`);
  } catch (_) {
    if (seq !== state.revisionsSeq || !state.detailNote || String(state.detailNote.id) !== key) return;
    state.revisionsLoading = false;
    setRevisionsPanelError('加载版本历史失败，请稍后重试');
    renderRevisionsTimeline();
    return;
  }

  if (seq !== state.revisionsSeq || !state.detailNote || String(state.detailNote.id) !== key) return;
  state.revisionsLoading = false;

  if (!result.ok || !result.data) {
    setRevisionsPanelError((result.data && result.data.error) || '加载版本历史失败');
    renderRevisionsTimeline();
    return;
  }

  const list = Array.isArray(result.data.revisions) ? result.data.revisions : [];
  state.revisionsList = list;
  state.revisionsCurrentNumber = Number(result.data.currentRevisionNumber) || 1;
  state.revisionsTotal = Number(result.data.totalRevisions) || list.length || 1;
  state.revisionsCanRollback = Boolean(result.data.canRollback);

  if (state.detailNote && String(state.detailNote.id) === key) {
    state.detailNote.revisionCount = state.revisionsTotal;
    syncRevisionToggleButton(state.detailNote);
  }

  let nextSelected = null;
  if (selectRevisionId != null && list.some((r) => String(r.id) === String(selectRevisionId))) {
    nextSelected = String(selectRevisionId);
  } else if (state.revisionsSelectedId != null && list.some((r) => String(r.id) === String(state.revisionsSelectedId))) {
    nextSelected = String(state.revisionsSelectedId);
  } else if (list.length > 0) {
    nextSelected = String(list[0].id);
  }
  state.revisionsSelectedId = nextSelected;
  renderRevisionsTimeline();

  if (nextSelected) {
    await loadRevisionDiff(key, nextSelected, state.revisionsCompareMode);
  } else {
    state.revisionsDiffData = null;
    renderRevisionDiffView();
  }
}

async function loadRevisionDiff(noteId, revId, compareMode = state.revisionsCompareMode) {
  const key = String(noteId);
  const seq = ++state.revisionsDiffSeq;
  const mode = compareMode === 'current' ? 'current' : 'prev';
  state.revisionsDiffLoading = true;
  state.revisionsDiffError = '';
  renderRevisionDiffView();

  let result;
  try {
    result = await api(
      `/api/notes/${encodeURIComponent(key)}/revisions/${encodeURIComponent(revId)}/diff?compare=${encodeURIComponent(mode)}`
    );
  } catch (_) {
    if (seq !== state.revisionsDiffSeq || !state.detailNote || String(state.detailNote.id) !== key) return;
    state.revisionsDiffLoading = false;
    state.revisionsDiffError = '加载版本差异失败，请稍后重试';
    renderRevisionDiffView();
    return;
  }

  if (seq !== state.revisionsDiffSeq || !state.detailNote || String(state.detailNote.id) !== key) return;
  state.revisionsDiffLoading = false;

  if (!result.ok || !result.data) {
    state.revisionsDiffError = (result.data && result.data.error) || '无法获取该版本差异';
    state.revisionsDiffData = null;
    renderRevisionDiffView();
    return;
  }

  state.revisionsDiffData = result.data;
  renderRevisionDiffView();
}

async function handleRollbackRevision(revId) {
  if (!state.detailNote || state.revisionsRollbackInFlight) return;
  const noteId = String(state.detailNote.id);
  state.revisionsRollbackInFlight = true;
  setRevisionsPanelError('');
  renderRevisionDiffView();

  let result;
  try {
    result = await api(
      `/api/notes/${encodeURIComponent(noteId)}/revisions/${encodeURIComponent(revId)}/rollback`,
      { method: 'POST' }
    );
  } catch (_) {
    state.revisionsRollbackInFlight = false;
    setRevisionsPanelError('回滚请求失败，请检查网络后重试');
    renderRevisionDiffView();
    return;
  }

  state.revisionsRollbackInFlight = false;

  if (!result.ok || !result.data || !result.data.note) {
    setRevisionsPanelError((result.data && result.data.error) || '回滚失败');
    renderRevisionDiffView();
    return;
  }

  const updatedNote = result.data.note;
  const fromRev = Number(result.data.rolledBackFromRevisionNumber) || 1;
  const totalRevs = Number(result.data.totalRevisions) || Number(updatedNote.revisionCount) || 1;
  const merged = {
    ...updatedNote,
    revisionCount: totalRevs,
  };

  const idx = state.notes.findIndex((n) => String(n.id) === noteId);
  if (idx !== -1) {
    state.notes[idx] = { ...state.notes[idx], ...merged };
    renderNotes();
  }
  if (state.detailNote && String(state.detailNote.id) === noteId) {
    state.detailNote = { ...state.detailNote, ...merged };
    renderDetail(state.detailNote, false);
    const readingTimeLabelEl = $('detail-reading-time-label');
    if (readingTimeLabelEl) {
      readingTimeLabelEl.textContent = formatReadingMetaLabel(state.detailNote);
    }
    updateDetailReadingProgress();
  }

  await loadNoteRevisions(noteId, {
    selectRevisionId: result.data.revision ? result.data.revision.id : null,
  });
  updateDetailReadingProgress();
  showBookmarkToast(`已回滚至 v${fromRev} 并生成 v${totalRevs}`);
}

function renderDetail(note, loading = false) {
  const titleEl = $('detail-title');
  const authorEl = $('detail-author');
  const timeEl = $('detail-time');
  const editedBadgeEl = $('detail-edited-badge');
  const continueThreadBtn = $('detail-continue-thread-btn');
  const editBtn = $('detail-edit-btn');
  const deleteBtn = $('detail-delete-btn');
  const copyLinkBtn = $('copy-note-link-btn');
  const exportBtn = $('open-export-card-btn');
  const typoBtn = $('toggle-typo-popover-btn');
  const zenBtn = $('toggle-zen-mode-btn');
  const readingProgressEl = $('detail-reading-progress');
  const readingTimeLabelEl = $('detail-reading-time-label');
  const readingTimeEl = $('detail-reading-time');
  const tagsEl = $('detail-tags');
  const bodyEl = $('detail-body');
  const likeBtn = $('detail-like-btn');
  const bookmarkBtn = $('detail-bookmark-btn');
  const quoteBtn = $('detail-quote-btn');
  const quoteCountEl = $('detail-quote-count');

  if (!note) {
    state.detailImages = [];
    state.detailImageIndex = 0;
    renderDetailCarousel();
    titleEl.textContent = '';
    authorEl.textContent = '';
    timeEl.textContent = '';
    readingTimeEl.textContent = '';
    tagsEl.innerHTML = '';
    bodyEl.innerHTML = loading ? '<p class="detail-loading">加载笔记中...</p>' : '<p class="detail-loading">无法加载该笔记</p>';
    if (editedBadgeEl) editedBadgeEl.hidden = true;
    if (continueThreadBtn) continueThreadBtn.hidden = true;
    if (editBtn) editBtn.hidden = true;
    if (deleteBtn) deleteBtn.hidden = true;
    if (exportBtn) exportBtn.hidden = true;
    resetCopyNoteLinkButton({ hide: true });
    resetRevisionsPanel({ hideButton: true });
    resetDetailReadingControls({ hideControls: true });
    if (quoteCountEl) {
      quoteCountEl.textContent = '0';
      quoteCountEl.hidden = true;
    }
    if (quoteBtn) quoteBtn.setAttribute('aria-label', '引用转发');
    renderDetailThreadChain(null);
    renderDetailQuoteCard(null);
    renderDetailPoll(null);
    renderDetailCommunityNotes(null);
    renderDetailLinksSection(null);
    hideDeleteConfirm();
    clearDetailToc();
    syncLikeButton(likeBtn, false, 0);
    syncBookmarkButton(bookmarkBtn, false, 0);
    syncDetailCommentCount(0);
    return;
  }

  state.detailImages = normalizeNoteImages(note);
  if (state.detailImageIndex >= state.detailImages.length) {
    state.detailImageIndex = 0;
  }
  renderDetailCarousel();
  if (state.lightboxOpen) {
    if (state.detailImages.length === 0) closeLightbox();
    else renderLightbox();
  }

  titleEl.textContent = note.title || '';
  authorEl.textContent = `@${note.authorUsername || ''}`;
  timeEl.textContent = formatTime(note.createdAt);
  if (editedBadgeEl) editedBadgeEl.hidden = !isNoteEdited(note);
  const canEdit = canMutateNote(note, 'canEdit');
  const canDelete = canMutateNote(note, 'canDelete');
  if (continueThreadBtn) continueThreadBtn.hidden = !canEdit;
  if (editBtn) editBtn.hidden = !canEdit;
  if (deleteBtn) deleteBtn.hidden = !canDelete;
  if (exportBtn) exportBtn.hidden = false;
  if (typoBtn) typoBtn.hidden = false;
  if (zenBtn) zenBtn.hidden = false;
  if (copyNoteLinkNoteId !== null && copyNoteLinkNoteId !== String(note.id)) {
    resetCopyNoteLinkButton();
  }
  if (copyLinkBtn) copyLinkBtn.hidden = false;
  syncRevisionToggleButton(note);
  applyReadingTypography(state.readingTypography, { persist: false });
  if (readingProgressEl) readingProgressEl.hidden = false;
  if (readingTimeLabelEl) readingTimeLabelEl.textContent = formatReadingMetaLabel(note);
  if (!canDelete) hideDeleteConfirm();
  const quoteCount = Math.max(0, Number(note.quoteCount) || 0);
  if (quoteCountEl) {
    quoteCountEl.textContent = String(quoteCount);
    quoteCountEl.hidden = quoteCount <= 0;
  }
  if (quoteBtn) {
    quoteBtn.setAttribute('aria-label', quoteCount > 0 ? `引用转发（已被引用 ${quoteCount} 次）` : '引用转发');
  }
  readingTimeEl.textContent = getNoteReadingTimeText(note);
  const activeLower = state.activeTag.toLowerCase();
  const detailTags = Array.isArray(note.tags) ? note.tags.filter((t) => typeof t === 'string' && t.trim()) : [];
  tagsEl.innerHTML = detailTags.map((tag) => {
    const active = state.activeTag && tag.toLowerCase() === activeLower;
    return `<span class="note-tag${active ? ' is-active' : ''}"${active ? ' aria-pressed="true"' : ''}>${safeText(tag)}</span>`;
  }).join('');
  renderDetailThreadChain(note);
  renderDetailQuoteCard(note);
  renderDetailPoll(note);
  renderDetailCommunityNotes(note);
  bodyEl.innerHTML = renderMarkdown(note.content || '');
  enhanceCodeBlocks(bodyEl);
  buildDetailToc(bodyEl);
  renderDetailLinksSection(note);
  syncLikeButton(likeBtn, note.liked, note.likeCount);
  syncBookmarkButton(bookmarkBtn, note.bookmarked, note.bookmarkCount);
  syncDetailCommentCount(note.commentCount);
  updateDetailReadingProgress();
}

function openNoteDetail(id, options = {}) {
  return openDetail(id, options);
}

function openDetail(id, options = {}) {
  const key = String(id);
  const detailModal = $('detail-modal');
  const wasDetailOpen = Boolean(state.activeModal === 'detail' && detailModal && !detailModal.hidden && detailFlipController.getState().phase !== 'closing');
  const sourceEl = (options && options.sourceEl) ? options.sourceEl : null;
  const shouldAnimateOpen = !wasDetailOpen && !(options && options.immediate === true) && canAnimateFlip();
  const firstRect = (shouldAnimateOpen && sourceEl)
    ? (() => {
        const rect = safeGetRect(sourceEl);
        return (rect && isRectNearViewportSafe(rect, getViewportSize())) ? rect : null;
      })()
    : null;

  resetCopyNoteLinkButton();
  const numericId = normalizeValidNoteId(id);
  if (numericId !== null) {
    syncUrlNoteParam(numericId);
  }

  state.detailSourceNoteId = sourceEl ? key : null;
  if (sourceEl) {
    lastDetailTriggerEl = sourceEl;
  } else if (!wasDetailOpen) {
    lastDetailTriggerEl = (typeof document !== 'undefined' && document.activeElement) ? document.activeElement : null;
  }

  const cached = state.notes.find((n) => String(n.id) === key);
  if (state.revisionsNoteId !== key) {
    resetRevisionsPanel();
  }
  state.detailNote = cached ? { ...cached } : null;
  state.detailImages = cached ? normalizeNoteImages(cached) : [];
  state.detailImageIndex = 0;
  closeLightbox();
  state.comments = [];
  state.commentsNoteId = key;
  state.commentsError = '';
  state.commentSubmitting = false;
  state.cnComposeOpen = false;
  state.cnRespondOpenId = null;
  hideDeleteConfirm();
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
  const layoutEl = getDetailLayoutEl(scrollEl);
  if (layoutEl && layoutEl !== scrollEl) layoutEl.scrollTop = 0;
  renderDetail(state.detailNote, !cached);
  if (shouldAnimateOpen && detailModal) {
    startDetailOpenTransition(detailModal, firstRect);
  }
  const detailPromise = fetchDetail(key, options);
  loadComments(key);
  return detailPromise;
}

async function fetchDetail(id, options = {}) {
  const seq = ++state.detailSeq;
  let result;
  try {
    result = await api(`/api/notes/${encodeURIComponent(id)}`);
  } catch (_) {
    if (seq !== state.detailSeq || state.activeModal !== 'detail') return false;
    closeDetail({ immediate: true });
    showBookmarkToast('未找到该笔记或已被作者删除');
    return false;
  }
  if (seq !== state.detailSeq || state.activeModal !== 'detail') return false;
  if (!result.ok || !result.data || !result.data.note) {
    closeDetail({ immediate: true });
    showBookmarkToast('未找到该笔记或已被作者删除');
    return false;
  }
  const fresh = result.data.note;
  state.detailNote = fresh;
  const index = state.notes.findIndex((n) => String(n.id) === String(id));
  if (index !== -1) state.notes[index] = { ...state.notes[index], ...fresh };
  renderDetail(fresh, false);
  return true;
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
  highlightPendingComment();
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
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    const commentNodes = Array.from(document.querySelectorAll('[data-comment-id]'));
    const matchNode = commentNodes.find((el) => el && el.dataset && String(el.dataset.commentId) === key);
    if (matchNode && typeof matchNode.querySelector === 'function') {
      triggerMicroPulse(matchNode.querySelector('.comment-like-btn'));
    }
  }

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
  if (state.detailNote && String(state.detailNote.id) === key) {
    triggerMicroPulse($('detail-like-btn'));
  }
  const likeCard = findVisibleSourceCard(key);
  if (likeCard && typeof likeCard.querySelector === 'function') {
    triggerMicroPulse(likeCard.querySelector('.like-btn'));
  }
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

/* ---------- Bookmarks & Toast ---------- */
let bookmarkToastTimer = null;
let bookmarkToastNoteId = null;

function hideBookmarkToast() {
  clearTimeout(bookmarkToastTimer);
  bookmarkToastTimer = null;
  bookmarkToastNoteId = null;
  const toast = els.bookmarkToast;
  if (toast) toast.hidden = true;
}

function showBookmarkToast(message, noteId = null) {
  const toast = els.bookmarkToast;
  const textEl = $('bookmark-toast-text');
  const actionBtn = $('bookmark-toast-action');
  if (!toast || !textEl) return;
  clearTimeout(bookmarkToastTimer);
  textEl.textContent = message || '';
  bookmarkToastNoteId = noteId != null ? String(noteId) : null;
  if (actionBtn) {
    actionBtn.hidden = bookmarkToastNoteId === null;
  }
  toast.hidden = false;
  bookmarkToastTimer = setTimeout(hideBookmarkToast, 3200);
}

function applyBookmarkToViews(noteId, bookmarked, bookmarkCount, folderIds) {
  const key = String(noteId);
  const nextBookmarked = Boolean(bookmarked);
  const nextCount = normalizeBookmarkCount(bookmarkCount);
  const nextFolderIds = nextBookmarked ? normalizeFolderIds(folderIds) : [];

  state.notes.forEach((note) => {
    if (String(note.id) === key) {
      note.bookmarked = nextBookmarked;
      note.bookmarkCount = nextCount;
      note.bookmarkedFolderIds = nextFolderIds.slice();
    }
  });
  if (state.detailNote && String(state.detailNote.id) === key) {
    state.detailNote.bookmarked = nextBookmarked;
    state.detailNote.bookmarkCount = nextCount;
    state.detailNote.bookmarkedFolderIds = nextFolderIds.slice();
    syncBookmarkButton($('detail-bookmark-btn'), nextBookmarked, nextCount);
  }
  const card = Array.from(els.notesGrid.querySelectorAll('[data-note-id]'))
    .find((el) => el.dataset.noteId === key);
  if (card) syncBookmarkButton(card.querySelector('.bookmark-btn'), nextBookmarked, nextCount);
}

function requireAuthForBookmark(noteId) {
  state.pendingCompose = false;
  state.pendingBookmarksView = false;
  state.pendingBookmarkNoteId = noteId != null ? String(noteId) : null;
  if (state.activeModal === 'detail' && state.detailNote) {
    state.pendingDetailNoteId = String(state.detailNote.id);
  } else {
    state.pendingDetailNoteId = null;
  }
  openAuthModal('请先登录后再收藏笔记');
}

function removeNoteFromBookmarksViewIfNeeded(noteId, bookmarked, folderIds) {
  if (state.viewMode !== 'bookmarks') return;
  const key = String(noteId);
  const ids = normalizeFolderIds(folderIds);
  const shouldRemove = !bookmarked || (
    state.activeFolderId !== null && !ids.includes(Number(state.activeFolderId))
  );
  if (!shouldRemove) return;
  const before = state.notes.length;
  state.notes = state.notes.filter((n) => String(n.id) !== key);
  if (state.notes.length < before) {
    state.total = Math.max(0, state.total - 1);
    renderNotes();
  }
}

async function toggleBookmark(id) {
  const key = String(id);
  if (!state.authenticated) {
    requireAuthForBookmark(key);
    return;
  }
  if (state.bookmarkInFlight.has(key)) return;
  state.bookmarkInFlight.add(key);
  try {
    const result = await api(`/api/notes/${encodeURIComponent(key)}/bookmark`, {
      method: 'POST',
      body: '{}',
    });
    if (!result.ok) {
      if (result.status === 401 || /登录|认证|auth/i.test((result.data && result.data.error) || '')) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        requireAuthForBookmark(key);
        return;
      }
      showBookmarkToast(formatServerError(result.data, '收藏操作失败，请稍后重试'));
      return;
    }
    const bookmarked = Boolean(result.data.bookmarked);
    const bookmarkCount = normalizeBookmarkCount(result.data.bookmarkCount);
    const folderIds = normalizeFolderIds(result.data.folderIds);
    applyBookmarkToViews(key, bookmarked, bookmarkCount, folderIds);
    if (state.detailNote && String(state.detailNote.id) === key) {
      triggerMicroPulse($('detail-bookmark-btn'));
    }
    const bookmarkCard = findVisibleSourceCard(key);
    if (bookmarkCard && typeof bookmarkCard.querySelector === 'function') {
      triggerMicroPulse(bookmarkCard.querySelector('.bookmark-btn'));
    }

    if (state.viewMode === 'bookmarks') {
      removeNoteFromBookmarksViewIfNeeded(key, bookmarked, folderIds);
      await loadBookmarkFolders();
    }

    if (bookmarked) {
      const targetFolder = folderIds.length
        ? state.bookmarkFolders.find((f) => Number(f.id) === folderIds[0])
        : null;
      const folderName = targetFolder ? targetFolder.name : '默认收藏';
      showBookmarkToast(`已收藏到「${folderName}」`, key);
    } else {
      showBookmarkToast('已取消收藏');
    }
  } catch (_) {
    showBookmarkToast('网络请求失败，请稍后重试');
  } finally {
    state.bookmarkInFlight.delete(key);
  }
}

/* ---------- Bookmark Folder Picker Modal ---------- */
function setBookmarkModalError(message) {
  const el = $('bookmark-modal-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function getNoteById(noteId) {
  const key = String(noteId);
  if (state.detailNote && String(state.detailNote.id) === key) return state.detailNote;
  return state.notes.find((n) => String(n.id) === key) || null;
}

function renderBookmarkModalFolders(loading = false) {
  const listEl = $('bookmark-folder-list');
  if (!listEl) return;
  if (loading && state.bookmarkFolders.length === 0) {
    listEl.innerHTML = '<div class="bookmark-folder-empty">加载收藏夹中...</div>';
    return;
  }
  if (!Array.isArray(state.bookmarkFolders) || state.bookmarkFolders.length === 0) {
    listEl.innerHTML = '<div class="bookmark-folder-empty">暂无收藏夹，请在下方新建</div>';
    return;
  }
  listEl.innerHTML = state.bookmarkFolders.map((folder) => {
    const id = Number(folder.id);
    const checked = state.bookmarkModalSelectedIds.has(id);
    const defaultBadge = folder.isDefault ? ' <span class="folder-default-badge">默认</span>' : '';
    const count = normalizeBookmarkCount(folder.noteCount);
    return (
      `<label class="bookmark-folder-option" data-testid="bookmark-folder-option" data-folder-id="${escapeAttr(id)}">` +
      `<input class="bookmark-folder-checkbox" type="checkbox" data-folder-id="${escapeAttr(id)}"${checked ? ' checked' : ''}>` +
      `<span class="bookmark-folder-option-name">${safeText(folder.name)}${defaultBadge}</span>` +
      `<span class="bookmark-folder-option-count">${count}</span>` +
      '</label>'
    );
  }).join('');
}

async function openBookmarkModal(noteId) {
  const key = String(noteId);
  if (!state.authenticated) {
    requireAuthForBookmark(key);
    return;
  }
  hideBookmarkToast();
  const note = getNoteById(key);
  state.bookmarkModalNoteId = key;
  state.bookmarkModalSelectedIds = new Set(normalizeFolderIds(note && note.bookmarkedFolderIds));
  state.bookmarkModalSaving = false;

  const input = $('bookmark-new-folder-input');
  if (input) input.value = '';
  setBookmarkModalError('');

  const unbookmarkBtn = $('bookmark-modal-unbookmark');
  if (unbookmarkBtn) {
    unbookmarkBtn.hidden = !(note && note.bookmarked);
    unbookmarkBtn.disabled = false;
  }
  const saveBtn = $('bookmark-modal-save');
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = '保存';
  }

  if (els.bookmarkModal) els.bookmarkModal.hidden = false;
  document.body.classList.add('modal-open');

  renderBookmarkModalFolders(true);
  await loadBookmarkFolders();
  if (state.bookmarkModalNoteId !== key) return;
  renderBookmarkModalFolders(false);
}

function closeBookmarkModal() {
  if (els.bookmarkModal) els.bookmarkModal.hidden = true;
  state.bookmarkModalNoteId = null;
  state.bookmarkModalSelectedIds = new Set();
  state.bookmarkModalSaving = false;
  const input = $('bookmark-new-folder-input');
  if (input) input.value = '';
  setBookmarkModalError('');
  if (!state.activeModal && !state.profileModalOpen && !state.lightboxOpen) {
    document.body.classList.remove('modal-open');
  }
}

/* ---------- Author Profile Modal ---------- */
function renderProfileTabs() {
  const isSelf = Boolean(state.profileData && state.profileData.isSelf);
  const postsBtn = $('profile-tab-posts');
  const bookmarksBtn = $('profile-tab-bookmarks');
  const likesBtn = $('profile-tab-likes');
  if (bookmarksBtn) bookmarksBtn.hidden = !isSelf;

  const tabs = [
    { el: postsBtn, key: 'posts' },
    { el: bookmarksBtn, key: 'bookmarks' },
    { el: likesBtn, key: 'likes' },
  ];
  tabs.forEach(({ el, key }) => {
    if (!el) return;
    const active = state.profileTab === key;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', String(active));
  });
  const profileTabs = (typeof document !== 'undefined' && typeof document.querySelector === 'function')
    ? document.querySelector('.profile-tabs')
    : null;
  if (profileTabs) syncTabIndicator(profileTabs, '.profile-tab.is-active');
}

function renderProfilePagination() {
  const wrap = $('profile-pagination');
  const loadMoreBtn = $('profile-load-more-btn');
  const endHint = $('profile-end-hint');
  if (!wrap) return;
  if (state.profileNotes.length === 0 || state.profileLoading) {
    wrap.hidden = true;
    if (loadMoreBtn) loadMoreBtn.hidden = true;
    if (endHint) endHint.hidden = true;
    return;
  }
  wrap.hidden = false;
  const hasMore = Boolean(state.profilePagination.hasMore);
  const loadingMore = Boolean(state.profilePagination.loadingMore);
  if (loadMoreBtn) {
    loadMoreBtn.hidden = !hasMore;
    loadMoreBtn.disabled = loadingMore;
    loadMoreBtn.textContent = loadingMore ? '加载中...' : '加载更多';
  }
  if (endHint) {
    endHint.hidden = hasMore || state.profileNotes.length === 0;
  }
}

function renderProfileHeader() {
  const errorEl = $('profile-error');
  const headerEl = $('profile-header');
  const avatarEl = $('profile-avatar');
  const usernameEl = $('profile-username');
  const submetaEl = $('profile-submeta');
  const followingEl = $('profile-stat-following');
  const followersEl = $('profile-stat-followers');
  const likesEl = $('profile-stat-likes');
  const followBtn = $('profile-follow-btn');
  const dmBtn = $('profile-dm-btn');
  const blockBtn = $('profile-block-btn');

  if (errorEl) {
    errorEl.textContent = state.profileError || '';
    errorEl.hidden = !state.profileError;
  }
  const profile = state.profileData;
  if (!profile) {
    if (headerEl) headerEl.hidden = Boolean(state.profileError);
    if (avatarEl) avatarEl.textContent = '';
    if (usernameEl) usernameEl.textContent = state.profileLoading ? '加载中...' : '';
    if (submetaEl) submetaEl.textContent = '';
    if (followingEl) followingEl.textContent = '0';
    if (followersEl) followersEl.textContent = '0';
    if (likesEl) likesEl.textContent = '0';
    if (followBtn) followBtn.hidden = true;
    if (dmBtn) dmBtn.hidden = true;
    if (blockBtn) blockBtn.hidden = true;
    return;
  }

  if (headerEl) headerEl.hidden = false;
  if (avatarEl) {
    const trimmed = String(profile.username || '').trim();
    avatarEl.textContent = trimmed ? Array.from(trimmed)[0].toUpperCase() : '?';
  }
  if (usernameEl) usernameEl.textContent = `@${profile.username || ''}`;
  if (submetaEl) {
    if (profile.bio) {
      submetaEl.textContent = String(profile.bio);
    } else {
      const joined = formatDate(profile.createdAt);
      submetaEl.textContent = joined ? `加入于 ${joined}` : '';
    }
  }
  const stats = profile.stats || {};
  if (followingEl) followingEl.textContent = String(Math.max(0, Number(stats.followingCount) || 0));
  if (followersEl) followersEl.textContent = String(Math.max(0, Number(stats.followerCount) || 0));
  if (likesEl) likesEl.textContent = String(Math.max(0, Number(stats.likeReceivedCount) || 0));

  if (followBtn) {
    if (profile.isSelf) {
      followBtn.hidden = true;
    } else {
      const isFollowing = Boolean(profile.isFollowing);
      followBtn.hidden = false;
      followBtn.disabled = Boolean(state.profileFollowInFlight);
      followBtn.classList.toggle('is-following', isFollowing);
      followBtn.setAttribute('aria-pressed', String(isFollowing));
      followBtn.textContent = isFollowing ? '已关注' : '关注';
    }
  }
  if (dmBtn) {
    dmBtn.hidden = Boolean(profile.isSelf);
  }
  if (blockBtn) {
    if (profile.isSelf) {
      blockBtn.hidden = true;
    } else {
      const isBlocked = Boolean(profile.isBlockedByMe);
      blockBtn.hidden = false;
      blockBtn.disabled = Boolean(state.profileBlockInFlight);
      blockBtn.classList.toggle('is-blocked', isBlocked);
      blockBtn.setAttribute('aria-pressed', String(isBlocked));
      blockBtn.textContent = isBlocked ? '已拉黑' : '拉黑';
    }
  }
}

function renderProfileNotes() {
  const listEl = $('profile-notes-list');
  if (!listEl) return;

  if (state.profileLoading && state.profileNotes.length === 0) {
    listEl.innerHTML = '<div class="profile-empty" data-testid="profile-loading">加载中...</div>';
    renderProfilePagination();
    return;
  }
  if (state.profileError && !state.profileData) {
    listEl.innerHTML = '';
    renderProfilePagination();
    return;
  }
  if (!Array.isArray(state.profileNotes) || state.profileNotes.length === 0) {
    const emptyText = state.profileTab === 'bookmarks'
      ? '暂无收藏笔记'
      : (state.profileTab === 'likes' ? '暂无点赞笔记' : '暂未发布笔记');
    listEl.innerHTML = `<div class="profile-empty" data-testid="profile-empty">${safeText(emptyText)}</div>`;
    renderProfilePagination();
    return;
  }

  listEl.innerHTML = state.profileNotes.map((note) => {
    const images = normalizeNoteImages(note);
    const thumbHtml = images.length > 0
      ? `<img class="profile-note-thumb" src="${escapeAttr(images[0].url)}" alt="${escapeAttr(note.title || '')}" loading="lazy">`
      : '';
    const summaryRaw = extractPlainSummary(note.summary || note.content || '');
    const excerptHtml = summaryRaw ? `<p class="profile-note-excerpt">${safeText(summaryRaw)}</p>` : '';
    const likeCount = Math.max(0, Number(note.likeCount) || 0);
    const commentCount = normalizeCommentCount(note.commentCount);
    return (
      `<button class="profile-note-item" type="button" data-testid="profile-note-item" data-note-id="${escapeAttr(note.id)}">` +
      '<div class="profile-note-main">' +
      `<h3 class="profile-note-title">${safeText(note.title || '')}</h3>` +
      excerptHtml +
      '<div class="profile-note-meta">' +
      `<span>@${safeText(note.authorUsername || '')}</span>` +
      `<span>${safeText(formatDate(note.createdAt))}</span>` +
      `<span>赞 ${likeCount}</span>` +
      `<span>评 ${commentCount}</span>` +
      '</div>' +
      '</div>' +
      thumbHtml +
      '</button>'
    );
  }).join('');
  renderProfilePagination();
}

function renderProfileModal() {
  renderProfileHeader();
  renderProfileTabs();
  renderProfileNotes();
}

async function loadProfile({ tab = state.profileTab, append = false } = {}) {
  const userId = state.profileUserId;
  if (!userId) return;

  if (append) {
    if (state.profilePagination.loadingMore || !state.profilePagination.hasMore || state.profilePagination.nextOffset == null) {
      return;
    }
    state.profilePagination.loadingMore = true;
    renderProfilePagination();
  }

  const seq = append ? state.profileSeq : ++state.profileSeq;
  const offset = append ? Number(state.profilePagination.nextOffset) || 0 : 0;
  const limit = state.profilePagination.limit || FEED_PAGE_SIZE;

  if (!append) {
    state.profileLoading = true;
    state.profileError = '';
    state.profileTab = tab;
    renderProfileModal();
  }

  let result;
  try {
    result = await api(`/api/users/${encodeURIComponent(userId)}/profile?tab=${encodeURIComponent(tab)}&limit=${limit}&offset=${offset}`);
  } catch (_) {
    if (seq !== state.profileSeq) return;
    if (append) {
      state.profilePagination.loadingMore = false;
      renderProfilePagination();
    } else {
      state.profileLoading = false;
      state.profileError = '加载作者主页失败，请稍后重试';
      renderProfileModal();
    }
    return;
  }
  if (seq !== state.profileSeq) return;

  if (!result.ok) {
    if (append) {
      state.profilePagination.loadingMore = false;
      renderProfilePagination();
      return;
    }
    state.profileLoading = false;
    state.profileError = formatServerError(
      result.data,
      result.status === 404
        ? '用户不存在'
        : (result.status === 403 ? '无权查看该内容' : '加载作者主页失败')
    );
    if (result.status === 404) state.profileData = null;
    renderProfileModal();
    return;
  }

  state.profileLoading = false;
  state.profileError = '';
  if (result.data.profile) {
    state.profileData = result.data.profile;
  }
  const resolvedTab = result.data.tab || tab;
  state.profileTab = resolvedTab;
  const incoming = Array.isArray(result.data.notes) ? result.data.notes : [];
  if (append) {
    const existingIds = new Set(state.profileNotes.map((n) => String(n.id)));
    const uniqueNew = incoming.filter((n) => n && !existingIds.has(String(n.id)));
    state.profileNotes = [...state.profileNotes, ...uniqueNew];
  } else {
    state.profileNotes = incoming;
  }
  state.profilePagination = {
    limit: Number(result.data.limit) || limit,
    offset: Number(result.data.offset) || offset,
    total: typeof result.data.total === 'number' ? result.data.total : state.profileNotes.length,
    hasMore: Boolean(result.data.hasMore),
    nextOffset: result.data.nextOffset != null ? Number(result.data.nextOffset) : null,
    loadingMore: false,
  };
  renderProfileModal();
}

async function openProfileModal(userId, options = {}) {
  const key = String(userId == null ? '' : userId).trim();
  if (!key) return;
  const modal = els.profileModal || $('profile-modal');
  if (!modal) return;

  closeSearchDropdown();
  const isSameUser = state.profileUserId === key;
  state.profileUserId = key;
  state.profileModalOpen = true;
  state.profileError = '';
  state.profileMutatedFollow = false;
  state.profileTab = options.tab || 'posts';
  if (!isSameUser) {
    state.profileData = null;
  }
  state.profileNotes = [];
  state.profilePagination = createPaginationState();

  modal.hidden = false;
  document.body.classList.add('modal-open');
  syncAllTabIndicators();
  await loadProfile({ tab: state.profileTab, append: false });
  syncAllTabIndicators();
}

function closeProfileModal({ refreshFollowing = true } = {}) {
  const modal = els.profileModal || $('profile-modal');
  if (modal) modal.hidden = true;
  const shouldRefresh = refreshFollowing && state.profileMutatedFollow && state.feed === 'following';
  state.profileModalOpen = false;
  state.profileFollowInFlight = false;
  state.profileBlockInFlight = false;
  state.profileMutatedFollow = false;
  state.profileSeq += 1;
  syncBodyModalOpenClass();
  if (shouldRefresh) {
    loadNotes();
  }
}

async function toggleProfileFollow() {
  if (!state.profileUserId || !state.profileData || state.profileData.isSelf) return;
  if (!state.authenticated) {
    const targetId = state.profileUserId;
    closeProfileModal({ refreshFollowing: false });
    state.pendingCompose = false;
    state.pendingBookmarksView = false;
    state.pendingBookmarkNoteId = null;
    state.pendingDetailNoteId = null;
    state.pendingFollowUserId = targetId;
    openAuthModal('请先登录后再关注作者');
    return;
  }
  if (state.profileFollowInFlight) return;

  const targetId = String(state.profileUserId);
  const wasFollowing = Boolean(state.profileData.isFollowing);
  let followSucceeded = false;
  state.profileFollowInFlight = true;
  state.profileError = '';
  renderProfileHeader();

  try {
    const result = await api(`/api/users/${encodeURIComponent(targetId)}/follow`, {
      method: wasFollowing ? 'DELETE' : 'POST',
    });
    if (!result.ok) {
      if (result.status === 401) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        closeProfileModal({ refreshFollowing: false });
        state.pendingFollowUserId = targetId;
        openAuthModal('请先登录后再关注作者');
        return;
      }
      state.profileError = formatServerError(result.data, '操作失败，请稍后重试');
      renderProfileHeader();
      return;
    }
    if (state.profileData && String(state.profileUserId) === targetId) {
      state.profileData.isFollowing = Boolean(result.data.isFollowing);
      if (!state.profileData.stats) state.profileData.stats = {};
      if (typeof result.data.followerCount === 'number') {
        state.profileData.stats.followerCount = result.data.followerCount;
      }
      if (typeof result.data.followingCount === 'number') {
        state.profileData.stats.followingCount = result.data.followingCount;
      }
      state.profileMutatedFollow = true;
    }
    followSucceeded = true;
    if (state.feed === 'following') {
      loadNotes();
    }
  } catch (_) {
    state.profileError = '网络请求失败，请稍后重试';
  } finally {
    state.profileFollowInFlight = false;
    renderProfileHeader();
    if (followSucceeded) {
      triggerMicroPulse($('profile-follow-btn'));
    }
  }
}

async function submitModalNewFolder(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const input = $('bookmark-new-folder-input');
  const submitBtn = $('bookmark-new-folder-submit');
  const name = input ? input.value.trim() : '';
  if (!name) {
    setBookmarkModalError('请输入收藏夹名称');
    if (input && typeof input.focus === 'function') input.focus();
    return;
  }
  if (name.length > 30) {
    setBookmarkModalError('收藏夹名称最多 30 个字符');
    return;
  }
  setBookmarkModalError('');
  if (submitBtn) submitBtn.disabled = true;
  try {
    const result = await api('/api/bookmarks/folders', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    if (!result.ok) {
      if (result.status === 401) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        closeBookmarkModal();
        openAuthModal('请先登录后再收藏笔记');
        return;
      }
      setBookmarkModalError(formatServerError(result.data, '创建收藏夹失败'));
      return;
    }
    const created = result.data && result.data.folder;
    if (created) {
      state.bookmarkFolders = [...state.bookmarkFolders, created];
      state.bookmarkModalSelectedIds.add(Number(created.id));
    }
    if (input) input.value = '';
    renderBookmarkModalFolders(false);
    if (state.viewMode === 'bookmarks') renderBookmarkFolderBar();
  } catch (_) {
    setBookmarkModalError('网络请求失败，请稍后重试');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function saveBookmarkFolders(explicitFolderIds = null) {
  if (state.bookmarkModalSaving) return;
  const noteId = state.bookmarkModalNoteId;
  if (!noteId) return;
  const folderIds = Array.isArray(explicitFolderIds)
    ? normalizeFolderIds(explicitFolderIds)
    : [...state.bookmarkModalSelectedIds];

  const saveBtn = $('bookmark-modal-save');
  const unbookmarkBtn = $('bookmark-modal-unbookmark');
  state.bookmarkModalSaving = true;
  setBookmarkModalError('');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中...';
  }
  if (unbookmarkBtn) unbookmarkBtn.disabled = true;

  try {
    const result = await api(`/api/notes/${encodeURIComponent(noteId)}/bookmark`, {
      method: 'POST',
      body: JSON.stringify({ folderIds }),
    });
    if (!result.ok) {
      if (result.status === 401) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        closeBookmarkModal();
        requireAuthForBookmark(noteId);
        return;
      }
      setBookmarkModalError(formatServerError(result.data, '保存收藏夹失败'));
      return;
    }
    const bookmarked = Boolean(result.data.bookmarked);
    const bookmarkCount = normalizeBookmarkCount(result.data.bookmarkCount);
    const nextFolderIds = normalizeFolderIds(result.data.folderIds);
    applyBookmarkToViews(noteId, bookmarked, bookmarkCount, nextFolderIds);

    if (state.viewMode === 'bookmarks') {
      removeNoteFromBookmarksViewIfNeeded(noteId, bookmarked, nextFolderIds);
      await loadBookmarkFolders();
    }

    closeBookmarkModal();
    if (bookmarked) {
      showBookmarkToast('已更新收藏夹', noteId);
    } else {
      showBookmarkToast('已取消收藏');
    }
  } catch (_) {
    setBookmarkModalError('网络请求失败，请稍后重试');
  } finally {
    state.bookmarkModalSaving = false;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存';
    }
    if (unbookmarkBtn) unbookmarkBtn.disabled = false;
  }
}

/* ---------- Notifications ---------- */
function syncNotificationEntryExpanded() {
  const btn = els.openNotificationsBtn || $('open-notifications-btn');
  if (!btn) return;
  const expanded = Boolean(state.authenticated && state.user && state.activeModal === 'notifications');
  btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}

function setNotifUnreadCount(value) {
  const num = Number(value);
  state.notifUnreadCount = Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  renderNotificationsBadge();
}

function renderNotificationsBadge() {
  const btn = els.openNotificationsBtn || $('open-notifications-btn');
  const dot = els.notifUnreadDot || $('notif-unread-dot');
  const countEl = els.notifUnreadCount || $('notif-unread-count');
  const readAllBtn = els.notifReadAllBtn || $('notif-read-all-btn');
  const isAuthed = Boolean(state.authenticated && state.user);
  const unread = Math.max(0, Number(state.notifUnreadCount) || 0);

  if (!isAuthed) {
    if (btn) {
      btn.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
    if (dot) dot.hidden = true;
    if (countEl) {
      countEl.hidden = true;
      countEl.textContent = '0';
    }
    if (readAllBtn) readAllBtn.disabled = true;
    return;
  }

  if (btn) btn.hidden = false;
  syncNotificationEntryExpanded();
  if (unread > 0) {
    if (dot) dot.hidden = false;
    if (countEl) {
      countEl.hidden = false;
      countEl.textContent = unread > 99 ? '99+' : String(unread);
    }
  } else {
    if (dot) dot.hidden = true;
    if (countEl) {
      countEl.hidden = true;
      countEl.textContent = '0';
    }
  }
  if (readAllBtn) {
    readAllBtn.disabled = unread <= 0 || state.notifReadAllInFlight;
  }
}

function stopNotifPolling() {
  if (state.notifPollTimer != null) {
    if (typeof clearInterval === 'function') clearInterval(state.notifPollTimer);
    state.notifPollTimer = null;
  }
  stopRealtimeStream();
}

function startNotifPolling() {
  stopNotifPolling();
  if (!state.authenticated || !state.user) return;
  if (hasNativeEventSource()) {
    startRealtimeStream();
    return;
  }
  if (typeof setInterval !== 'function') return;
  state.notifPollTimer = setInterval(() => {
    if (!state.authenticated || !state.user) {
      stopNotifPolling();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    loadUnreadCount();
  }, NOTIF_POLL_INTERVAL_MS);
}

function resetNotificationsState() {
  stopNotifPolling();
  if (notifHighlightTimer != null) {
    clearTimeout(notifHighlightTimer);
    notifHighlightTimer = null;
  }
  state.notifSeq += 1;
  state.notifUnreadSeq += 1;
  state.notifUnreadCount = 0;
  state.notifItems = [];
  state.notifFilter = 'all';
  state.notifTotal = 0;
  state.notifHasMore = false;
  state.notifOffset = 0;
  state.notifLoading = false;
  state.notifLoadingMore = false;
  state.notifError = '';
  state.notifInFlightRead.clear();
  state.notifReadAllInFlight = false;
  state.pendingHighlightCommentId = null;

  const modal = els.notificationsModal || $('notifications-modal');
  if (modal) modal.hidden = true;
  if (state.activeModal === 'notifications') {
    state.activeModal = null;
    syncBodyModalOpenClass();
  }
  renderNotificationsBadge();
  renderNotifications();
}

function handleNotifUnauthorized() {
  state.authenticated = false;
  state.user = null;
  resetUserScopedState();
  renderHeaderAuth();
  renderSearchDropdown();
  updateDraftBadge();
}

async function loadUnreadCount() {
  if (!state.authenticated || !state.user) return;
  const seq = ++state.notifUnreadSeq;
  try {
    const result = await api('/api/notifications/unread-count');
    if (seq !== state.notifUnreadSeq || !state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (result.ok) {
      setNotifUnreadCount(result.data.unreadCount);
    }
  } catch (_) {
    // Keep last known count on transient network failures.
  }
}

function renderNotifications() {
  const filterAll = els.notifFilterAll || $('notif-filter-all');
  const filterUnread = els.notifFilterUnread || $('notif-filter-unread');
  const errorEl = els.notificationsError || $('notifications-error');
  const listEl = els.notificationsList || $('notifications-list');
  const paginationEl = els.notificationsPagination || $('notifications-pagination');
  const loadMoreBtn = els.notifLoadMoreBtn || $('notif-load-more-btn');
  const endHint = els.notifEndHint || $('notif-end-hint');

  const isUnreadTab = state.notifFilter === 'unread';
  if (filterAll) {
    filterAll.classList.toggle('is-active', !isUnreadTab);
    filterAll.setAttribute('aria-selected', !isUnreadTab ? 'true' : 'false');
  }
  if (filterUnread) {
    filterUnread.classList.toggle('is-active', isUnreadTab);
    filterUnread.setAttribute('aria-selected', isUnreadTab ? 'true' : 'false');
  }

  if (errorEl) {
    errorEl.textContent = state.notifError || '';
    errorEl.hidden = !state.notifError;
  }

  renderNotificationsBadge();
  if (!listEl) return;

  if (state.notifLoading && state.notifItems.length === 0) {
    listEl.innerHTML = '<div class="notifications-empty" data-testid="notifications-loading">加载消息中...</div>';
    if (paginationEl) paginationEl.hidden = true;
    return;
  }

  if (!state.notifLoading && state.notifItems.length === 0 && !state.notifError) {
    const emptyText = isUnreadTab ? '暂无未读消息' : '暂无消息通知';
    listEl.innerHTML = `<div class="notifications-empty" data-testid="notifications-empty">${emptyText}</div>`;
    if (paginationEl) paginationEl.hidden = true;
    return;
  }

  listEl.innerHTML = state.notifItems.map((item) => {
    const id = String(item.id);
    const isRead = Boolean(item.isRead);
    const inFlight = state.notifInFlightRead.has(id);
    const typeLabel = NOTIF_TYPE_LABELS[item.type] || '通知';
    const message = safeText(item.message || '');
    const excerptText = item.commentExcerpt ? String(item.commentExcerpt).trim() : '';
    const excerptHtml = excerptText
      ? `<div class="notif-excerpt">${safeText(excerptText)}</div>`
      : '';
    const timeText = safeText(formatTime(item.updatedAt || item.createdAt));
    const markReadBtn = !isRead
      ? `<button class="notif-mark-read-btn" type="button" data-testid="notif-mark-read-btn" data-notif-id="${escapeAttr(id)}"${inFlight ? ' disabled' : ''}>${inFlight ? '处理中...' : '标为已读'}</button>`
      : '';

    return (
      `<div class="notif-item ${isRead ? 'is-read' : 'is-unread'}" data-testid="notif-item" data-notif-id="${escapeAttr(id)}">` +
      `<button class="notif-item-target" type="button" data-testid="notif-item-target" data-notif-id="${escapeAttr(id)}">` +
      '<div class="notif-item-head">' +
      '<span class="notif-item-dot" aria-hidden="true"></span>' +
      `<span class="notif-type-label">${safeText(typeLabel)}</span>` +
      `<time class="notif-time">${timeText}</time>` +
      '</div>' +
      `<div class="notif-message">${message}</div>` +
      excerptHtml +
      '</button>' +
      markReadBtn +
      '</div>'
    );
  }).join('');

  if (paginationEl) {
    if (state.notifItems.length > 0) {
      paginationEl.hidden = false;
      if (loadMoreBtn) {
        loadMoreBtn.hidden = !state.notifHasMore;
        loadMoreBtn.disabled = state.notifLoadingMore;
        loadMoreBtn.textContent = state.notifLoadingMore ? '加载中...' : '加载更多';
      }
      if (endHint) {
        endHint.hidden = state.notifHasMore;
      }
    } else {
      paginationEl.hidden = true;
    }
  }
}

async function loadNotifications({ reset = true, filter = state.notifFilter } = {}) {
  if (!state.authenticated || !state.user) return;
  const nextFilter = filter === 'unread' ? 'unread' : 'all';
  if (reset) {
    state.notifFilter = nextFilter;
    state.notifOffset = 0;
    state.notifLoading = true;
    state.notifLoadingMore = false;
    state.notifError = '';
  } else {
    if (state.notifLoading || state.notifLoadingMore || !state.notifHasMore) return;
    state.notifLoadingMore = true;
    state.notifError = '';
  }

  const offset = reset ? 0 : state.notifOffset;
  const seq = ++state.notifSeq;
  renderNotifications();

  const params = new URLSearchParams({
    filter: state.notifFilter,
    limit: String(state.notifLimit),
    offset: String(offset),
  });

  let result;
  try {
    result = await api(`/api/notifications?${params.toString()}`);
  } catch (_) {
    if (seq !== state.notifSeq || !state.authenticated || !state.user) return;
    state.notifLoading = false;
    state.notifLoadingMore = false;
    state.notifError = '加载消息失败，请稍后重试';
    renderNotifications();
    return;
  }

  if (seq !== state.notifSeq || !state.authenticated || !state.user) return;
  if (result.status === 401) {
    handleNotifUnauthorized();
    return;
  }
  if (!result.ok) {
    state.notifLoading = false;
    state.notifLoadingMore = false;
    state.notifError = formatServerError(result.data, '加载消息失败，请稍后重试');
    renderNotifications();
    return;
  }

  const incoming = Array.isArray(result.data.notifications) ? result.data.notifications : [];
  if (reset) {
    state.notifItems = incoming;
  } else {
    const seen = new Set(state.notifItems.map((n) => String(n.id)));
    incoming.forEach((item) => {
      const idKey = String(item.id);
      if (!seen.has(idKey)) {
        seen.add(idKey);
        state.notifItems.push(item);
      }
    });
  }

  state.notifOffset = offset + incoming.length;
  state.notifTotal = Math.max(0, Number(result.data.total) || 0);
  state.notifHasMore = Boolean(result.data.hasMore);
  state.notifLoading = false;
  state.notifLoadingMore = false;
  state.notifError = '';
  if (result.data.unreadCount !== undefined) {
    setNotifUnreadCount(result.data.unreadCount);
  }
  renderNotifications();
}

function openNotificationsModal() {
  if (!state.authenticated || !state.user) {
    renderNotificationsBadge();
    return;
  }
  closeSearchDropdown();
  if (state.profileModalOpen) {
    closeProfileModal({ refreshFollowing: false });
  }
  openModal('notifications');
  loadNotifications({ reset: true, filter: state.notifFilter });
}

async function markNotificationRead(id) {
  const key = String(id == null ? '' : id);
  if (!state.authenticated || !state.user || !key) return;
  if (state.notifInFlightRead.has(key)) return;
  const item = state.notifItems.find((n) => String(n.id) === key);
  if (item && item.isRead) return;

  state.notifInFlightRead.add(key);
  if (state.activeModal === 'notifications') renderNotifications();

  try {
    const result = await api(`/api/notifications/${encodeURIComponent(key)}/read`, {
      method: 'POST',
      body: '{}',
    });
    if (!state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.notifError = formatServerError(result.data, '标记已读失败，请稍后重试');
      return;
    }
    const target = state.notifItems.find((n) => String(n.id) === key);
    if (target) target.isRead = true;
    if (result.data.unreadCount !== undefined) {
      setNotifUnreadCount(result.data.unreadCount);
    } else {
      setNotifUnreadCount(state.notifUnreadCount - 1);
    }
    broadcastRealtimeEvent('unread_sync', { notifUnreadCount: state.notifUnreadCount });
    if (state.notifFilter === 'unread') {
      state.notifItems = state.notifItems.filter((n) => String(n.id) !== key);
      state.notifTotal = Math.max(0, state.notifTotal - 1);
      state.notifOffset = Math.max(0, state.notifOffset - 1);
    }
    state.notifError = '';
  } catch (_) {
    if (state.authenticated && state.user) {
      state.notifError = '网络请求失败，请稍后重试';
    }
  } finally {
    state.notifInFlightRead.delete(key);
    if (state.authenticated && state.user) {
      renderNotifications();
      renderNotificationsBadge();
    }
  }
}

async function markAllNotificationsRead() {
  if (!state.authenticated || !state.user) return;
  if (state.notifReadAllInFlight || state.notifUnreadCount <= 0) return;

  state.notifReadAllInFlight = true;
  state.notifError = '';
  renderNotificationsBadge();

  try {
    const result = await api('/api/notifications/read-all', {
      method: 'POST',
      body: '{}',
    });
    if (!state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.notifError = formatServerError(result.data, '全部已读失败，请稍后重试');
      return;
    }
    state.notifItems = state.notifItems.map((item) => ({ ...item, isRead: true }));
    setNotifUnreadCount(result.data.unreadCount !== undefined ? result.data.unreadCount : 0);
    broadcastRealtimeEvent('unread_sync', { notifUnreadCount: state.notifUnreadCount });
    if (state.notifFilter === 'unread') {
      state.notifItems = [];
      state.notifTotal = 0;
      state.notifHasMore = false;
      state.notifOffset = 0;
    }
    state.notifError = '';
  } catch (_) {
    if (state.authenticated && state.user) {
      state.notifError = '网络请求失败，请稍后重试';
    }
  } finally {
    state.notifReadAllInFlight = false;
    if (state.authenticated && state.user) {
      renderNotifications();
      renderNotificationsBadge();
    }
  }
}

function highlightPendingComment() {
  if (!state.pendingHighlightCommentId) return;
  const targetId = String(state.pendingHighlightCommentId);
  state.pendingHighlightCommentId = null;

  const listEl = $('comments-list');
  const items = listEl && typeof listEl.querySelectorAll === 'function'
    ? listEl.querySelectorAll('[data-testid="comment-item"]')
    : [];
  const targetEl = Array.from(items).find(
    (el) => (el.getAttribute && el.getAttribute('data-comment-id') === targetId)
      || (el.dataset && String(el.dataset.commentId) === targetId)
  );

  if (targetEl) {
    if (targetEl.classList && typeof targetEl.classList.add === 'function') {
      targetEl.classList.add('is-highlighted');
    }
    if (typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ block: 'center' });
    }
    if (notifHighlightTimer != null) clearTimeout(notifHighlightTimer);
    notifHighlightTimer = setTimeout(() => {
      if (targetEl.classList && typeof targetEl.classList.remove === 'function') {
        targetEl.classList.remove('is-highlighted');
      }
      notifHighlightTimer = null;
    }, NOTIF_HIGHLIGHT_DURATION_MS);
    return;
  }

  const commentsCol = $('detail-comments-col');
  if (commentsCol && typeof commentsCol.scrollIntoView === 'function') {
    commentsCol.scrollIntoView({ block: 'start' });
  }
}

function navigateFromNotification(item) {
  if (!item) return;
  if (!item.isRead) {
    markNotificationRead(item.id);
  }
  closeModal();
  if (item.type === 'follow') {
    const actorId = item.actor && item.actor.id != null ? item.actor.id : null;
    if (actorId != null) {
      openProfileModal(actorId);
    }
    return;
  }
  if ((item.type === 'comment' || item.type === 'reply') && item.noteId != null) {
    state.pendingHighlightCommentId = item.commentId != null ? String(item.commentId) : null;
    openDetail(item.noteId);
    return;
  }
  if ((item.type === 'note_like' || item.type === 'note_bookmark') && item.noteId != null) {
    openDetail(item.noteId);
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
    const prevUserId = state.user && state.user.id != null ? String(state.user.id) : null;
    state.user = result.data.user || { id: null, username };
    state.authenticated = true;
    const nextUserId = state.user && state.user.id != null ? String(state.user.id) : null;
    const shouldCompose = state.pendingCompose;
    const pendingQuote = state.pendingQuoteNote;
    const pendingContinue = state.pendingContinueFromNote;
    const returnDetailId = state.pendingDetailNoteId;
    const shouldOpenBookmarks = state.pendingBookmarksView;
    const pendingBookmarkId = state.pendingBookmarkNoteId;
    const pendingFollowId = state.pendingFollowUserId;
    const shouldOpenDm = state.pendingDmOpen;
    const pendingDmPeer = state.pendingDmPeer;
    state.pendingCompose = false;
    state.pendingQuoteNote = null;
    state.pendingContinueFromNote = null;
    state.pendingDetailNoteId = null;
    state.pendingBookmarksView = false;
    state.pendingBookmarkNoteId = null;
    state.pendingFollowUserId = null;
    state.pendingDmOpen = false;
    state.pendingDmPeer = null;

    resetUserScopedState();
    if (prevUserId !== nextUserId) {
      if (state.feed === 'bookmarks' && !shouldOpenBookmarks) {
        state.feed = 'discover';
        state.viewMode = 'feed';
      }
      updateViewModeUI();
    }

    $('auth-password').value = '';
    setAuthNotice('');
    setAuthError('');
    renderHeaderAuth();
    renderNotificationsBadge();
    renderDmBadge();
    startNotifPolling();
    loadUnreadCount();
    loadDmUnreadCount();
    renderSearchDropdown();
    updateDraftBadge();
    closeModal();
    if (shouldOpenBookmarks) {
      await switchToBookmarksView();
    } else {
      await loadNotes();
      if (pendingQuote) openComposeModal({ quoteNote: pendingQuote });
      else if (pendingContinue) openComposeModal({ continueFromNote: pendingContinue });
      else if (shouldCompose) openComposeModal();
      else if (returnDetailId) openDetail(returnDetailId);
      if (pendingBookmarkId) await openBookmarkModal(pendingBookmarkId);
      if (pendingFollowId) await openProfileModal(pendingFollowId);
      if (shouldOpenDm) await openDmModal({ peer: pendingDmPeer });
    }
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
  saveComposeDraft();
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
  saveComposeDraft();
}

function updateComposePreview() {
  const preview = $('compose-preview');
  const contentEl = $('compose-content');
  if (!preview || !contentEl) return;
  const markdown = contentEl.value.trim();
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

function setComposeHeading(isEdit) {
  const modal = $('compose-modal');
  const kicker = $('compose-kicker');
  const heading = $('compose-heading');
  const submitBtn = $('compose-submit');
  if (modal) modal.setAttribute('aria-label', isEdit ? '编辑笔记' : '发布笔记');
  if (kicker) kicker.textContent = isEdit ? 'NOTE / EDIT' : 'NOTE / COMPOSE';
  if (heading) heading.textContent = isEdit ? '编辑笔记' : '发布笔记';
  if (submitBtn && !submitBtn.disabled) {
    submitBtn.textContent = isEdit ? '保存修改' : '发布';
  }
}

/* ---------- Compose Image Manager ---------- */
function setComposeImagesError(message) {
  const el = $('compose-images-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function renderComposeImages() {
  const counterEl = $('compose-images-counter');
  const listEl = $('compose-images-list');
  const uploadBtn = $('compose-upload-btn');
  const images = Array.isArray(state.composeImages) ? state.composeImages : [];

  if (counterEl) {
    counterEl.textContent = `${images.length} / ${MAX_NOTE_IMAGES}`;
  }
  if (uploadBtn) {
    uploadBtn.disabled = Boolean(state.composeUploading || images.length >= MAX_NOTE_IMAGES);
    uploadBtn.textContent = state.composeUploading ? '上传中...' : '添加图片';
  }
  if (!listEl) return;
  if (images.length === 0) {
    listEl.innerHTML = '';
    return;
  }
  listEl.innerHTML = images.map((img, idx) => {
    const isCover = idx === 0;
    const isLast = idx === images.length - 1;
    const coverBadge = isCover ? '<span class="compose-image-cover-badge" data-testid="compose-image-cover-badge">封面</span>' : '';
    const setCoverBtn = isCover
      ? ''
      : `<button class="compose-image-action-btn" type="button" data-testid="compose-image-cover-btn" data-action="cover" data-image-index="${idx}">设为封面</button>`;
    return (
      `<div class="compose-image-item${isCover ? ' is-cover' : ''}" data-testid="compose-image-item" data-image-id="${escapeAttr(img.id)}" data-image-index="${idx}">` +
      '<div class="compose-image-thumb-wrap">' +
      `<img class="compose-image-thumb" src="${escapeAttr(img.url)}" alt="${escapeAttr(img.filename || `图片 ${idx + 1}`)}">` +
      coverBadge +
      '</div>' +
      '<div class="compose-image-actions">' +
      setCoverBtn +
      `<button class="compose-image-action-btn" type="button" data-testid="compose-image-prev-btn" data-action="prev" data-image-index="${idx}"${isCover ? ' disabled' : ''}>前移</button>` +
      `<button class="compose-image-action-btn" type="button" data-testid="compose-image-next-btn" data-action="next" data-image-index="${idx}"${isLast ? ' disabled' : ''}>后移</button>` +
      `<button class="compose-image-action-btn compose-image-remove-btn" type="button" data-testid="compose-image-remove-btn" data-action="remove" data-image-index="${idx}">移除</button>` +
      '</div>' +
      '</div>'
    );
  }).join('');
}

function deleteUploadedImageBestEffort(imageId) {
  const id = Number(imageId);
  if (!Number.isInteger(id) || id <= 0) return Promise.resolve();
  return fetch(`/api/uploads/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    cache: 'no-store',
  }).catch(() => {});
}

function cleanupEditUploadedImages() {
  if (!state.editUploadedImageIds || state.editUploadedImageIds.size === 0) return;
  const ids = [...state.editUploadedImageIds];
  state.editUploadedImageIds.clear();
  ids.forEach((id) => { deleteUploadedImageBestEffort(id); });
}

function isAllowedImageFile(file) {
  if (!file) return false;
  const mime = typeof file.type === 'string' ? file.type.toLowerCase().trim() : '';
  if (mime) return ALLOWED_IMAGE_TYPES.has(mime);
  const name = typeof file.name === 'string' ? file.name : '';
  return ALLOWED_IMAGE_EXT_RE.test(name);
}

async function handleImageFilesSelected(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (files.length === 0) return;

  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再上传图片');
    return;
  }

  setComposeImagesError('');
  if (state.composeImages.length + files.length > MAX_NOTE_IMAGES) {
    setComposeImagesError(`每篇笔记最多上传 ${MAX_NOTE_IMAGES} 张图片`);
    return;
  }
  for (const file of files) {
    if (!isAllowedImageFile(file)) {
      setComposeImagesError('仅支持 PNG / JPG / WebP / GIF 格式的图片');
      return;
    }
    if (Number(file.size) > MAX_IMAGE_BYTES) {
      setComposeImagesError('单张图片大小不能超过 5MB');
      return;
    }
  }
  if (typeof FormData === 'undefined') {
    setComposeImagesError('当前环境不支持文件上传');
    return;
  }

  const formData = new FormData();
  files.forEach((file) => {
    formData.append('images', file);
  });

  state.composeUploading = true;
  renderComposeImages();
  try {
    const response = await fetch('/api/uploads', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      body: formData,
    });
    let data = {};
    try {
      data = await response.json();
    } catch (_) {
      data = {};
    }
    if (!response.ok) {
      if (response.status === 401) {
        state.authenticated = false;
        state.user = null;
        renderHeaderAuth();
        openAuthModal('请先登录后再上传图片');
        return;
      }
      const fallback = response.status === 413
        ? '单张图片大小不能超过 5MB'
        : '图片上传失败，请稍后重试';
      setComposeImagesError(formatServerError(data, fallback));
      return;
    }
    const uploaded = Array.isArray(data.images)
      ? data.images.map(normalizeImageItem).filter(Boolean)
      : [];
    const isEdit = state.editingNoteId != null;
    uploaded.forEach((img) => {
      state.composeImages.push(img);
      if (isEdit) {
        state.editUploadedImageIds.add(img.id);
      }
    });
    if (!isEdit && uploaded.length > 0) {
      saveComposeDraft();
    }
  } catch (_) {
    setComposeImagesError('网络请求失败，请稍后重试');
  } finally {
    state.composeUploading = false;
    renderComposeImages();
    const inputEl = $('compose-image-input');
    if (inputEl) inputEl.value = '';
  }
}

function setCoverImage(index) {
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx <= 0 || idx >= state.composeImages.length) return;
  const [item] = state.composeImages.splice(idx, 1);
  state.composeImages.unshift(item);
  renderComposeImages();
  if (state.editingNoteId == null) saveComposeDraft();
}

function moveComposeImage(index, delta) {
  const idx = Number(index);
  const target = idx + Number(delta);
  if (
    !Number.isInteger(idx) ||
    !Number.isInteger(target) ||
    idx < 0 ||
    target < 0 ||
    idx >= state.composeImages.length ||
    target >= state.composeImages.length
  ) {
    return;
  }
  const tmp = state.composeImages[idx];
  state.composeImages[idx] = state.composeImages[target];
  state.composeImages[target] = tmp;
  renderComposeImages();
  if (state.editingNoteId == null) saveComposeDraft();
}

function removeComposeImage(index) {
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= state.composeImages.length) return;
  const [removed] = state.composeImages.splice(idx, 1);
  setComposeImagesError('');
  if (state.editingNoteId != null) {
    if (removed && state.editUploadedImageIds.has(removed.id)) {
      state.editUploadedImageIds.delete(removed.id);
      deleteUploadedImageBestEffort(removed.id);
    }
  } else {
    if (removed && !removed.isSeed) {
      deleteUploadedImageBestEffort(removed.id);
    }
    saveComposeDraft();
  }
  renderComposeImages();
}

function renderComposeQuotePreview() {
  const previewEl = $('compose-quote-preview');
  const textEl = $('compose-quote-preview-text');
  if (!previewEl) return;
  if (state.editingNoteId != null || !state.composeQuoteNote || state.composeQuoteNote.id == null) {
    previewEl.hidden = true;
    if (textEl) textEl.textContent = '';
    return;
  }
  const author = state.composeQuoteNote.authorUsername ? `@${state.composeQuoteNote.authorUsername} · ` : '';
  const title = state.composeQuoteNote.title || `笔记 #${state.composeQuoteNote.id}`;
  if (textEl) textEl.textContent = `${author}${title}`;
  previewEl.hidden = false;
}

function renderComposeThreadSelect() {
  const section = $('compose-thread-section');
  const select = $('compose-thread-select');
  const isEditing = state.editingNoteId != null;
  if (section) section.hidden = isEditing;
  if (!select) return;

  const currentVal = isEditing ? '' : String(state.composeThreadValue || '');
  const parts = ['<option value="">独立笔记（不串联）</option>'];
  const knownValues = new Set(['']);

  if (Array.isArray(state.composeUserThreads) && state.composeUserThreads.length > 0) {
    const threadOpts = state.composeUserThreads.map((t) => {
      const val = `thread:${t.threadId}`;
      knownValues.add(val);
      const count = Math.max(1, Number(t.count) || 1);
      const label = `${t.rootTitle || `Thread #${t.threadId}`}（${count} 篇）`;
      return `<option value="${escapeAttr(val)}">${safeText(label)}</option>`;
    }).join('');
    parts.push(`<optgroup label="已有长线程">${threadOpts}</optgroup>`);
  }

  if (Array.isArray(state.composeRecentNotes) && state.composeRecentNotes.length > 0) {
    const noteOpts = state.composeRecentNotes.map((n) => {
      const val = `note:${n.id}`;
      knownValues.add(val);
      const label = n.title || `笔记 #${n.id}`;
      return `<option value="${escapeAttr(val)}">${safeText(label)}</option>`;
    }).join('');
    parts.push(`<optgroup label="续写最近笔记">${noteOpts}</optgroup>`);
  }

  if (currentVal && !knownValues.has(currentVal)) {
    const fallbackText = state.composeThreadFallbackLabel || `续写目标 (${currentVal})`;
    parts.push(`<option value="${escapeAttr(currentVal)}">${safeText(fallbackText)}</option>`);
  }

  select.innerHTML = parts.join('');
  select.value = currentVal;
}

function setComposePollError(message) {
  const errEl = $('compose-poll-error');
  if (!errEl) return;
  errEl.textContent = message || '';
  errEl.hidden = !message;
}

function resetComposePoll() {
  state.composePollEnabled = false;
  state.composePollQuestion = '';
  state.composePollOptions = ['', ''];
  state.composePollDuration = 7;
  setComposePollError('');
  renderComposePoll();
}

function syncComposePollFromDom() {
  const questionEl = $('compose-poll-question');
  if (questionEl) state.composePollQuestion = String(questionEl.value || '');
  const durationEl = $('compose-poll-duration');
  if (durationEl) {
    const parsed = Number(durationEl.value);
    if ([1, 3, 7, 30].includes(parsed)) state.composePollDuration = parsed;
  }
  const optionsWrap = $('compose-poll-options');
  if (optionsWrap && typeof optionsWrap.querySelectorAll === 'function') {
    const inputs = Array.from(optionsWrap.querySelectorAll('.compose-poll-option-input'));
    if (inputs.length >= 2) {
      state.composePollOptions = inputs.slice(0, 4).map((el) => String(el.value || ''));
    }
  }
}

function renderComposePoll() {
  const wrap = $('compose-poll-wrap');
  const toggleBtn = $('compose-poll-toggle');
  const section = $('compose-poll-section');
  const questionEl = $('compose-poll-question');
  const optionsWrap = $('compose-poll-options');
  const addBtn = $('compose-poll-add-option');
  const durationEl = $('compose-poll-duration');
  const isEditing = state.editingNoteId != null;

  if (wrap) wrap.hidden = isEditing;
  const enabled = !isEditing && Boolean(state.composePollEnabled);
  if (toggleBtn) {
    toggleBtn.textContent = enabled ? '− 移除技术投票' : '+ 附带技术投票';
    if (typeof toggleBtn.setAttribute === 'function') {
      toggleBtn.setAttribute('aria-expanded', String(enabled));
    }
    if (toggleBtn.classList) toggleBtn.classList.toggle('is-active', enabled);
  }
  if (section) section.hidden = !enabled;
  if (questionEl && questionEl.value !== state.composePollQuestion) {
    questionEl.value = state.composePollQuestion || '';
  }
  if (durationEl) {
    durationEl.value = String([1, 3, 7, 30].includes(Number(state.composePollDuration)) ? state.composePollDuration : 7);
  }
  if (optionsWrap) {
    const opts = Array.isArray(state.composePollOptions) && state.composePollOptions.length >= 2
      ? state.composePollOptions.slice(0, 4)
      : ['', ''];
    state.composePollOptions = opts;
    const canRemove = opts.length > 2;
    optionsWrap.innerHTML = opts.map((val, idx) => (
      '<div class="compose-poll-option-row">' +
      `<input class="field-input compose-poll-option-input" data-testid="compose-poll-option-input" data-poll-opt-index="${idx}" type="text" maxlength="60" placeholder="选项 ${idx + 1}" value="${escapeAttr(val)}">` +
      (canRemove
        ? `<button class="compose-poll-remove-opt" type="button" data-testid="compose-poll-remove-option" data-poll-remove-index="${idx}" aria-label="移除选项 ${idx + 1}">×</button>`
        : '') +
      '</div>'
    )).join('');
  }
  if (addBtn) {
    const count = Array.isArray(state.composePollOptions) ? state.composePollOptions.length : 2;
    addBtn.disabled = count >= 4;
    addBtn.hidden = count >= 4;
  }
}

function validateComposePoll(fallbackTitle) {
  if (!state.composePollEnabled || state.editingNoteId != null) {
    setComposePollError('');
    return { ok: true, poll: null };
  }
  syncComposePollFromDom();
  const question = String(state.composePollQuestion || '').trim();
  if (question.length > 140) {
    setComposePollError('投票问题最多 140 个字符');
    return { ok: false, poll: null };
  }
  const rawOptions = Array.isArray(state.composePollOptions) ? state.composePollOptions : [];
  if (rawOptions.length < 2 || rawOptions.length > 4) {
    setComposePollError('请填写 2–4 个投票选项');
    return { ok: false, poll: null };
  }
  const cleanOptions = [];
  const seenLower = new Set();
  for (let i = 0; i < rawOptions.length; i += 1) {
    const trimmed = String(rawOptions[i] || '').trim();
    if (!trimmed) {
      setComposePollError(`请填写第 ${i + 1} 个投票选项`);
      return { ok: false, poll: null };
    }
    if (trimmed.length > 60) {
      setComposePollError('每个投票选项最多 60 个字符');
      return { ok: false, poll: null };
    }
    const lower = trimmed.toLowerCase();
    if (seenLower.has(lower)) {
      setComposePollError('投票选项不能重复');
      return { ok: false, poll: null };
    }
    seenLower.add(lower);
    cleanOptions.push(trimmed);
  }
  const durationDays = [1, 3, 7, 30].includes(Number(state.composePollDuration))
    ? Number(state.composePollDuration)
    : 7;
  setComposePollError('');
  return {
    ok: true,
    poll: {
      question: question || String(fallbackTitle || '').trim().slice(0, 140) || '技术投票',
      options: cleanOptions,
      durationDays,
    },
  };
}

function resetComposeRelations() {
  state.composeQuoteNote = null;
  state.composeThreadValue = '';
  state.composeThreadFallbackLabel = '';
  renderComposeQuotePreview();
  renderComposeThreadSelect();
  resetComposePoll();
}

async function loadComposeThreads(preferredValue = '') {
  if (!state.authenticated || state.editingNoteId != null) return;
  const seq = ++state.composeThreadsSeq;
  let result;
  try {
    result = await api('/api/users/me/threads');
  } catch (_) {
    return;
  }
  if (seq !== state.composeThreadsSeq || state.editingNoteId != null) return;
  if (!result || !result.ok || !result.data) return;
  state.composeUserThreads = Array.isArray(result.data.threads) ? result.data.threads : [];
  state.composeRecentNotes = Array.isArray(result.data.recentNotes) ? result.data.recentNotes : [];
  if (preferredValue && !state.composeThreadValue) {
    state.composeThreadValue = preferredValue;
  }
  renderComposeThreadSelect();
}

function clearComposeFormFields() {
  const titleEl = $('compose-title');
  const contentEl = $('compose-content');
  const customTagEl = $('compose-custom-tag-input');
  const titleCounter = $('compose-title-counter');
  const contentCounter = $('compose-content-counter');
  const imageInput = $('compose-image-input');
  if (titleEl) titleEl.value = '';
  if (contentEl) contentEl.value = '';
  if (customTagEl) customTagEl.value = '';
  if (titleCounter) titleCounter.textContent = '0 / 120';
  if (contentCounter) contentCounter.textContent = '0 / 20000';
  if (imageInput) imageInput.value = '';
  state.composeTags = [];
  state.composeImages = [];
  state.composeUploading = false;
  resetComposeRelations();
  setComposeImagesError('');
  setComposeErrors({});
  setComposeFormError('');
  setComposeMode('write');
  updateComposePreview();
  renderRecommendedTags();
  renderComposeTags();
  renderComposeImages();
}

function clearComposeDraft() {
  const toDeleteIds = new Set();
  state.composeImages.forEach((img) => {
    if (img && img.id && !img.isSeed) toDeleteIds.add(img.id);
  });
  const saved = readSavedDraft();
  if (saved && Array.isArray(saved.images)) {
    saved.images.forEach((img) => {
      if (img && img.id && !img.isSeed) toDeleteIds.add(img.id);
    });
  }
  toDeleteIds.forEach((id) => { deleteUploadedImageBestEffort(id); });
  clearComposeFormFields();
  removeSavedDraft();
  setComposeDraftBar('');
}

function openEditModal(note) {
  if (!state.authenticated || !state.user) {
    openAuthModal('请先登录后再编辑笔记');
    return;
  }
  if (!note || !canMutateNote(note, 'canEdit')) return;
  hideDeleteConfirm();
  hideBookmarkToast();
  closeLightbox();
  closeBookmarkModal();
  state.editingNoteId = note.id;
  state.editUploadedImageIds = new Set();
  state.composeImages = normalizeNoteImages(note);
  state.composeUploading = false;
  resetComposeRelations();
  setComposeImagesError('');
  setComposeHeading(true);
  setComposeDraftBar('');

  const authorEl = $('compose-author');
  if (authorEl) authorEl.textContent = `编辑作者：@${note.authorUsername || state.user.username}`;
  const titleEl = $('compose-title');
  const contentEl = $('compose-content');
  const customTagEl = $('compose-custom-tag-input');
  const titleValue = String(note.title || '');
  const contentValue = String(note.content || '');
  if (titleEl) titleEl.value = titleValue;
  if (contentEl) contentEl.value = contentValue;
  if (customTagEl) customTagEl.value = '';
  const titleCounter = $('compose-title-counter');
  if (titleCounter) titleCounter.textContent = `${titleValue.length} / 120`;
  const contentCounter = $('compose-content-counter');
  if (contentCounter) contentCounter.textContent = `${contentValue.length} / 20000`;

  state.composeTags = Array.isArray(note.tags)
    ? note.tags.filter((t) => typeof t === 'string' && t.trim())
    : [];
  setComposeErrors({});
  setComposeFormError('');
  setComposeMode('write');
  updateComposePreview();
  renderRecommendedTags();
  renderComposeTags();
  renderComposeImages();
  openModal('compose');
  if (titleEl && typeof titleEl.focus === 'function') titleEl.focus();
}

function openComposeModal(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!state.authenticated || !state.user) {
    if (opts.quoteNote && opts.quoteNote.id != null) {
      state.pendingQuoteNote = {
        id: Number(opts.quoteNote.id),
        title: opts.quoteNote.title || '',
        authorUsername: opts.quoteNote.authorUsername || '',
      };
      state.pendingCompose = false;
      state.pendingContinueFromNote = null;
      openAuthModal('请先登录后再引用转发笔记');
      return;
    }
    if (opts.continueFromNote && opts.continueFromNote.id != null) {
      state.pendingContinueFromNote = {
        id: Number(opts.continueFromNote.id),
        title: opts.continueFromNote.title || '',
      };
      state.pendingCompose = false;
      state.pendingQuoteNote = null;
      openAuthModal('请先登录后再续写 Thread');
      return;
    }
    state.pendingCompose = true;
    openAuthModal('请先登录后再发布笔记');
    return;
  }
  state.editingNoteId = null;
  state.editUploadedImageIds = new Set();
  state.composeUploading = false;
  state.composeQuoteNote = (opts.quoteNote && opts.quoteNote.id != null)
    ? {
        id: Number(opts.quoteNote.id),
        title: opts.quoteNote.title || '',
        authorUsername: opts.quoteNote.authorUsername || '',
      }
    : null;
  if (opts.continueFromNote && opts.continueFromNote.id != null) {
    state.composeThreadValue = `note:${opts.continueFromNote.id}`;
    state.composeThreadFallbackLabel = opts.continueFromNote.title
      ? `续写：${opts.continueFromNote.title}`
      : `续写笔记 #${opts.continueFromNote.id}`;
  } else {
    state.composeThreadValue = '';
    state.composeThreadFallbackLabel = '';
  }
  setComposeImagesError('');
  setComposeHeading(false);
  const authorEl = $('compose-author');
  if (authorEl) authorEl.textContent = `发布作者：@${state.user.username}`;
  setComposeErrors({});
  setComposeFormError('');

  const titleEl = $('compose-title');
  const contentEl = $('compose-content');
  const customTagEl = $('compose-custom-tag-input');
  const titleCounter = $('compose-title-counter');
  const contentCounter = $('compose-content-counter');
  const hasCurrentInput = Boolean(
    (titleEl && titleEl.value.trim()) ||
    (contentEl && contentEl.value.trim()) ||
    state.composeTags.length > 0 ||
    state.composeImages.length > 0
  );
  const savedDraft = readSavedDraft();

  if (!hasCurrentInput && savedDraft) {
    if (titleEl) titleEl.value = savedDraft.title;
    if (contentEl) contentEl.value = savedDraft.content;
    if (customTagEl) customTagEl.value = '';
    state.composeTags = savedDraft.tags.slice();
    state.composeImages = Array.isArray(savedDraft.images)
      ? savedDraft.images.map(normalizeImageItem).filter(Boolean)
      : [];
    if (titleCounter) titleCounter.textContent = `${savedDraft.title.length} / 120`;
    if (contentCounter) contentCounter.textContent = `${savedDraft.content.length} / 20000`;
    setComposeMode('write');
    updateComposePreview();
    const clock = formatDraftClock(savedDraft.updatedAt);
    setComposeDraftBar(clock ? `已恢复草稿（${clock}）` : '已恢复草稿');
  } else if (hasCurrentInput) {
    if (titleCounter && titleEl) titleCounter.textContent = `${titleEl.value.length} / 120`;
    if (contentCounter && contentEl) contentCounter.textContent = `${contentEl.value.length} / 20000`;
    if (state.composeMode === 'preview') updateComposePreview();
    if (savedDraft) {
      const clock = formatDraftClock(savedDraft.updatedAt);
      setComposeDraftBar(clock ? `已自动保存草稿 ${clock}` : '已自动保存草稿');
    } else {
      setComposeDraftBar('');
    }
  } else {
    state.composeImages = [];
    if (titleCounter) titleCounter.textContent = '0 / 120';
    if (contentCounter) contentCounter.textContent = '0 / 20000';
    setComposeMode('write');
    updateComposePreview();
    setComposeDraftBar('');
  }

  renderComposeQuotePreview();
  renderComposeThreadSelect();
  renderComposePoll();
  renderRecommendedTags();
  renderComposeTags();
  renderComposeImages();
  updateDraftBadge();
  openModal('compose');
  loadComposeThreads(state.composeThreadValue);
  if (titleEl && typeof titleEl.focus === 'function') titleEl.focus();
}

async function submitCompose(event) {
  event.preventDefault();
  const title = $('compose-title').value.trim();
  const content = $('compose-content').value.trim();
  const tags = state.composeTags.slice();
  const imageIds = state.composeImages.map((img) => img.id);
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
  const pollCheck = (!state.editingNoteId && state.composePollEnabled)
    ? validateComposePoll(title)
    : { ok: true, poll: null };
  if (Object.keys(errors).length || !pollCheck.ok) return;

  const isEdit = state.editingNoteId != null;
  const targetNoteId = isEdit ? String(state.editingNoteId) : null;
  const submitBtn = $('compose-submit');
  submitBtn.disabled = true;
  submitBtn.textContent = isEdit ? '保存中...' : '发布中...';
  try {
    const endpoint = isEdit
      ? `/api/notes/${encodeURIComponent(targetNoteId)}`
      : '/api/notes';
    const payload = { title, content, tags, imageIds };
    if (!isEdit) {
      if (pollCheck.poll) {
        payload.poll = pollCheck.poll;
      }
      if (state.composeQuoteNote && state.composeQuoteNote.id != null) {
        payload.quoteOfNoteId = Number(state.composeQuoteNote.id);
      }
      const threadSelectEl = $('compose-thread-select');
      const selectedThreadVal = threadSelectEl ? String(threadSelectEl.value || '') : String(state.composeThreadValue || '');
      if (selectedThreadVal.startsWith('thread:')) {
        const tid = Number(selectedThreadVal.slice('thread:'.length));
        if (Number.isInteger(tid) && tid > 0) payload.threadId = tid;
      } else if (selectedThreadVal.startsWith('note:')) {
        const nid = Number(selectedThreadVal.slice('note:'.length));
        if (Number.isInteger(nid) && nid > 0) payload.continueFromNoteId = nid;
      }
    }
    const result = await api(endpoint, {
      method: isEdit ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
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
      const pollServerError = serverErrors.poll || serverErrors.question || serverErrors.options || serverErrors.durationDays || '';
      if (pollServerError) setComposePollError(pollServerError);
      const fieldErrorsShown = Boolean(serverErrors.title || serverErrors.content || serverErrors.tags || pollServerError);
      if (!fieldErrorsShown) {
        const fallback = result.status === 401
          ? '登录状态已失效，请重新登录'
          : (result.status === 403
            ? (isEdit ? '无权编辑这篇笔记' : '无权执行此操作')
            : (result.status === 404
              ? '笔记不存在或已被删除'
              : (isEdit ? '保存失败，请稍后重试' : '发布失败，请稍后重试')));
        setComposeFormError((result.data && result.data.error) || fallback);
      }
      return;
    }

    if (isEdit) {
      const updatedNote = result.data && result.data.note;
      if (updatedNote) {
        const normalizedImages = normalizeNoteImages(updatedNote);
        const merged = {
          ...updatedNote,
          images: normalizedImages,
          coverImage: normalizedImages[0] || null,
        };
        const index = state.notes.findIndex((n) => String(n.id) === String(merged.id));
        if (index !== -1) state.notes[index] = { ...state.notes[index], ...merged };
        if (state.detailNote && String(state.detailNote.id) === String(merged.id)) {
          state.detailNote = { ...state.detailNote, ...merged };
          state.detailImages = normalizedImages;
          state.detailImageIndex = 0;
          renderDetail(state.detailNote, false);
        }
        renderNotes();
      }
      state.editUploadedImageIds.clear();
      state.editingNoteId = null;
      clearComposeFormFields();
      setComposeHeading(false);
      setComposeDraftBar('');
      closeModal();
      await Promise.all([loadTags(), loadNotes()]);
    } else {
      state.composeImages = [];
      clearComposeFormFields();
      removeSavedDraft();
      setComposeDraftBar('');
      closeModal();
      state.feed = 'discover';
      state.viewMode = 'feed';
      state.activeFolderId = null;
      state.activeTag = '';
      state.searchQuery = '';
      state.sort = 'latest';
      hideFolderInlineForm();
      els.searchInput.value = '';
      updateSearchClear();
      updateViewModeUI();
      await Promise.all([loadTags(), loadNotes()]);
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  } catch (_) {
    setComposeFormError('网络请求失败，请稍后重试');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = state.editingNoteId != null ? '保存修改' : '发布';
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

/* ---------- F8: Knowledge Card / Code Poster Export ---------- */
let cardExportMod = null;
let cardExportModPromise = null;

function getInjectedCardExport() {
  if (
    typeof renderCardToCanvas === 'function' &&
    typeof canvasToPngBlob === 'function' &&
    typeof copyPngBlobToClipboard === 'function' &&
    typeof isValidPngBytes === 'function'
  ) {
    return {
      renderCardToCanvas,
      canvasToPngBlob,
      copyPngBlobToClipboard,
      isValidPngBytes,
      sanitizeExportFilename: typeof sanitizeExportFilename === 'function' ? sanitizeExportFilename : undefined,
    };
  }
  if (typeof globalThis !== 'undefined' && globalThis.__blacknoteCardExport) {
    return globalThis.__blacknoteCardExport;
  }
  return null;
}

function getCardExportSync() {
  if (cardExportMod) return cardExportMod;
  const injected = getInjectedCardExport();
  if (injected) {
    cardExportMod = injected;
    return cardExportMod;
  }
  return null;
}

async function ensureCardExportModule() {
  const cached = getCardExportSync();
  if (cached) return cached;
  if (!cardExportModPromise) {
    cardExportModPromise = import('/shared/card-export.js')
      .then((mod) => {
        cardExportMod = mod;
        return mod;
      })
      .catch((err) => {
        cardExportModPromise = null;
        throw err;
      });
  }
  return cardExportModPromise;
}

function setExportCardStatus(message, isError = false) {
  const statusEl = $('export-card-status');
  if (!statusEl) return;
  statusEl.textContent = message || '';
  statusEl.hidden = !message;
  if (statusEl.classList && typeof statusEl.classList.toggle === 'function') {
    statusEl.classList.toggle('is-error', Boolean(isError && message));
  }
}

function setExportCardHint(message) {
  const hintEl = $('export-card-hint');
  if (!hintEl) return;
  hintEl.textContent = message || '';
  hintEl.hidden = !message;
}

function setExportCardBusy(busy) {
  state.exportCardBusy = Boolean(busy);
  const copyBtn = $('export-card-copy-btn');
  const downloadBtn = $('export-card-download-btn');
  if (copyBtn) copyBtn.disabled = state.exportCardBusy;
  if (downloadBtn) downloadBtn.disabled = state.exportCardBusy;
}

function syncExportCardControls() {
  const themeLight = $('export-theme-light');
  const themeDark = $('export-theme-dark');
  const layoutSummary = $('export-layout-summary');
  const layoutCode = $('export-layout-code');

  const isDark = state.exportCardTheme === 'dark';
  if (themeLight) {
    themeLight.setAttribute('aria-pressed', String(!isDark));
    if (themeLight.classList && typeof themeLight.classList.toggle === 'function') {
      themeLight.classList.toggle('is-active', !isDark);
    }
  }
  if (themeDark) {
    themeDark.setAttribute('aria-pressed', String(isDark));
    if (themeDark.classList && typeof themeDark.classList.toggle === 'function') {
      themeDark.classList.toggle('is-active', isDark);
    }
  }

  const isCode = state.exportCardLayout === 'code';
  if (layoutSummary) {
    layoutSummary.setAttribute('aria-pressed', String(!isCode));
    if (layoutSummary.classList && typeof layoutSummary.classList.toggle === 'function') {
      layoutSummary.classList.toggle('is-active', !isCode);
    }
  }
  if (layoutCode) {
    layoutCode.setAttribute('aria-pressed', String(isCode));
    if (layoutCode.classList && typeof layoutCode.classList.toggle === 'function') {
      layoutCode.classList.toggle('is-active', isCode);
    }
  }
}

function renderExportCardWithModule(mod) {
  const canvas = $('export-card-canvas');
  const note = state.detailNote;
  if (!canvas || !note || !mod || typeof mod.renderCardToCanvas !== 'function') return;

  try {
    const result = mod.renderCardToCanvas(canvas, note, {
      layout: state.exportCardLayout,
      theme: state.exportCardTheme,
      width: 640,
      dpr: 2,
    });
    state.exportCardSpec = result && result.spec ? result.spec : null;
    state.exportCardFilename = result && result.filename ? result.filename : 'blacknote-note-card.png';
    if (state.exportCardSpec && state.exportCardSpec.fallbackReason) {
      setExportCardHint(state.exportCardSpec.fallbackReason);
    } else {
      setExportCardHint('');
    }
  } catch (_) {
    setExportCardHint('');
    setExportCardStatus('卡片预览渲染失败，请重试', true);
  }
}

function renderExportCard() {
  if (!state.exportCardOpen || !state.detailNote) return;
  syncExportCardControls();
  const syncMod = getCardExportSync();
  if (syncMod) {
    renderExportCardWithModule(syncMod);
    return;
  }
  ensureCardExportModule()
    .then((mod) => {
      if (!state.exportCardOpen || !state.detailNote) return;
      renderExportCardWithModule(mod);
    })
    .catch(() => {
      if (!state.exportCardOpen) return;
      setExportCardStatus('加载卡片导出模块失败，请刷新重试', true);
    });
}

function openExportCardModal() {
  if (!state.detailNote) return;
  const modal = $('export-card-modal');
  if (!modal) return;

  state.exportCardTheme = state.theme === 'dark' ? 'dark' : 'light';
  state.exportCardLayout = 'summary';
  state.exportCardOpen = true;
  setExportCardBusy(false);
  setExportCardHint('');
  setExportCardStatus('');
  modal.hidden = false;
  syncExportCardControls();
  renderExportCard();

  const focusTarget = $('export-card-download-btn') || $('export-card-close-btn');
  if (focusTarget && typeof focusTarget.focus === 'function') {
    focusTarget.focus();
  }
}

function closeExportCardModal() {
  state.exportCardOpen = false;
  state.exportCardSpec = null;
  state.exportCardFilename = '';
  setExportCardBusy(false);
  setExportCardHint('');
  setExportCardStatus('');
  const modal = $('export-card-modal');
  if (modal) modal.hidden = true;
}

async function handleExportCardDownload() {
  if (state.exportCardBusy || !state.exportCardOpen || !state.detailNote) return;
  const canvas = $('export-card-canvas');
  if (!canvas) return;

  setExportCardBusy(true);
  setExportCardStatus('');
  try {
    const mod = await ensureCardExportModule();
    if (!state.exportCardSpec || !state.exportCardFilename) {
      renderExportCardWithModule(mod);
    }
    const { blob, bytes } = await mod.canvasToPngBlob(canvas);
    const check = mod.isValidPngBytes(bytes);
    if (!check.valid) {
      throw new Error(check.reason || 'PNG 数据校验失败');
    }
    const filename = state.exportCardFilename || 'blacknote-note-card.png';
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      throw new Error('当前环境不支持触发文件下载');
    }
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    if (link.setAttribute) {
      link.setAttribute('href', objectUrl);
      link.setAttribute('download', filename);
    }
    if (link.style) link.style.display = 'none';
    if (document.body && typeof document.body.appendChild === 'function') {
      document.body.appendChild(link);
    }
    if (typeof link.click === 'function') link.click();
    if (typeof link.remove === 'function') link.remove();
    setTimeout(() => {
      try {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
      } catch (_) {
        // Ignore revoke errors.
      }
    }, 1000);
    setExportCardStatus(`已导出 ${filename}`, false);
  } catch (err) {
    const detail = err && err.message ? err.message : '导出 PNG 失败，请重试';
    setExportCardStatus(detail, true);
  } finally {
    setExportCardBusy(false);
  }
}

async function handleExportCardCopy() {
  if (state.exportCardBusy || !state.exportCardOpen || !state.detailNote) return;
  const canvas = $('export-card-canvas');
  if (!canvas) return;

  setExportCardBusy(true);
  setExportCardStatus('');
  try {
    const mod = await ensureCardExportModule();
    if (!state.exportCardSpec) {
      renderExportCardWithModule(mod);
    }
    const { blob } = await mod.canvasToPngBlob(canvas);
    const result = await mod.copyPngBlobToClipboard(blob, {
      clipboard: typeof navigator !== 'undefined' ? navigator.clipboard : undefined,
      ClipboardItemCtor: typeof ClipboardItem !== 'undefined' ? ClipboardItem : undefined,
    });
    setExportCardStatus(result.message || (result.ok ? '已复制图片到剪贴板' : '复制图片失败'), !result.ok);
  } catch (err) {
    const detail = err && err.message ? err.message : '复制图片失败，请检查剪贴板权限或改用「下载 PNG」';
    setExportCardStatus(detail, true);
  } finally {
    setExportCardBusy(false);
  }
}

function resolveGlobalKeyAction(
  event,
  activeModal,
  bookmarkModalOpen = false,
  lightboxOpen = false,
  detailImageCount = 0,
  profileModalOpen = false,
  searchDropdownOpen = false,
  exportCardOpen = false,
  commandPaletteOpen = false,
  deleteConfirmOpen = false,
  dmModalOpen = false,
  typoPopoverOpen = false,
  zenMode = false,
  revisionsOpen = false
) {
  if (!event) return null;
  if (isCommandPaletteShortcutFallback(event)) {
    if (commandPaletteOpen) return 'toggle-command-palette';
    if (lightboxOpen || deleteConfirmOpen) return null;
    return 'toggle-command-palette';
  }
  if (event.key === 'Escape') {
    if (isCommandPaletteImeComposingFallback(event)) return null;
    if (commandPaletteOpen) return 'close-command-palette';
    if (lightboxOpen) return 'close-lightbox';
    if (exportCardOpen) return 'close-export-card-modal';
    if (bookmarkModalOpen) return 'close-bookmark-modal';
    if (dmModalOpen) return 'close-dm-modal';
    if (profileModalOpen) return 'close-profile-modal';
    if (activeModal === 'detail') {
      if (typoPopoverOpen) return 'close-typo-popover';
      if (revisionsOpen) return 'close-revisions-panel';
      if (zenMode) return 'exit-zen-mode';
      return 'close-modal';
    }
    if (activeModal) return 'close-modal';
    if (searchDropdownOpen) return 'close-search-dropdown';
    return null;
  }
  if (String(event.key || '').toLowerCase() === 'z') {
    if (event.ctrlKey || event.metaKey || event.altKey || isCommandPaletteImeComposingFallback(event)) {
      return null;
    }
    if (isEditableTarget(event.target)) return null;
    if (activeModal !== 'detail') return null;
    if (commandPaletteOpen || lightboxOpen || exportCardOpen || bookmarkModalOpen || dmModalOpen || profileModalOpen || deleteConfirmOpen) {
      return null;
    }
    return 'toggle-zen-mode';
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (commandPaletteOpen) return null;
    if (event.ctrlKey || event.metaKey || event.altKey || isCommandPaletteImeComposingFallback(event)) return null;
    if (isEditableTarget(event.target)) return null;
    const canFlip = (lightboxOpen || (activeModal === 'detail' && !bookmarkModalOpen && !profileModalOpen && !exportCardOpen && !dmModalOpen)) && Number(detailImageCount) > 1;
    if (!canFlip) return null;
    return event.key === 'ArrowLeft' ? 'image-prev' : 'image-next';
  }
  if (event.key === '/') {
    if (event.ctrlKey || event.metaKey || event.altKey || isCommandPaletteImeComposingFallback(event)) {
      return null;
    }
    if (commandPaletteOpen || activeModal || bookmarkModalOpen || lightboxOpen || profileModalOpen || exportCardOpen || dmModalOpen) return null;
    if (isEditableTarget(event.target)) return null;
    return 'focus-search';
  }
  return null;
}

/* ---------- F11: Global Command Palette & Keyboard Navigation ---------- */
const CMD_MRU_FALLBACK_KEY = 'blacknote_command_mru';
const CMD_MRU_FALLBACK_MAX = 8;
let commandPaletteMod = null;
let commandPaletteModPromise = null;
let commandPaletteFoldersSeq = 0;

function getCommandPaletteSync() {
  if (commandPaletteMod) return commandPaletteMod;
  if (typeof globalThis !== 'undefined' && globalThis.__blacknoteCommandPalette) {
    commandPaletteMod = globalThis.__blacknoteCommandPalette;
    return commandPaletteMod;
  }
  return null;
}

async function ensureCommandPaletteModule() {
  const cached = getCommandPaletteSync();
  if (cached) return cached;
  if (!commandPaletteModPromise) {
    commandPaletteModPromise = import('/shared/command-palette.js')
      .then((mod) => {
        commandPaletteMod = mod;
        return mod;
      })
      .catch(() => {
        commandPaletteModPromise = null;
        return null;
      });
  }
  return commandPaletteModPromise;
}

function isCommandPaletteImeComposingFallback(event) {
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.isImeComposingEvent === 'function') {
    return mod.isImeComposingEvent(event);
  }
  return Boolean(event && (event.isComposing === true || event.keyCode === 229 || event.which === 229));
}

function isCommandPaletteShortcutFallback(event) {
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.isCommandPaletteShortcut === 'function') {
    return mod.isCommandPaletteShortcut(event);
  }
  if (!event || isCommandPaletteImeComposingFallback(event)) return false;
  if (!(event.ctrlKey || event.metaKey)) return false;
  if (event.altKey || event.shiftKey) return false;
  return String(event.key || '').toLowerCase() === 'k';
}

function moveCmdIndex(currentIndex, delta, count) {
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.moveActiveIndex === 'function') {
    return mod.moveActiveIndex(currentIndex, delta, count, { loop: true });
  }
  const total = Number.isFinite(count) ? Math.floor(count) : 0;
  if (total <= 0) return -1;
  const cur = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : -1;
  if (cur < 0 || cur >= total) return delta > 0 ? 0 : total - 1;
  return (((cur + delta) % total) + total) % total;
}

function buildCmdHighlight(text, ranges) {
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.buildHighlightHtml === 'function') {
    return mod.buildHighlightHtml(text, ranges, escapeHtml);
  }
  return escapeHtml(text);
}

function getCommandPaletteStorage() {
  try {
    if (typeof window !== 'undefined' && window && window.localStorage) {
      return window.localStorage;
    }
  } catch (_) {
    return null;
  }
  return null;
}

function readCmdMruSafe() {
  const storage = getCommandPaletteStorage();
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.readCommandMru === 'function') {
    return mod.readCommandMru(storage, CMD_MRU_FALLBACK_MAX);
  }
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(CMD_MRU_FALLBACK_KEY);
    if (!raw || typeof raw !== 'string') return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of parsed) {
      if (typeof entry !== 'string') continue;
      const trimmed = entry.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
      if (out.length >= CMD_MRU_FALLBACK_MAX) break;
    }
    return out;
  } catch (_) {
    return [];
  }
}

function recordCmdMruSafe(id) {
  const storage = getCommandPaletteStorage();
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.recordCommandMru === 'function') {
    state.commandPaletteMru = mod.recordCommandMru(id, storage, CMD_MRU_FALLBACK_MAX);
    return state.commandPaletteMru;
  }
  const trimmed = typeof id === 'string' ? id.trim() : '';
  const current = readCmdMruSafe();
  if (!trimmed) return current;
  const next = [trimmed, ...current.filter((item) => item !== trimmed)].slice(0, CMD_MRU_FALLBACK_MAX);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(CMD_MRU_FALLBACK_KEY, JSON.stringify(next));
    } catch (_) {
      // Ignore storage quota/privacy failures.
    }
  }
  state.commandPaletteMru = next;
  return next;
}

function rankCmdItemsSafe(items, query, mruIds) {
  const mod = getCommandPaletteSync();
  if (mod && typeof mod.rankCommandItems === 'function') {
    return mod.rankCommandItems(items, query, mruIds);
  }
  const rawQuery = String(query == null ? '' : query).trim().toLowerCase();
  if (!rawQuery) {
    const mruSet = new Set(Array.isArray(mruIds) ? mruIds : []);
    const byId = new Map();
    items.forEach((it) => { if (it && it.id) byId.set(String(it.id), it); });
    const used = new Set();
    const out = [];
    for (const id of (Array.isArray(mruIds) ? mruIds : [])) {
      const it = byId.get(id);
      if (!it) continue;
      used.add(id);
      out.push({ item: it, score: 0, titleRanges: [], subtitleRanges: [], isMru: true });
    }
    const rest = [];
    for (const it of items) {
      if (!it || (it.id && used.has(String(it.id)))) continue;
      const entry = { item: it, score: 0, titleRanges: [], subtitleRanges: [], isMru: mruSet.has(String(it.id)) };
      if (it.isQuickAction) out.push(entry);
      else rest.push(entry);
    }
    return out.concat(rest);
  }
  const scored = [];
  for (const it of items) {
    const title = String(it.title || '');
    const subtitle = String(it.subtitle || '');
    const group = String(it.group || '');
    const kw = Array.isArray(it.keywords) ? it.keywords.join(' ') : String(it.keywords || '');
    const tIdx = title.toLowerCase().indexOf(rawQuery);
    const sIdx = subtitle.toLowerCase().indexOf(rawQuery);
    const kIdx = kw.toLowerCase().indexOf(rawQuery);
    const gIdx = group.toLowerCase().indexOf(rawQuery);
    if (tIdx < 0 && sIdx < 0 && kIdx < 0 && gIdx < 0) continue;
    const score = (tIdx >= 0 ? 300 : 0) + (sIdx >= 0 ? 120 : 0) + (kIdx >= 0 ? 120 : 0) + (gIdx >= 0 ? 50 : 0);
    scored.push({
      item: it,
      score,
      titleRanges: tIdx >= 0 ? [[tIdx, tIdx + rawQuery.length]] : [],
      subtitleRanges: sIdx >= 0 ? [[sIdx, sIdx + rawQuery.length]] : [],
      isMru: false,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function isDeleteConfirmOpen() {
  const el = $('detail-delete-confirm');
  return Boolean(el && !el.hidden);
}

function isApplePlatform() {
  try {
    if (typeof navigator === 'undefined' || !navigator) return false;
    const uaDataPlatform = navigator.userAgentData && typeof navigator.userAgentData.platform === 'string'
      ? navigator.userAgentData.platform
      : '';
    const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
    const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    return /mac|iphone|ipad|ipod|apple/i.test(`${uaDataPlatform} ${platform} ${ua}`);
  } catch (_) {
    return false;
  }
}

function syncCommandPaletteShortcutHint() {
  const kbd = $('cmd-trigger-kbd');
  if (!kbd) return;
  kbd.textContent = isApplePlatform() ? '⌘K' : 'Ctrl K';
}

function isElementVisibleForFocus(el) {
  if (!el || typeof el.focus !== 'function') return false;
  if (el.isConnected === false) return false;
  if (el.disabled === true) return false;
  let cur = el;
  while (cur) {
    if (cur.hidden === true) return false;
    if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('hidden')) return false;
    if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
    cur = cur.parentElement || null;
  }
  return true;
}

function restoreFocusAfterCommandPalette(prevFocus) {
  if (isElementVisibleForFocus(prevFocus)) {
    prevFocus.focus();
    return;
  }
  const triggerBtn = els.commandPaletteBtn || $('open-command-palette-btn');
  if (isElementVisibleForFocus(triggerBtn)) {
    triggerBtn.focus();
    return;
  }
  const searchInput = els.searchInput || $('search-input');
  if (isElementVisibleForFocus(searchInput)) {
    searchInput.focus();
    return;
  }
  if (typeof document !== 'undefined' && document.body && typeof document.body.focus === 'function') {
    document.body.focus();
  }
}

function collectCommandPaletteItems() {
  const items = [];
  const nextThemeLabel = state.theme === 'dark' ? '纸白' : '墨黑';
  const currentThemeLabel = state.theme === 'dark' ? '墨黑' : '纸白';

  // Quick actions
  items.push({
    id: 'action:compose',
    group: '快捷操作',
    badge: '操作',
    title: '新建笔记',
    subtitle: state.authenticated ? '打开发布编辑器创建新笔记' : '请先登录后发布笔记',
    keywords: ['new', 'compose', 'create', 'write', '发布', '写作', '创建笔记'],
    isQuickAction: true,
    opensNewModal: true,
    actionType: 'compose',
  });
  items.push({
    id: 'action:toggle-theme',
    group: '快捷操作',
    badge: '主题',
    title: '切换主题（纸白 / 墨黑）',
    subtitle: `当前：${currentThemeLabel}，执行后切换为${nextThemeLabel}`,
    keywords: ['theme', 'dark', 'light', 'mode', '纸白', '墨黑', '深色', '浅色', '夜间'],
    isQuickAction: true,
    opensNewModal: false,
    actionType: 'toggle-theme',
  });
  items.push({
    id: 'action:notifications',
    group: '快捷操作',
    badge: '消息',
    title: '打开通知中心',
    subtitle: state.authenticated
      ? (state.notifUnreadCount > 0 ? `${state.notifUnreadCount} 条未读互动消息` : '查看点赞、收藏、评论与关注通知')
      : '请先登录后查看消息通知',
    keywords: ['notifications', 'inbox', 'bell', 'messages', '消息', '通知', '提醒'],
    isQuickAction: true,
    opensNewModal: true,
    actionType: 'notifications',
  });
  items.push({
    id: 'action:reset-filters',
    group: '快捷操作',
    badge: '筛选',
    title: '重置筛选',
    subtitle: '返回发现流并清空搜索与标签筛选',
    keywords: ['reset', 'clear', 'filter', 'discover', '重置', '清空', '发现', '全部'],
    isQuickAction: true,
    opensNewModal: false,
    actionType: 'reset-filters',
  });

  // Notes from local cache
  const notes = Array.isArray(state.notes) ? state.notes : [];
  for (const note of notes) {
    if (!note || note.id == null) continue;
    const title = String(note.title || '').trim() || '无标题笔记';
    const authorName = String(note.authorUsername || note.author || '').trim();
    const tags = Array.isArray(note.tags) ? note.tags.filter(Boolean).map(String) : [];
    const rawSummary = note.summary || (typeof extractPlainSummary === 'function' ? extractPlainSummary(note.content || '', 90) : '');
    const summarySnippet = String(rawSummary || '').replace(/\s+/g, ' ').trim().slice(0, 72);
    const subtitleParts = [];
    if (authorName) subtitleParts.push(`@${authorName}`);
    if (tags.length) subtitleParts.push(tags.slice(0, 3).map((t) => `#${t}`).join(' '));
    if (summarySnippet) subtitleParts.push(summarySnippet);
    items.push({
      id: `note:${note.id}`,
      group: '笔记',
      badge: '笔记',
      title,
      subtitle: subtitleParts.join(' · ') || '打开笔记详情',
      keywords: [authorName, ...tags, summarySnippet].filter(Boolean),
      isQuickAction: false,
      opensNewModal: true,
      actionType: 'note',
      noteId: note.id,
    });
  }

  // Tags deduplicated
  const seenTags = new Set();
  const rawTags = [];
  if (Array.isArray(state.tags)) {
    for (const entry of state.tags) {
      const name = typeof entry === 'string' ? entry : (entry && entry.tag ? entry.tag : (entry && entry.name ? entry.name : ''));
      if (name) rawTags.push(String(name));
    }
  }
  if (Array.isArray(state.presetTags)) {
    for (const name of state.presetTags) {
      if (name) rawTags.push(String(name));
    }
  }
  for (const tag of rawTags) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seenTags.has(key)) continue;
    seenTags.add(key);
    items.push({
      id: `tag:${trimmed}`,
      group: '标签',
      badge: '标签',
      title: `#${trimmed}`,
      subtitle: `按标签「${trimmed}」筛选发现流`,
      keywords: [trimmed, `#${trimmed}`, 'tag', '标签'],
      isQuickAction: false,
      opensNewModal: false,
      actionType: 'tag',
      tag: trimmed,
    });
  }

  // Authors deduplicated from local notes cache
  const authorsById = new Map();
  for (const note of notes) {
    if (!note || note.authorId == null) continue;
    const authorName = String(note.authorUsername || note.author || '').trim();
    if (!authorName) continue;
    const key = String(note.authorId);
    const existing = authorsById.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      authorsById.set(key, { id: note.authorId, username: authorName, count: 1 });
    }
  }
  for (const author of authorsById.values()) {
    items.push({
      id: `author:${author.id}`,
      group: '作者',
      badge: '作者',
      title: `@${author.username}`,
      subtitle: `查看作者主页 · 已加载 ${author.count} 篇笔记`,
      keywords: [author.username, `@${author.username}`, 'author', '作者'],
      isQuickAction: false,
      opensNewModal: true,
      actionType: 'author',
      authorId: author.id,
    });
  }

  // Bookmark folders (only when authenticated)
  if (state.authenticated && Array.isArray(state.bookmarkFolders)) {
    for (const folder of state.bookmarkFolders) {
      if (!folder || folder.id == null) continue;
      const folderName = String(folder.name || '').trim();
      if (!folderName) continue;
      const count = normalizeBookmarkCount(folder.noteCount);
      items.push({
        id: `folder:${folder.id}`,
        group: '收藏夹',
        badge: '收藏夹',
        title: folderName,
        subtitle: `${count} 篇收藏${folder.isDefault ? ' · 默认收藏夹' : ''}`,
        keywords: [folderName, '收藏夹', 'bookmark', 'folder'],
        isQuickAction: false,
        opensNewModal: false,
        actionType: 'folder',
        folderId: folder.id,
      });
    }
  }

  return items;
}

function setCommandPaletteStatus(message) {
  const el = $('command-palette-status');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function updateCommandPaletteActiveDom({ scroll = false } = {}) {
  const listEl = els.commandPaletteList || $('command-palette-list');
  const inputEl = els.commandPaletteInput || $('command-palette-input');
  const results = state.commandPaletteResults;
  const activeIdx = state.commandPaletteActiveIndex;
  const hasActive = results.length > 0 && activeIdx >= 0 && activeIdx < results.length;
  const activeOptionId = hasActive ? `cmd-palette-option-${activeIdx}` : '';

  if (inputEl && typeof inputEl.setAttribute === 'function') {
    inputEl.setAttribute('aria-activedescendant', activeOptionId);
  }
  if (!listEl) return;

  const buttons = typeof listEl.querySelectorAll === 'function'
    ? listEl.querySelectorAll('[data-testid="cmd-palette-item"]')
    : [];
  let activeEl = null;
  for (let i = 0; i < buttons.length; i += 1) {
    const btn = buttons[i];
    const btnIdx = btn.dataset && btn.dataset.cmdIndex != null ? Number(btn.dataset.cmdIndex) : i;
    const isActive = hasActive && btnIdx === activeIdx;
    if (btn.classList && typeof btn.classList.toggle === 'function') {
      btn.classList.toggle('is-active', isActive);
    }
    if (typeof btn.setAttribute === 'function') {
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }
    if (isActive) activeEl = btn;
  }
  if (scroll && activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' });
  }
}

function renderCommandPaletteResults() {
  const listEl = els.commandPaletteList || $('command-palette-list');
  const inputEl = els.commandPaletteInput || $('command-palette-input');
  if (!listEl) return;

  const query = state.commandPaletteQuery;
  const trimmed = String(query == null ? '' : query).trim();
  const ranked = rankCmdItemsSafe(state.commandPaletteItems, query, state.commandPaletteMru);
  state.commandPaletteResults = ranked;

  if (ranked.length === 0) {
    state.commandPaletteActiveIndex = -1;
    if (inputEl && typeof inputEl.setAttribute === 'function') {
      inputEl.setAttribute('aria-activedescendant', '');
    }
    listEl.innerHTML = `<div class="cmd-palette-empty" data-testid="cmd-palette-empty">未找到匹配「${escapeHtml(trimmed)}」的命令或内容</div>`;
    return;
  }

  if (state.commandPaletteActiveIndex < 0 || state.commandPaletteActiveIndex >= ranked.length) {
    state.commandPaletteActiveIndex = 0;
  }

  let html = '';
  let lastGroup = '';
  for (let idx = 0; idx < ranked.length; idx += 1) {
    const entry = ranked[idx];
    const item = entry.item;
    if (!trimmed) {
      const groupLabel = entry.isMru ? '最近使用' : String(item.group || '其他');
      if (groupLabel !== lastGroup) {
        html += `<div class="cmd-palette-group-label" role="presentation">${escapeHtml(groupLabel)}</div>`;
        lastGroup = groupLabel;
      }
    }
    const isActive = idx === state.commandPaletteActiveIndex;
    const optionId = `cmd-palette-option-${idx}`;
    const titleHtml = buildCmdHighlight(item.title || '', entry.titleRanges);
    const subtitleHtml = item.subtitle ? buildCmdHighlight(item.subtitle, entry.subtitleRanges) : '';
    const mruBadgeHtml = entry.isMru ? '<span class="cmd-palette-badge cmd-palette-badge-mru">最近</span>' : '';
    const typeBadgeHtml = item.badge ? `<span class="cmd-palette-badge">${escapeHtml(item.badge)}</span>` : '';
    html += `<button type="button" class="cmd-palette-item${isActive ? ' is-active' : ''}" id="${optionId}" data-testid="cmd-palette-item" data-cmd-id="${escapeAttr(item.id)}" data-cmd-index="${idx}" role="option" aria-selected="${isActive ? 'true' : 'false'}">`
      + `<span class="cmd-palette-item-main">`
      + `<span class="cmd-palette-item-title">${titleHtml}</span>`
      + (subtitleHtml ? `<span class="cmd-palette-item-subtitle">${subtitleHtml}</span>` : '')
      + `</span>`
      + `<span class="cmd-palette-item-meta">${mruBadgeHtml}${typeBadgeHtml}</span>`
      + `</button>`;
  }

  listEl.innerHTML = html;
  if (inputEl && typeof inputEl.setAttribute === 'function') {
    inputEl.setAttribute('aria-activedescendant', `cmd-palette-option-${state.commandPaletteActiveIndex}`);
  }
}

function getCommandPaletteFocusableElements() {
  const panel = $('command-palette-panel');
  const out = [];
  const inputEl = els.commandPaletteInput || $('command-palette-input');
  const closeBtn = $('command-palette-close-btn');
  if (isElementVisibleForFocus(inputEl)) out.push(inputEl);
  if (isElementVisibleForFocus(closeBtn)) out.push(closeBtn);
  const listEl = els.commandPaletteList || $('command-palette-list');
  if (listEl && typeof listEl.querySelectorAll === 'function') {
    const items = listEl.querySelectorAll('[data-testid="cmd-palette-item"]');
    for (let i = 0; i < items.length; i += 1) {
      if (isElementVisibleForFocus(items[i])) out.push(items[i]);
    }
  }
  if (out.length === 0 && isElementVisibleForFocus(panel)) out.push(panel);
  return out;
}

function handleCommandPaletteTabTrap(event) {
  const focusables = getCommandPaletteFocusableElements();
  if (focusables.length === 0) {
    event.preventDefault();
    return;
  }
  const active = (typeof document !== 'undefined' ? document.activeElement : null) || event.target;
  const currentIdx = focusables.indexOf(active);
  if (event.shiftKey) {
    if (currentIdx <= 0) {
      event.preventDefault();
      focusables[focusables.length - 1].focus();
    }
  } else if (currentIdx === -1 || currentIdx >= focusables.length - 1) {
    event.preventDefault();
    focusables[0].focus();
  }
}

async function refreshCommandPaletteFoldersSilently() {
  if (!state.authenticated || !state.commandPaletteOpen) return;
  const seq = ++commandPaletteFoldersSeq;
  state.commandPaletteLoading = true;
  setCommandPaletteStatus('正在加载收藏夹…');
  try {
    const result = await api('/api/bookmarks/folders');
    if (seq !== commandPaletteFoldersSeq || !state.commandPaletteOpen || !state.authenticated) return;
    if (result && result.ok && result.data && Array.isArray(result.data.folders)) {
      state.bookmarkFolders = result.data.folders;
      state.totalBookmarked = normalizeBookmarkCount(result.data.totalBookmarked);
      state.commandPaletteItems = collectCommandPaletteItems();
      renderCommandPaletteResults();
    }
  } catch (_) {
    // Graceful degradation: ignore folder refresh failures in palette.
  } finally {
    if (seq === commandPaletteFoldersSeq) {
      state.commandPaletteLoading = false;
      setCommandPaletteStatus('');
    }
  }
}

function openCommandPalette() {
  const modal = els.commandPaletteModal || $('command-palette-modal');
  if (!modal) return;
  if (state.commandPaletteOpen) return;

  state.commandPaletteReturnFocus = (typeof document !== 'undefined' && document.activeElement)
    ? document.activeElement
    : null;
  closeMentionAutocomplete();
  closeSearchDropdown();
  state.commandPaletteMru = readCmdMruSafe();
  state.commandPaletteQuery = '';
  state.commandPaletteActiveIndex = 0;
  state.commandPaletteItems = collectCommandPaletteItems();
  state.commandPaletteOpen = true;

  modal.hidden = false;
  if (document.body && document.body.classList) {
    document.body.classList.add('modal-open');
  }
  const triggerBtn = els.commandPaletteBtn || $('open-command-palette-btn');
  if (triggerBtn && typeof triggerBtn.setAttribute === 'function') {
    triggerBtn.setAttribute('aria-expanded', 'true');
  }
  const inputEl = els.commandPaletteInput || $('command-palette-input');
  if (inputEl) inputEl.value = '';
  setCommandPaletteStatus('');
  renderCommandPaletteResults();
  if (inputEl && typeof inputEl.focus === 'function') {
    inputEl.focus();
  }

  ensureCommandPaletteModule().then((mod) => {
    if (!mod || !state.commandPaletteOpen) return;
    state.commandPaletteMru = readCmdMruSafe();
    renderCommandPaletteResults();
  });

  if (state.authenticated && (!Array.isArray(state.bookmarkFolders) || state.bookmarkFolders.length === 0)) {
    refreshCommandPaletteFoldersSilently();
  }
}

function closeCommandPalette({ restoreFocus = true } = {}) {
  const modal = els.commandPaletteModal || $('command-palette-modal');
  const prevFocus = state.commandPaletteReturnFocus;
  state.commandPaletteReturnFocus = null;
  commandPaletteFoldersSeq += 1;
  state.commandPaletteLoading = false;
  state.commandPaletteOpen = false;
  state.commandPaletteQuery = '';
  state.commandPaletteActiveIndex = 0;

  if (modal) modal.hidden = true;
  const triggerBtn = els.commandPaletteBtn || $('open-command-palette-btn');
  if (triggerBtn && typeof triggerBtn.setAttribute === 'function') {
    triggerBtn.setAttribute('aria-expanded', 'false');
  }
  const inputEl = els.commandPaletteInput || $('command-palette-input');
  if (inputEl) {
    inputEl.value = '';
    if (typeof inputEl.setAttribute === 'function') {
      inputEl.setAttribute('aria-activedescendant', '');
    }
  }
  setCommandPaletteStatus('');

  syncBodyModalOpenClass();

  if (restoreFocus) {
    restoreFocusAfterCommandPalette(prevFocus);
  }
}

function toggleCommandPalette() {
  if (state.commandPaletteOpen) {
    closeCommandPalette({ restoreFocus: true });
  } else {
    openCommandPalette();
  }
}

function executeCommandPaletteResult(entry) {
  if (!entry || !entry.item) return;
  const item = entry.item;
  recordCmdMruSafe(item.id);
  const opensNewModal = Boolean(item.opensNewModal);
  closeCommandPalette({ restoreFocus: !opensNewModal });

  switch (item.actionType) {
    case 'compose': {
      state.pendingDetailNoteId = null;
      if (!state.authenticated || !state.user) {
        state.pendingCompose = true;
        openAuthModal('请先登录后再发布笔记');
      } else {
        openComposeModal();
      }
      break;
    }
    case 'toggle-theme': {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark', { persist: true });
      break;
    }
    case 'notifications': {
      if (!state.authenticated || !state.user) {
        openAuthModal('请先登录后查看消息通知');
      } else {
        openNotificationsModal();
      }
      break;
    }
    case 'reset-filters': {
      resetFilters();
      break;
    }
    case 'note': {
      if (item.noteId != null) {
        openDetail(item.noteId);
      }
      break;
    }
    case 'tag': {
      if (state.feed === 'bookmarks' || state.viewMode === 'bookmarks') {
        state.feed = 'discover';
        state.viewMode = 'feed';
        state.activeFolderId = null;
        hideFolderInlineForm();
        updateViewModeUI();
      }
      state.activeTag = item.tag || '';
      renderTagBar();
      renderSearchDropdown();
      loadNotes();
      break;
    }
    case 'author': {
      if (item.authorId != null) {
        openProfileModal(item.authorId);
      }
      break;
    }
    case 'folder': {
      if (!state.authenticated) {
        state.pendingBookmarksView = true;
        openAuthModal('请先登录后再查看我的收藏');
        return;
      }
      state.feed = 'bookmarks';
      state.viewMode = 'bookmarks';
      state.activeFolderId = item.folderId;
      hideFolderInlineForm();
      updateViewModeUI();
      renderBookmarkFolderBar();
      loadNotes();
      break;
    }
    default:
      break;
  }
}

/* ---------- Static Event Bindings ---------- */
function bindStaticListeners() {
  const themeToggleBtn = $('theme-toggle-btn');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark', { persist: true });
    });
  }

  const commandPaletteTriggerBtn = els.commandPaletteBtn || $('open-command-palette-btn');
  if (commandPaletteTriggerBtn) {
    commandPaletteTriggerBtn.addEventListener('click', () => {
      toggleCommandPalette();
    });
  }
  const commandPaletteModal = els.commandPaletteModal || $('command-palette-modal');
  if (commandPaletteModal) {
    commandPaletteModal.addEventListener('click', (e) => {
      if (e.target === commandPaletteModal) {
        closeCommandPalette({ restoreFocus: true });
      }
    });
  }
  const commandPaletteCloseBtn = $('command-palette-close-btn');
  if (commandPaletteCloseBtn) {
    commandPaletteCloseBtn.addEventListener('click', () => {
      closeCommandPalette({ restoreFocus: true });
    });
  }
  const commandPaletteInput = els.commandPaletteInput || $('command-palette-input');
  if (commandPaletteInput) {
    commandPaletteInput.addEventListener('input', (e) => {
      if (isCommandPaletteImeComposingFallback(e)) return;
      state.commandPaletteQuery = commandPaletteInput.value || '';
      state.commandPaletteActiveIndex = 0;
      renderCommandPaletteResults();
    });
    commandPaletteInput.addEventListener('compositionend', () => {
      state.commandPaletteQuery = commandPaletteInput.value || '';
      state.commandPaletteActiveIndex = 0;
      renderCommandPaletteResults();
    });
    commandPaletteInput.addEventListener('keydown', (e) => {
      if (isCommandPaletteImeComposingFallback(e)) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.commandPaletteActiveIndex = moveCmdIndex(
          state.commandPaletteActiveIndex,
          1,
          state.commandPaletteResults.length
        );
        updateCommandPaletteActiveDom({ scroll: true });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.commandPaletteActiveIndex = moveCmdIndex(
          state.commandPaletteActiveIndex,
          -1,
          state.commandPaletteResults.length
        );
        updateCommandPaletteActiveDom({ scroll: true });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const active = state.commandPaletteResults[state.commandPaletteActiveIndex];
        if (active) executeCommandPaletteResult(active);
      }
    });
  }
  const commandPaletteList = els.commandPaletteList || $('command-palette-list');
  if (commandPaletteList) {
    commandPaletteList.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('[data-testid="cmd-palette-item"]')
        : null;
      if (!btn) return;
      const idx = btn.dataset && btn.dataset.cmdIndex != null ? Number(btn.dataset.cmdIndex) : -1;
      const entry = state.commandPaletteResults[idx];
      if (entry) executeCommandPaletteResult(entry);
    });
    commandPaletteList.addEventListener('keydown', (e) => {
      if (isCommandPaletteImeComposingFallback(e)) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.commandPaletteActiveIndex = moveCmdIndex(
          state.commandPaletteActiveIndex,
          1,
          state.commandPaletteResults.length
        );
        updateCommandPaletteActiveDom({ scroll: true });
        const activeBtn = $(`cmd-palette-option-${state.commandPaletteActiveIndex}`);
        if (activeBtn && typeof activeBtn.focus === 'function') activeBtn.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.commandPaletteActiveIndex = moveCmdIndex(
          state.commandPaletteActiveIndex,
          -1,
          state.commandPaletteResults.length
        );
        updateCommandPaletteActiveDom({ scroll: true });
        const activeBtn = $(`cmd-palette-option-${state.commandPaletteActiveIndex}`);
        if (activeBtn && typeof activeBtn.focus === 'function') activeBtn.focus();
      }
    });
  }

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

  els.searchInput.addEventListener('focus', () => {
    openSearchDropdown();
  });
  els.searchInput.addEventListener('click', () => {
    openSearchDropdown();
  });
  els.searchInput.addEventListener('input', () => {
    updateSearchClear();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(els.searchInput.value), 250);
  });
  els.searchInput.addEventListener('keydown', (e) => {
    if (state.mentionOpen && state.mentionInputEl === els.searchInput) {
      if (e.key === 'Enter' || e.key === 'Tab' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Escape') {
        return;
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      closeSearchDropdown();
      applySearch(els.searchInput.value, { recordHistory: true });
    } else if (e.key === 'Escape' && !state.commandPaletteOpen && !state.activeModal && !state.profileModalOpen && !state.dmModalOpen) {
      if (state.searchDropdownOpen) {
        closeSearchDropdown();
      } else {
        clearSearch();
      }
    }
  });
  els.searchClear.addEventListener('click', () => {
    clearSearch();
    els.searchInput.focus();
  });

  const searchHistoryClear = $('search-history-clear');
  if (searchHistoryClear) {
    searchHistoryClear.addEventListener('click', (e) => {
      e.stopPropagation();
      clearSearchHistory();
    });
  }
  const searchDropdown = els.searchDropdown || $('search-dropdown');
  if (searchDropdown) {
    searchDropdown.addEventListener('click', (e) => {
      const dslBtn = e.target.closest('[data-testid="search-dsl-chip"]');
      if (dslBtn) {
        e.preventDefault();
        insertSearchDslSnippet(dslBtn.dataset.snippet || '');
        return;
      }
      const historyBtn = e.target.closest('[data-testid="search-history-item"]');
      if (historyBtn) {
        const query = historyBtn.dataset.query || '';
        clearTimeout(searchTimer);
        els.searchInput.value = query;
        updateSearchClear();
        recordSearchHistory(query);
        state.searchQuery = query;
        closeSearchDropdown();
        loadNotes();
        return;
      }
      const hotTagBtn = e.target.closest('[data-testid="hot-tag-item"]');
      if (hotTagBtn) {
        const tag = hotTagBtn.dataset.tag || '';
        if (state.feed === 'bookmarks') {
          state.feed = 'discover';
          state.viewMode = 'feed';
          hideFolderInlineForm();
          updateViewModeUI();
        }
        state.activeTag = tag;
        renderTagBar();
        renderSearchDropdown();
        closeSearchDropdown();
        loadNotes();
      }
    });
  }
  document.addEventListener('click', (e) => {
    if (!state.searchDropdownOpen) return;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('.search-wrap')) return;
    closeSearchDropdown();
  });

  const feedDiscoverBtn = els.feedDiscoverBtn || $('feed-discover-btn');
  if (feedDiscoverBtn) feedDiscoverBtn.addEventListener('click', switchToFeedView);
  const feedFollowingBtn = els.feedFollowingBtn || $('feed-following-btn');
  if (feedFollowingBtn) feedFollowingBtn.addEventListener('click', switchToFollowingView);
  const sortForYouBtn = $('sort-for-you');
  if (sortForYouBtn) sortForYouBtn.addEventListener('click', () => setSort('for_you'));
  const sortLatestBtn = $('sort-latest');
  if (sortLatestBtn) sortLatestBtn.addEventListener('click', () => setSort('latest'));
  const sortPopularBtn = $('sort-popular');
  if (sortPopularBtn) sortPopularBtn.addEventListener('click', () => setSort('popular'));
  const viewBookmarksBtn = $('view-bookmarks-btn');
  if (viewBookmarksBtn) {
    viewBookmarksBtn.addEventListener('click', switchToBookmarksView);
  }
  const loadMoreBtn = els.loadMoreBtn || $('load-more-btn');
  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', () => loadNotes({ append: true }));
  }

  if (els.bookmarkFolderChips) {
    els.bookmarkFolderChips.addEventListener('click', (e) => {
      const newBtn = e.target.closest('[data-testid="new-folder-btn"]');
      if (newBtn) {
        showFolderInlineForm();
        return;
      }
      const deleteBtn = e.target.closest('[data-testid="delete-folder-btn"]');
      if (deleteBtn) {
        e.stopPropagation();
        deleteBookmarkFolder(deleteBtn.dataset.folderId);
        return;
      }
      const chip = e.target.closest('.folder-chip');
      if (!chip) return;
      const rawId = chip.dataset.folderId || '';
      const nextId = rawId ? Number(rawId) : null;
      if (state.activeFolderId === nextId) return;
      state.activeFolderId = nextId;
      renderBookmarkFolderBar();
      loadNotes();
    });
  }
  const folderInlineForm = $('folder-inline-form');
  if (folderInlineForm) {
    folderInlineForm.addEventListener('submit', submitInlineFolder);
  }
  const folderInlineCancel = $('folder-inline-cancel');
  if (folderInlineCancel) {
    folderInlineCancel.addEventListener('click', hideFolderInlineForm);
  }
  const folderInlineInput = $('folder-inline-input');
  if (folderInlineInput) {
    folderInlineInput.addEventListener('input', () => {
      if (folderInlineInput.value.trim()) setFolderInlineError('');
    });
  }

  els.tagBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.tag-chip');
    if (!chip) return;
    const tag = chip.dataset.tag || '';
    state.activeTag = (tag && state.activeTag.toLowerCase() !== tag.toLowerCase()) ? tag : '';
    renderTagBar();
    if (state.searchDropdownOpen) renderSearchDropdown();
    loadNotes();
  });

  els.notesGrid.addEventListener('click', (e) => {
    const pollOptBtn = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.poll-option-btn')
      : null;
    if (pollOptBtn) {
      e.stopPropagation();
      const pollNoteId = pollOptBtn.dataset && pollOptBtn.dataset.pollNoteId;
      const pollOptId = pollOptBtn.dataset && pollOptBtn.dataset.pollOptionId;
      if (pollNoteId && pollOptId) voteNotePoll(pollNoteId, pollOptId);
      return;
    }
    const quotedCard = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.quoted-note-card')
      : null;
    if (quotedCard) {
      e.stopPropagation();
      if (quotedCard.classList && quotedCard.classList.contains('is-tombstone')) return;
      const quotedId = quotedCard.dataset && quotedCard.dataset.quotedNoteId;
      if (quotedId) openNoteDetail(quotedId);
      return;
    }
    const authorBtn = e.target.closest('.card-author-btn');
    if (authorBtn) {
      e.stopPropagation();
      const authorId = authorBtn.dataset.authorId || '';
      if (authorId) {
        openProfileModal(authorId);
      } else {
        const card = authorBtn.closest('[data-note-id]');
        const note = card ? getNoteById(card.dataset.noteId) : null;
        if (note && note.authorId != null) openProfileModal(note.authorId);
      }
      return;
    }
    const likeBtn = e.target.closest('.like-btn');
    if (likeBtn) {
      e.stopPropagation();
      const card = likeBtn.closest('[data-note-id]');
      if (card) toggleLike(card.dataset.noteId);
      return;
    }
    const bookmarkBtn = e.target.closest('.bookmark-btn');
    if (bookmarkBtn) {
      e.stopPropagation();
      const noteId = bookmarkBtn.dataset.noteId || (bookmarkBtn.closest('[data-note-id]') || {}).dataset?.noteId;
      if (noteId) toggleBookmark(noteId);
      return;
    }
    const folderTrigger = e.target.closest('.bookmark-folder-trigger');
    if (folderTrigger) {
      e.stopPropagation();
      const noteId = folderTrigger.dataset.noteId || (folderTrigger.closest('[data-note-id]') || {}).dataset?.noteId;
      if (noteId) openBookmarkModal(noteId);
      return;
    }
    const card = e.target.closest('[data-testid="note-card"]');
    if (card) openDetail(card.dataset.noteId, { sourceEl: card });
  });
  els.notesGrid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.poll-option-btn') || e.target.closest('.quoted-note-card') || e.target.closest('.card-author-btn') || e.target.closest('.like-btn') || e.target.closest('.bookmark-btn') || e.target.closest('.bookmark-folder-trigger')) return;
    const card = e.target.closest('[data-testid="note-card"]');
    if (card && e.target === card) {
      e.preventDefault();
      openDetail(card.dataset.noteId, { sourceEl: card });
    }
  });

  ['detail', 'auth', 'compose', 'notifications'].forEach((name) => {
    const overlay = $(`${name}-modal`);
    if (!overlay) return;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });
  });

  const openNotificationsBtn = els.openNotificationsBtn || $('open-notifications-btn');
  if (openNotificationsBtn) {
    openNotificationsBtn.addEventListener('click', openNotificationsModal);
  }
  const notificationsCloseBtn = $('notifications-close-btn');
  if (notificationsCloseBtn) {
    notificationsCloseBtn.addEventListener('click', closeModal);
  }
  const notifFilterAll = els.notifFilterAll || $('notif-filter-all');
  if (notifFilterAll) {
    notifFilterAll.addEventListener('click', () => {
      if (state.notifFilter === 'all' && !state.notifLoading) return;
      loadNotifications({ reset: true, filter: 'all' });
    });
  }
  const notifFilterUnread = els.notifFilterUnread || $('notif-filter-unread');
  if (notifFilterUnread) {
    notifFilterUnread.addEventListener('click', () => {
      if (state.notifFilter === 'unread' && !state.notifLoading) return;
      loadNotifications({ reset: true, filter: 'unread' });
    });
  }
  const notifReadAllBtn = els.notifReadAllBtn || $('notif-read-all-btn');
  if (notifReadAllBtn) {
    notifReadAllBtn.addEventListener('click', markAllNotificationsRead);
  }
  const notifLoadMoreBtn = els.notifLoadMoreBtn || $('notif-load-more-btn');
  if (notifLoadMoreBtn) {
    notifLoadMoreBtn.addEventListener('click', () => loadNotifications({ reset: false }));
  }
  const notificationsList = els.notificationsList || $('notifications-list');
  if (notificationsList) {
    notificationsList.addEventListener('click', (e) => {
      const markReadBtn = e.target.closest('[data-testid="notif-mark-read-btn"]');
      if (markReadBtn) {
        e.stopPropagation();
        markNotificationRead(markReadBtn.dataset.notifId);
        return;
      }
      const targetBtn = e.target.closest('[data-testid="notif-item-target"]');
      if (targetBtn) {
        const notifId = String(targetBtn.dataset.notifId || '');
        const item = state.notifItems.find((n) => String(n.id) === notifId);
        if (item) navigateFromNotification(item);
      }
    });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', () => {
      if (state.authenticated && state.user) loadUnreadCount();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.authenticated && state.user) {
      loadUnreadCount();
    }
  });
  $('detail-close-btn').addEventListener('click', () => closeDetail());
  const toggleTypoPopoverBtn = $('toggle-typo-popover-btn');
  if (toggleTypoPopoverBtn) {
    toggleTypoPopoverBtn.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      toggleTypoPopover();
    });
  }
  const toggleZenModeBtn = $('toggle-zen-mode-btn');
  if (toggleZenModeBtn) {
    toggleZenModeBtn.addEventListener('click', () => {
      toggleZenMode();
    });
  }
  ['sm', 'md', 'lg'].forEach((sizeKey) => {
    const btn = $(`typo-size-${sizeKey}`);
    if (btn && typeof btn.addEventListener === 'function') {
      btn.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        applyReadingTypography({ ...state.readingTypography, fontSize: sizeKey }, { persist: true });
      });
    }
  });
  ['compact', 'normal', 'relaxed'].forEach((leadingKey) => {
    const btn = $(`typo-leading-${leadingKey}`);
    if (btn && typeof btn.addEventListener === 'function') {
      btn.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        applyReadingTypography({ ...state.readingTypography, lineHeight: leadingKey }, { persist: true });
      });
    }
  });
  const detailTypoPopover = $('detail-typo-popover');
  if (detailTypoPopover && typeof detailTypoPopover.addEventListener === 'function') {
    detailTypoPopover.addEventListener('click', (e) => {
      const target = e && e.target && typeof e.target.closest === 'function'
        ? e.target.closest('[data-typo-size], [data-typo-leading]')
        : null;
      if (!target) return;
      const sizeVal = (target.dataset && target.dataset.typoSize) ||
        (typeof target.getAttribute === 'function' ? target.getAttribute('data-typo-size') : '');
      const leadingVal = (target.dataset && target.dataset.typoLeading) ||
        (typeof target.getAttribute === 'function' ? target.getAttribute('data-typo-leading') : '');
      if (sizeVal && VALID_TYPO_FONT_SIZES.has(sizeVal)) {
        applyReadingTypography({ ...state.readingTypography, fontSize: sizeVal }, { persist: true });
      } else if (leadingVal && VALID_TYPO_LINE_HEIGHTS.has(leadingVal)) {
        applyReadingTypography({ ...state.readingTypography, lineHeight: leadingVal }, { persist: true });
      }
    });
  }
  const toggleRevisionsBtn = $('toggle-revisions-btn');
  if (toggleRevisionsBtn) {
    toggleRevisionsBtn.addEventListener('click', toggleRevisionsPanel);
  }
  const closeRevisionsPanelBtn = $('close-revisions-panel-btn');
  if (closeRevisionsPanelBtn) {
    closeRevisionsPanelBtn.addEventListener('click', () => closeRevisionsPanel({ restoreFocus: true }));
  }
  const revisionsComparePrevBtn = $('revisions-compare-prev-btn');
  if (revisionsComparePrevBtn) {
    revisionsComparePrevBtn.addEventListener('click', () => {
      if (state.revisionsCompareMode === 'prev') return;
      state.revisionsCompareMode = 'prev';
      syncRevisionsCompareButtons();
      renderRevisionsTimeline();
      if (state.detailNote && state.revisionsSelectedId) {
        loadRevisionDiff(state.detailNote.id, state.revisionsSelectedId, 'prev');
      }
    });
  }
  const revisionsCompareCurrentBtn = $('revisions-compare-current-btn');
  if (revisionsCompareCurrentBtn) {
    revisionsCompareCurrentBtn.addEventListener('click', () => {
      if (state.revisionsCompareMode === 'current') return;
      state.revisionsCompareMode = 'current';
      syncRevisionsCompareButtons();
      renderRevisionsTimeline();
      if (state.detailNote && state.revisionsSelectedId) {
        loadRevisionDiff(state.detailNote.id, state.revisionsSelectedId, 'current');
      }
    });
  }
  const revisionsTimelineEl = $('revisions-timeline');
  if (revisionsTimelineEl) {
    revisionsTimelineEl.addEventListener('click', (e) => {
      const target = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.revision-item[data-revision-id]')
        : null;
      if (!target || !state.detailNote) return;
      const revId = target.getAttribute('data-revision-id');
      if (!revId || String(revId) === String(state.revisionsSelectedId)) return;
      state.revisionsSelectedId = String(revId);
      renderRevisionsTimeline();
      loadRevisionDiff(state.detailNote.id, revId, state.revisionsCompareMode);
    });
  }
  const revisionsDiffViewEl = $('revisions-diff-view');
  if (revisionsDiffViewEl) {
    revisionsDiffViewEl.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('#revision-rollback-btn')
        : null;
      if (!btn) return;
      const revId = btn.getAttribute('data-revision-id');
      if (revId) handleRollbackRevision(revId);
    });
  }
  const copyNoteLinkBtn = $('copy-note-link-btn');
  if (copyNoteLinkBtn) {
    copyNoteLinkBtn.addEventListener('click', handleCopyNoteLink);
  }
  const openExportCardBtn = $('open-export-card-btn');
  if (openExportCardBtn) {
    openExportCardBtn.addEventListener('click', openExportCardModal);
  }
  const exportCardModal = $('export-card-modal');
  if (exportCardModal) {
    exportCardModal.addEventListener('click', (e) => {
      if (e.target === exportCardModal) closeExportCardModal();
    });
  }
  const exportCardCloseBtn = $('export-card-close-btn');
  if (exportCardCloseBtn) {
    exportCardCloseBtn.addEventListener('click', closeExportCardModal);
  }
  const exportCardCancelBtn = $('export-card-cancel-btn');
  if (exportCardCancelBtn) {
    exportCardCancelBtn.addEventListener('click', closeExportCardModal);
  }
  const exportThemeLight = $('export-theme-light');
  if (exportThemeLight) {
    exportThemeLight.addEventListener('click', () => {
      if (state.exportCardTheme === 'light') return;
      state.exportCardTheme = 'light';
      setExportCardStatus('');
      renderExportCard();
    });
  }
  const exportThemeDark = $('export-theme-dark');
  if (exportThemeDark) {
    exportThemeDark.addEventListener('click', () => {
      if (state.exportCardTheme === 'dark') return;
      state.exportCardTheme = 'dark';
      setExportCardStatus('');
      renderExportCard();
    });
  }
  const exportLayoutSummary = $('export-layout-summary');
  if (exportLayoutSummary) {
    exportLayoutSummary.addEventListener('click', () => {
      if (state.exportCardLayout === 'summary') return;
      state.exportCardLayout = 'summary';
      setExportCardStatus('');
      renderExportCard();
    });
  }
  const exportLayoutCode = $('export-layout-code');
  if (exportLayoutCode) {
    exportLayoutCode.addEventListener('click', () => {
      if (state.exportCardLayout === 'code') return;
      state.exportCardLayout = 'code';
      setExportCardStatus('');
      renderExportCard();
    });
  }
  const exportCardCopyBtn = $('export-card-copy-btn');
  if (exportCardCopyBtn) {
    exportCardCopyBtn.addEventListener('click', handleExportCardCopy);
  }
  const exportCardDownloadBtn = $('export-card-download-btn');
  if (exportCardDownloadBtn) {
    exportCardDownloadBtn.addEventListener('click', handleExportCardDownload);
  }
  const detailTocToggle = $('detail-toc-toggle');
  if (detailTocToggle) {
    detailTocToggle.addEventListener('click', () => {
      setDetailTocExpanded(!state.detailTocExpanded);
    });
  }
  const detailTocList = $('detail-toc-list');
  if (detailTocList) {
    detailTocList.addEventListener('click', (e) => {
      const link = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('[data-testid="detail-toc-link"]')
        : null;
      if (!link) return;
      const headingId = (link.dataset && link.dataset.headingId) ||
        (typeof link.getAttribute === 'function' ? link.getAttribute('data-heading-id') : '');
      if (headingId) scrollDetailToHeading(headingId);
    });
  }
  const detailScroll = $('detail-scroll');
  if (detailScroll && typeof detailScroll.addEventListener === 'function') {
    detailScroll.addEventListener('scroll', () => {
      updateDetailReadingProgress(detailScroll);
      updateActiveTocOnScroll();
    });
  }
  const detailLayout = getDetailLayoutEl(detailScroll);
  if (detailLayout && detailLayout !== detailScroll && typeof detailLayout.addEventListener === 'function') {
    detailLayout.addEventListener('scroll', () => {
      updateDetailReadingProgress(detailLayout);
      updateActiveTocOnScroll();
    });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (state.activeModal === 'detail') {
        updateDetailReadingProgress();
      }
    });
  }
  const detailAuthorBtn = $('detail-author');
  if (detailAuthorBtn) {
    detailAuthorBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.detailNote && state.detailNote.authorId != null) {
        openProfileModal(state.detailNote.authorId);
      }
    });
  }
  const detailContinueThreadBtn = $('detail-continue-thread-btn');
  if (detailContinueThreadBtn) {
    detailContinueThreadBtn.addEventListener('click', () => {
      if (state.detailNote) openComposeModal({ continueFromNote: state.detailNote });
    });
  }
  const detailEditBtn = $('detail-edit-btn');
  if (detailEditBtn) {
    detailEditBtn.addEventListener('click', () => {
      if (state.detailNote) openEditModal(state.detailNote);
    });
  }
  const detailDeleteBtn = $('detail-delete-btn');
  if (detailDeleteBtn) {
    detailDeleteBtn.addEventListener('click', openDeleteConfirm);
  }
  const detailDeleteCancelBtn = $('detail-delete-cancel-btn');
  if (detailDeleteCancelBtn) {
    detailDeleteCancelBtn.addEventListener('click', hideDeleteConfirm);
  }
  const detailDeleteConfirmBtn = $('detail-delete-confirm-btn');
  if (detailDeleteConfirmBtn) {
    detailDeleteConfirmBtn.addEventListener('click', confirmDeleteNote);
  }
  const detailThreadChainEl = $('detail-thread-chain');
  if (detailThreadChainEl) {
    detailThreadChainEl.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.thread-chain-btn')
        : null;
      if (!btn) return;
      const targetId = btn.dataset && btn.dataset.threadNoteId;
      if (!targetId) return;
      if (state.detailNote && String(state.detailNote.id) === String(targetId)) return;
      openNoteDetail(targetId);
    });
  }
  const detailQuoteCardEl = $('detail-quote-card');
  if (detailQuoteCardEl) {
    detailQuoteCardEl.addEventListener('click', (e) => {
      const qCard = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.quoted-note-card')
        : null;
      if (!qCard || (qCard.classList && qCard.classList.contains('is-tombstone'))) return;
      const targetId = qCard.dataset && qCard.dataset.quotedNoteId;
      if (targetId) openNoteDetail(targetId);
    });
  }
  const detailBodyEl = $('detail-body');
  if (detailBodyEl) {
    detailBodyEl.addEventListener('click', (e) => {
      const wikiLink = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('a.wiki-link')
        : null;
      if (!wikiLink) return;
      e.preventDefault();
      handleWikiLinkClick(wikiLink);
    });
  }
  const detailLinksSectionEl = $('detail-links-section');
  if (detailLinksSectionEl) {
    detailLinksSectionEl.addEventListener('click', (e) => {
      const itemBtn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.detail-link-item')
        : null;
      if (itemBtn) {
        const targetId = itemBtn.dataset && itemBtn.dataset.linkNoteId;
        if (targetId && (!state.detailNote || String(state.detailNote.id) !== String(targetId))) {
          openNoteDetail(targetId);
        }
        return;
      }
      const graphNode = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.link-graph-node')
        : null;
      if (graphNode && !(graphNode.classList && graphNode.classList.contains('is-center'))) {
        const targetId = (graphNode.dataset && graphNode.dataset.noteId)
          || (typeof graphNode.getAttribute === 'function' ? graphNode.getAttribute('data-note-id') : '');
        if (targetId && (!state.detailNote || String(state.detailNote.id) !== String(targetId))) {
          openNoteDetail(targetId);
        }
      }
    });
    detailLinksSectionEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const graphNode = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.link-graph-node')
        : null;
      if (!graphNode || (graphNode.classList && graphNode.classList.contains('is-center'))) return;
      const targetId = (graphNode.dataset && graphNode.dataset.noteId)
        || (typeof graphNode.getAttribute === 'function' ? graphNode.getAttribute('data-note-id') : '');
      if (targetId && (!state.detailNote || String(state.detailNote.id) !== String(targetId))) {
        e.preventDefault();
        openNoteDetail(targetId);
      }
    });
  }
  $('detail-like-btn').addEventListener('click', () => {
    if (state.detailNote) toggleLike(state.detailNote.id);
  });
  const detailBookmarkBtn = $('detail-bookmark-btn');
  if (detailBookmarkBtn) {
    detailBookmarkBtn.addEventListener('click', () => {
      if (state.detailNote) toggleBookmark(state.detailNote.id);
    });
  }
  const detailBookmarkFolderBtn = $('detail-bookmark-folder-btn');
  if (detailBookmarkFolderBtn) {
    detailBookmarkFolderBtn.addEventListener('click', () => {
      if (state.detailNote) openBookmarkModal(state.detailNote.id);
    });
  }
  const detailQuoteBtn = $('detail-quote-btn');
  if (detailQuoteBtn) {
    detailQuoteBtn.addEventListener('click', () => {
      if (!state.detailNote) return;
      if (!state.authenticated || !state.user) {
        state.pendingCompose = false;
        state.pendingDetailNoteId = null;
        state.pendingBookmarksView = false;
        state.pendingBookmarkNoteId = null;
        state.pendingFollowUserId = null;
        state.pendingContinueFromNote = null;
        state.pendingQuoteNote = {
          id: Number(state.detailNote.id),
          title: state.detailNote.title || '',
          authorUsername: state.detailNote.authorUsername || '',
        };
        openAuthModal('请先登录后再引用转发笔记');
        return;
      }
      openComposeModal({ quoteNote: state.detailNote });
    });
  }
  const composeQuoteClearBtn = $('compose-quote-clear-btn');
  if (composeQuoteClearBtn) {
    composeQuoteClearBtn.addEventListener('click', () => {
      state.composeQuoteNote = null;
      renderComposeQuotePreview();
    });
  }
  const composeThreadSelect = $('compose-thread-select');
  if (composeThreadSelect) {
    composeThreadSelect.addEventListener('change', () => {
      state.composeThreadValue = String(composeThreadSelect.value || '');
    });
  }

  const composePollToggle = $('compose-poll-toggle');
  if (composePollToggle) {
    composePollToggle.addEventListener('click', () => {
      if (state.editingNoteId != null) return;
      state.composePollEnabled = !state.composePollEnabled;
      setComposePollError('');
      renderComposePoll();
      if (state.composePollEnabled) {
        const qEl = $('compose-poll-question');
        if (qEl && typeof qEl.focus === 'function') qEl.focus();
      }
    });
  }
  const composePollQuestion = $('compose-poll-question');
  if (composePollQuestion) {
    composePollQuestion.addEventListener('input', () => {
      state.composePollQuestion = String(composePollQuestion.value || '');
      setComposePollError('');
    });
  }
  const composePollDuration = $('compose-poll-duration');
  if (composePollDuration) {
    composePollDuration.addEventListener('change', () => {
      const parsed = Number(composePollDuration.value);
      if ([1, 3, 7, 30].includes(parsed)) state.composePollDuration = parsed;
    });
  }
  const composePollAddOption = $('compose-poll-add-option');
  if (composePollAddOption) {
    composePollAddOption.addEventListener('click', () => {
      syncComposePollFromDom();
      if (state.composePollOptions.length >= 4) return;
      state.composePollOptions.push('');
      setComposePollError('');
      renderComposePoll();
    });
  }
  const composePollOptionsEl = $('compose-poll-options');
  if (composePollOptionsEl) {
    composePollOptionsEl.addEventListener('input', (e) => {
      const input = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.compose-poll-option-input')
        : null;
      if (!input) return;
      const idx = Number(input.dataset && input.dataset.pollOptIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < state.composePollOptions.length) {
        state.composePollOptions[idx] = String(input.value || '');
      }
      setComposePollError('');
    });
    composePollOptionsEl.addEventListener('click', (e) => {
      const removeBtn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.compose-poll-remove-opt')
        : null;
      if (!removeBtn) return;
      syncComposePollFromDom();
      const idx = Number(removeBtn.dataset && removeBtn.dataset.pollRemoveIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < state.composePollOptions.length && state.composePollOptions.length > 2) {
        state.composePollOptions.splice(idx, 1);
        setComposePollError('');
        renderComposePoll();
      }
    });
  }

  const detailPollSection = $('detail-poll-section');
  if (detailPollSection) {
    detailPollSection.addEventListener('click', (e) => {
      const optBtn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.poll-option-btn')
        : null;
      if (!optBtn) return;
      const pollNoteId = optBtn.dataset && optBtn.dataset.pollNoteId;
      const pollOptId = optBtn.dataset && optBtn.dataset.pollOptionId;
      if (pollNoteId && pollOptId) voteNotePoll(pollNoteId, pollOptId);
    });
  }

  const handleCommunityNotesClick = (e) => {
    const toggleBtn = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('#cn-compose-toggle')
      : null;
    if (toggleBtn) {
      state.cnComposeOpen = !state.cnComposeOpen;
      if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
      if (state.cnComposeOpen) {
        const bodyInput = $('cn-compose-body');
        if (bodyInput && typeof bodyInput.focus === 'function') bodyInput.focus();
      }
      return;
    }
    const cancelCreateBtn = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('#cn-compose-cancel')
      : null;
    if (cancelCreateBtn) {
      state.cnComposeOpen = false;
      if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
      return;
    }
    const actionBtn = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('[data-cn-action]')
      : null;
    if (!actionBtn) return;
    const action = actionBtn.dataset && actionBtn.dataset.cnAction;
    const cnId = actionBtn.dataset && actionBtn.dataset.cnId;
    if (!cnId) return;
    if (action === 'vote') {
      const helpful = actionBtn.dataset.helpful === 'true';
      voteCommunityNote(cnId, helpful);
    } else if (action === 'toggle-respond') {
      state.cnRespondOpenId = String(state.cnRespondOpenId) === String(cnId) ? null : String(cnId);
      if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
    } else if (action === 'cancel-respond') {
      state.cnRespondOpenId = null;
      if (state.detailNote) renderDetailCommunityNotes(state.detailNote);
    } else if (action === 'delete') {
      deleteCommunityNote(cnId);
    }
  };

  const handleCommunityNotesSubmit = (e) => {
    const form = e.target;
    if (!form) return;
    if (form.id === 'cn-compose-form') {
      e.preventDefault();
      submitCommunityNoteCreate(form);
      return;
    }
    const respondCnId = form.dataset && form.dataset.cnRespondForm;
    if (respondCnId) {
      e.preventDefault();
      submitCommunityNoteResponse(respondCnId, form);
    }
  };

  [$('detail-community-notes-banner'), $('detail-community-notes-panel')].forEach((container) => {
    if (!container) return;
    container.addEventListener('click', handleCommunityNotesClick);
    container.addEventListener('submit', handleCommunityNotesSubmit);
  });

  const carouselImgBtn = $('detail-carousel-img-btn');
  if (carouselImgBtn) {
    carouselImgBtn.addEventListener('click', openLightbox);
  }
  const carouselPrevBtn = $('detail-carousel-prev');
  if (carouselPrevBtn) {
    carouselPrevBtn.addEventListener('click', () => setDetailImageIndex(state.detailImageIndex - 1, 'prev'));
  }
  const carouselNextBtn = $('detail-carousel-next');
  if (carouselNextBtn) {
    carouselNextBtn.addEventListener('click', () => setDetailImageIndex(state.detailImageIndex + 1, 'next'));
  }
  const carouselDots = $('detail-carousel-dots');
  if (carouselDots) {
    carouselDots.addEventListener('click', (e) => {
      const dot = e.target.closest('[data-carousel-index]');
      if (dot) setDetailImageIndex(Number(dot.dataset.carouselIndex));
    });
  }

  const lightboxModal = els.lightboxModal || $('lightbox-modal');
  if (lightboxModal) {
    lightboxModal.addEventListener('click', (e) => {
      if (e.target === lightboxModal || (e.target.classList && e.target.classList.contains('lightbox-shell'))) {
        closeLightbox();
      }
    });
  }
  const lightboxCloseBtn = $('lightbox-close-btn');
  if (lightboxCloseBtn) {
    lightboxCloseBtn.addEventListener('click', closeLightbox);
  }
  const lightboxPrevBtn = $('lightbox-prev-btn');
  if (lightboxPrevBtn) {
    lightboxPrevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setDetailImageIndex(state.detailImageIndex - 1);
    });
  }
  const lightboxNextBtn = $('lightbox-next-btn');
  if (lightboxNextBtn) {
    lightboxNextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setDetailImageIndex(state.detailImageIndex + 1);
    });
  }

  if (els.bookmarkModal) {
    els.bookmarkModal.addEventListener('click', (e) => {
      if (e.target === els.bookmarkModal) closeBookmarkModal();
    });
  }
  const bookmarkCloseBtn = $('bookmark-close-btn');
  if (bookmarkCloseBtn) bookmarkCloseBtn.addEventListener('click', closeBookmarkModal);
  const bookmarkFolderList = $('bookmark-folder-list');
  if (bookmarkFolderList) {
    bookmarkFolderList.addEventListener('change', (e) => {
      const target = e.target;
      if (!target || !target.dataset || !target.dataset.folderId) return;
      const folderId = Number(target.dataset.folderId);
      if (!Number.isInteger(folderId) || folderId <= 0) return;
      if (target.checked) state.bookmarkModalSelectedIds.add(folderId);
      else state.bookmarkModalSelectedIds.delete(folderId);
    });
  }
  const bookmarkNewFolderForm = $('bookmark-new-folder-form');
  if (bookmarkNewFolderForm) bookmarkNewFolderForm.addEventListener('submit', submitModalNewFolder);
  const bookmarkNewFolderInput = $('bookmark-new-folder-input');
  if (bookmarkNewFolderInput) {
    bookmarkNewFolderInput.addEventListener('input', () => {
      if (bookmarkNewFolderInput.value.trim()) setBookmarkModalError('');
    });
  }
  const bookmarkModalSave = $('bookmark-modal-save');
  if (bookmarkModalSave) {
    bookmarkModalSave.addEventListener('click', () => saveBookmarkFolders());
  }
  const bookmarkModalUnbookmark = $('bookmark-modal-unbookmark');
  if (bookmarkModalUnbookmark) {
    bookmarkModalUnbookmark.addEventListener('click', () => saveBookmarkFolders([]));
  }
  const bookmarkToastAction = $('bookmark-toast-action');
  if (bookmarkToastAction) {
    bookmarkToastAction.addEventListener('click', () => {
      const targetId = bookmarkToastNoteId;
      hideBookmarkToast();
      if (targetId) openBookmarkModal(targetId);
    });
  }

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
  const clearDraftBtn = $('compose-clear-draft-btn');
  if (clearDraftBtn) {
    clearDraftBtn.addEventListener('click', clearComposeDraft);
  }
  $('compose-mode-write').addEventListener('click', () => setComposeMode('write'));
  $('compose-mode-preview').addEventListener('click', () => setComposeMode('preview'));
  $('compose-title').addEventListener('input', () => {
    $('compose-title-counter').textContent = `${$('compose-title').value.length} / 120`;
    if ($('compose-title').value.trim()) setFieldError('compose-title-error', '', 'compose-title');
    saveComposeDraft();
  });
  $('compose-content').addEventListener('input', () => {
    $('compose-content-counter').textContent = `${$('compose-content').value.length} / 20000`;
    if ($('compose-content').value.trim()) setFieldError('compose-content-error', '', 'compose-content');
    if (state.composeMode === 'preview') updateComposePreview();
    saveComposeDraft();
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
      saveComposeDraft();
    }
  });
  const composeUploadBtn = $('compose-upload-btn');
  const composeImageInput = $('compose-image-input');
  if (composeUploadBtn && composeImageInput) {
    composeUploadBtn.addEventListener('click', () => {
      if (!state.authenticated || !state.user) {
        openAuthModal('请先登录后再上传图片');
        return;
      }
      if (typeof composeImageInput.click === 'function') composeImageInput.click();
    });
  }
  if (composeImageInput) {
    composeImageInput.addEventListener('change', (e) => {
      const files = (e && e.target && e.target.files) || composeImageInput.files || [];
      handleImageFilesSelected(files);
    });
  }
  const composeImagesList = $('compose-images-list');
  if (composeImagesList) {
    composeImagesList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const idx = Number(btn.dataset.imageIndex);
      const action = btn.dataset.action;
      if (action === 'cover') setCoverImage(idx);
      else if (action === 'prev') moveComposeImage(idx, -1);
      else if (action === 'next') moveComposeImage(idx, 1);
      else if (action === 'remove') removeComposeImage(idx);
    });
  }

  $('compose-form').addEventListener('submit', submitCompose);

  if (typeof window !== 'undefined' && typeof window?.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (state.notes.length > 0 && getMasonryColumnCount() !== state.lastMasonryCols) {
        renderNotes();
      }
      const raf = getRafFn();
      if (raf) {
        if (tabResizeRafId != null) {
          const cancelRaf = getCancelRafFn();
          if (cancelRaf) cancelRaf(tabResizeRafId);
        }
        tabResizeRafId = raf(() => {
          tabResizeRafId = null;
          syncAllTabIndicators();
        });
      } else {
        syncAllTabIndicators();
      }
    });
  }

  const profileModal = els.profileModal || $('profile-modal');
  if (profileModal) {
    profileModal.addEventListener('click', (e) => {
      if (e.target === profileModal) closeProfileModal();
    });
  }
  const profileCloseBtn = $('profile-close-btn');
  if (profileCloseBtn) profileCloseBtn.addEventListener('click', () => closeProfileModal());
  const profileFollowBtn = $('profile-follow-btn');
  if (profileFollowBtn) profileFollowBtn.addEventListener('click', toggleProfileFollow);
  const profileDmBtn = $('profile-dm-btn');
  if (profileDmBtn) profileDmBtn.addEventListener('click', handleProfileDmClick);
  const profileBlockBtn = $('profile-block-btn');
  if (profileBlockBtn) profileBlockBtn.addEventListener('click', toggleProfileBlock);

  const openDmBtn = els.openDmBtn || $('open-dm-btn');
  if (openDmBtn) openDmBtn.addEventListener('click', handleOpenDmEntryClick);
  const dmModal = els.dmModal || $('dm-modal');
  if (dmModal) {
    dmModal.addEventListener('click', (e) => {
      if (e.target === dmModal) closeDmModal();
    });
  }
  const dmCloseBtn = $('dm-close-btn');
  if (dmCloseBtn) dmCloseBtn.addEventListener('click', closeDmModal);
  const dmMobileBackBtn = $('dm-mobile-back-btn');
  if (dmMobileBackBtn) {
    dmMobileBackBtn.addEventListener('click', () => {
      state.dmMobileThreadView = false;
      syncDmMobileViewClass();
    });
  }
  const dmConvList = $('dm-conv-list');
  if (dmConvList) {
    dmConvList.addEventListener('click', (e) => {
      const item = e.target.closest('[data-testid="dm-conv-item"]');
      if (!item) return;
      const peerId = item.dataset.peerId;
      if (!peerId) return;
      const conv = state.dmConversations.find((c) => String(c.peer?.id ?? c.peerId) === String(peerId));
      selectDmConversation(peerId, conv ? conv.peer : null);
    });
  }
  const dmBlockBtn = $('dm-block-btn');
  if (dmBlockBtn) dmBlockBtn.addEventListener('click', toggleDmPeerBlock);
  const dmMessagesEl = $('dm-messages');
  if (dmMessagesEl) {
    dmMessagesEl.addEventListener('click', (e) => {
      const moreBtn = e.target.closest('[data-testid="dm-load-more-btn"]');
      if (moreBtn) {
        loadOlderDmMessages();
      }
    });
  }
  const dmForm = $('dm-form');
  if (dmForm) dmForm.addEventListener('submit', submitDmMessage);
  const dmInput = $('dm-input');
  if (dmInput) {
    dmInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isCommandPaletteImeComposingFallback(e)) {
        e.preventDefault();
        submitDmMessage(e);
      }
    });
  }
  bindMentionAutocomplete();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', () => {
      stopRealtimeStream();
      closeRealtimeChannel();
    });
    window.addEventListener('focus', () => {
      if (state.authenticated && state.user) loadDmUnreadCount();
    });
    window.addEventListener('resize', () => {
      if (state.mentionOpen) positionMentionAutocomplete();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.authenticated && state.user) {
      loadDmUnreadCount();
    }
  });
  ['profile-tab-posts', 'profile-tab-bookmarks', 'profile-tab-likes'].forEach((tabId) => {
    const tabBtn = $(tabId);
    if (!tabBtn) return;
    tabBtn.addEventListener('click', () => {
      const nextTab = tabBtn.dataset.tab || 'posts';
      if (nextTab === 'bookmarks' && !(state.profileData && state.profileData.isSelf)) return;
      if (state.profileTab === nextTab) return;
      loadProfile({ tab: nextTab, append: false });
    });
  });
  const profileNotesList = $('profile-notes-list');
  if (profileNotesList) {
    profileNotesList.addEventListener('click', (e) => {
      const item = e.target.closest('[data-testid="profile-note-item"]');
      if (!item) return;
      const noteId = item.dataset.noteId;
      if (!noteId) return;
      closeProfileModal({ refreshFollowing: false });
      openDetail(noteId);
    });
  }
  const profileLoadMoreBtn = $('profile-load-more-btn');
  if (profileLoadMoreBtn) {
    profileLoadMoreBtn.addEventListener('click', () => loadProfile({ tab: state.profileTab, append: true }));
  }

  document.addEventListener('keydown', (e) => {
    if (state.mentionOpen && e.key === 'Escape' && !isCommandPaletteImeComposingFallback(e)) {
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMentionAutocomplete();
      return;
    }
    if (state.commandPaletteOpen && e.key === 'Tab') {
      handleCommandPaletteTabTrap(e);
      return;
    }
    if (e.key === 'Escape' && state.exportCardOpen && !state.lightboxOpen && !state.commandPaletteOpen) {
      e.preventDefault();
      closeExportCardModal();
      return;
    }
    const bookmarkModalOpen = state.bookmarkModalNoteId !== null;
    const action = resolveGlobalKeyAction(
      e,
      state.activeModal,
      bookmarkModalOpen,
      state.lightboxOpen,
      state.detailImages.length,
      state.profileModalOpen,
      state.searchDropdownOpen,
      state.exportCardOpen,
      state.commandPaletteOpen,
      isDeleteConfirmOpen(),
      state.dmModalOpen,
      state.typoPopoverOpen,
      state.zenMode,
      state.revisionsOpen
    );
    if (action === 'toggle-command-palette') {
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      toggleCommandPalette();
    } else if (action === 'close-command-palette') {
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      closeCommandPalette({ restoreFocus: true });
    } else if (action === 'close-lightbox') {
      e.preventDefault();
      closeLightbox();
    } else if (action === 'close-export-card-modal') {
      e.preventDefault();
      closeExportCardModal();
    } else if (action === 'close-bookmark-modal') {
      e.preventDefault();
      closeBookmarkModal();
    } else if (action === 'close-dm-modal') {
      e.preventDefault();
      closeDmModal();
    } else if (action === 'close-profile-modal') {
      e.preventDefault();
      closeProfileModal();
    } else if (action === 'close-typo-popover') {
      e.preventDefault();
      closeTypoPopover();
    } else if (action === 'close-revisions-panel') {
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      closeRevisionsPanel({ restoreFocus: true });
    } else if (action === 'exit-zen-mode') {
      e.preventDefault();
      toggleZenMode(false);
    } else if (action === 'toggle-zen-mode') {
      if (state.mentionOpen) return;
      e.preventDefault();
      toggleZenMode();
    } else if (action === 'close-modal') {
      e.preventDefault();
      closeModal();
    } else if (action === 'close-search-dropdown') {
      e.preventDefault();
      closeSearchDropdown();
    } else if (action === 'image-prev') {
      e.preventDefault();
      setDetailImageIndex(state.detailImageIndex - 1, 'prev');
    } else if (action === 'image-next') {
      e.preventDefault();
      setDetailImageIndex(state.detailImageIndex + 1, 'next');
    } else if (action === 'focus-search') {
      e.preventDefault();
      els.searchInput.focus();
    }
  });
}

/* ---------- Wave 3: Modal Body Sync ---------- */
function isAnyModalOpen() {
  return Boolean(
    state.activeModal ||
    state.profileModalOpen ||
    state.bookmarkModalNoteId !== null ||
    state.lightboxOpen ||
    state.exportCardOpen ||
    state.commandPaletteOpen ||
    state.dmModalOpen
  );
}

function syncBodyModalOpenClass() {
  if (!document.body || !document.body.classList) return;
  if (isAnyModalOpen()) {
    document.body.classList.add('modal-open');
  } else {
    document.body.classList.remove('modal-open');
  }
}

/* ---------- Wave 3 (F19): Realtime SSE + Exponential Backoff + BroadcastChannel ---------- */
function hasNativeEventSource() {
  return typeof EventSource === 'function';
}

function recordSeenRealtimeEvent(eventKey) {
  const key = String(eventKey || '').trim();
  if (!key) return false;
  if (state.realtimeSeenEventIds.has(key)) return true;
  if (state.realtimeSeenEventIds.size >= REALTIME_SEEN_LIMIT) {
    const oldest = state.realtimeSeenEventIds.values().next().value;
    if (oldest !== undefined) state.realtimeSeenEventIds.delete(oldest);
  }
  state.realtimeSeenEventIds.add(key);
  return false;
}

function ensureRealtimeChannel() {
  if (typeof BroadcastChannel !== 'function') return null;
  if (state.realtimeChannel) return state.realtimeChannel;
  try {
    const ch = new BroadcastChannel(REALTIME_CHANNEL_NAME);
    ch.onmessage = (evt) => {
      const data = evt && evt.data;
      if (!data || typeof data !== 'object') return;
      if (data.tabId === REALTIME_TAB_ID) return;
      handleBroadcastRealtimeMessage(data);
    };
    state.realtimeChannel = ch;
    return ch;
  } catch (_) {
    return null;
  }
}

function closeRealtimeChannel() {
  if (state.realtimeChannel) {
    try {
      state.realtimeChannel.close();
    } catch (_) {
      // Ignore BroadcastChannel close errors.
    }
    state.realtimeChannel = null;
  }
}

function broadcastRealtimeEvent(type, payload = {}, eventId = null) {
  const ch = ensureRealtimeChannel();
  if (!ch) return;
  try {
    ch.postMessage({
      type,
      tabId: REALTIME_TAB_ID,
      eventId: eventId != null ? String(eventId) : null,
      payload,
    });
  } catch (_) {
    // Ignore cross-tab postMessage errors.
  }
}

function handleBroadcastRealtimeMessage(msg) {
  if (!state.authenticated || !state.user) return;
  const type = String(msg.type || '');
  const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
  const eventId = msg.eventId || null;
  if (type === 'notification') {
    applyRealtimeNotificationPayload(payload, eventId, { fromBroadcast: true });
  } else if (type === 'dm') {
    applyRealtimeDmPayload(payload, eventId, { fromBroadcast: true });
  } else if (type === 'unread_sync') {
    applyRealtimeUnreadSyncPayload(payload, { fromBroadcast: true });
  }
}

function stopRealtimeStream() {
  if (state.realtimeReconnectTimer != null) {
    clearTimeout(state.realtimeReconnectTimer);
    state.realtimeReconnectTimer = null;
  }
  if (state.realtimeSource) {
    try {
      state.realtimeSource.close();
    } catch (_) {
      // Ignore close errors.
    }
    state.realtimeSource = null;
  }
  state.realtimeRetryDelayMs = REALTIME_BACKOFF_INITIAL_MS;
}

function parseSseData(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    return {};
  }
}

function startRealtimeStream() {
  if (!state.authenticated || !state.user) return;
  if (!hasNativeEventSource()) return;
  ensureRealtimeChannel();
  if (state.realtimeSource) return;
  if (state.realtimeReconnectTimer != null) {
    clearTimeout(state.realtimeReconnectTimer);
    state.realtimeReconnectTimer = null;
  }

  const streamUrl = state.realtimeLastEventId
    ? `/api/events/stream?lastEventId=${encodeURIComponent(state.realtimeLastEventId)}`
    : '/api/events/stream';

  let source;
  try {
    source = new EventSource(streamUrl);
  } catch (_) {
    scheduleRealtimeReconnect();
    return;
  }
  state.realtimeSource = source;

  source.onopen = () => {
    if (state.realtimeSource !== source) return;
    state.realtimeRetryDelayMs = REALTIME_BACKOFF_INITIAL_MS;
  };

  source.addEventListener('notification', (evt) => {
    if (state.realtimeSource !== source) return;
    state.realtimeRetryDelayMs = REALTIME_BACKOFF_INITIAL_MS;
    if (evt && evt.lastEventId) state.realtimeLastEventId = String(evt.lastEventId);
    const payload = parseSseData(evt && evt.data);
    applyRealtimeNotificationPayload(payload, evt && evt.lastEventId ? String(evt.lastEventId) : null, { fromBroadcast: false });
  });

  source.addEventListener('dm', (evt) => {
    if (state.realtimeSource !== source) return;
    state.realtimeRetryDelayMs = REALTIME_BACKOFF_INITIAL_MS;
    if (evt && evt.lastEventId) state.realtimeLastEventId = String(evt.lastEventId);
    const payload = parseSseData(evt && evt.data);
    applyRealtimeDmPayload(payload, evt && evt.lastEventId ? String(evt.lastEventId) : null, { fromBroadcast: false });
  });

  source.addEventListener('unread_sync', (evt) => {
    if (state.realtimeSource !== source) return;
    state.realtimeRetryDelayMs = REALTIME_BACKOFF_INITIAL_MS;
    if (evt && evt.lastEventId) state.realtimeLastEventId = String(evt.lastEventId);
    const payload = parseSseData(evt && evt.data);
    applyRealtimeUnreadSyncPayload(payload, { fromBroadcast: false });
  });

  source.onerror = () => {
    if (state.realtimeSource !== source) return;
    try {
      source.close();
    } catch (_) {
      // Ignore close errors.
    }
    state.realtimeSource = null;
    if (!state.authenticated || !state.user) {
      stopRealtimeStream();
      return;
    }
    verifySessionBeforeRealtimeReconnect();
  };
}

async function verifySessionBeforeRealtimeReconnect() {
  if (!state.authenticated || !state.user) {
    stopRealtimeStream();
    return;
  }
  try {
    const res = await api('/api/auth/me');
    if (res.status === 401 || (res.ok && res.data && res.data.authenticated === false)) {
      handleNotifUnauthorized();
      return;
    }
  } catch (_) {
    // Network unreachable — proceed with exponential backoff reconnect.
  }
  if (!state.authenticated || !state.user) return;
  scheduleRealtimeReconnect();
}

function scheduleRealtimeReconnect() {
  if (!state.authenticated || !state.user || !hasNativeEventSource()) return;
  if (state.realtimeReconnectTimer != null) return;
  const delay = Math.min(REALTIME_BACKOFF_MAX_MS, Math.max(REALTIME_BACKOFF_INITIAL_MS, state.realtimeRetryDelayMs));
  state.realtimeRetryDelayMs = Math.min(REALTIME_BACKOFF_MAX_MS, delay * 2);
  state.realtimeReconnectTimer = setTimeout(() => {
    state.realtimeReconnectTimer = null;
    if (!state.authenticated || !state.user) return;
    startRealtimeStream();
  }, delay);
}

function applyRealtimeNotificationPayload(payload, eventId, { fromBroadcast = false } = {}) {
  if (!state.authenticated || !state.user) return;
  const notifObj = payload && payload.notification && typeof payload.notification === 'object'
    ? payload.notification
    : (payload && payload.id != null ? payload : null);
  const dedupeKey = eventId
    ? `notif:ev:${eventId}`
    : (notifObj && notifObj.id != null ? `notif:id:${notifObj.id}` : '');
  const alreadySeen = dedupeKey ? recordSeenRealtimeEvent(dedupeKey) : false;

  if (payload && payload.unreadCount !== undefined) {
    setNotifUnreadCount(payload.unreadCount);
  } else if (payload && payload.notifUnreadCount !== undefined) {
    setNotifUnreadCount(payload.notifUnreadCount);
  } else if (!alreadySeen) {
    setNotifUnreadCount(state.notifUnreadCount + 1);
  }

  if (state.activeModal === 'notifications') {
    if (notifObj && notifObj.id != null) {
      const exists = state.notifItems.some((item) => String(item.id) === String(notifObj.id));
      if (!exists && (state.notifFilter === 'all' || !notifObj.isRead)) {
        state.notifItems = [notifObj, ...state.notifItems];
        state.notifTotal += 1;
        state.notifOffset += 1;
        renderNotifications();
      }
    } else {
      loadNotifications({ reset: true, filter: state.notifFilter });
    }
  }

  if (!alreadySeen && !fromBroadcast) {
    broadcastRealtimeEvent('notification', payload, eventId);
    if (state.activeModal !== 'notifications' && (typeof document === 'undefined' || !document.hidden)) {
      const actor = notifObj && notifObj.actorUsername ? `@${notifObj.actorUsername}` : '';
      const label = notifObj && notifObj.type ? (NOTIF_TYPE_LABELS[notifObj.type] || '动态') : '新通知';
      showBookmarkToast(actor ? `${actor} 发来一条${label}通知` : '收到一条新通知');
    }
  }
}

function applyRealtimeDmPayload(payload, eventId, { fromBroadcast = false } = {}) {
  if (!state.authenticated || !state.user) return;
  const msg = payload && payload.message && typeof payload.message === 'object'
    ? payload.message
    : (payload && payload.body !== undefined ? payload : null);
  if (!msg) return;

  const dedupeKey = msg.id != null
    ? `dm:id:${msg.id}`
    : (eventId ? `dm:ev:${eventId}` : '');
  const alreadySeen = dedupeKey ? recordSeenRealtimeEvent(dedupeKey) : false;

  const myId = Number(state.user.id);
  const senderId = Number(msg.senderId);
  const recipientId = Number(msg.recipientId);
  const isIncoming = senderId !== myId;
  const peerId = isIncoming ? senderId : recipientId;
  const peerInfo = (payload && payload.peer) || (payload && payload.sender && isIncoming ? payload.sender : null);
  const isViewingThisPeer = Boolean(state.dmModalOpen && state.dmActivePeerId != null && Number(state.dmActivePeerId) === peerId);

  if (payload && payload.totalUnread !== undefined) {
    setDmUnreadCount(payload.totalUnread);
  } else if (payload && payload.dmUnreadCount !== undefined) {
    setDmUnreadCount(payload.dmUnreadCount);
  } else if (!alreadySeen && isIncoming && !isViewingThisPeer) {
    setDmUnreadCount(state.dmUnreadCount + 1);
  }

  upsertDmConversationWithMessage(peerId, msg, peerInfo, {
    incrementUnread: !alreadySeen && isIncoming && !isViewingThisPeer,
    resetUnread: isViewingThisPeer,
  });

  if (isViewingThisPeer) {
    appendDmMessageIfNew(msg);
    renderDmMessages({ stickToBottom: true });
    if (isIncoming && !fromBroadcast) {
      markDmConversationRead(peerId);
    }
  }
  if (state.dmModalOpen) {
    renderDmConversations();
  }

  if (!alreadySeen && !fromBroadcast) {
    broadcastRealtimeEvent('dm', payload, eventId);
    if (isIncoming && !isViewingThisPeer && (typeof document === 'undefined' || !document.hidden)) {
      const peerName = peerInfo && peerInfo.username ? `@${peerInfo.username}` : '';
      showBookmarkToast(peerName ? `收到来自 ${peerName} 的新私信` : '收到一条新私信');
    }
  }
}

function applyRealtimeUnreadSyncPayload(payload, { fromBroadcast = false } = {}) {
  if (!state.authenticated || !state.user || !payload || typeof payload !== 'object') return;

  const notifVal = payload.notifUnreadCount ?? payload.notificationsUnread ?? payload.notificationUnreadCount
    ?? (payload.scope === 'notifications' ? payload.unreadCount : undefined);
  if (notifVal !== undefined) {
    setNotifUnreadCount(notifVal);
  }

  const dmVal = payload.dmUnreadCount ?? payload.dmUnread ?? payload.totalDmUnread ?? payload.totalUnread
    ?? (payload.scope === 'dm' ? payload.unreadCount : undefined);
  if (dmVal !== undefined) {
    setDmUnreadCount(dmVal);
  }

  const readByPeerId = payload.readByUserId ?? payload.readerId ?? payload.peerId ?? null;
  if (readByPeerId != null && (payload.readAt || payload.action === 'read' || payload.updatedCount > 0)) {
    const receiptPeerNum = Number(readByPeerId);
    if (state.dmActivePeerId != null && Number(state.dmActivePeerId) === receiptPeerNum) {
      const readAtIso = payload.readAt || new Date().toISOString();
      let changed = false;
      state.dmMessages.forEach((m) => {
        if (Number(m.senderId) === Number(state.user.id) && !m.readAt) {
          m.readAt = readAtIso;
          changed = true;
        }
      });
      if (changed && state.dmModalOpen) {
        renderDmMessages({ stickToBottom: false });
      }
    }
  }

  if (payload.conversationPeerId != null) {
    const convPeerNum = Number(payload.conversationPeerId);
    const conv = state.dmConversations.find((c) => Number(c.peer?.id ?? c.peerId) === convPeerNum);
    if (conv && conv.unreadCount > 0) {
      conv.unreadCount = 0;
      if (state.dmModalOpen) renderDmConversations();
    }
  }

  if (!fromBroadcast) {
    broadcastRealtimeEvent('unread_sync', payload);
  }
}

/* ---------- Wave 3 (F19): 1:1 Direct Messages & User Blocking ---------- */
function syncDmEntryExpanded() {
  const btn = els.openDmBtn || $('open-dm-btn');
  if (!btn) return;
  btn.setAttribute('aria-expanded', state.dmModalOpen ? 'true' : 'false');
}

function setDmUnreadCount(value) {
  const num = Number(value);
  state.dmUnreadCount = Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  renderDmBadge();
}

function renderDmBadge() {
  const dot = els.dmUnreadDot || $('dm-unread-dot');
  const countEl = els.dmUnreadCount || $('dm-unread-count');
  const sidebarUnread = $('dm-sidebar-unread');
  const isAuthed = Boolean(state.authenticated && state.user);
  const unread = isAuthed ? Math.max(0, Number(state.dmUnreadCount) || 0) : 0;

  syncDmEntryExpanded();
  if (unread > 0) {
    const label = unread > 99 ? '99+' : String(unread);
    if (dot) dot.hidden = false;
    if (countEl) {
      countEl.hidden = false;
      countEl.textContent = label;
    }
    if (sidebarUnread) {
      sidebarUnread.hidden = false;
      sidebarUnread.textContent = `${label} 未读`;
    }
  } else {
    if (dot) dot.hidden = true;
    if (countEl) {
      countEl.hidden = true;
      countEl.textContent = '0';
    }
    if (sidebarUnread) {
      sidebarUnread.hidden = true;
      sidebarUnread.textContent = '';
    }
  }
}

function syncDmMobileViewClass() {
  const modal = els.dmModal || $('dm-modal');
  if (!modal || !modal.classList) return;
  modal.classList.toggle('is-thread-view', Boolean(state.dmMobileThreadView && state.dmActivePeerId != null));
}

function resetDmState() {
  state.dmUnreadSeq += 1;
  state.dmConvsSeq += 1;
  state.dmMsgsSeq += 1;
  state.dmModalOpen = false;
  state.dmUnreadCount = 0;
  state.dmConversations = [];
  state.dmConvsLoading = false;
  state.dmActivePeerId = null;
  state.dmActivePeer = null;
  state.dmMessages = [];
  state.dmHasMore = false;
  state.dmIsBlockedByMe = false;
  state.dmHasBlockedMe = false;
  state.dmMsgsLoading = false;
  state.dmMsgsLoadingMore = false;
  state.dmSending = false;
  state.dmBlockInFlight = false;
  state.dmError = '';
  state.dmMobileThreadView = false;
  state.realtimeLastEventId = null;
  state.realtimeSeenEventIds.clear();
  closeRealtimeChannel();

  const modal = els.dmModal || $('dm-modal');
  if (modal) {
    modal.hidden = true;
    if (modal.classList) modal.classList.remove('is-thread-view');
  }
  const input = $('dm-input');
  if (input) input.value = '';
  syncBodyModalOpenClass();
  renderDmBadge();
}

async function loadDmUnreadCount() {
  if (!state.authenticated || !state.user) {
    setDmUnreadCount(0);
    return;
  }
  const seq = ++state.dmUnreadSeq;
  try {
    const result = await api('/api/dm/unread-count');
    if (seq !== state.dmUnreadSeq || !state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (result.ok && result.data) {
      setDmUnreadCount(result.data.unreadCount ?? result.data.totalUnread ?? 0);
    }
  } catch (_) {
    // Silent degradation on background unread probe.
  }
}

function handleOpenDmEntryClick() {
  if (!state.authenticated || !state.user) {
    state.pendingCompose = false;
    state.pendingDetailNoteId = null;
    state.pendingBookmarksView = false;
    state.pendingBookmarkNoteId = null;
    state.pendingFollowUserId = null;
    state.pendingDmOpen = true;
    state.pendingDmPeer = null;
    openAuthModal('请先登录后查看和发送私信');
    return;
  }
  openDmModal();
}

function handleProfileDmClick() {
  const profile = state.profileData;
  if (!profile || profile.isSelf) return;
  const peer = {
    id: Number(profile.id),
    username: profile.username || '',
    bio: profile.bio || '',
  };
  if (!state.authenticated || !state.user) {
    closeProfileModal({ refreshFollowing: false });
    state.pendingCompose = false;
    state.pendingDetailNoteId = null;
    state.pendingBookmarksView = false;
    state.pendingBookmarkNoteId = null;
    state.pendingFollowUserId = null;
    state.pendingDmOpen = true;
    state.pendingDmPeer = peer;
    openAuthModal('请先登录后再发送私信');
    return;
  }
  closeProfileModal({ refreshFollowing: false });
  openDmModal({ peer });
}

async function toggleProfileBlock() {
  const profile = state.profileData;
  if (!profile || profile.isSelf) return;
  const targetId = String(profile.id);
  if (!state.authenticated || !state.user) {
    closeProfileModal({ refreshFollowing: false });
    state.pendingFollowUserId = targetId;
    openAuthModal('请先登录后再管理拉黑设置');
    return;
  }
  if (state.profileBlockInFlight) return;
  const currentlyBlocked = Boolean(profile.isBlockedByMe);
  state.profileBlockInFlight = true;
  state.profileError = '';
  renderProfileHeader();
  try {
    const result = await api(`/api/users/${encodeURIComponent(targetId)}/block`, currentlyBlocked
      ? { method: 'DELETE' }
      : { method: 'POST', body: JSON.stringify({ blocked: true }) });
    if (result.status === 401) {
      handleNotifUnauthorized();
      openAuthModal('请先登录后再管理拉黑设置');
      return;
    }
    if (!result.ok) {
      state.profileError = formatServerError(result.data, '拉黑操作失败，请稍后重试');
      renderProfileHeader();
      return;
    }
    const nextBlocked = Boolean(result.data && result.data.blocked !== undefined ? result.data.blocked : !currentlyBlocked);
    if (state.profileData && String(state.profileData.id) === targetId) {
      state.profileData.isBlockedByMe = nextBlocked;
    }
    syncPeerBlockStateInDm(Number(targetId), nextBlocked);
    showBookmarkToast(nextBlocked ? `已拉黑 @${profile.username}` : `已解除拉黑 @${profile.username}`);
  } catch (_) {
    state.profileError = '网络请求失败，请稍后重试';
  } finally {
    state.profileBlockInFlight = false;
    renderProfileHeader();
  }
}

function syncPeerBlockStateInDm(peerIdNum, isBlockedByMe) {
  state.dmConversations.forEach((c) => {
    if (Number(c.peer?.id ?? c.peerId) === peerIdNum) {
      c.isBlockedByMe = Boolean(isBlockedByMe);
    }
  });
  if (state.dmActivePeerId != null && Number(state.dmActivePeerId) === peerIdNum) {
    state.dmIsBlockedByMe = Boolean(isBlockedByMe);
    if (state.dmModalOpen) {
      renderDmChatHeader();
      renderDmStatusAndComposer();
    }
  }
}

async function openDmModal({ peer = null } = {}) {
  if (!state.authenticated || !state.user) {
    handleOpenDmEntryClick();
    return;
  }
  const modal = els.dmModal || $('dm-modal');
  if (!modal) return;

  closeMentionAutocomplete();
  closeSearchDropdown();
  if (state.commandPaletteOpen) closeCommandPalette({ restoreFocus: false });

  state.dmModalOpen = true;
  state.dmError = '';
  modal.hidden = false;
  syncBodyModalOpenClass();
  syncDmEntryExpanded();

  if (peer && peer.id != null) {
    state.dmActivePeerId = Number(peer.id);
    state.dmActivePeer = {
      id: Number(peer.id),
      username: peer.username || '',
      bio: peer.bio || '',
    };
    state.dmMobileThreadView = true;
  } else {
    state.dmMobileThreadView = false;
  }
  syncDmMobileViewClass();
  renderDmChatHeader();
  renderDmStatusAndComposer();

  await loadDmConversations();

  if (state.dmActivePeerId != null) {
    await loadDmMessages(state.dmActivePeerId);
    const input = $('dm-input');
    if (input && !input.disabled && typeof input.focus === 'function') {
      input.focus();
    }
  } else {
    const isDesktop = typeof window === 'undefined' || !window.innerWidth || window.innerWidth >= 700;
    if (isDesktop && state.dmConversations.length > 0) {
      const first = state.dmConversations[0];
      const firstPeer = first.peer || { id: first.peerId, username: '' };
      await selectDmConversation(firstPeer.id, firstPeer);
    } else {
      renderDmMessages({ stickToBottom: false });
    }
  }
}

function closeDmModal() {
  const modal = els.dmModal || $('dm-modal');
  if (modal) {
    modal.hidden = true;
    if (modal.classList) modal.classList.remove('is-thread-view');
  }
  state.dmModalOpen = false;
  state.dmMobileThreadView = false;
  state.dmError = '';
  syncDmEntryExpanded();
  syncBodyModalOpenClass();
}

async function loadDmConversations() {
  if (!state.authenticated || !state.user) return;
  const seq = ++state.dmConvsSeq;
  state.dmConvsLoading = true;
  renderDmConversations();
  try {
    const result = await api('/api/dm/conversations');
    if (seq !== state.dmConvsSeq || !state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.dmError = formatServerError(result.data, '加载私信会话失败');
      return;
    }
    state.dmConversations = Array.isArray(result.data.conversations) ? result.data.conversations : [];
    if (result.data.totalUnread !== undefined) {
      setDmUnreadCount(result.data.totalUnread);
    }
    if (state.dmActivePeer && state.dmActivePeerId != null) {
      const existing = state.dmConversations.find((c) => Number(c.peer?.id ?? c.peerId) === Number(state.dmActivePeerId));
      if (existing) {
        state.dmActivePeer = existing.peer || state.dmActivePeer;
        state.dmIsBlockedByMe = Boolean(existing.isBlockedByMe);
        state.dmHasBlockedMe = Boolean(existing.hasBlockedMe);
      }
    }
  } catch (_) {
    if (seq !== state.dmConvsSeq) return;
    state.dmError = '网络请求失败，请稍后重试';
  } finally {
    if (seq === state.dmConvsSeq) {
      state.dmConvsLoading = false;
      renderDmConversations();
      renderDmChatHeader();
      renderDmStatusAndComposer();
    }
  }
}

function upsertDmConversationWithMessage(peerId, msg, peerInfo = null, { incrementUnread = false, resetUnread = false } = {}) {
  const numPeerId = Number(peerId);
  if (!Number.isFinite(numPeerId) || numPeerId <= 0) return;
  const idx = state.dmConversations.findIndex((c) => Number(c.peer?.id ?? c.peerId) === numPeerId);
  if (idx >= 0) {
    const existing = state.dmConversations[idx];
    const nextUnread = resetUnread
      ? 0
      : Math.max(0, Number(existing.unreadCount || 0) + (incrementUnread ? 1 : 0));
    const updated = {
      ...existing,
      peer: peerInfo && peerInfo.username ? { ...existing.peer, ...peerInfo, id: numPeerId } : existing.peer,
      lastMessage: msg,
      unreadCount: nextUnread,
    };
    state.dmConversations.splice(idx, 1);
    state.dmConversations.unshift(updated);
  } else {
    const fallbackPeer = (state.dmActivePeer && Number(state.dmActivePeer.id) === numPeerId)
      ? state.dmActivePeer
      : (peerInfo || { id: numPeerId, username: `user_${numPeerId}`, bio: '' });
    state.dmConversations.unshift({
      peerId: numPeerId,
      peer: {
        id: numPeerId,
        username: fallbackPeer.username || `user_${numPeerId}`,
        bio: fallbackPeer.bio || '',
      },
      lastMessage: msg,
      unreadCount: resetUnread ? 0 : (incrementUnread ? 1 : 0),
      isBlockedByMe: Boolean(state.dmActivePeerId === numPeerId && state.dmIsBlockedByMe),
      hasBlockedMe: Boolean(state.dmActivePeerId === numPeerId && state.dmHasBlockedMe),
    });
  }
}

function appendDmMessageIfNew(msg) {
  if (!msg || msg.id == null) return false;
  const key = String(msg.id);
  const existingIdx = state.dmMessages.findIndex((m) => String(m.id) === key);
  if (existingIdx >= 0) {
    state.dmMessages[existingIdx] = { ...state.dmMessages[existingIdx], ...msg };
    return false;
  }
  state.dmMessages.push(msg);
  return true;
}

async function selectDmConversation(peerId, peerHint = null) {
  const numPeerId = Number(peerId);
  if (!Number.isFinite(numPeerId) || numPeerId <= 0) return;
  const conv = state.dmConversations.find((c) => Number(c.peer?.id ?? c.peerId) === numPeerId);
  state.dmActivePeerId = numPeerId;
  state.dmActivePeer = (conv && conv.peer) || peerHint || { id: numPeerId, username: '' };
  state.dmIsBlockedByMe = Boolean(conv && conv.isBlockedByMe);
  state.dmHasBlockedMe = Boolean(conv && conv.hasBlockedMe);
  state.dmError = '';
  state.dmMobileThreadView = true;
  syncDmMobileViewClass();
  renderDmConversations();
  renderDmChatHeader();
  renderDmStatusAndComposer();
  await loadDmMessages(numPeerId);
  const input = $('dm-input');
  if (input && !input.disabled && typeof input.focus === 'function') {
    input.focus();
  }
}

async function loadDmMessages(peerId) {
  if (!state.authenticated || !state.user) return;
  const numPeerId = Number(peerId);
  const seq = ++state.dmMsgsSeq;
  state.dmMsgsLoading = true;
  state.dmMessages = [];
  state.dmHasMore = false;
  renderDmMessages({ stickToBottom: false });

  try {
    const result = await api(`/api/dm/conversations/${encodeURIComponent(numPeerId)}/messages`);
    if (seq !== state.dmMsgsSeq || !state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.dmError = formatServerError(result.data, '加载私信记录失败');
      return;
    }
    if (result.data.peer) state.dmActivePeer = result.data.peer;
    state.dmMessages = Array.isArray(result.data.messages) ? result.data.messages : [];
    state.dmHasMore = Boolean(result.data.hasMore);
    state.dmIsBlockedByMe = Boolean(result.data.isBlockedByMe);
    state.dmHasBlockedMe = Boolean(result.data.hasBlockedMe);
    state.dmError = '';

    const conv = state.dmConversations.find((c) => Number(c.peer?.id ?? c.peerId) === numPeerId);
    const hasUnread = Number(result.data.unreadCount || 0) > 0 || (conv && conv.unreadCount > 0);
    if (hasUnread) {
      markDmConversationRead(numPeerId);
    }
  } catch (_) {
    if (seq !== state.dmMsgsSeq) return;
    state.dmError = '网络请求失败，请稍后重试';
  } finally {
    if (seq === state.dmMsgsSeq) {
      state.dmMsgsLoading = false;
      renderDmChatHeader();
      renderDmStatusAndComposer();
      renderDmMessages({ stickToBottom: true });
    }
  }
}

async function loadOlderDmMessages() {
  if (!state.authenticated || !state.user || state.dmActivePeerId == null) return;
  if (state.dmMsgsLoadingMore || !state.dmHasMore || state.dmMessages.length === 0) return;
  const peerId = Number(state.dmActivePeerId);
  const oldestId = state.dmMessages[0] && state.dmMessages[0].id;
  if (!oldestId) return;

  const container = $('dm-messages');
  const prevScrollHeight = container ? (container.scrollHeight || 0) : 0;
  const prevScrollTop = container ? (container.scrollTop || 0) : 0;

  state.dmMsgsLoadingMore = true;
  renderDmMessages({ stickToBottom: false });

  try {
    const result = await api(`/api/dm/conversations/${encodeURIComponent(peerId)}/messages?beforeId=${encodeURIComponent(oldestId)}`);
    if (!state.authenticated || Number(state.dmActivePeerId) !== peerId) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.dmError = formatServerError(result.data, '加载更早消息失败');
      return;
    }
    const older = Array.isArray(result.data.messages) ? result.data.messages : [];
    const seen = new Set(state.dmMessages.map((m) => String(m.id)));
    const uniqueOlder = older.filter((m) => m && m.id != null && !seen.has(String(m.id)));
    state.dmMessages = [...uniqueOlder, ...state.dmMessages];
    state.dmHasMore = Boolean(result.data.hasMore);
  } catch (_) {
    state.dmError = '网络请求失败，请稍后重试';
  } finally {
    state.dmMsgsLoadingMore = false;
    renderDmStatusAndComposer();
    renderDmMessages({ stickToBottom: false });
    if (container && typeof container.scrollHeight === 'number') {
      const delta = container.scrollHeight - prevScrollHeight;
      if (delta > 0) container.scrollTop = prevScrollTop + delta;
    }
  }
}

async function markDmConversationRead(peerId) {
  if (!state.authenticated || !state.user) return;
  const numPeerId = Number(peerId);
  if (!Number.isFinite(numPeerId) || numPeerId <= 0) return;
  try {
    const result = await api(`/api/dm/conversations/${encodeURIComponent(numPeerId)}/read`, {
      method: 'POST',
      body: '{}',
    });
    if (!state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) return;
    const conv = state.dmConversations.find((c) => Number(c.peer?.id ?? c.peerId) === numPeerId);
    if (conv) conv.unreadCount = 0;
    if (result.data && result.data.totalUnread !== undefined) {
      setDmUnreadCount(result.data.totalUnread);
    }
    if (state.dmModalOpen) renderDmConversations();
    broadcastRealtimeEvent('unread_sync', {
      dmUnreadCount: state.dmUnreadCount,
      conversationPeerId: numPeerId,
      readAt: result.data && result.data.readAt ? result.data.readAt : new Date().toISOString(),
    });
  } catch (_) {
    // Silent failure on mark read.
  }
}

async function submitDmMessage(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  if (!state.authenticated || !state.user || state.dmActivePeerId == null) return;
  if (state.dmSending || state.dmIsBlockedByMe || state.dmHasBlockedMe) return;

  const input = $('dm-input');
  if (!input) return;
  const body = String(input.value || '').trim();
  if (!body) return;

  const peerId = Number(state.dmActivePeerId);
  const clientMsgId = `dm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  state.dmSending = true;
  state.dmError = '';
  renderDmStatusAndComposer();

  try {
    const result = await api(`/api/dm/conversations/${encodeURIComponent(peerId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body, clientMsgId }),
    });
    if (!state.authenticated || !state.user) return;
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.dmError = formatServerError(result.data, '发送私信失败，请稍后重试');
      return;
    }
    input.value = '';
    const msg = result.data && result.data.message;
    if (msg) {
      if (msg.id != null) recordSeenRealtimeEvent(`dm:id:${msg.id}`);
      appendDmMessageIfNew(msg);
      upsertDmConversationWithMessage(peerId, msg, state.dmActivePeer, { resetUnread: true });
      broadcastRealtimeEvent('dm', { message: msg, peer: state.dmActivePeer, totalUnread: state.dmUnreadCount });
    }
    if (result.data && result.data.unreadCount !== undefined && result.data.totalUnread !== undefined) {
      setDmUnreadCount(result.data.totalUnread);
    }
    renderDmConversations();
    renderDmMessages({ stickToBottom: true });
  } catch (_) {
    state.dmError = '网络请求失败，请稍后重试';
  } finally {
    state.dmSending = false;
    renderDmStatusAndComposer();
    if (input && !input.disabled && typeof input.focus === 'function') {
      input.focus();
    }
  }
}

async function toggleDmPeerBlock() {
  if (!state.authenticated || !state.user || state.dmActivePeerId == null) return;
  if (state.dmBlockInFlight) return;
  const peerId = Number(state.dmActivePeerId);
  const currentlyBlocked = Boolean(state.dmIsBlockedByMe);
  state.dmBlockInFlight = true;
  state.dmError = '';
  renderDmChatHeader();
  try {
    const result = await api(`/api/users/${encodeURIComponent(peerId)}/block`, currentlyBlocked
      ? { method: 'DELETE' }
      : { method: 'POST', body: JSON.stringify({ blocked: true }) });
    if (result.status === 401) {
      handleNotifUnauthorized();
      return;
    }
    if (!result.ok) {
      state.dmError = formatServerError(result.data, '拉黑操作失败，请稍后重试');
      return;
    }
    const nextBlocked = Boolean(result.data && result.data.blocked !== undefined ? result.data.blocked : !currentlyBlocked);
    syncPeerBlockStateInDm(peerId, nextBlocked);
    if (state.profileData && Number(state.profileData.id) === peerId) {
      state.profileData.isBlockedByMe = nextBlocked;
      renderProfileHeader();
    }
  } catch (_) {
    state.dmError = '网络请求失败，请稍后重试';
  } finally {
    state.dmBlockInFlight = false;
    renderDmChatHeader();
    renderDmStatusAndComposer();
  }
}

function renderDmConversations() {
  const listEl = $('dm-conv-list');
  if (!listEl) return;

  if (state.dmConvsLoading && state.dmConversations.length === 0) {
    listEl.innerHTML = '<div class="dm-empty-state">加载会话中...</div>';
    return;
  }
  if (state.dmConversations.length === 0) {
    listEl.innerHTML = '<div class="dm-empty-state">暂无私信会话<br>可在作者主页点击「发私信」发起对话</div>';
    return;
  }

  listEl.innerHTML = state.dmConversations.map((conv) => {
    const peer = conv.peer || {};
    const peerId = Number(peer.id ?? conv.peerId);
    const active = state.dmActivePeerId != null && Number(state.dmActivePeerId) === peerId;
    const username = peer.username || `user_${peerId}`;
    const lastBody = conv.lastMessage && conv.lastMessage.body ? String(conv.lastMessage.body) : '';
    const lastTime = conv.lastMessage && conv.lastMessage.createdAt ? formatDate(conv.lastMessage.createdAt) : '';
    const unread = Math.max(0, Number(conv.unreadCount) || 0);
    const unreadHtml = unread > 0
      ? `<span class="dm-conv-unread">${unread > 99 ? '99+' : unread}</span>`
      : '';
    return (
      `<button class="dm-conv-item${active ? ' is-active' : ''}" type="button" data-testid="dm-conv-item" data-peer-id="${escapeAttr(peerId)}">` +
      `<span class="dm-conv-avatar" aria-hidden="true">${getAvatarInitial(username)}</span>` +
      '<span class="dm-conv-main">' +
      '<span class="dm-conv-top">' +
      `<span class="dm-conv-name">@${safeText(username)}</span>` +
      `<span class="dm-conv-time">${safeText(lastTime)}</span>` +
      '</span>' +
      '<span class="dm-conv-bottom">' +
      `<span class="dm-conv-preview">${safeText(lastBody || '暂无消息')}</span>` +
      unreadHtml +
      '</span>' +
      '</span>' +
      '</button>'
    );
  }).join('');
}

function renderDmChatHeader() {
  const nameEl = $('dm-peer-name');
  const bioEl = $('dm-peer-bio');
  const blockBtn = $('dm-block-btn');
  const peer = state.dmActivePeer;
  if (!peer || state.dmActivePeerId == null) {
    if (nameEl) nameEl.textContent = '选择会话';
    if (bioEl) bioEl.textContent = '';
    if (blockBtn) blockBtn.hidden = true;
    return;
  }
  if (nameEl) nameEl.textContent = `@${peer.username || ''}`;
  if (bioEl) bioEl.textContent = peer.bio ? String(peer.bio) : '';
  if (blockBtn) {
    blockBtn.hidden = false;
    blockBtn.disabled = Boolean(state.dmBlockInFlight);
    blockBtn.classList.toggle('is-blocked', Boolean(state.dmIsBlockedByMe));
    blockBtn.setAttribute('aria-pressed', String(Boolean(state.dmIsBlockedByMe)));
    blockBtn.textContent = state.dmIsBlockedByMe ? '已拉黑' : '拉黑';
  }
}

function renderDmStatusAndComposer() {
  const bannerEl = $('dm-status-banner');
  const formEl = $('dm-form');
  const inputEl = $('dm-input');
  const sendBtn = $('dm-send-btn');

  let notice = state.dmError || '';
  if (!notice && state.dmActivePeerId != null) {
    if (state.dmIsBlockedByMe) notice = '你已拉黑对方，解除拉黑后可继续发送私信';
    else if (state.dmHasBlockedMe) notice = '对方已设置拒收你的私信';
  }
  if (bannerEl) {
    bannerEl.textContent = notice;
    bannerEl.hidden = !notice;
  }

  const hasPeer = state.dmActivePeerId != null;
  if (formEl) formEl.hidden = !hasPeer;
  const blocked = Boolean(state.dmIsBlockedByMe || state.dmHasBlockedMe);
  if (inputEl) {
    inputEl.disabled = !hasPeer || blocked || Boolean(state.dmSending);
  }
  if (sendBtn) {
    sendBtn.disabled = !hasPeer || blocked || Boolean(state.dmSending);
    sendBtn.textContent = state.dmSending ? '发送中...' : '发送';
  }
}

function renderDmMessages({ stickToBottom = false } = {}) {
  const container = $('dm-messages');
  if (!container) return;

  if (state.dmActivePeerId == null) {
    container.innerHTML = '<div class="dm-empty-state">在左侧选择一个会话，或从作者主页发起私信</div>';
    return;
  }
  if (state.dmMsgsLoading && state.dmMessages.length === 0) {
    container.innerHTML = '<div class="dm-empty-state">加载消息中...</div>';
    return;
  }
  if (state.dmMessages.length === 0) {
    container.innerHTML = '<div class="dm-empty-state">还没有消息，发送第一条私信开始交流</div>';
    return;
  }

  const myId = state.user && state.user.id != null ? Number(state.user.id) : null;
  const moreHtml = state.dmHasMore
    ? `<div class="dm-load-more-wrap"><button class="btn btn-outline dm-load-more-btn" type="button" data-testid="dm-load-more-btn"${state.dmMsgsLoadingMore ? ' disabled' : ''}>${state.dmMsgsLoadingMore ? '加载中...' : '加载更早消息'}</button></div>`
    : '';

  const rowsHtml = state.dmMessages.map((msg) => {
    const isMine = myId != null && Number(msg.senderId) === myId;
    const timeText = formatTime(msg.createdAt);
    const receiptHtml = isMine && msg.readAt
      ? '<span class="dm-msg-receipt" data-testid="dm-msg-receipt">已读</span>'
      : '';
    return (
      `<div class="dm-msg-row ${isMine ? 'is-mine' : 'is-peer'}" data-testid="dm-msg-row" data-msg-id="${escapeAttr(msg.id)}">` +
      `<div class="dm-msg-bubble">${safeText(msg.body || '')}</div>` +
      `<div class="dm-msg-meta"><span>${safeText(timeText)}</span>${receiptHtml}</div>` +
      '</div>'
    );
  }).join('');

  container.innerHTML = moreHtml + rowsHtml;
  if (stickToBottom && typeof container.scrollHeight === 'number') {
    container.scrollTop = container.scrollHeight;
  }
}

/* ---------- Wave 3 (F20): Search DSL Helper Chips ---------- */
function insertSearchDslSnippet(snippet) {
  const input = els.searchInput || $('search-input');
  if (!input || !snippet) return;
  const current = String(input.value || '');
  const needsSpace = current.length > 0 && !/\s$/.test(current);
  const prefix = needsSpace ? `${current} ` : current;
  let nextValue;
  let caretStart;
  let caretEnd;

  if (snippet === 'from:@') {
    nextValue = `${prefix}from:@`;
    caretStart = nextValue.length;
    caretEnd = nextValue.length;
  } else if (snippet === '"精确短语"') {
    nextValue = `${prefix}"精确短语"`;
    caretStart = prefix.length + 1;
    caretEnd = nextValue.length - 1;
  } else {
    nextValue = `${prefix}${snippet} `;
    caretStart = nextValue.length;
    caretEnd = nextValue.length;
  }

  input.value = nextValue;
  updateSearchClear();
  if (typeof input.focus === 'function') input.focus();
  if (typeof input.setSelectionRange === 'function') {
    try {
      input.setSelectionRange(caretStart, caretEnd);
    } catch (_) {
      // Ignore selection range errors on unsupported inputs.
    }
  }

  if (snippet === 'from:@') {
    handleMentionInputChange(input);
  } else if (snippet !== '"精确短语"') {
    clearTimeout(searchTimer);
    applySearch(input.value);
  }
}

/* ---------- Wave 3 (F20): Cursor-Following @user / #tag Live Autocomplete ---------- */
const mentionComposingInputs = new WeakSet();
let mentionMirrorEl = null;

function isMentionImeComposing(inputEl, event) {
  if (inputEl && mentionComposingInputs.has(inputEl)) return true;
  if (!event) return false;
  return Boolean(event.isComposing === true || event.keyCode === 229 || event.which === 229);
}

function getMentionPopoverEl() {
  let el = els.mentionAutocomplete || $('mention-autocomplete');
  if (!el && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    el = document.createElement('div');
    el.id = 'mention-autocomplete';
    el.className = 'mention-autocomplete';
    el.setAttribute('data-testid', 'mention-autocomplete');
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', '自动补全建议');
    el.hidden = true;
    if (document.body && typeof document.body.appendChild === 'function') {
      document.body.appendChild(el);
    }
    els.mentionAutocomplete = el;
  }
  return el;
}

function detectMentionToken(inputEl) {
  if (!inputEl) return null;
  const value = String(inputEl.value || '');
  const rawCaret = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : value.length;
  const caret = Math.max(0, Math.min(rawCaret, value.length));
  const before = value.slice(0, caret);

  if (inputEl.id === 'search-input') {
    const fromMatch = before.match(/(?:^|\s)(from:@)([^\s@#]{0,32})$/i);
    if (fromMatch) {
      const query = fromMatch[2] || '';
      return {
        trigger: '@',
        query,
        start: caret - query.length - 1,
        end: caret,
        hasFromPrefix: true,
      };
    }
  }

  const match = before.match(/(?:^|[\s([{"'（【「，。、；：！？,;:!?])([@#])([^\s@#]{0,32})$/);
  if (!match) return null;
  const trigger = match[1];
  const query = match[2] || '';
  return {
    trigger,
    query,
    start: caret - query.length - 1,
    end: caret,
    hasFromPrefix: false,
  };
}

function closeMentionAutocomplete() {
  if (state.mentionDebounceTimer != null) {
    clearTimeout(state.mentionDebounceTimer);
    state.mentionDebounceTimer = null;
  }
  if (state.mentionAbortController) {
    try {
      state.mentionAbortController.abort();
    } catch (_) {
      // Ignore abort errors.
    }
    state.mentionAbortController = null;
  }
  state.mentionSeq += 1;
  const prevInput = state.mentionInputEl;
  state.mentionOpen = false;
  state.mentionInputEl = null;
  state.mentionTrigger = '';
  state.mentionQuery = '';
  state.mentionItems = [];
  state.mentionActiveIndex = 0;

  if (prevInput && typeof prevInput.removeAttribute === 'function') {
    prevInput.removeAttribute('aria-activedescendant');
  }
  const popover = getMentionPopoverEl();
  if (popover) {
    popover.hidden = true;
    popover.innerHTML = '';
  }
}

function measureCaretCoordinates(inputEl, caretIndex) {
  if (typeof window === 'undefined' || !inputEl || typeof inputEl.getBoundingClientRect !== 'function') {
    return { x: 12, top: 64, bottom: 92 };
  }
  const rect = inputEl.getBoundingClientRect();
  if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top)) {
    return { x: 12, top: 64, bottom: 92 };
  }

  const fallbackBottom = Number.isFinite(rect.bottom) ? rect.bottom : (rect.top + 36);
  if (typeof window.getComputedStyle !== 'function' || typeof document.createElement !== 'function') {
    return { x: rect.left, top: rect.top, bottom: fallbackBottom };
  }

  try {
    if (!mentionMirrorEl) {
      mentionMirrorEl = document.createElement('div');
      mentionMirrorEl.style.position = 'fixed';
      mentionMirrorEl.style.visibility = 'hidden';
      mentionMirrorEl.style.pointerEvents = 'none';
      mentionMirrorEl.style.top = '-9999px';
      mentionMirrorEl.style.left = '-9999px';
      mentionMirrorEl.style.overflow = 'hidden';
      if (document.body && typeof document.body.appendChild === 'function') {
        document.body.appendChild(mentionMirrorEl);
      }
    }
    const cs = window.getComputedStyle(inputEl);
    const props = [
      'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
      'boxSizing', 'tabSize', 'textTransform', 'textIndent',
    ];
    props.forEach((prop) => {
      if (cs[prop] !== undefined) mentionMirrorEl.style[prop] = cs[prop];
    });
    const isTextarea = String(inputEl.tagName || '').toUpperCase() === 'TEXTAREA';
    mentionMirrorEl.style.whiteSpace = isTextarea ? 'pre-wrap' : 'pre';
    mentionMirrorEl.style.wordWrap = isTextarea ? 'break-word' : 'normal';
    mentionMirrorEl.style.width = isTextarea ? `${rect.width}px` : 'auto';

    const value = String(inputEl.value || '');
    const safeIdx = Math.max(0, Math.min(caretIndex, value.length));
    mentionMirrorEl.textContent = value.slice(0, safeIdx);
    const marker = document.createElement('span');
    marker.textContent = value.slice(safeIdx, safeIdx + 1) || '\u200b';
    mentionMirrorEl.appendChild(marker);

    const fontSize = parseFloat(cs.fontSize) || 14;
    const lineHeight = parseFloat(cs.lineHeight) || Math.round(fontSize * 1.45);
    const rawX = rect.left + (marker.offsetLeft || 0) - (inputEl.scrollLeft || 0);
    const rawTop = rect.top + (marker.offsetTop || 0) - (inputEl.scrollTop || 0);
    const clampedX = Math.max(rect.left, Math.min(rawX, rect.right || (rect.left + 200)));
    const clampedTop = Math.max(rect.top, Math.min(rawTop, fallbackBottom - lineHeight));
    return {
      x: clampedX,
      top: clampedTop,
      bottom: Math.min(fallbackBottom, clampedTop + lineHeight),
    };
  } catch (_) {
    return { x: rect.left, top: rect.top, bottom: fallbackBottom };
  }
}

function positionMentionAutocomplete() {
  const popover = getMentionPopoverEl();
  const inputEl = state.mentionInputEl;
  if (!popover || !inputEl || !state.mentionOpen) return;

  const viewportW = (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0)
    ? window.innerWidth
    : 1024;
  const viewportH = (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0)
    ? window.innerHeight
    : 768;

  const coords = measureCaretCoordinates(inputEl, state.mentionTokenStart);
  const popoverW = Math.min(popover.offsetWidth || 280, Math.max(180, viewportW - 24));
  const popoverH = Math.min(popover.offsetHeight || 220, 260);
  const left = Math.max(12, Math.min(coords.x, viewportW - popoverW - 12));

  let top;
  if (coords.bottom + 6 + popoverH <= viewportH - 12) {
    top = coords.bottom + 6;
  } else if (coords.top - 6 - popoverH >= 12) {
    top = coords.top - popoverH - 6;
  } else {
    top = Math.max(12, viewportH - popoverH - 12);
  }

  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function renderMentionAutocomplete() {
  const popover = getMentionPopoverEl();
  if (!popover) return;
  if (!state.mentionOpen || !state.mentionItems.length) {
    popover.hidden = true;
    popover.innerHTML = '';
    return;
  }

  const isUser = state.mentionTrigger === '@';
  popover.innerHTML = state.mentionItems.map((item, idx) => {
    const active = idx === state.mentionActiveIndex;
    const optionId = `mention-ac-opt-${idx}`;
    const label = isUser ? `@${item.username || ''}` : `#${item.name || ''}`;
    const sub = isUser
      ? (item.bio ? String(item.bio) : `${Math.max(0, Number(item.postCount) || 0)} 篇笔记`)
      : `${Math.max(0, Number(item.count) || 0)} 篇`;
    return (
      `<button class="mention-ac-item${active ? ' is-active' : ''}" type="button" id="${optionId}" role="option" aria-selected="${active}" data-testid="mention-ac-item" data-index="${idx}">` +
      '<span class="mention-ac-main">' +
      `<span class="mention-ac-label">${safeText(label)}</span>` +
      '</span>' +
      `<span class="mention-ac-sub">${safeText(sub)}</span>` +
      '</button>'
    );
  }).join('');

  popover.hidden = false;
  if (state.mentionInputEl && typeof state.mentionInputEl.setAttribute === 'function') {
    state.mentionInputEl.setAttribute('aria-activedescendant', `mention-ac-opt-${state.mentionActiveIndex}`);
  }
  positionMentionAutocomplete();

  const activeEl = popover.querySelector && popover.querySelector('.mention-ac-item.is-active');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    try {
      activeEl.scrollIntoView({ block: 'nearest' });
    } catch (_) {
      // Ignore scrollIntoView errors in mocked environments.
    }
  }
}

function applyMentionSelection(index) {
  const inputEl = state.mentionInputEl;
  const item = state.mentionItems[index];
  if (!inputEl || !item) {
    closeMentionAutocomplete();
    return;
  }

  const value = String(inputEl.value || '');
  const start = Math.max(0, Math.min(state.mentionTokenStart, value.length));
  const end = Math.max(start, Math.min(state.mentionTokenEnd, value.length));
  const isSearch = inputEl.id === 'search-input';
  let insertion = '';

  if (state.mentionTrigger === '@') {
    const username = String(item.username || '').trim();
    if (isSearch) {
      insertion = state.mentionHasFromPrefix ? `@${username} ` : `from:@${username} `;
    } else {
      insertion = `@${username} `;
    }
  } else {
    const tagName = String(item.name || '').trim();
    insertion = isSearch ? `tag:${tagName} ` : `#${tagName} `;
  }

  const nextValue = value.slice(0, start) + insertion + value.slice(end);
  const nextCaret = start + insertion.length;
  inputEl.value = nextValue;

  closeMentionAutocomplete();
  if (typeof inputEl.focus === 'function') inputEl.focus();
  if (typeof inputEl.setSelectionRange === 'function') {
    try {
      inputEl.setSelectionRange(nextCaret, nextCaret);
    } catch (_) {
      // Ignore selection range errors.
    }
  }

  if (inputEl.id === 'search-input') {
    updateSearchClear();
    clearTimeout(searchTimer);
    closeSearchDropdown();
    applySearch(inputEl.value, { recordHistory: true });
  } else if (inputEl.id === 'compose-content') {
    const counter = $('compose-content-counter');
    if (counter) counter.textContent = `${inputEl.value.length} / 20000`;
    saveComposeDraft();
  }
}

async function fetchMentionSuggestions(inputEl, token, seq) {
  if (state.mentionAbortController) {
    try {
      state.mentionAbortController.abort();
    } catch (_) {
      // Ignore abort errors.
    }
    state.mentionAbortController = null;
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  state.mentionAbortController = controller;

  const endpoint = token.trigger === '@'
    ? `/api/suggest/users?q=${encodeURIComponent(token.query)}&limit=${MENTION_LIMIT}`
    : `/api/suggest/tags?q=${encodeURIComponent(token.query)}&limit=${MENTION_LIMIT}`;

  try {
    const opts = controller ? { signal: controller.signal } : {};
    const result = await api(endpoint, opts);
    if (seq !== state.mentionSeq) return;
    if (!result.ok || !result.data) {
      closeMentionAutocomplete();
      return;
    }
    const items = token.trigger === '@'
      ? (Array.isArray(result.data.users) ? result.data.users : [])
      : (Array.isArray(result.data.tags) ? result.data.tags : []);
    if (items.length === 0) {
      closeMentionAutocomplete();
      return;
    }
    state.mentionOpen = true;
    state.mentionInputEl = inputEl;
    state.mentionTrigger = token.trigger;
    state.mentionQuery = token.query;
    state.mentionTokenStart = token.start;
    state.mentionTokenEnd = token.end;
    state.mentionHasFromPrefix = Boolean(token.hasFromPrefix);
    state.mentionItems = items.slice(0, MENTION_LIMIT);
    state.mentionActiveIndex = 0;
    renderMentionAutocomplete();
  } catch (_) {
    if (seq === state.mentionSeq) {
      closeMentionAutocomplete();
    }
  }
}

function handleMentionInputChange(inputEl, event = null) {
  if (!inputEl || isMentionImeComposing(inputEl, event)) return;
  const token = detectMentionToken(inputEl);
  if (!token) {
    if (state.mentionOpen && state.mentionInputEl === inputEl) {
      closeMentionAutocomplete();
    }
    return;
  }
  if (state.mentionDebounceTimer != null) {
    clearTimeout(state.mentionDebounceTimer);
    state.mentionDebounceTimer = null;
  }
  const seq = ++state.mentionSeq;
  state.mentionInputEl = inputEl;
  state.mentionTrigger = token.trigger;
  state.mentionQuery = token.query;
  state.mentionTokenStart = token.start;
  state.mentionTokenEnd = token.end;
  state.mentionHasFromPrefix = Boolean(token.hasFromPrefix);

  state.mentionDebounceTimer = setTimeout(() => {
    state.mentionDebounceTimer = null;
    if (seq !== state.mentionSeq || isMentionImeComposing(inputEl, null)) return;
    fetchMentionSuggestions(inputEl, token, seq);
  }, MENTION_DEBOUNCE_MS);
}

function bindMentionAutocomplete() {
  const inputIds = ['compose-content', 'comment-input', 'search-input'];
  inputIds.forEach((id) => {
    const inputEl = $(id);
    if (!inputEl) return;

    inputEl.addEventListener('compositionstart', () => {
      mentionComposingInputs.add(inputEl);
      if (state.mentionDebounceTimer != null) {
        clearTimeout(state.mentionDebounceTimer);
        state.mentionDebounceTimer = null;
      }
      if (state.mentionOpen) closeMentionAutocomplete();
    });
    inputEl.addEventListener('compositionend', () => {
      mentionComposingInputs.delete(inputEl);
      handleMentionInputChange(inputEl);
    });
    inputEl.addEventListener('input', (e) => {
      handleMentionInputChange(inputEl, e);
    });
    inputEl.addEventListener('click', (e) => {
      handleMentionInputChange(inputEl, e);
    });
    inputEl.addEventListener('keyup', (e) => {
      if (isMentionImeComposing(inputEl, e)) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        handleMentionInputChange(inputEl, e);
      }
    });
    inputEl.addEventListener('keydown', (e) => {
      if (!state.mentionOpen || state.mentionInputEl !== inputEl) return;
      if (isMentionImeComposing(inputEl, e)) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        state.mentionActiveIndex = (state.mentionActiveIndex + 1) % state.mentionItems.length;
        renderMentionAutocomplete();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        state.mentionActiveIndex = (state.mentionActiveIndex - 1 + state.mentionItems.length) % state.mentionItems.length;
        renderMentionAutocomplete();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        applyMentionSelection(state.mentionActiveIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        closeMentionAutocomplete();
      }
    });
    inputEl.addEventListener('blur', () => {
      if (state.mentionOpen && state.mentionInputEl === inputEl) {
        closeMentionAutocomplete();
      }
    });
  });

  const popover = getMentionPopoverEl();
  if (popover) {
    popover.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    popover.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('[data-testid="mention-ac-item"]')
        : null;
      if (!btn) return;
      const idx = Number(btn.dataset.index);
      if (Number.isFinite(idx)) {
        applyMentionSelection(idx);
      }
    });
  }

  document.addEventListener('click', (e) => {
    if (state.typoPopoverOpen) {
      const target = e && e.target;
      const insidePopover = target && typeof target.closest === 'function' && target.closest('#detail-typo-popover');
      const onTrigger = target === $('toggle-typo-popover-btn') || (target && typeof target.closest === 'function' && target.closest('#toggle-typo-popover-btn'));
      if (!insidePopover && !onTrigger) {
        closeTypoPopover();
      }
    }
    if (!state.mentionOpen) return;
    const target = e.target;
    if (target === state.mentionInputEl) return;
    if (target && typeof target.closest === 'function' && target.closest('#mention-autocomplete')) return;
    closeMentionAutocomplete();
  });
}

async function init() {
  if (getRafFn()) ensureMotionModule();
  applyTheme(resolveInitialTheme(), { persist: false });
  applyReadingTypography(loadReadingTypography(), { persist: false });
  syncCommandPaletteShortcutHint();
  bindSystemThemeListener();
  bindStaticListeners();
  renderHeaderAuth();
  updateViewModeUI();
  renderTagBar();
  updateSearchClear();
  await Promise.all([loadAuth(), loadTags(), loadNotes()]);
  syncAllTabIndicators();
  const initialSearch = (typeof window !== 'undefined' && window.location && typeof window.location.search === 'string')
    ? window.location.search
    : '';
  const parsedDeepLink = parseNoteIdFromSearch(initialSearch);
  if (parsedDeepLink.hasParam) {
    if (parsedDeepLink.valid) {
      await openDetail(parsedDeepLink.noteId, { fromDeepLink: true });
    } else {
      syncUrlNoteParam(null);
      showBookmarkToast('无效的笔记链接参数');
    }
  }
}

init();

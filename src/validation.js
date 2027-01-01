import { PRESET_TAGS } from './seed.js';
import { MAX_IMAGES_PER_NOTE } from './images.js';
import { validatePollInput } from './consensus.js';

const USERNAME_RE = /^[A-Za-z0-9_.\-\u4e00-\u9fff]+$/;
const PRESET_BY_NORM = new Map(PRESET_TAGS.map((tag) => [tag.toLowerCase(), tag]));

function firstError(errors) {
  return Object.values(errors)[0] || null;
}

export function validateAuthInput(input, mode = 'register') {
  const errors = {};
  const body = input && typeof input === 'object' ? input : {};
  const rawUsername = body.username;
  const rawPassword = body.password;

  if (typeof rawUsername !== 'string' || !rawUsername.trim()) {
    errors.username = '请输入用户名';
  } else {
    const username = rawUsername.trim();
    if (username.length < 2 || username.length > 24) {
      errors.username = '用户名长度需为 2-24 个字符';
    } else if (!USERNAME_RE.test(username)) {
      errors.username = '用户名只能包含字母、数字、下划线、连字符、点号或中文字符';
    } else {
      var cleanUsername = username;
    }
  }

  if (typeof rawPassword !== 'string' || !rawPassword) {
    errors.password = '请输入密码';
  } else if (!rawPassword.trim()) {
    errors.password = '密码不能只包含空白字符';
  } else if (rawPassword.length < 6 || rawPassword.length > 128) {
    errors.password = '密码长度需为 6-128 个字符';
  } else {
    var cleanPassword = rawPassword;
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    data: ok ? { username: cleanUsername, password: cleanPassword } : null,
    errors,
    error: firstError(errors),
  };
}

function normalizeTagsValue(rawTags) {
  if (Array.isArray(rawTags)) return rawTags;
  if (typeof rawTags === 'string') return rawTags.split(/[,，]/);
  return null;
}

function parseOptionalPositiveInt(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, value: null };
  }
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw > 0) {
      return { valid: true, value: raw };
    }
    return { valid: false, value: null };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { valid: true, value: null };
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return { valid: true, value: parsed };
      }
    }
    return { valid: false, value: null };
  }
  return { valid: false, value: null };
}

export function validateNoteInput(input) {
  const errors = {};
  const body = input && typeof input === 'object' ? input : {};
  const rawTitle = body.title;
  const rawContent = body.content;
  const rawTags = normalizeTagsValue(body.tags);

  let title = '';
  if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
    errors.title = '请输入笔记标题';
  } else {
    title = rawTitle.trim();
    if (title.length > 120) errors.title = '标题最多 120 个字符';
  }

  let content = '';
  if (typeof rawContent !== 'string') {
    errors.content = '请输入笔记内容';
  } else {
    content = rawContent.trim();
    if (!content) {
      errors.content = '请输入笔记内容';
    } else if (rawContent.length > 20000 || content.length > 20000) {
      errors.content = '笔记内容最多 20000 个字符';
    }
  }

  let tags = [];
  if (rawTags === null) {
    errors.tags = '请至少添加 1 个标签';
  } else {
    const normalized = [];
    let badTag = false;
    for (const item of rawTags) {
      if (typeof item !== 'string') {
        badTag = true;
        continue;
      }
      const tag = item.trim().replace(/\s+/g, ' ');
      if (!tag) {
        badTag = true;
        continue;
      }
      if (tag.length > 24) {
        errors.tags = '每个标签最多 24 个字符';
        continue;
      }
      normalized.push(tag);
    }

    if (badTag && !errors.tags) errors.tags = '标签不能为空';

    const seen = new Map();
    for (const tag of normalized) {
      const norm = tag.toLowerCase();
      if (seen.has(norm)) continue;
      seen.set(norm, PRESET_BY_NORM.get(norm) || tag);
    }
    tags = Array.from(seen.values());

    if (tags.length < 1 && !errors.tags) errors.tags = '请至少添加 1 个标签';
    if (tags.length > 8) errors.tags = '最多只能添加 8 个标签';
  }

  let imageIds = undefined;
  const hasImageIds =
    Object.prototype.hasOwnProperty.call(body, 'imageIds') &&
    body.imageIds !== undefined;
  if (hasImageIds) {
    if (!Array.isArray(body.imageIds)) {
      errors.imageIds = '图片列表格式无效';
    } else {
      const seen = new Set();
      const cleaned = [];
      let badId = false;
      for (const item of body.imageIds) {
        if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) {
          badId = true;
          continue;
        }
        if (!seen.has(item)) {
          seen.add(item);
          cleaned.push(item);
        }
      }
      if (badId) {
        errors.imageIds = '图片 ID 无效';
      } else if (cleaned.length > MAX_IMAGES_PER_NOTE) {
        errors.imageIds = `每篇笔记最多绑定 ${MAX_IMAGES_PER_NOTE} 张图片`;
      } else {
        imageIds = cleaned;
      }
    }
  }

  const parsedThreadId = parseOptionalPositiveInt(body.threadId);
  if (!parsedThreadId.valid) {
    errors.threadId = '线程 ID 必须是正整数';
  }

  const parsedContinueFrom = parseOptionalPositiveInt(body.continueFromNoteId);
  if (!parsedContinueFrom.valid) {
    errors.continueFromNoteId = '续写源笔记 ID 必须是正整数';
  }

  const parsedQuoteOf = parseOptionalPositiveInt(body.quoteOfNoteId);
  if (!parsedQuoteOf.valid) {
    errors.quoteOfNoteId = '引用笔记 ID 必须是正整数';
  }

  const pollValidation = validatePollInput(body.poll, title);
  if (!pollValidation.ok) {
    errors.poll = pollValidation.error;
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    data: {
      title,
      content,
      tags,
      imageIds,
      threadId: parsedThreadId.value,
      continueFromNoteId: parsedContinueFrom.value,
      quoteOfNoteId: parsedQuoteOf.value,
      poll: pollValidation.ok ? pollValidation.poll : null,
    },
    errors,
    error: firstError(errors),
  };
}

export function validateCommentInput(input) {
  const errors = {};
  const body = input && typeof input === 'object' ? input : {};
  const rawContent = body.content;
  const rawParentId = body.parentId;

  let content = '';
  if (typeof rawContent !== 'string') {
    errors.content = '请输入评论内容';
  } else {
    content = rawContent.trim();
    if (!content) {
      errors.content = '请输入评论内容';
    } else if (rawContent.length > 1000 || content.length > 1000) {
      errors.content = '评论内容最多 1000 个字符';
    }
  }

  let parentId = null;
  if (rawParentId !== undefined && rawParentId !== null && rawParentId !== '') {
    if (typeof rawParentId === 'number') {
      if (Number.isSafeInteger(rawParentId) && rawParentId > 0) {
        parentId = rawParentId;
      } else {
        errors.parentId = '回复目标无效';
      }
    } else if (typeof rawParentId === 'string' && /^\d+$/.test(rawParentId)) {
      const parsed = Number(rawParentId);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        parentId = parsed;
      } else {
        errors.parentId = '回复目标无效';
      }
    } else {
      errors.parentId = '回复目标无效';
    }
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    data: ok ? { content, parentId } : null,
    errors,
    error: firstError(errors),
  };
}

export function validateBookmarkFolderInput(input) {
  const errors = {};
  const body = input && typeof input === 'object' ? input : {};
  const rawName = body.name;

  let name = '';
  if (typeof rawName !== 'string') {
    errors.name = '请输入收藏夹名称';
  } else {
    name = rawName.trim().replace(/\s+/g, ' ');
    if (!name) {
      errors.name = '请输入收藏夹名称';
    } else if (name.length > 30) {
      errors.name = '收藏夹名称最多 30 个字符';
    }
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    data: ok ? { name } : null,
    errors,
    error: firstError(errors),
  };
}

export function validateBookmarkUpdateInput(input) {
  const body = input && typeof input === 'object' ? input : {};
  const hasFolderIds =
    Object.prototype.hasOwnProperty.call(body, 'folderIds') &&
    body.folderIds !== undefined;

  if (!hasFolderIds) {
    return {
      ok: true,
      data: { mode: 'toggle', folderIds: null },
      errors: {},
      error: null,
    };
  }

  if (!Array.isArray(body.folderIds)) {
    return {
      ok: false,
      data: null,
      errors: { folderIds: '收藏夹列表无效' },
      error: '收藏夹列表无效',
    };
  }

  const seen = new Set();
  const folderIds = [];
  for (const item of body.folderIds) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) {
      return {
        ok: false,
        data: null,
        errors: { folderIds: '收藏夹列表无效' },
        error: '收藏夹列表无效',
      };
    }
    if (!seen.has(item)) {
      seen.add(item);
      folderIds.push(item);
    }
  }

  return {
    ok: true,
    data: { mode: 'set', folderIds },
    errors: {},
    error: null,
  };
}

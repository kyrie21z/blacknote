export const MAX_DM_BODY_LENGTH = 2000;
export const DM_DEDUPE_WINDOW_MS = 3000;
export const DEFAULT_DM_LIMIT = 50;
export const MAX_DM_LIMIT = 100;

const MAX_CLIENT_MSG_ID_LENGTH = 80;
const dbHasClientMsgIdColumn = new WeakSet();

function parsePositiveInt(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
}

function normalizeNowIso(nowIso) {
  return typeof nowIso === 'string' && nowIso.trim()
    ? nowIso.trim()
    : new Date().toISOString();
}

function normalizeLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null || rawLimit === '') {
    return DEFAULT_DM_LIMIT;
  }
  const parsed = Number.parseInt(String(rawLimit), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_DM_LIMIT;
  }
  return Math.min(parsed, MAX_DM_LIMIT);
}

function normalizeClientMsgId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_CLIENT_MSG_ID_LENGTH) {
    return null;
  }
  return trimmed;
}

function hasClientMsgIdColumn(db) {
  if (dbHasClientMsgIdColumn.has(db)) {
    return true;
  }
  const columns = db.prepare('PRAGMA table_info(dm_messages)').all();
  const exists = columns.some((col) => col.name === 'client_msg_id');
  if (exists) {
    dbHasClientMsgIdColumn.add(db);
  }
  return exists;
}

function mapMessageRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    senderId: Number(row.sender_id),
    recipientId: Number(row.recipient_id),
    body: row.body,
    readAt: row.read_at ?? null,
    createdAt: row.created_at,
  };
}

export function validateDmBody(rawBody) {
  if (typeof rawBody !== 'string') {
    return { ok: false, error: '私信内容不能为空' };
  }
  const normalized = rawBody.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return { ok: false, error: '私信内容不能为空' };
  }
  if (normalized.length > MAX_DM_BODY_LENGTH) {
    return { ok: false, error: '私信内容不能超过 2000 字' };
  }
  return { ok: true, body: normalized };
}

export function getBlockRelation(db, userAId, userBId) {
  const a = parsePositiveInt(userAId);
  const b = parsePositiveInt(userBId);
  if (!a || !b || a === b) {
    return { blockedByA: false, blockedByB: false, anyBlocked: false };
  }

  const rows = db.prepare(`
    SELECT blocker_id, blocked_id
    FROM user_blocks
    WHERE (blocker_id = ? AND blocked_id = ?)
       OR (blocker_id = ? AND blocked_id = ?)
  `).all(a, b, b, a);

  let blockedByA = false;
  let blockedByB = false;
  for (const row of rows) {
    const blockerId = Number(row.blocker_id);
    const blockedId = Number(row.blocked_id);
    if (blockerId === a && blockedId === b) {
      blockedByA = true;
    } else if (blockerId === b && blockedId === a) {
      blockedByB = true;
    }
  }

  return {
    blockedByA,
    blockedByB,
    anyBlocked: blockedByA || blockedByB,
  };
}

export function setUserBlock(
  db,
  blockerId,
  blockedId,
  blocked = true,
  nowIso = new Date().toISOString(),
) {
  const a = parsePositiveInt(blockerId);
  const b = parsePositiveInt(blockedId);
  if (!a || !b) {
    return { ok: false, status: 400, error: '无效的用户 ID' };
  }
  if (a === b) {
    return { ok: false, status: 400, error: '不能拉黑自己' };
  }

  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(b);
  if (!target) {
    return { ok: false, status: 404, error: '用户不存在' };
  }

  const shouldBlock = Boolean(blocked);
  if (shouldBlock) {
    db.prepare(`
      INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at)
      VALUES (?, ?, ?)
    `).run(a, b, normalizeNowIso(nowIso));
  } else {
    db.prepare(`
      DELETE FROM user_blocks
      WHERE blocker_id = ? AND blocked_id = ?
    `).run(a, b);
  }

  return {
    ok: true,
    blocked: shouldBlock,
    targetUser: {
      id: Number(target.id),
      username: target.username,
    },
  };
}

export function getTotalDmUnread(db, userId) {
  const uid = parsePositiveInt(userId);
  if (!uid) return 0;

  const row = db.prepare(`
    SELECT COUNT(*) AS count
    FROM dm_messages
    WHERE recipient_id = ? AND read_at IS NULL
  `).get(uid);

  return Math.max(0, Number(row?.count ?? 0));
}

export function listConversations(db, userId) {
  const uid = parsePositiveInt(userId);
  if (!uid) {
    return { conversations: [], totalUnread: 0 };
  }

  const rows = db.prepare(`
    WITH user_msgs AS (
      SELECT
        id,
        sender_id,
        recipient_id,
        body,
        read_at,
        created_at,
        CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END AS peer_id
      FROM dm_messages
      WHERE (sender_id = ? OR recipient_id = ?)
        AND sender_id != recipient_id
    ),
    ranked AS (
      SELECT
        id,
        sender_id,
        recipient_id,
        body,
        read_at,
        created_at,
        peer_id,
        ROW_NUMBER() OVER (PARTITION BY peer_id ORDER BY created_at DESC, id DESC) AS rn
      FROM user_msgs
    ),
    unread_counts AS (
      SELECT
        sender_id AS peer_id,
        COUNT(*) AS unread_count
      FROM dm_messages
      WHERE recipient_id = ? AND read_at IS NULL
      GROUP BY sender_id
    )
    SELECT
      r.peer_id,
      u.username AS peer_username,
      u.bio AS peer_bio,
      r.id AS last_msg_id,
      r.sender_id AS last_msg_sender_id,
      r.recipient_id AS last_msg_recipient_id,
      r.body AS last_msg_body,
      r.read_at AS last_msg_read_at,
      r.created_at AS last_msg_created_at,
      COALESCE(uc.unread_count, 0) AS unread_count,
      CASE WHEN b_me.blocker_id IS NOT NULL THEN 1 ELSE 0 END AS is_blocked_by_me,
      CASE WHEN b_peer.blocker_id IS NOT NULL THEN 1 ELSE 0 END AS has_blocked_me
    FROM ranked r
    INNER JOIN users u ON u.id = r.peer_id
    LEFT JOIN unread_counts uc ON uc.peer_id = r.peer_id
    LEFT JOIN user_blocks b_me ON b_me.blocker_id = ? AND b_me.blocked_id = r.peer_id
    LEFT JOIN user_blocks b_peer ON b_peer.blocker_id = r.peer_id AND b_peer.blocked_id = ?
    WHERE r.rn = 1
    ORDER BY r.created_at DESC, r.id DESC
  `).all(uid, uid, uid, uid, uid, uid);

  const conversations = rows.map((row) => ({
    peerId: Number(row.peer_id),
    peer: {
      id: Number(row.peer_id),
      username: row.peer_username,
      bio: row.peer_bio ?? null,
    },
    lastMessage: {
      id: Number(row.last_msg_id),
      senderId: Number(row.last_msg_sender_id),
      recipientId: Number(row.last_msg_recipient_id),
      body: row.last_msg_body,
      readAt: row.last_msg_read_at ?? null,
      createdAt: row.last_msg_created_at,
    },
    unreadCount: Math.max(0, Number(row.unread_count ?? 0)),
    isBlockedByMe: Boolean(row.is_blocked_by_me),
    hasBlockedMe: Boolean(row.has_blocked_me),
  }));

  const totalUnread = getTotalDmUnread(db, uid);
  return { conversations, totalUnread };
}

export function getConversationMessages(
  db,
  viewerId,
  peerId,
  { limit = DEFAULT_DM_LIMIT, beforeId = null } = {},
) {
  const viewer = parsePositiveInt(viewerId);
  const peer = parsePositiveInt(peerId);
  if (!viewer) {
    return { ok: false, status: 400, error: '无效的用户 ID' };
  }
  if (!peer || peer === viewer) {
    return { ok: false, status: 400, error: '不能与自己建立私信会话' };
  }

  const peerUser = db.prepare('SELECT id, username, bio FROM users WHERE id = ?').get(peer);
  if (!peerUser) {
    return { ok: false, status: 404, error: '用户不存在' };
  }

  const safeLimit = normalizeLimit(limit);
  let parsedBeforeId = null;
  if (beforeId !== null && beforeId !== undefined && beforeId !== '') {
    parsedBeforeId = parsePositiveInt(beforeId);
    if (!parsedBeforeId) {
      return { ok: false, status: 400, error: '无效的分页游标' };
    }
  }

  let rows;
  if (parsedBeforeId !== null) {
    const anchor = db.prepare(`
      SELECT id, created_at
      FROM dm_messages
      WHERE id = ?
        AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
    `).get(parsedBeforeId, viewer, peer, peer, viewer);

    if (anchor) {
      rows = db.prepare(`
        SELECT id, sender_id, recipient_id, body, read_at, created_at
        FROM dm_messages
        WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
          AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `).all(viewer, peer, peer, viewer, anchor.created_at, anchor.created_at, Number(anchor.id), safeLimit + 1);
    } else {
      rows = db.prepare(`
        SELECT id, sender_id, recipient_id, body, read_at, created_at
        FROM dm_messages
        WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
          AND id < ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `).all(viewer, peer, peer, viewer, parsedBeforeId, safeLimit + 1);
    }
  } else {
    rows = db.prepare(`
      SELECT id, sender_id, recipient_id, body, read_at, created_at
      FROM dm_messages
      WHERE (sender_id = ? AND recipient_id = ?)
         OR (sender_id = ? AND recipient_id = ?)
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(viewer, peer, peer, viewer, safeLimit + 1);
  }

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  pageRows.reverse();
  const messages = pageRows.map(mapMessageRow);

  const blockRelation = getBlockRelation(db, viewer, peer);
  const unreadRow = db.prepare(`
    SELECT COUNT(*) AS count
    FROM dm_messages
    WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL
  `).get(peer, viewer);

  return {
    ok: true,
    peer: {
      id: Number(peerUser.id),
      username: peerUser.username,
      bio: peerUser.bio ?? null,
    },
    messages,
    hasMore,
    isBlockedByMe: blockRelation.blockedByA,
    hasBlockedMe: blockRelation.blockedByB,
    unreadCount: Math.max(0, Number(unreadRow?.count ?? 0)),
  };
}

export function getMessageByIdAuthorized(db, messageId, viewerId) {
  const mid = parsePositiveInt(messageId);
  if (!mid) {
    return { ok: false, status: 404, error: '私信不存在' };
  }

  const row = db.prepare(`
    SELECT id, sender_id, recipient_id, body, read_at, created_at
    FROM dm_messages
    WHERE id = ?
  `).get(mid);

  if (!row) {
    return { ok: false, status: 404, error: '私信不存在' };
  }

  const viewer = parsePositiveInt(viewerId);
  const senderId = Number(row.sender_id);
  const recipientId = Number(row.recipient_id);
  if (!viewer || (viewer !== senderId && viewer !== recipientId)) {
    return { ok: false, status: 403, error: '无权查看该私信' };
  }

  return {
    ok: true,
    message: mapMessageRow(row),
  };
}

export function sendDirectMessage(
  db,
  {
    senderId,
    recipientId,
    body,
    clientMsgId = null,
    nowIso = new Date().toISOString(),
  } = {},
) {
  const sender = parsePositiveInt(senderId);
  const recipient = parsePositiveInt(recipientId);
  if (!sender || !recipient) {
    return { ok: false, status: 400, error: '无效的用户 ID' };
  }
  if (sender === recipient) {
    return { ok: false, status: 400, error: '不能给自己发送私信' };
  }

  const validated = validateDmBody(body);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  const recipientUser = db.prepare('SELECT id, username FROM users WHERE id = ?').get(recipient);
  if (!recipientUser) {
    return { ok: false, status: 404, error: '收件人不存在' };
  }

  const blockRelation = getBlockRelation(db, sender, recipient);
  if (blockRelation.blockedByB) {
    return { ok: false, status: 403, error: '对方已将你拉黑，无法发送私信' };
  }
  if (blockRelation.blockedByA) {
    return { ok: false, status: 403, error: '你已拉黑该用户，解除拉黑后可发送私信' };
  }

  const effectiveNowIso = normalizeNowIso(nowIso);
  const cleanClientMsgId = normalizeClientMsgId(clientMsgId);
  const withClientMsgId = hasClientMsgIdColumn(db);

  if (cleanClientMsgId && withClientMsgId) {
    const existingByClientId = db.prepare(`
      SELECT id, sender_id, recipient_id, body, read_at, created_at
      FROM dm_messages
      WHERE sender_id = ? AND client_msg_id = ?
      LIMIT 1
    `).get(sender, cleanClientMsgId);

    if (existingByClientId) {
      return {
        ok: true,
        deduped: true,
        message: mapMessageRow(existingByClientId),
        recipientUnreadCount: getTotalDmUnread(db, recipient),
        senderTotalUnread: getTotalDmUnread(db, sender),
      };
    }
  }

  const nowMs = Date.parse(effectiveNowIso);
  if (Number.isFinite(nowMs)) {
    const recentSame = db.prepare(`
      SELECT id, sender_id, recipient_id, body, read_at, created_at
      FROM dm_messages
      WHERE sender_id = ? AND recipient_id = ? AND body = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `).get(sender, recipient, validated.body);

    if (recentSame) {
      const recentMs = Date.parse(recentSame.created_at);
      if (Number.isFinite(recentMs)) {
        const deltaMs = nowMs - recentMs;
        if (deltaMs >= 0 && deltaMs <= DM_DEDUPE_WINDOW_MS) {
          return {
            ok: true,
            deduped: true,
            message: mapMessageRow(recentSame),
            recipientUnreadCount: getTotalDmUnread(db, recipient),
            senderTotalUnread: getTotalDmUnread(db, sender),
          };
        }
      }
    }
  }

  let insertInfo;
  try {
    if (withClientMsgId) {
      insertInfo = db.prepare(`
        INSERT INTO dm_messages (sender_id, recipient_id, body, client_msg_id, read_at, created_at)
        VALUES (?, ?, ?, ?, NULL, ?)
      `).run(sender, recipient, validated.body, cleanClientMsgId, effectiveNowIso);
    } else {
      insertInfo = db.prepare(`
        INSERT INTO dm_messages (sender_id, recipient_id, body, read_at, created_at)
        VALUES (?, ?, ?, NULL, ?)
      `).run(sender, recipient, validated.body, effectiveNowIso);
    }
  } catch (err) {
    if (
      cleanClientMsgId &&
      withClientMsgId &&
      typeof err?.message === 'string' &&
      err.message.includes('UNIQUE')
    ) {
      const existingByClientId = db.prepare(`
        SELECT id, sender_id, recipient_id, body, read_at, created_at
        FROM dm_messages
        WHERE sender_id = ? AND client_msg_id = ?
        LIMIT 1
      `).get(sender, cleanClientMsgId);
      if (existingByClientId) {
        return {
          ok: true,
          deduped: true,
          message: mapMessageRow(existingByClientId),
          recipientUnreadCount: getTotalDmUnread(db, recipient),
          senderTotalUnread: getTotalDmUnread(db, sender),
        };
      }
    }
    throw err;
  }

  const message = {
    id: Number(insertInfo.lastInsertRowid),
    senderId: sender,
    recipientId: recipient,
    body: validated.body,
    readAt: null,
    createdAt: effectiveNowIso,
  };

  return {
    ok: true,
    deduped: false,
    message,
    recipientUnreadCount: getTotalDmUnread(db, recipient),
    senderTotalUnread: getTotalDmUnread(db, sender),
  };
}

export function markConversationRead(
  db,
  viewerId,
  peerId,
  nowIso = new Date().toISOString(),
) {
  const viewer = parsePositiveInt(viewerId);
  const peer = parsePositiveInt(peerId);
  if (!viewer) {
    return { ok: false, status: 400, error: '无效的用户 ID' };
  }
  if (!peer || peer === viewer) {
    return { ok: false, status: 400, error: '不能与自己建立私信会话' };
  }

  const peerUser = db.prepare('SELECT id FROM users WHERE id = ?').get(peer);
  if (!peerUser) {
    return { ok: false, status: 404, error: '用户不存在' };
  }

  const effectiveNowIso = normalizeNowIso(nowIso);
  const info = db.prepare(`
    UPDATE dm_messages
    SET read_at = ?
    WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL
  `).run(effectiveNowIso, peer, viewer);

  return {
    ok: true,
    updatedCount: Number(info.changes),
    readAt: effectiveNowIso,
    totalUnread: getTotalDmUnread(db, viewer),
  };
}

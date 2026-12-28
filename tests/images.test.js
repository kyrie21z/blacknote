import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import {
  MAX_IMAGE_BYTES,
  generateEditorialPng,
  validateAndInspectImage,
  safeUnlinkUpload,
} from '../src/images.js';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-images-'));
  const dbPath = path.join(dir, 'data', 'blacknote.db');
  const uploadsDir = path.join(dir, 'data', 'uploads');
  return { dir, dbPath, uploadsDir };
}

function makeJpeg(width = 32, height = 24) {
  const sof0 = Buffer.alloc(19);
  sof0[0] = 0xff;
  sof0[1] = 0xc0; // SOF0
  sof0.writeUInt16BE(17, 2);
  sof0[4] = 8; // precision
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 3; // components
  sof0[10] = 1; sof0[11] = 0x11; sof0[12] = 0;
  sof0[13] = 2; sof0[14] = 0x11; sof0[15] = 0;
  sof0[16] = 3; sof0[17] = 0x11; sof0[18] = 0;

  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00', 'latin1'),
    // Include fill byte FF before SOF0 to exercise marker scanner
    Buffer.from([0xff]),
    sof0,
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function makeGif(width = 48, height = 36, version = 'GIF89a') {
  const buf = Buffer.alloc(14);
  buf.write(version, 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  buf[10] = 0x00;
  buf[11] = 0x00;
  buf[12] = 0x00;
  buf[13] = 0x3b; // trailer
  return buf;
}

function makeWebpVp8x(width = 120, height = 90) {
  const chunkData = Buffer.alloc(10);
  chunkData.writeUIntLE(width - 1, 4, 3);
  chunkData.writeUIntLE(height - 1, 7, 3);
  const header = Buffer.alloc(20);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + 8 + chunkData.length, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8X', 12, 'ascii');
  header.writeUInt32LE(chunkData.length, 16);
  return Buffer.concat([header, chunkData]);
}

function makeWebpVp8Lossy(width = 80, height = 60) {
  const chunkData = Buffer.alloc(10);
  chunkData[3] = 0x9d;
  chunkData[4] = 0x01;
  chunkData[5] = 0x2a;
  chunkData.writeUInt16LE(width, 6);
  chunkData.writeUInt16LE(height, 8);
  const header = Buffer.alloc(20);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + 8 + chunkData.length, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8 ', 12, 'ascii');
  header.writeUInt32LE(chunkData.length, 16);
  return Buffer.concat([header, chunkData]);
}

function makeWebpVp8l(width = 64, height = 40) {
  const chunkData = Buffer.alloc(10);
  chunkData[0] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  chunkData.writeUInt32LE(bits >>> 0, 1);
  const header = Buffer.alloc(20);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + 8 + chunkData.length, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8L', 12, 'ascii');
  header.writeUInt32LE(chunkData.length, 16);
  return Buffer.concat([header, chunkData]);
}

function buildMultipart(parts, { boundary = '----BlackNoteTestBoundary', eol = '\r\n' } = {}) {
  const chunks = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}${eol}`));
    if (part.rawDisposition) {
      chunks.push(Buffer.from(`Content-Disposition: ${part.rawDisposition}${eol}`));
    } else if (part.filename !== undefined) {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name || 'images'}"; filename="${part.filename}"${eol}`
        )
      );
    } else {
      chunks.push(
        Buffer.from(`Content-Disposition: form-data; name="${part.name || 'field'}"${eol}`)
      );
    }
    if (part.contentType !== undefined) {
      chunks.push(Buffer.from(`Content-Type: ${part.contentType}${eol}`));
    }
    chunks.push(Buffer.from(eol));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data || ''));
    chunks.push(Buffer.from(eol));
  }
  chunks.push(Buffer.from(`--${boundary}--${eol}`));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function rawHttpRequest(port, method, rawPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`${method} ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    });
    const chunks = [];
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => {
      const full = Buffer.concat(chunks);
      const sep = full.indexOf(Buffer.from('\r\n\r\n'));
      const head = full.subarray(0, sep === -1 ? full.length : sep).toString('latin1');
      const body = sep === -1 ? Buffer.alloc(0) : full.subarray(sep + 4);
      const statusMatch = /^HTTP\/1\.\d (\d{3})/.exec(head);
      resolve({
        status: statusMatch ? Number(statusMatch[1]) : 0,
        headers: head,
        body,
      });
    });
    socket.on('error', reject);
  });
}

async function startApp(env) {
  const app = createApp({ dbPath: env.dbPath, uploadsDir: env.uploadsDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const req = async (method, urlPath, body, cookie) => {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + urlPath, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    const parsed = ct.includes('application/json') ? await res.json() : await res.text();
    return {
      status: res.status,
      headers: res.headers,
      body: parsed,
      cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '),
    };
  };

  const upload = async (parts, cookie, opts = {}) => {
    const mp = buildMultipart(parts, opts);
    const headers = { 'Content-Type': opts.contentType || mp.contentType };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${base}/api/uploads`, {
      method: 'POST',
      headers,
      body: mp.body,
    });
    return {
      status: res.status,
      headers: res.headers,
      body: await res.json(),
    };
  };

  const register = async (username, password = 'password123') => {
    const r = await req('POST', '/api/auth/register', { username, password });
    assert.equal(r.status, 201);
    return { user: r.body.user, cookie: r.cookie };
  };

  const login = async (username, password) => {
    const r = await req('POST', '/api/auth/login', { username, password });
    assert.equal(r.status, 200);
    return { user: r.body.user, cookie: r.cookie };
  };

  return { app, port, base, req, upload, register, login };
}

function listNonSeedFiles(uploadsDir) {
  return fs.readdirSync(uploadsDir).filter((f) => !f.startsWith('seed-')).sort();
}

test('validateAndInspectImage handles PNG, JPEG, GIF, WebP variants and rejects invalid payloads', () => {
  const png = generateEditorialPng({ width: 64, height: 48, variant: 0 });
  const pngRes = validateAndInspectImage(png, {
    declaredMime: 'image/png; charset=binary',
    originalFilename: 'photo.PNG',
  });
  assert.equal(pngRes.ok, true);
  assert.equal(pngRes.mimeType, 'image/png');
  assert.equal(pngRes.ext, '.png');
  assert.equal(pngRes.width, 64);
  assert.equal(pngRes.height, 48);

  const jpgRes = validateAndInspectImage(makeJpeg(100, 75), {
    declaredMime: 'image/jpg',
    originalFilename: 'cover.jpeg',
  });
  assert.equal(jpgRes.ok, true);
  assert.equal(jpgRes.mimeType, 'image/jpeg');
  assert.equal(jpgRes.ext, '.jpg');
  assert.equal(jpgRes.width, 100);
  assert.equal(jpgRes.height, 75);

  const gifRes = validateAndInspectImage(makeGif(32, 16, 'GIF87a'), {
    declaredMime: 'image/gif',
    originalFilename: 'anim.gif',
  });
  assert.equal(gifRes.ok, true);
  assert.equal(gifRes.mimeType, 'image/gif');
  assert.equal(gifRes.width, 32);
  assert.equal(gifRes.height, 16);

  for (const [label, buf, w, h] of [
    ['VP8X', makeWebpVp8x(120, 90), 120, 90],
    ['VP8 ', makeWebpVp8Lossy(80, 60), 80, 60],
    ['VP8L', makeWebpVp8l(64, 40), 64, 40],
  ]) {
    const res = validateAndInspectImage(buf, {
      declaredMime: 'image/webp',
      originalFilename: `${label}.webp`,
    });
    assert.equal(res.ok, true, `expected ${label} valid`);
    assert.equal(res.mimeType, 'image/webp');
    assert.equal(res.width, w);
    assert.equal(res.height, h);
  }

  // Truncated PNG (no IEND)
  const truncatedPng = png.subarray(0, png.length - 12);
  assert.equal(
    validateAndInspectImage(truncatedPng, { declaredMime: 'image/png', originalFilename: 't.png' }).status,
    400
  );

  // Oversized image > 5MB
  const big = Buffer.alloc(MAX_IMAGE_BYTES + 1, 0);
  assert.equal(
    validateAndInspectImage(big, { declaredMime: 'image/png', originalFilename: 'big.png' }).status,
    413
  );

  // safeUnlinkUpload ignores traversal and seed files
  assert.equal(safeUnlinkUpload('/tmp', 'seed-note-1-a.png'), false);
  assert.equal(safeUnlinkUpload('/tmp', '../etc/passwd'), false);
  assert.equal(safeUnlinkUpload('/tmp', 'sub/file.png'), false);
});

test('auth checks on POST /api/uploads and DELETE /api/uploads/:id', async (t) => {
  const env = makeTempEnv();
  t.after(() => fs.rmSync(env.dir, { recursive: true, force: true }));
  const ctx = await startApp(env);
  t.after(() => ctx.app.close());

  const png = generateEditorialPng({ width: 32, height: 32, variant: 1 });
  const unauthUpload = await ctx.upload([
    { name: 'images', filename: 'a.png', contentType: 'image/png', data: png },
  ]);
  assert.equal(unauthUpload.status, 401);
  assert.deepEqual(listNonSeedFiles(env.uploadsDir), []);

  const unauthDel = await ctx.req('DELETE', '/api/uploads/1');
  assert.equal(unauthDel.status, 401);

  const user = await ctx.register('alice_img');
  const nonMp = await ctx.req('POST', '/api/uploads', { not: 'multipart' }, user.cookie);
  assert.equal(nonMp.status, 400);
});

test('valid PNG/JPEG/WebP/GIF uploads return metadata and serve publicly with security headers', async (t) => {
  const env = makeTempEnv();
  t.after(() => fs.rmSync(env.dir, { recursive: true, force: true }));
  const ctx = await startApp(env);
  t.after(() => ctx.app.close());

  const user = await ctx.register('uploader_ok');
  const png = generateEditorialPng({ width: 64, height: 48, variant: 0 });
  const jpg = makeJpeg(100, 75);
  const webp = makeWebpVp8x(120, 90);
  const gif = makeGif(48, 36);

  const up = await ctx.upload(
    [
      { name: 'images', filename: 'a.png', contentType: 'image/png', data: png },
      { name: 'files', filename: 'b.jpeg', contentType: 'image/jpg', data: jpg },
      {
        rawDisposition: 'form-data; name="image"; filename*=UTF-8\'\'%E5%9B%BE.webp',
        contentType: 'image/webp',
        data: webp,
      },
      { name: 'file', filename: 'd.gif', contentType: 'image/gif', data: gif },
    ],
    user.cookie,
    { eol: '\n' } // LF boundary handling
  );

  assert.equal(up.status, 201);
  assert.equal(up.body.images.length, 4);

  const [imgPng, imgJpg, imgWebp, imgGif] = up.body.images;
  assert.match(imgPng.filename, /^[0-9a-f-]{36}\.png$/);
  assert.equal(imgPng.mimeType, 'image/png');
  assert.equal(imgPng.width, 64);
  assert.equal(imgPng.height, 48);
  assert.equal(imgPng.url, `/uploads/${imgPng.filename}`);
  assert.equal(imgPng.isSeed, false);

  assert.match(imgJpg.filename, /^[0-9a-f-]{36}\.jpg$/);
  assert.equal(imgJpg.mimeType, 'image/jpeg');
  assert.equal(imgJpg.width, 100);
  assert.equal(imgJpg.height, 75);

  assert.match(imgWebp.filename, /^[0-9a-f-]{36}\.webp$/);
  assert.equal(imgWebp.mimeType, 'image/webp');
  assert.equal(imgWebp.width, 120);
  assert.equal(imgWebp.height, 90);

  assert.match(imgGif.filename, /^[0-9a-f-]{36}\.gif$/);
  assert.equal(imgGif.mimeType, 'image/gif');
  assert.equal(imgGif.width, 48);
  assert.equal(imgGif.height, 36);

  // Public unauthenticated GET + HEAD
  for (const [img, expectedBuf] of [
    [imgPng, png],
    [imgJpg, jpg],
    [imgWebp, webp],
    [imgGif, gif],
  ]) {
    const getRes = await fetch(ctx.base + img.url);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('content-type'), img.mimeType);
    assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(getRes.headers.get('cache-control'), 'public, max-age=86400');
    const bodyBuf = Buffer.from(await getRes.arrayBuffer());
    assert.deepEqual(bodyBuf, expectedBuf);

    const headRes = await fetch(ctx.base + img.url, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-type'), img.mimeType);
    assert.equal(headRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);
  }
});

test('forged, mismatched, oversized, empty, and >9 uploads reject atomically with zero dirty files', async (t) => {
  const env = makeTempEnv();
  t.after(() => fs.rmSync(env.dir, { recursive: true, force: true }));
  const ctx = await startApp(env);
  t.after(() => ctx.app.close());

  const user = await ctx.register('sec_tester');
  const beforeDbCount = ctx.app.db.prepare('SELECT COUNT(*) AS c FROM note_images').get().c;
  const png = generateEditorialPng({ width: 32, height: 32, variant: 0 });
  const jpg = makeJpeg(20, 20);

  // 0 files
  const zeroRes = await ctx.upload([{ name: 'note', data: 'hello' }], user.cookie);
  assert.equal(zeroRes.status, 400);

  // 10 files (> 9)
  const tenParts = Array.from({ length: 10 }, (_, i) => ({
    name: 'images',
    filename: `p${i}.png`,
    contentType: 'image/png',
    data: png,
  }));
  const tenRes = await ctx.upload(tenParts, user.cookie);
  assert.equal(tenRes.status, 400);

  // Batch with 1 valid + 1 forged (HTML pretending to be PNG) -> whole request rejected
  const mixedRes = await ctx.upload(
    [
      { name: 'images', filename: 'good.png', contentType: 'image/png', data: png },
      {
        name: 'images',
        filename: 'evil.png',
        contentType: 'image/png',
        data: Buffer.from('<script>alert(1)</script>'),
      },
    ],
    user.cookie
  );
  assert.equal(mixedRes.status, 400);

  // Mismatched MIME vs actual content (JPEG bytes declared as PNG)
  const mismatchRes = await ctx.upload(
    [{ name: 'images', filename: 'fake.png', contentType: 'image/png', data: jpg }],
    user.cookie
  );
  assert.equal(mismatchRes.status, 400);

  // Forged extension (PNG bytes with .php extension)
  const phpRes = await ctx.upload(
    [{ name: 'images', filename: 'shell.php', contentType: 'image/png', data: png }],
    user.cookie
  );
  assert.equal(phpRes.status, 400);

  // SVG disallowed
  const svgRes = await ctx.upload(
    [
      {
        name: 'images',
        filename: 'x.svg',
        contentType: 'image/svg+xml',
        data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      },
    ],
    user.cookie
  );
  assert.equal(svgRes.status, 400);

  // Corrupt truncated PNG
  const corruptRes = await ctx.upload(
    [
      {
        name: 'images',
        filename: 'bad.png',
        contentType: 'image/png',
        data: png.subarray(0, png.length - 8),
      },
    ],
    user.cookie
  );
  assert.equal(corruptRes.status, 400);

  // Single image > 5MB -> 413
  const oversized = Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES, 0)]);
  const bigRes = await ctx.upload(
    [{ name: 'images', filename: 'huge.png', contentType: 'image/png', data: oversized }],
    user.cookie
  );
  assert.equal(bigRes.status, 413);

  assert.deepEqual(listNonSeedFiles(env.uploadsDir), []);
  const afterDbCount = ctx.app.db.prepare('SELECT COUNT(*) AS c FROM note_images').get().c;
  assert.equal(afterDbCount, beforeDbCount);
});

test('path traversal and symlink escapes on /uploads/ are strictly rejected', async (t) => {
  const env = makeTempEnv();
  t.after(() => fs.rmSync(env.dir, { recursive: true, force: true }));
  const ctx = await startApp(env);
  t.after(() => ctx.app.close());

  const secretPath = path.join(env.dir, 'secret.txt');
  fs.writeFileSync(secretPath, 'TOP_SECRET');
  const escapeLink = path.join(env.uploadsDir, 'escape-link.png');
  fs.symlinkSync(secretPath, escapeLink);

  const attacks = [
    ['/uploads/../secret.txt', [400, 403, 404]],
    ['/uploads/%2e%2e%2fsecret.txt', [400]],
    ['/uploads/%2E%2E/secret.txt', [400]],
    ['/uploads/a%5cb.png', [400]],
    ['/uploads/%252e%252e%252fsecret.txt', [400]],
    ['/uploads/foo%00.png', [400]],
    ['/uploads/sub/file.png', [400]],
    ['/uploads/escape-link.png', [403]],
    ['/uploads/does-not-exist.png', [404]],
    ['/uploads/', [400, 404]],
  ];

  for (const [rawPath, expectedStatuses] of attacks) {
    const res = await rawHttpRequest(ctx.port, 'GET', rawPath);
    assert.ok(
      expectedStatuses.includes(res.status),
      `expected ${rawPath} -> ${expectedStatuses.join('/')}, got ${res.status}`
    );
    assert.ok(!res.body.toString('utf8').includes('TOP_SECRET'), `leaked secret on ${rawPath}`);
  }
});

test('ownership, binding limits, reorder, preserve-on-omit, clear, delete cascade, and seed protection', async (t) => {
  const env = makeTempEnv();
  t.after(() => fs.rmSync(env.dir, { recursive: true, force: true }));
  const ctx = await startApp(env);
  t.after(() => ctx.app.close());

  const alice = await ctx.register('alice_owner');
  const bob = await ctx.register('bob_other');

  const png = generateEditorialPng({ width: 40, height: 40, variant: 2 });

  // Alice uploads 9 images (max allowed)
  const nineUp = await ctx.upload(
    Array.from({ length: 9 }, (_, i) => ({
      name: 'images',
      filename: `img${i}.png`,
      contentType: 'image/png',
      data: png,
    })),
    alice.cookie
  );
  assert.equal(nineUp.status, 201);
  const nineIds = nineUp.body.images.map((img) => img.id);

  // Alice uploads 1 extra image
  const extraUp = await ctx.upload(
    [{ name: 'images', filename: 'extra.png', contentType: 'image/png', data: png }],
    alice.cookie
  );
  assert.equal(extraUp.status, 201);
  const extraImg = extraUp.body.images[0];

  // Cross-user: Bob cannot delete Alice's unpublished image
  const bobDel = await ctx.req('DELETE', `/api/uploads/${extraImg.id}`, undefined, bob.cookie);
  assert.equal(bobDel.status, 403);

  // Cross-user: Bob cannot bind Alice's unpublished image on POST /api/notes
  const bobBind = await ctx.req(
    'POST',
    '/api/notes',
    { title: '偷绑', content: 'content', tags: ['LLM'], imageIds: [extraImg.id] },
    bob.cookie
  );
  assert.equal(bobBind.status, 403);

  // Binding 10 distinct images fails with 400
  const tenBind = await ctx.req(
    'POST',
    '/api/notes',
    {
      title: '超限',
      content: 'content',
      tags: ['LLM'],
      imageIds: [...nineIds, extraImg.id],
    },
    alice.cookie
  );
  assert.equal(tenBind.status, 400);

  // Invalid imageIds rejected
  const badIds = await ctx.req(
    'POST',
    '/api/notes',
    { title: '无效', content: 'content', tags: ['LLM'], imageIds: ['1'] },
    alice.cookie
  );
  assert.equal(badIds.status, 400);

  // Binding 9 images succeeds (duplicate id deduplicated)
  const noteCreate = await ctx.req(
    'POST',
    '/api/notes',
    {
      title: '九图笔记',
      content: '九张图片测试',
      tags: ['LLM'],
      imageIds: [...nineIds, nineIds[0]],
    },
    alice.cookie
  );
  assert.equal(noteCreate.status, 201);
  const noteId = noteCreate.body.note.id;
  assert.equal(noteCreate.body.note.images.length, 9);
  assert.equal(noteCreate.body.note.coverImage.id, nineIds[0]);

  // DELETE /api/uploads/:id on a bound image -> 409
  const delBound = await ctx.req('DELETE', `/api/uploads/${nineIds[0]}`, undefined, alice.cookie);
  assert.equal(delBound.status, 409);

  // Binding an already-bound image to another note -> 409
  const rebindOther = await ctx.req(
    'POST',
    '/api/notes',
    { title: '抢绑', content: 'c', tags: ['LLM'], imageIds: [nineIds[0]] },
    alice.cookie
  );
  assert.equal(rebindOther.status, 409);

  // Omitting imageIds on PUT preserves existing images
  const omitPut = await ctx.req(
    'PUT',
    `/api/notes/${noteId}`,
    { title: '九图笔记-改标题', content: '九张图片测试', tags: ['LLM'] },
    alice.cookie
  );
  assert.equal(omitPut.status, 200);
  assert.deepEqual(
    omitPut.body.note.images.map((i) => i.id),
    nineIds
  );

  // Bob cannot bind Alice's unpublished image on PUT either
  const bobNote = await ctx.req(
    'POST',
    '/api/notes',
    { title: 'Bob 笔记', content: 'content', tags: ['Systems'] },
    bob.cookie
  );
  assert.equal(bobNote.status, 201);
  const bobPutBind = await ctx.req(
    'PUT',
    `/api/notes/${bobNote.body.note.id}`,
    { title: 'Bob 笔记', content: 'content', tags: ['Systems'], imageIds: [extraImg.id] },
    bob.cookie
  );
  assert.equal(bobPutBind.status, 403);

  // Reordering and removing images via PUT deletes removed DB rows + disk files
  const keepTwo = [nineIds[2], nineIds[0]];
  const removedFiles = nineUp.body.images
    .filter((i) => !keepTwo.includes(i.id))
    .map((i) => i.filename);
  const reorderPut = await ctx.req(
    'PUT',
    `/api/notes/${noteId}`,
    { title: '两图重排', content: 'content', tags: ['LLM'], imageIds: keepTwo },
    alice.cookie
  );
  assert.equal(reorderPut.status, 200);
  assert.deepEqual(
    reorderPut.body.note.images.map((i) => i.id),
    keepTwo
  );
  assert.equal(reorderPut.body.note.images[0].position, 0);
  assert.equal(reorderPut.body.note.images[1].position, 1);
  assert.equal(reorderPut.body.note.coverImage.id, nineIds[2]);
  for (const fn of removedFiles) {
    assert.equal(fs.existsSync(path.join(env.uploadsDir, fn)), false, `${fn} should be deleted`);
  }

  // Verify GET /api/notes (latest, relevant), GET /api/notes/:id, GET /api/bookmarks all include images & coverImage
  await ctx.req('POST', `/api/notes/${noteId}/bookmark`, {}, alice.cookie);
  const feedLatest = await ctx.req('GET', '/api/notes?sort=latest', undefined, alice.cookie);
  const inLatest = feedLatest.body.notes.find((n) => n.id === noteId);
  assert.deepEqual(inLatest.images.map((i) => i.id), keepTwo);
  assert.equal(inLatest.coverImage.id, nineIds[2]);

  const feedRelevant = await ctx.req(
    'GET',
    '/api/notes?sort=relevant&q=%E4%B8%A4%E5%9B%BE%E9%87%8D%E6%8E%92',
    undefined,
    alice.cookie
  );
  const inRel = feedRelevant.body.notes.find((n) => n.id === noteId);
  assert.deepEqual(inRel.images.map((i) => i.id), keepTwo);
  assert.equal(inRel.coverImage.id, nineIds[2]);

  const bookmarks = await ctx.req('GET', '/api/bookmarks', undefined, alice.cookie);
  const inBm = bookmarks.body.notes.find((n) => n.id === noteId);
  assert.deepEqual(inBm.images.map((i) => i.id), keepTwo);
  assert.equal(inBm.coverImage.id, nineIds[2]);

  // Removing all images via imageIds: [] resets to images: [], coverImage: null
  const clearPut = await ctx.req(
    'PUT',
    `/api/notes/${noteId}`,
    { title: '纯文字', content: 'content', tags: ['LLM'], imageIds: [] },
    alice.cookie
  );
  assert.equal(clearPut.status, 200);
  assert.deepEqual(clearPut.body.note.images, []);
  assert.equal(clearPut.body.note.coverImage, null);

  // Attach extraImg to note and DELETE note -> cascades note_images and deletes file
  const attachPut = await ctx.req(
    'PUT',
    `/api/notes/${noteId}`,
    { title: '纯文字', content: 'content', tags: ['LLM'], imageIds: [extraImg.id] },
    alice.cookie
  );
  assert.equal(attachPut.status, 200);
  const extraDisk = path.join(env.uploadsDir, extraImg.filename);
  assert.equal(fs.existsSync(extraDisk), true);

  const delNote = await ctx.req('DELETE', `/api/notes/${noteId}`, undefined, alice.cookie);
  assert.equal(delNote.status, 200);
  assert.equal(
    ctx.app.db.prepare('SELECT COUNT(*) AS c FROM note_images WHERE id = ?').get(extraImg.id).c,
    0
  );
  assert.equal(fs.existsSync(extraDisk), false);

  // Alice deletes her own unpublished image -> removes DB row + disk file
  const tempUp = await ctx.upload(
    [{ name: 'images', filename: 'temp.png', contentType: 'image/png', data: png }],
    alice.cookie
  );
  const tempImg = tempUp.body.images[0];
  assert.equal(fs.existsSync(path.join(env.uploadsDir, tempImg.filename)), true);
  const delTemp = await ctx.req('DELETE', `/api/uploads/${tempImg.id}`, undefined, alice.cookie);
  assert.equal(delTemp.status, 200);
  assert.deepEqual(delTemp.body, { ok: true, id: tempImg.id });
  assert.equal(fs.existsSync(path.join(env.uploadsDir, tempImg.filename)), false);

  // Invalid upload id -> 404
  assert.equal((await ctx.req('DELETE', '/api/uploads/abc', undefined, alice.cookie)).status, 404);
  assert.equal((await ctx.req('DELETE', '/api/uploads/999999', undefined, alice.cookie)).status, 404);

  // Seed image protection
  const seedNote1 = await ctx.req('GET', '/api/notes/1');
  const seedImg = seedNote1.body.note.images[0];
  assert.equal(seedImg.isSeed, true);
  assert.equal(
    (await ctx.req('DELETE', `/api/uploads/${seedImg.id}`, undefined, alice.cookie)).status,
    403
  );
  const bindSeed = await ctx.req(
    'POST',
    '/api/notes',
    { title: '盗用示例图', content: 'c', tags: ['LLM'], imageIds: [seedImg.id] },
    alice.cookie
  );
  assert.equal(bindSeed.status, 403);

  // Even deleting a seed note as its author never removes seed-*.png from disk
  const seedOwner = await ctx.login('tensor_wu', 'blacknote123');
  const seedFileNames = seedNote1.body.note.images.map((i) => i.filename);
  const delSeedNote = await ctx.req('DELETE', '/api/notes/1', undefined, seedOwner.cookie);
  assert.equal(delSeedNote.status, 200);
  assert.equal(
    ctx.app.db.prepare('SELECT COUNT(*) AS c FROM note_images WHERE note_id = 1').get().c,
    0
  );
  for (const fn of seedFileNames) {
    assert.equal(fs.existsSync(path.join(env.uploadsDir, fn)), true, `seed file ${fn} must remain`);
  }
});

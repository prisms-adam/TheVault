require('dotenv').config();
if (process.env.NODE_ENV !== 'test' || !/^file:.*test/i.test(process.env.DATABASE_URL || '') || /dev\.db(?:$|\?)/i.test(process.env.DATABASE_URL)) {
  throw new Error('Role tests require a separate SQLite test database');
}

jest.mock('../src/queues', () => ({ videoQueue: {}, connection: {} }));
const { randomUUID } = require('crypto');
const express = require('express');
const request = require('supertest');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const prisma = require('../src/db');

const app = express();
app.use(express.json());
app.use(cookieParser());
for (const route of ['auth', 'admin', 'comments', 'danmaku', 'videos']) {
  app.use('/' + route, require('../src/routes/' + route));
}

const ids = [];
let admin, mod, author, video;
async function account(roles = {}) {
  const user = await prisma.user.create({ data: { username: randomUUID(), password: 'unused', ...roles } });
  ids.push(user.id);
  // Deliberately stale JWT claim: the database must decide every request.
  user.auth = 'Bearer ' + jwt.sign({ userId: user.id, isAdmin: true }, process.env.JWT_SECRET);
  return user;
}

function change(actor, target, body) {
  return request(app).patch('/admin/users/' + target.id).set('Authorization', actor.auth).send(body);
}

beforeAll(async () => {
  process.env.ALLOW_LOCAL_AUTH = 'true';
  process.env.JWT_SECRET = 'isolated-role-test-secret';
  admin = await account({ isAdmin: true });
  mod = await account({ isModerator: true });
  author = await account();
  video = await prisma.video.create({ data: { title: 'Moderator test', duration: 20 } });
});

afterAll(async () => {
  if (video) {
    await prisma.comment.deleteMany({ where: { videoId: video.id } });
    await prisma.video.delete({ where: { id: video.id } });
  }
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test('admin changes other roles exclusively and existing sessions follow revocation', async () => {
  const target = await account();
  for (const role of ['admin', 'moderator', 'user']) {
    const result = await change(admin, target, { role }).expect(200);
    expect(result.body).toMatchObject({ isAdmin: role === 'admin', isModerator: role === 'moderator' });
    await request(app).get('/admin/users').set('Authorization', target.auth).expect(role === 'admin' ? 200 : 403);
    await request(app).get('/admin/comments').set('Authorization', target.auth).expect(role === 'user' ? 403 : 200);
  }
});

test('self changes and ambiguous or non-boolean legacy grants are rejected', async () => {
  for (const body of [{ role: 'moderator' }, { role: 'user' }, { isAdmin: false }]) {
    await change(admin, admin, body).expect(400);
  }
  await request(app).delete('/admin/users/' + admin.id).set('Authorization', admin.auth).expect(400);
  for (const body of [{}, { role: 'staff' }, { role: 'admin', isAdmin: false }, { isAdmin: 'false' },
    { isAdmin: { set: true } }, { role: 'admin', username: 'renamed' }, { isModerator: true }]) {
    await change(admin, author, body).expect(400);
  }
  expect(await prisma.user.findUnique({ where: { id: author.id } })).toMatchObject({ isAdmin: false, isModerator: false });
});

test('deleting another account updates its videos’ cached vote totals', async () => {
  const voter = await account();
  await prisma.vote.create({ data: { videoId: video.id, userId: voter.id, value: 1 } });
  await prisma.video.update({ where: { id: video.id }, data: { likes: 1 } });
  await request(app).delete('/admin/users/' + voter.id).set('Authorization', admin.auth).expect(200);
  expect((await prisma.video.findUnique({ where: { id: video.id } })).likes).toBe(0);
});

test('concurrent reciprocal demotions cannot remove both administrators', async () => {
  const a = await account({ isAdmin: true });
  const b = await account({ isAdmin: true });
  const results = await Promise.all([change(a, b, { role: 'user' }), change(b, a, { role: 'user' })]);
  expect(results.map(r => r.status).sort()).toEqual([200, 403]);
  expect(await prisma.user.count({ where: { id: { in: [a.id, b.id] }, isAdmin: true } })).toBe(1);
});

test('moderators cannot change accounts, manage videos or open unrelated admin feeds', async () => {
  for (const path of ['users', 'videos', 'queue', 'bugs', 'categories']) {
    await request(app).get('/admin/' + path).set('Authorization', mod.auth).expect(403);
  }
  await change(mod, author, { role: 'admin' }).expect(403);
  await change(mod, author, { role: 'moderator' }).expect(403);
  await change(mod, mod, { role: 'admin' }).expect(403);
  await request(app).delete('/admin/users/' + author.id).set('Authorization', mod.auth).expect(403);
  await request(app).post('/videos/upload').set('Authorization', mod.auth).expect(403);
  await request(app).delete('/admin/videos/' + video.id).set('Authorization', mod.auth).expect(403);
});

test('moderators can review, pin comments and remove messages, ordinary viewers cannot', async () => {
  const viewer = await account();
  for (const path of ['/comments', '/danmaku']) {
    const post = await request(app).post(path + '/' + video.id).set('Authorization', author.auth)
      .send({ text: 'Moderator review', time: 1 }).expect(201);
    const url = path + '/' + post.body.id;
    await request(app).get('/admin' + path).set('Authorization', viewer.auth).expect(403);
    const feed = await request(app).get('/admin' + path).set('Authorization', mod.auth).expect(200);
    const item = feed.body.find(row => row.id === post.body.id);
    expect(item.video.title).toBe(video.title);
    expect(item.user).not.toHaveProperty('isModerator');
    expect(item.user).not.toHaveProperty('isAdmin');
    if (path === '/comments') {
      await request(app).patch(url + '/pin').set('Authorization', viewer.auth).expect(403);
      const pinned = await request(app).patch(url + '/pin').set('Authorization', mod.auth).expect(200);
      expect(pinned.body.isPinned).toBe(true);
    }
    await request(app).delete(url).set('Authorization', viewer.auth).expect(403);
    await request(app).delete(url).set('Authorization', mod.auth).expect(200);
  }
});

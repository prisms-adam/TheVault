require('dotenv').config();
if (process.env.NODE_ENV !== 'test' || !/^file:.*test/i.test(process.env.DATABASE_URL || '') || /dev\.db(?:$|\?)/i.test(process.env.DATABASE_URL)) {
  throw new Error('Episode tests require a separate SQLite test database');
}

jest.mock('../src/queues', () => ({ videoQueue: {}, connection: {} }));
const { randomUUID } = require('crypto');
const cookieParser = require('cookie-parser');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const prisma = require('../src/db');
const { createUpload } = require('../src/episodes');

const app = express();
app.use(express.json());
app.use(cookieParser());
for (const route of ['admin', 'videos', 'comments', 'danmaku', 'reactions', 'votes']) {
  app.use('/' + route, require('../src/routes/' + route));
}

const userIds = [];
const videoIds = [];
let admin, moderator, viewer, main, a, b, other;

async function account(role = {}) {
  const user = await prisma.user.create({ data: { username: randomUUID(), password: 'unused', ...role } });
  userIds.push(user.id);
  return 'Bearer ' + jwt.sign({ userId: user.id }, process.env.JWT_SECRET);
}

async function video(title, episodeId, status = 'PUBLIC') {
  const id = randomUUID();
  videoIds.push(id);
  return createUpload({ id, title, status, duration: 60 }, episodeId);
}

function edit(root, parts, previous = [], auth = admin) {
  return request(app).put('/admin/videos/' + root.id + '/parts').set('Authorization', auth)
    .send({ partIds: parts.map(v => v.id), previousPartIds: previous.map(v => v.id) });
}

async function detail(item) {
  return (await request(app).get('/videos/' + item.id).expect(200)).body;
}

async function archive() {
  const result = await request(app).get('/videos').expect(200);
  return result.body.filter(v => videoIds.includes(v.id));
}

beforeAll(async () => {
  process.env.ALLOW_LOCAL_AUTH = 'true';
  process.env.JWT_SECRET = 'isolated-episode-test-secret';
  admin = await account({ isAdmin: true });
  moderator = await account({ isModerator: true });
  viewer = await account();
});

beforeEach(async () => {
  main = await video('Action News');
  a = await video('Interview');
  b = await video('Sports');
  other = await video('Studio tour');
});

afterEach(async () => {
  const where = { videoId: { in: videoIds } };
  await prisma.comment.deleteMany({ where });
  await prisma.vote.deleteMany({ where });
  await prisma.reaction.deleteMany({ where });
  const owned = { id: { in: videoIds } };
  await prisma.video.deleteMany({ where: { ...owned, episodeId: { not: null } } });
  await prisma.video.deleteMany({ where: owned });
  videoIds.length = 0;
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

test('archive shows one entry, both detail links show the same order and detaching restores standalone videos', async () => {
  await edit(main, [a, b]).expect(200);
  const cards = await archive();
  expect(cards).toHaveLength(2);
  expect(cards.find(v => v.id === main.id)._count.parts).toBe(2);
  expect(cards.find(v => v.id === other.id)._count.parts).toBe(0);
  expect((await detail(other)).episode).toBeNull();
  await edit(main, [b, a], [a, b]).expect(200);
  await edit(main, [], [a, b]).expect(409);
  for (const item of [main, a, b]) {
    const result = await detail(item);
    expect(result.id).toBe(item.id);
    expect(result.episode.id).toBe(main.id);
    expect(result.episode.parts.map(v => v.id)).toEqual([main.id, b.id, a.id]);
  }
  await edit(main, [b], [b, a]).expect(200);
  expect((await detail(a)).episode).toBeNull();
  expect((await archive()).map(v => v.id).sort()).toEqual([main.id, a.id, other.id].sort());
  await edit(main, [], [b]).expect(200);
  expect((await detail(main)).episode).toBeNull();
  expect(await archive()).toHaveLength(4);
});

test('only an admin can edit and a video cannot be duplicated, nested or reused in another episode', async () => {
  await edit(main, [a], [], moderator).expect(403);
  await edit(main, [a], [], viewer).expect(403);
  await edit(main, [main]).expect(400);
  await edit(main, [a, a]).expect(400);
  await edit(main, [a]).expect(200);
  await edit(a, [b]).expect(409);
  await edit(other, [main]).expect(409);
  await edit(other, [a]).expect(409);
  expect((await detail(main)).episode.parts.map(v => v.id)).toEqual([main.id, a.id]);
  expect((await detail(other)).episode).toBeNull();
});

test('engagement stays on its original video through grouping and removal, and a failed main deletion rolls back', async () => {
  const comment = await request(app).post('/comments/' + main.id).set('Authorization', viewer)
    .send({ text: 'Great episode' }).expect(201);
  const post = (route, body) => request(app).post('/' + route + '/' + a.id).set('Authorization', viewer).send(body);
  await post('comments', { text: 'Great interview' }).expect(201);
  await post('danmaku', { text: 'Go team', time: 11 }).expect(201);
  await post('reactions', { emoji: '⭐' }).expect(201);
  await post('votes', { value: 1 }).expect(200);
  await edit(main, [a, b]).expect(200);
  await request(app).delete('/admin/videos/' + main.id).set('Authorization', admin).expect(409);
  const root = await detail(main);
  expect(root.comments.map(c => c.id)).toEqual([comment.body.id]);
  expect(root.likes).toBe(0);
  expect(root.reactions).toHaveLength(0);
  expect((await request(app).get('/danmaku/' + main.id).expect(200)).body).toEqual([]);
  expect((await detail(a)).comments.map(c => c.text)).toEqual(['Great interview']);
  await edit(main, [b], [a, b]).expect(200);
  const part = await detail(a);
  expect(part.likes).toBe(1);
  expect(part.reactions).toHaveLength(1);
  expect(part.comments.map(c => c.text)).toEqual(['Great interview']);
  expect((await request(app).get('/danmaku/' + a.id).expect(200)).body).toMatchObject([{ time: 11, text: 'Go team' }]);
});

test.each([['main', 'HIDDEN'], ['main', 'PROCESSING'], ['part', 'HIDDEN'], ['part', 'ERROR']])(
  'unavailable %s (%s) excludes the part from public links, counts and engagement',
  async (which, status) => {
    await edit(main, [a, b]).expect(200);
    await prisma.video.update({ where: { id: which === 'main' ? main.id : a.id }, data: { status } });
    const cards = await archive();
    if (which === 'main') {
      expect(cards.map(v => v.id)).toEqual([other.id]);
      await request(app).get('/videos/' + main.id).expect(404);
    } else {
      expect(cards.find(v => v.id === main.id)._count.parts).toBe(1);
      expect((await detail(b)).episode.parts.map(v => v.id)).toEqual([main.id, b.id]);
    }
    await request(app).get('/videos/' + a.id).expect(404);
    await request(app).get('/danmaku/' + a.id).expect(404);
    for (const [route, body] of [
      ['comments', { text: 'Hello' }], ['danmaku', { text: 'Hello', time: 1 }],
      ['reactions', { emoji: '⭐' }], ['votes', { value: 1 }],
    ]) {
      await request(app).post('/' + route + '/' + a.id).set('Authorization', viewer).send(body).expect(404);
    }
    expect((await prisma.video.findUnique({ where: { id: a.id } })).views).toBe(0);
  }
);

test('upload appends after existing parts and prevents a stale editor from dropping the new upload', async () => {
  await edit(main, [a]).expect(200);
  const upload = await video('Live special', main.id, 'PROCESSING');
  expect(upload).toMatchObject({ episodeId: main.id, partOrder: 2 });
  await edit(main, [], [a]).expect(409);
  expect((await detail(main)).episode.parts.map(v => v.id)).toEqual([main.id, a.id]);
  await prisma.video.update({ where: { id: upload.id }, data: { status: 'PUBLIC' } });
  expect((await detail(main)).episode.parts.map(v => v.id)).toEqual([main.id, a.id, upload.id]);
  await expect(video('Nested', a.id)).rejects.toMatchObject({ status: 409 });
  await expect(video('Missing', randomUUID())).rejects.toMatchObject({ status: 404 });
  await expect(video('Invalid', [main.id])).rejects.toMatchObject({ status: 400 });
  expect(await prisma.video.count({ where: { id: { in: videoIds } } })).toBe(5);
});

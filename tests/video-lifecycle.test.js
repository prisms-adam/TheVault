const express = require('express');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const jwt = require('jsonwebtoken');

jest.mock('../src/queues', () => ({
  connection: { status: 'ready' },
  videoQueue: { add: jest.fn() },
}));

const prisma = require('../src/db');
const { videoQueue } = require('../src/queues');
const app = express();
app.use(express.json(), require('cookie-parser')());
app.use('/videos', require('../src/routes/videos'));
app.use('/admin', require('../src/routes/admin'));

describe('video publication and queue failures', () => {
  const title = randomUUID();
  let user, token, savedUpload;
  const originalSecret = process.env.JWT_SECRET;
  beforeAll(async () => {
    process.env.JWT_SECRET = randomUUID();
    user = await prisma.user.create({ data: { username: title, password: 'unused', isAdmin: true } });
    token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET);
  });
  afterAll(async () => {
    if (savedUpload) await fs.rm(savedUpload, { force: true });
    await prisma.video.deleteMany({ where: { title } });
    if (user) await prisma.user.delete({ where: { id: user.id } });
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
    await prisma.$disconnect();
  });
  const change = (id, status) => request(app).patch('/admin/videos/' + id)
    .set('Authorization', 'Bearer ' + token).send({ status });

  test('unfinished videos cannot be published, including when an old playlist path exists', async () => {
    for (const status of ['PROCESSING', 'ERROR']) {
      const video = await prisma.video.create({ data: { title, status, hlsPath: '/old/master.m3u8' } });
      expect((await change(video.id, 'PUBLIC')).status).toBe(409);
      expect((await change(video.id, 'HIDDEN')).status).toBe(409);
    }
  });
  test('only a hidden video with a playlist can be republished', async () => {
    const video = await prisma.video.create({ data: { title, status: 'HIDDEN' } });
    expect((await change(video.id, 'PUBLIC')).status).toBe(409);
    await prisma.video.update({ where: { id: video.id }, data: { hlsPath: '/uploads/ready/master.m3u8' } });
    expect((await change(video.id, 'PUBLIC')).body.status).toBe('PUBLIC');
    expect((await change(video.id, 'HIDDEN')).body.status).toBe('HIDDEN');
  });
  test('a rejected upload keeps its original and can be retried after the queue recovers', async () => {
    await fs.mkdir('temp', { recursive: true });
    videoQueue.add.mockRejectedValueOnce(new Error('queue unavailable'));
    const response = await request(app).post('/videos/upload').set('Authorization', 'Bearer ' + token)
      .field('title', title).attach('video', Buffer.from('disposable test clip'), 'clip.mp4');
    expect(response.status).toBe(503);
    const video = await prisma.video.findUniqueOrThrow({ where: { id: response.body.videoId } });
    savedUpload = video.originalPath;
    expect(video.status).toBe('ERROR');
    expect(await fs.readFile(savedUpload, 'utf8')).toBe('disposable test clip');
    const retry = () => request(app).post('/admin/videos/' + video.id + '/retry').set('Authorization', 'Bearer ' + token);
    videoQueue.add.mockRejectedValueOnce(new Error('still unavailable'));
    expect((await retry()).status).toBe(503);
    expect((await prisma.video.findUniqueOrThrow({ where: { id: video.id } })).status).toBe('ERROR');
    videoQueue.add.mockResolvedValueOnce({});
    expect((await retry()).status).toBe(200);
    expect((await prisma.video.findUniqueOrThrow({ where: { id: video.id } })).status).toBe('PROCESSING');
  });
  test('a stale recording link returns 404', async () => {
    expect((await request(app).get('/videos/' + randomUUID())).status).toBe(404);
  });
});

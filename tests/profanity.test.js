const { randomUUID } = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { containsProfanity } = require('../src/moderation/profanity');
const words = require('../src/moderation/blocked-words.json');

if (process.env.NODE_ENV !== 'test' || !/^file:.*test[^/\\]*\.db$/i.test(process.env.DATABASE_URL || '')) {
  throw new Error('Profanity tests require an isolated SQLite test database.');
}
process.env.JWT_SECRET = 'profanity-test-only';
process.env.ALLOW_LOCAL_AUTH = 'true';
const prisma = require('../src/db');
const app = express();
app.use(express.json(), cookieParser());
app.use('/comments', require('../src/routes/comments'));
app.use('/danmaku', require('../src/routes/danmaku'));

test('all configured words are detected in a sentence', () => {
  for (const word of [...words.english, ...words.chinese]) {
    expect(containsProfanity('Example: ' + word + '.')).toBe(true);
  }
});

test.each([
  'weather FUCK!', '今天Ｆ．Ｕ－Ｃ　Ｋ了', 'f\u200bu\u2060ck', 'b!tch', 'a$$hole',
  'DIPSH1T!', 'you dip sh.it', 'SHIT HEAD', 's h i t h e a d s', 'dipshits', 'you piece of shit',
  '傻，逼', '你这个混\u200d蛋', '我操你妈', '我艹你媽',
  '真是他 媽 的', 'What a 狗 屎 episode',
])('blocks common evasions in %s', (text) => {
  expect(containsProfanity(text)).toBe(true);
});

test.each([
  'Class assistant from Scunthorpe', 'analysis of shiitake mushrooms', 'passage to the assembly',
  'A sunny forecast! Hello, everyone!', '我操作摄像机，妈妈的镜头很干净', '操场上的体操，垃圾分类与废物利用',
  'The weather was great ☀️ 今天的节目真棒！', 'a.'.repeat(1000),
  '牛逼！', '装逼', '我操', '我艹，卧槽', '臥槽，裝逼', 'WTF', 'holy shit!', 'SH1T!',
  's h i t', 'holy sh.it!', 'oh crap', 'damn, that was good',
  'shits', 'shitty', 'shitting', 'goddamn',
])('accepts ordinary text %#', (text) => {
  expect(containsProfanity(text)).toBe(false);
});

const videoId = randomUUID();
const userIds = [];
beforeAll(async () => {
  await prisma.video.create({ data: { id: videoId, title: 'Filtering test', duration: 60 } });
});
afterAll(async () => {
  await prisma.comment.deleteMany({ where: { videoId } });
  await prisma.video.deleteMany({ where: { id: videoId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

async function poster(role) {
  const id = randomUUID();
  await prisma.user.create({
    data: { id, username: id, password: 'unused', isAdmin: role === 'admin', isModerator: role === 'moderator' },
  });
  userIds.push(id);
  const token = jwt.sign({ userId: id }, process.env.JWT_SECRET);
  return (route, text) => request(app).post('/' + route + '/' + videoId)
    .set('Authorization', 'Bearer ' + token).send({ text, time: 10 });
}

test.each(['user', 'moderator', 'admin'])('%s cannot submit blocked content or consume cooldown through rejection', async (role) => {
  const post = await poster(role);
  for (const route of ['comments', 'danmaku']) {
    for (const text of ['傻.逼', 'f u c k', 'wtf you dipshit', 'sh.it head']) {
      await post(route, text).expect(400, {
        error: 'Please remove inappropriate language before posting.',
        code: 'PROFANITY',
      });
    }
  }
  const where = { videoId, userId: userIds.at(-1) };
  expect(await prisma.comment.count({ where })).toBe(0);
  expect(await prisma.danmaku.count({ where })).toBe(0);
  const reaction = '我操，牛逼！装逼？WTF, holy shit!';
  for (const route of ['comments', 'danmaku']) {
    const accepted = await post(route, '  ' + reaction + '  ').expect(201);
    expect(accepted.body.text).toBe(reaction);
  }
  await post('danmaku', 'shithead').expect(400);
});

test('comments require visible text, trim whitespace, and count Unicode code points', async () => {
  const post = await poster('user');
  for (const invalid of [undefined, null, 42, {}, '   ', '\u200b\u200d', '😀'.repeat(2001)]) {
    await post('comments', invalid).expect(400);
  }
  const message = '😀'.repeat(2000);
  const accepted = await post('comments', '  ' + message + '\n').expect(201);
  expect(accepted.body.text).toBe(message);
});

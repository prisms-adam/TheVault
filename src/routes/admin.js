const express = require('express');
const router = express.Router();
const prisma = require('../db');
const { z } = require('zod');
const { authenticate, authorizeAdmin, authorizeModerator } = require('../middleware/auth');
const { videoQueue } = require('../queues');
const { saveParts, EpisodeError } = require('../episodes');
const {
  authenticatedUserSelect,
  publicAuthorSelect,
  toAuthenticatedUser,
  toPublicAuthor,
} = require('../auth/userDto');

router.use(authenticate);

// Only these two feeds are accessible to moderators. All later routes require admin.
for (const [path, model] of [['/comments', prisma.comment], ['/danmaku', prisma.danmaku]]) {
  router.get(path, authorizeModerator, async (req, res) => {
    try {
      const entries = await model.findMany({
        include: {
          user: { select: publicAuthorSelect },
          video: { select: { title: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json(entries.map((entry) => ({ ...entry, user: toPublicAuthor(entry.user) })));
    } catch (error) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });
}

router.use(authorizeAdmin);

// GET /api/admin/videos - List all videos with metadata
router.get('/videos', async (req, res) => {
  try {
    const videos = await prisma.video.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { comments: true, reactions: true } } }
    });
    res.json(videos);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

const fs = require('fs');
const path = require('path');
const { getUploadDir } = require('../config');

router.put('/videos/:id/parts', async (req, res) => {
  try {
    res.json(await saveParts(req.params.id, req.body ?? {}));
  } catch (error) {
    if (error instanceof EpisodeError) return res.status(error.status).json({ error: error.message });
    res.status(500).json({ error: 'Could not save episode parts.' });
  }
});

// PATCH /api/admin/videos/:id - Update status/pinning/metadata
router.patch('/videos/:id', async (req, res) => {
  const { status, isFeatured, isNew, title, description, tags } = req.body;
  try {
    const updated = await prisma.video.update({
      where: { id: req.params.id },
      data: { status, isFeatured, isNew, title, description, tags }
    });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/admin/videos/:id/retry - Re-queue for transcoding
router.post('/videos/:id/retry', async (req, res) => {
  try {
    const video = await prisma.video.findUnique({ where: { id: req.params.id } });
    if (!video) return res.status(404).json({ error: 'Video not found' });
    if (!video.originalPath || !fs.existsSync(video.originalPath)) {
      return res.status(400).json({ error: 'Original source file no longer exists. Recovery impossible.' });
    }

    // Set back to PROCESSING
    await prisma.video.update({
      where: { id: video.id },
      data: { status: 'PROCESSING' }
    });

    // Add to queue
    await videoQueue.add('process-video', {
      videoId: video.id,
      filePath: video.originalPath,
      originalName: video.title,
    });

    res.json({ message: 'Video re-queued for transcoding' });
  } catch (error) {
    console.error('Retry error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/admin/videos/:id - Permanent deletion
router.delete('/videos/:id', async (req, res) => {
  try {
    const video = await prisma.video.findUnique({ where: { id: req.params.id } });
    if (!video) return res.status(404).json({ error: 'Video not found' });

    // The parent foreign key prevents deleting a main video with attached parts.
    // Commit first, so a rejected delete cannot remove media or interactions.
    await prisma.$transaction([
      prisma.vote.deleteMany({ where: { videoId: video.id } }),
      prisma.reaction.deleteMany({ where: { videoId: video.id } }),
      prisma.comment.deleteMany({ where: { videoId: video.id } }),
      prisma.video.delete({ where: { id: video.id } }),
    ]);
    const uploadDir = await getUploadDir();
    const videoDir = path.join(uploadDir, video.id);
    if (fs.existsSync(videoDir)) {
      fs.rmSync(videoDir, { recursive: true, force: true });
    }

    res.json({ message: 'Video asset purged successfully' });
  } catch (error) {
    if (error.code === 'P2003') {
      return res.status(409).json({ error: 'Detach all parts before deleting the main video.' });
    }
    console.error('Delete error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/admin/queue - Monitor job status
router.get('/queue', async (req, res) => {
  try {
    const jobs = await videoQueue.getJobs(['active', 'waiting', 'completed', 'failed']);
    const stats = await videoQueue.getJobCounts();
    res.json({ stats, jobs: jobs.slice(0, 50) }); // Send last 50 jobs
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/admin/users
router.get('/users', async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      select: { ...authenticatedUserSelect, createdAt: true }
    });
    res.json(users.map((user) => ({
      ...toAuthenticatedUser(user),
      createdAt: user.createdAt,
    })));
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

const bcrypt = require('bcryptjs');

const userPatch = z.union([
  z.strictObject({ role: z.enum(['admin', 'moderator', 'user']) }),
  z.strictObject({ isAdmin: z.boolean() }), // Previous admin console
  z.strictObject({ username: z.string().trim().min(3) }),
]);

// Recheck the acting admin in the same SQLite transaction as the write.
// With self-demotion/deletion forbidden this always leaves an admin, even
// when two admins try to remove each other at the same time.
async function updateAccount(req, res, operation) {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({ where: { id: req.user.id }, select: { isAdmin: true } });
      if (!actor?.isAdmin) return { status: 403, error: 'Admin access required' };
      const target = await tx.user.findUnique({
        where: { id: req.params.id }, select: { id: true, googleSub: true },
      });
      if (!target) return { status: 404, error: 'User not found' };
      return operation(tx, target);
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  } catch (error) {
    if (error.code === 'P2002') return res.status(409).json({ error: 'Username already taken' });
    res.status(500).json({ error: 'Internal server error' });
  }
}

router.patch('/users/:id', async (req, res) => {
  const patch = userPatch.safeParse(req.body);
  if (!patch.success) return res.status(400).json({ error: 'Specify a single valid role or username' });
  const { role, isAdmin, username } = patch.data;
  if (username === undefined && req.params.id === req.user.id) {
    return res.status(400).json({ error: 'Cannot change your own role' });
  }
  return updateAccount(req, res, async (tx, target) => {
    if (target.googleSub && username !== undefined) {
      return { status: 400, error: 'Google account identity cannot be edited' };
    }
    const data = username !== undefined
      ? { username }
      : { isAdmin: isAdmin ?? (role === 'admin'), isModerator: role === 'moderator' };
    const user = await tx.user.update({
      where: { id: target.id }, data, select: authenticatedUserSelect,
    });
    return toAuthenticatedUser(user);
  });
});

// PATCH /api/admin/users/:id/password - Reset password
router.patch('/users/:id/password', async (req, res) => {
  const { password } = req.body;
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.googleSub) {
      return res.status(400).json({ error: 'Google account passwords cannot be reset locally' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    await prisma.user.update({
      where: { id: req.params.id },
      data: { password: hashedPassword }
    });
    res.json({ message: 'Password updated successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/admin/users/:id - Permanent deletion
router.delete('/users/:id', async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }
  return updateAccount(req, res, async (tx, target) => {
    const where = { userId: target.id };
    await tx.reaction.deleteMany({ where });
    await tx.comment.deleteMany({ where });
    const affected = await tx.vote.findMany({ where, select: { videoId: true } });
    await tx.vote.deleteMany({ where });
    for (const { videoId } of affected) {
      const totals = await tx.vote.aggregate({ where: { videoId }, _sum: { value: true } });
      await tx.video.update({ where: { id: videoId }, data: { likes: Math.max(0, totals._sum.value ?? 0) } });
    }
    await tx.user.delete({ where: { id: target.id } });
    return { message: 'User purged successfully' };
  });
});

// Categories Management
router.get('/categories', async (req, res) => {
  const categories = await prisma.category.findMany({ orderBy: { order: 'asc' } });
  res.json(categories);
});

router.post('/categories', async (req, res) => {
  const { name, tagQuery, order } = req.body;
  const category = await prisma.category.create({
    data: { name, tagQuery, order: order || 0 }
  });
  res.json(category);
});

router.patch('/categories/:id', async (req, res) => {
  const { name, tagQuery, order } = req.body;
  const category = await prisma.category.update({
    where: { id: req.params.id },
    data: { name, tagQuery, order }
  });
  res.json(category);
});

router.delete('/categories/:id', async (req, res) => {
  await prisma.category.delete({ where: { id: req.params.id } });
  res.json({ message: 'Category deleted' });
});

// Bug Reports Management
router.get('/bugs', async (req, res) => {
  try {
    const { status } = req.query;
    const query = {};
    if (status && ['OPEN', 'CLOSED'].includes(status.toUpperCase())) {
      query.status = status.toUpperCase();
    }
    const bugs = await prisma.bugReport.findMany({
      where: query,
      include: { fixedByUser: { select: publicAuthorSelect } },
      orderBy: [
        { status: 'asc' }, // OPEN first
        { createdAt: 'desc' }
      ]
    });
    res.json(bugs.map((bug) => ({
      ...bug,
      fixedByUser: bug.fixedByUser ? toPublicAuthor(bug.fixedByUser) : null,
    })));
  } catch (error) {
    console.error('Get bugs error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/bugs', async (req, res) => {
  const { title, description } = req.body;
  if (!title || title.trim().length === 0) {
    return res.status(400).json({ error: 'Title is required' });
  }
  try {
    const bug = await prisma.bugReport.create({
      data: { title: title.trim(), description: description?.trim() || null },
      include: { fixedByUser: { select: publicAuthorSelect } }
    });
    if (bug.fixedByUser) bug.fixedByUser = toPublicAuthor(bug.fixedByUser);
    res.status(201).json(bug);
  } catch (error) {
    console.error('Create bug error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/bugs/:id', async (req, res) => {
  const { title, description, status } = req.body;
  try {
    const updateData = {};
    if (title !== undefined) updateData.title = title.trim();
    if (description !== undefined) updateData.description = description?.trim() || null;
    if (status !== undefined) {
      const newStatus = status.toUpperCase();
      if (!['OPEN', 'CLOSED'].includes(newStatus)) {
        return res.status(400).json({ error: 'Invalid status' });
      }
      updateData.status = newStatus;
      // If marking as closed, record who and when
      if (newStatus === 'CLOSED' && req.user?.id) {
        updateData.fixedBy = req.user.id;
        updateData.fixedAt = new Date();
      } else if (newStatus === 'OPEN') {
        // Reopening clears the fixed info
        updateData.fixedBy = null;
        updateData.fixedAt = null;
      }
    }
    const bug = await prisma.bugReport.update({
      where: { id: req.params.id },
      data: updateData,
      include: { fixedByUser: { select: publicAuthorSelect } }
    });
    if (bug.fixedByUser) bug.fixedByUser = toPublicAuthor(bug.fixedByUser);
    res.json(bug);
  } catch (error) {
    console.error('Update bug error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/bugs/:id', async (req, res) => {
  try {
    await prisma.bugReport.delete({ where: { id: req.params.id } });
    res.json({ message: 'Bug report deleted' });
  } catch (error) {
    console.error('Delete bug error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;

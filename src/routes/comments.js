const express = require('express');
const router = express.Router();
const prisma = require('../db');
const { authenticate, canModerate, authorizeModerator } = require('../middleware/auth');
const { publicVideoWhere } = require('../episodes');
const { publicAuthorSelect, toPublicAuthor } = require('../auth/userDto');
const { containsProfanity, isBlank, profanityError } = require('../moderation/profanity');

// POST /api/comments/:videoId
router.post('/:videoId', authenticate, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (isBlank(text) || Array.from(text).length > 2000) {
    return res.status(400).json({ error: 'Comments must contain 1 to 2000 characters.' });
  }
  if (containsProfanity(text)) return res.status(400).json(profanityError);
  const { videoId } = req.params;
  const userId = req.user.id;

  try {
    const video = await prisma.video.findFirst({
      where: { id: videoId, ...publicVideoWhere },
      select: { id: true },
    });
    if (!video) return res.status(404).json({ error: 'Video not found' });
    const comment = await prisma.comment.create({
      data: { text, userId, videoId },
      include: { user: { select: publicAuthorSelect } }
    });
    comment.user = toPublicAuthor(comment.user);
    res.status(201).json(comment);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/comments/:id (moderation staff or owner)
router.delete('/:id', authenticate, async (req, res) => {
  try {
    const comment = await prisma.comment.findUnique({ where: { id: req.params.id } });
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    if (comment.userId !== req.user.id && !canModerate(req.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    await prisma.comment.delete({ where: { id: req.params.id } });
    res.json({ message: 'Comment deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/comments/:id/pin
router.patch('/:id/pin', authenticate, authorizeModerator, async (req, res) => {
  try {
    const comment = await prisma.comment.findUnique({ where: { id: req.params.id } });
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    const updated = await prisma.comment.update({
      where: { id: req.params.id },
      data: { isPinned: !comment.isPinned }
    });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const { unlink } = require('node:fs/promises');
const { publicVideoWhere, partSelect, visibleParts, EpisodeError, createUpload } = require('../episodes');
const prisma = require('../db');
const { authenticate, authorizeAdmin } = require('../middleware/auth');
const { videoQueue } = require('../queues');
const { publicAuthorSelect, toPublicAuthor } = require('../auth/userDto');

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'temp/');
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  },
});

const upload = multer({ 
  storage,
  limits: { fileSize: 5 * 1024 * 1024 * 1024 }, // 5GB
  fileFilter: (req, file, cb) => {
    console.log(`[MULTER FILTER] Incoming file: ${file.originalname} (${file.mimetype})`);
    const filetypes = /mp4|mov|mkv|quicktime|video\/mp4|video\/x-matroska|video\/quicktime/;
    const extname = /mp4|mov|mkv/.test(path.extname(file.originalname).toLowerCase());
    const mimetype = filetypes.test(file.mimetype);
    
    if (mimetype || extname) {
      console.log(`[MULTER FILTER] Accepted: ${file.originalname}`);
      return cb(null, true);
    }
    console.warn(`[MULTER FILTER] Rejected: ${file.originalname} - Mime: ${file.mimetype}`);
    cb(new Error('Only .mp4, .mov, and .mkv files are allowed!'));
  },
});

// POST /api/videos/upload
router.post('/upload', authenticate, authorizeAdmin, (req, res, next) => {
  console.log(`[UPLOAD ROUTE] Starting upload for user: ${req.user.username}`);
  upload.single('video')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      console.error(`[UPLOAD ROUTE] Multer Error: ${err.message}`, err);
      return res.status(400).json({ error: `Multer error: ${err.message}` });
    } else if (err) {
      console.error(`[UPLOAD ROUTE] Error: ${err.message}`);
      return res.status(400).json({ error: err.message });
    }
    console.log(`[UPLOAD ROUTE] File received: ${req.file ? req.file.path : 'None'}`);
    next();
  });
}, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No video file uploaded' });
  }

  let video;
  try {
    const { title, description, episodeId } = req.body;
    video = await createUpload({
      title: title || req.file.originalname,
      description,
      status: 'PROCESSING',
      originalPath: req.file.path,
    }, episodeId);

    // Add to processing queue
    await videoQueue.add('process-video', {
      videoId: video.id,
      filePath: req.file.path,
      originalName: req.file.originalname,
    });

    res.status(201).json({ 
      message: 'Video uploaded and queued for processing', 
      video 
    });
  } catch (error) {
    if (!video) await unlink(req.file.path).catch(() => {});
    if (error instanceof EpisodeError) return res.status(error.status).json({ error: error.message });
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/videos
router.get('/', async (req, res) => {
  try {
    const videos = await prisma.video.findMany({
      where: { status: 'PUBLIC', episodeId: null },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { reactions: true, comments: true, parts: { where: { status: 'PUBLIC' } } }
        }
      }
    });
    res.json(videos);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/videos/:id
router.get('/:id', async (req, res) => {
  try {
    const video = await prisma.video.update({
      where: { id: req.params.id, ...publicVideoWhere },
      data: { views: { increment: 1 } },
      include: {
        episode: { select: { ...partSelect, parts: visibleParts } },
        parts: visibleParts,
        comments: {
          include: { user: { select: publicAuthorSelect } },
          orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }]
        },
        reactions: true,
        votes: true
      }
    });
    
    const main = video.episode || video;
    const { id, title, duration, thumbnailPath } = main;
    video.episode = main.parts.length
      ? { id, title, parts: [{ id, title, duration, thumbnailPath }, ...main.parts] }
      : null;
    delete video.parts;
    video.comments = video.comments.map((comment) => ({
      ...comment,
      user: toPublicAuthor(comment.user),
    }));
    res.json(video);
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ error: 'Video not found' });
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;

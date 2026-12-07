const prisma = require('./db');
const { connection, videoQueue } = require('./queues');

async function enqueueVideo(video, originalName) {
  try {
    if (connection.status !== 'ready') throw new Error('Redis is unavailable');
    await videoQueue.add('process-video', {
      videoId: video.id,
      filePath: video.originalPath,
      originalName,
    }, { deduplication: { id: video.id } });
    return true;
  } catch (error) {
    console.error('Could not queue video:', video.id, error.message);
    await prisma.video.updateMany({
      where: { id: video.id, status: 'PROCESSING' },
      data: { status: 'ERROR' },
    });
    return false;
  }
}

module.exports = enqueueVideo;

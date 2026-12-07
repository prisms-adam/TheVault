const prisma = require('./db');

// A hidden or unfinished main video hides the entire episode, including deep links.
const publicVideoWhere = {
  status: 'PUBLIC',
  OR: [{ episodeId: null }, { episode: { is: { status: 'PUBLIC' } } }],
};
const partSelect = { id: true, title: true, duration: true, thumbnailPath: true };
const visibleParts = {
  where: { status: 'PUBLIC' },
  orderBy: { partOrder: 'asc' },
  select: partSelect,
};

class EpisodeError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

async function loadMain(tx, id) {
  const video = await tx.video.findUnique({
    where: { id },
    select: {
      episodeId: true,
      parts: { orderBy: { partOrder: 'asc' }, select: { id: true, partOrder: true } },
    },
  });
  if (!video) throw new EpisodeError('Main video not found.', 404);
  if (video.episodeId) throw new EpisodeError('A part cannot also be a main video.');
  return video;
}

async function createUpload(data, episodeId) {
  if (episodeId === undefined || episodeId === '') return prisma.video.create({ data });
  if (typeof episodeId !== 'string') throw new EpisodeError('Invalid episode.', 400);
  return prisma.$transaction(async (tx) => {
    const main = await loadMain(tx, episodeId);
    const partOrder = (main.parts.at(-1)?.partOrder ?? 0) + 1;
    return tx.video.create({ data: { ...data, episodeId, partOrder } });
  });
}

// Compare with the list the editor originally opened to avoid undoing a newer upload/edit.
async function saveParts(mainId, { partIds, previousPartIds } = {}) {
  const valid = (ids) => Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0);
  if (!valid(partIds) || !valid(previousPartIds) || new Set(partIds).size !== partIds.length || partIds.includes(mainId)) {
    throw new EpisodeError('Choose distinct videos other than the main video.', 400);
  }
  return prisma.$transaction(async (tx) => {
    const main = await loadMain(tx, mainId);
    if (main.parts.length !== previousPartIds.length || main.parts.some((part, i) => part.id !== previousPartIds[i])) {
      throw new EpisodeError('This episode changed. Reopen the editor and try again.');
    }
    const eligible = await tx.video.count({
      where: {
        id: { in: partIds },
        OR: [{ episodeId: null }, { episodeId: mainId }],
        parts: { none: {} },
      },
    });
    if (eligible !== partIds.length) {
      throw new EpisodeError('Choose standalone videos or parts of this episode only.');
    }
    // Reassign positions together so swaps cannot violate the unique ordering index.
    await tx.video.updateMany({
      where: { episodeId: mainId },
      data: { episodeId: null, partOrder: 0 },
    });
    for (const [index, id] of partIds.entries()) {
      await tx.video.update({ where: { id }, data: { episodeId: mainId, partOrder: index + 1 } });
    }
    return { id: mainId, partIds };
  });
}

module.exports = { publicVideoWhere, partSelect, visibleParts, EpisodeError, createUpload, saveParts };

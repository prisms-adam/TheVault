export function episodeLoginUrl(id: string, seconds: number) {
  const params = new URLSearchParams({ episode: id });
  if (Number.isFinite(seconds) && seconds > 0) params.set('t', seconds.toFixed(2));
  return '/login?' + params;
}

export function episodeReturnPath(params: URLSearchParams) {
  const id = params.get('episode');
  if (!id || !/^[\w-]+$/.test(id)) return null;
  const seconds = Number(params.get('t'));
  const path = '/vault/video/' + id;
  return Number.isFinite(seconds) && seconds > 0 ? path + '?t=' + seconds.toFixed(2) : path;
}

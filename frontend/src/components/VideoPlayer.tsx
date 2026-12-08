import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Maximize, Minimize, Play, Settings } from 'lucide-react';
import Danmaku from './Danmaku';
import { formatDanmakuTime, type DanmakuUser } from '../lib/danmaku';

interface Props {
  src: string;
  poster?: string;
  videoId: string;
  user: DanmakuUser | null;
  startAt: number;
}

const buttonClass = 'grid size-11 place-items-center rounded-lg text-slate-200 hover:bg-white/10 focus-visible:outline-white';
const streamError = 'The video couldn’t load. Check your connection and try again.';

export default function VideoPlayer({ src, poster, videoId, user, startAt }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const resumeAt = useRef(startAt);
  const [pendingTime, setPendingTime] = useState(startAt);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [started, setStarted] = useState(false);
  const [error, setError] = useState('');
  const [levels, setLevels] = useState<string[]>([]);
  const [quality, setQuality] = useState(-1);
  const [showQuality, setShowQuality] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    return () => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.removeAttribute('src');
      video.replaceChildren();
      video.load();
    };
  }, [src, startAt]);

  useEffect(() => {
    if (!surface) return;
    const observer = new ResizeObserver(() => setSize({ width: surface.clientWidth, height: surface.clientHeight }));
    observer.observe(surface);
    return () => observer.disconnect();
  }, [surface]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === playerRef.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('keydown', escape);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', escape);
    };
  }, [expanded]);

  async function toggleFullscreen() {
    const player = playerRef.current;
    if (!player) return;
    if (expanded) return setExpanded(false);
    if (document.fullscreenElement === player) return document.exitFullscreen();
    if (document.fullscreenEnabled && player.requestFullscreen) {
      try {
        await player.requestFullscreen();
        return;
      } catch {
        // Some Safari presentations allow only the video element into native fullscreen.
      }
    }
    setExpanded(true);
  }

  function startPlayback() {
    const video = videoRef.current;
    if (!video) return;
    if (video.readyState >= 1 && !video.error) resumeAt.current = video.currentTime;
    else if (!started) resumeAt.current = pendingTime;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setError('');
    setStarted(true);
    setLevels([]);
    setQuality(-1);
    setShowQuality(false);

    if (Hls.isSupported()) {
      const hls = new Hls({ capLevelToPlayerSize: true, preferManagedMediaSource: true, startPosition: resumeAt.current });
      hlsRef.current = hls;
      hls.on(Hls.Events.ERROR, (_event, detail) => {
        if (detail.fatal && hlsRef.current === hls) setError(streamError);
      });
      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        // AirPlay receivers can open the HLS URL. The MediaSource blob URL stays on this device.
        if (!video.querySelector('source[src^="blob:"]') || !video.canPlayType('application/vnd.apple.mpegurl')) return;
        const alternate = document.createElement('source');
        alternate.type = 'application/vnd.apple.mpegurl';
        alternate.src = src;
        video.appendChild(alternate);
        video.disableRemotePlayback = false;
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setLevels(hls.levels.map(level => level.height ? level.height + 'p' : Math.round(level.bitrate / 1000) + ' kbps'));
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, detail) => setQuality(hls.autoLevelEnabled ? -1 : detail.level));
      hls.loadSource(src);
      hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;
      video.load();
    } else {
      setError('This browser can’t play this video format.');
      return;
    }

    const attempt = hlsRef.current;
    void video.play().catch((reason: DOMException) => {
      if (hlsRef.current === attempt && reason.name !== 'AbortError' && reason.name !== 'NotAllowedError') {
        setError(streamError);
      }
    });
  }

  function seekTo(time: number) {
    resumeAt.current = time;
    setPendingTime(time);
    const video = videoRef.current;
    if (video && video.readyState >= 1) video.currentTime = time;
  }

  function selectQuality(index: number) {
    if (hlsRef.current) hlsRef.current.currentLevel = index;
    setQuality(index);
    setShowQuality(false);
  }

  return (
    <div>
      <div ref={playerRef} data-testid="video-container" data-expanded={expanded}
        className="vault-player relative overflow-hidden rounded-xl bg-black shadow-2xl">
        <div className="vault-stage">
          <div ref={setSurface} className="vault-picture relative aspect-video w-full overflow-hidden">
            <video ref={videoRef} poster={poster} data-pending-time={pendingTime} playsInline preload="none" controls={started && !error}
              controlsList="nofullscreen" className="h-full w-full object-contain"
              onError={() => setError(streamError)}
              onLoadedMetadata={event => {
                const video = event.currentTarget;
                if (resumeAt.current > 0) video.currentTime = Math.min(resumeAt.current, video.duration || Infinity);
              }}
              onTimeUpdate={event => {
                const video = event.currentTarget;
                if (video.readyState >= 2 && !video.error) resumeAt.current = video.currentTime;
              }}
            />
            {(!started || error) && (
              <div className="absolute inset-0 z-20 grid place-content-center justify-items-center gap-2 px-4 text-center">
                {error && <p role="alert" className="rounded-lg bg-black/90 px-3 py-1 text-sm text-white">{error}</p>}
                <button type="button" onClick={startPlayback} aria-label={error ? 'Retry playback' : pendingTime ? 'Resume at ' + formatDanmakuTime(pendingTime) : 'Play video'}
                  className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full bg-black/80 px-3 text-sm font-bold text-white">
                  <Play size={22} fill="currentColor" />{error ? 'Retry playback' : pendingTime > 0 && 'Resume at ' + formatDanmakuTime(pendingTime)}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="vault-toolbar relative flex shrink-0 items-center justify-end gap-1 bg-neutral-950 px-1">
          {levels.length > 1 && (
            <div>
              <button type="button" className={buttonClass} onClick={() => setShowQuality(!showQuality)}
                aria-label="Video quality" aria-expanded={showQuality}><Settings size={18} /></button>
              {showQuality && (
                <div className="absolute bottom-full right-1 z-30 max-h-[min(9rem,40dvh)] w-32 overflow-y-auto rounded-lg border border-white/15 bg-neutral-950 p-1">
                  {['Auto', ...levels].map((label, i) => (
                    <button type="button" key={i} aria-pressed={quality === i - 1} onClick={() => selectQuality(i - 1)}
                      className={`block min-h-11 w-full rounded px-3 text-left text-sm ${quality === i - 1 ? 'bg-record text-white' : 'text-slate-300'}`}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button type="button" onClick={() => void toggleFullscreen()} className={buttonClass}
            aria-label={fullscreen || expanded ? 'Exit fullscreen' : 'Enter fullscreen'}>
            {fullscreen || expanded ? <Minimize size={18} /> : <Maximize size={18} />}
          </button>
        </div>
      </div>
      <Danmaku videoId={videoId} user={user} videoRef={videoRef} overlayWidth={size.width}
        overlayHeight={size.height} overlayHost={surface} pendingTime={pendingTime} onSeek={seekTo} />
    </div>
  );
}

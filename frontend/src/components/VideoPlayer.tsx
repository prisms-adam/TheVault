import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Maximize, Minimize, Settings } from 'lucide-react';
import Danmaku from './Danmaku';
import type { DanmakuUser } from '../lib/danmaku';

interface Props {
  src: string;
  poster?: string;
  videoId: string;
  user: DanmakuUser | null;
  autoPlay?: boolean;
  onEnded?: () => void;
  draftRef: React.RefObject<HTMLInputElement | null>;
}

type WebKitDocument = Document & {
  webkitFullscreenElement?: Element;
  webkitExitFullscreen?: () => void;
};

function fullscreenElement() {
  return document.fullscreenElement ?? (document as WebKitDocument).webkitFullscreenElement;
}

const VideoPlayer: React.FC<Props> = ({ src, poster, videoId, user, autoPlay, onEnded, draftRef }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [playerElement, setPlayerElement] = useState<HTMLDivElement | null>(null);
  const [levels, setLevels] = useState<{ id: number; name: string }[]>([]);
  const [currentLevel, setCurrentLevel] = useState<number>(-1); // -1 is auto
  const [showSettings, setShowSettings] = useState(false);
  const [fullscreen, setFullscreen] = useState<'inline' | 'native' | 'viewport'>('inline');
  const isFullscreen = fullscreen !== 'inline';
  const [playerSize, setPlayerSize] = useState({ width: 0, height: 0 });
  const [fullscreenError, setFullscreenError] = useState('');

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let hlsInstance: Hls | null = null;

    if (Hls.isSupported()) {
      hlsInstance = new Hls({
        capLevelToPlayerSize: true,
        autoStartLoad: true,
      });
      hlsInstance.loadSource(src);
      hlsInstance.attachMedia(video);

      hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
        const availableLevels = hlsInstance!.levels.map((level, index) => ({
          id: index,
          name: `${level.height}p`,
        }));
        setLevels(availableLevels);
      });

      hlsInstance.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        if (hlsInstance?.autoLevelEnabled) {
          setCurrentLevel(-1);
        } else {
          setCurrentLevel(data.level);
        }
      });

      hlsRef.current = hlsInstance;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;
    }

    return () => {
      if (hlsInstance) {
        hlsInstance.destroy();
        if (hlsRef.current === hlsInstance) hlsRef.current = null;
      }
    };
  }, [src]);

  useEffect(() => {
    if (!playerElement) return;

    const updateSize = () => setPlayerSize({ width: playerElement.clientWidth, height: playerElement.clientHeight });
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(playerElement);
    return () => observer.disconnect();
  }, [playerElement]);

  useEffect(() => {
    if (!playerElement) return;
    const updateFullscreen = () => setFullscreen(fullscreenElement() === playerElement ? 'native' : 'inline');
    const useViewport = () => setFullscreen('viewport');
    document.addEventListener('fullscreenchange', updateFullscreen);
    document.addEventListener('webkitfullscreenchange', updateFullscreen);
    playerElement.addEventListener('webkitfullscreenerror', useViewport);
    return () => {
      document.removeEventListener('fullscreenchange', updateFullscreen);
      document.removeEventListener('webkitfullscreenchange', updateFullscreen);
      playerElement.removeEventListener('webkitfullscreenerror', useViewport);
    };
  }, [playerElement]);

  useEffect(() => {
    if (fullscreen !== 'viewport') return;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    const exit = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFullscreen('inline');
    };
    document.addEventListener('keydown', exit);
    return () => {
      root.style.overflow = previousOverflow;
      document.removeEventListener('keydown', exit);
    };
  }, [fullscreen]);

  const changeLevel = (levelId: number) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelId;
      setCurrentLevel(levelId);
      setShowSettings(false);
    }
  };

  const toggleFullscreen = async () => {
    if (!playerElement) return;
    setFullscreenError('');
    setShowSettings(false);
    if (fullscreen === 'viewport') {
      setFullscreen('inline');
      return;
    }
    if (fullscreenElement() === playerElement) {
      try {
        if (document.exitFullscreen) await document.exitFullscreen();
        else (document as WebKitDocument).webkitExitFullscreen?.();
      } catch {
        setFullscreenError('Press Esc to exit fullscreen.');
      }
      return;
    }
    // Keep the video and its danmaku in the same container, even in embedded browsers.
    const player = playerElement as HTMLDivElement & { webkitRequestFullscreen?: () => void };
    try {
      if (player.requestFullscreen) await player.requestFullscreen();
      else if (player.webkitRequestFullscreen) player.webkitRequestFullscreen();
      else setFullscreen('viewport');
    } catch {
      setFullscreen('viewport');
    }
  };

  return (
    <div>
      <div
        ref={setPlayerElement}
        data-testid="video-container"
        data-fullscreen={fullscreen}
        role="region"
        aria-label="Video player"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key.toLowerCase() === 'f' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            void toggleFullscreen();
          }
        }}
        className={`overflow-hidden bg-black shadow-2xl ${
          fullscreen === 'viewport' ? 'fixed inset-0 z-[100] h-dvh w-full' :
          fullscreen === 'native' ? 'relative h-full w-full' : 'relative w-full aspect-video rounded-xl'
        }`}
      >
        <video
          ref={videoRef}
          poster={poster}
          autoPlay={autoPlay}
          onEnded={onEnded}
          controls
          className="block w-full h-full object-contain"
          playsInline
        />

        <div className="absolute top-2 right-2 z-30 flex items-center gap-2 sm:top-4 sm:right-4">
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-white/20 bg-black/60 px-3 text-xs font-semibold text-white backdrop-blur-sm hover:bg-black/85"
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            aria-keyshortcuts="F"
            title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          >
            {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
            <span className="hidden sm:inline">{isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}</span>
          </button>

          {levels.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setShowSettings(!showSettings)}
                className="p-2 bg-black/50 hover:bg-black/80 text-white rounded-full transition-all border border-white/10 backdrop-blur-sm"
                aria-label="Video quality"
                aria-expanded={showSettings}
              >
                <Settings size={18} className={showSettings ? 'rotate-90 transition-transform' : 'transition-transform'} />
              </button>

              {showSettings && (
                <div className="absolute right-0 mt-2 w-32 bg-onyx/95 border border-white/10 rounded-xl overflow-hidden shadow-2xl backdrop-blur-md">
                  <div className="px-3 py-2 border-b border-white/5 text-[9px] font-black uppercase tracking-widest text-slate-500">
                    Quality
                  </div>
                  <button
                    onClick={() => changeLevel(-1)}
                    className={`w-full text-left px-3 py-2 text-xs font-bold transition-colors ${currentLevel === -1 ? 'bg-record text-white' : 'text-slate-300 hover:bg-white/5'}`}
                  >
                    Auto
                  </button>
                  {levels.map((level) => (
                    <button
                      key={level.id}
                      onClick={() => changeLevel(level.id)}
                      className={`w-full text-left px-3 py-2 text-xs font-bold transition-colors ${currentLevel === level.id ? 'bg-record text-white' : 'text-slate-300 hover:bg-white/5'}`}
                    >
                      {level.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {fullscreenError && <p role="alert" className="absolute bottom-14 left-1/2 z-40 -translate-x-1/2 rounded bg-black/80 px-3 py-2 text-xs text-rose-400">{fullscreenError}</p>}
      </div>

      <Danmaku
        key={videoId}
        draftRef={draftRef}
        videoId={videoId}
        user={user}
        videoRef={videoRef}
        overlayWidth={playerSize.width}
        overlayHeight={playerSize.height}
        overlayHost={playerElement}
      />
    </div>
  );
};

export default VideoPlayer;

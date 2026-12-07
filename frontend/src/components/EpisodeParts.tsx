import { Link } from 'react-router-dom';
import { ListVideo, Play } from 'lucide-react';

export interface Episode {
  id: string;
  title: string;
  parts: { id: string; title: string; duration: number; thumbnailPath: string | null }[];
}

interface Props {
  episode: Episode;
  currentId: string;
  autoNext: boolean;
  onAutoNext: (enabled: boolean) => void;
}

export default function EpisodeParts({ episode, currentId, autoNext, onAutoNext }: Props) {
  const index = episode.parts.findIndex(part => part.id === currentId);
  return (
    <nav aria-label="Episode parts" className="mt-4 rounded-2xl border border-white/10 bg-white/[0.035] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <ListVideo className="shrink-0 text-rose-400" size={18} />
          <h2 className="truncate font-bold">{episode.title}</h2>
          <span className="shrink-0 text-xs tabular-nums text-slate-400">{index + 1} / {episode.parts.length}</span>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={autoNext} onChange={e => onAutoNext(e.target.checked)} className="size-4 accent-rose-600" />
          Auto-play next
        </label>
      </div>
      <ol className="grid max-h-64 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
        {episode.parts.map((part, i) => {
          const active = currentId === part.id;
          const seconds = Math.floor(part.duration);
          return (
            <li key={part.id} className="min-w-0">
              <Link to={`/video/${part.id}`} state={{ playPart: true }}
                aria-current={active ? 'page' : undefined}
                onClick={e => { if (active) e.preventDefault(); }}
                className={`flex items-center gap-3 rounded-xl border p-2 transition-colors ${active
                  ? 'border-rose-500/60 bg-record/15' : 'border-transparent bg-white/5 hover:bg-white/10'}`}>
                <div className="relative aspect-video w-20 shrink-0 overflow-hidden rounded-lg bg-black">
                  {part.thumbnailPath && <img src={`/vault${part.thumbnailPath}`} alt="" loading="lazy" className="h-full w-full object-cover" />}
                  <span className="absolute bottom-0 right-0 rounded-tl bg-black/80 px-1 text-[10px] tabular-nums">
                    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
                  </span>
                </div>
                <div className="min-w-0">
                  <div className={`flex items-center gap-1 text-[11px] font-bold ${active ? 'text-rose-300' : 'text-slate-400'}`}>
                    {active && <Play size={10} fill="currentColor" />} P{i + 1}{i === 0 && ' · Main'}
                  </div>
                  <div className="truncate text-sm font-semibold" title={part.title}>{part.title}</div>
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

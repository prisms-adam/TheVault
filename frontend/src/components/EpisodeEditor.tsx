import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ListVideo, Unlink, X } from 'lucide-react';
import { isAxiosError } from 'axios';
import api from '../lib/api';

export interface AdminVideo {
  id: string;
  title: string;
  status: string;
  episodeId: string | null;
  partOrder: number;
  tags: string;
  description: string | null;
  isFeatured: boolean;
  isNew: boolean;
  createdAt: string;
}

interface Props {
  main: AdminVideo;
  videos: AdminVideo[];
  onClose: () => void;
  onSaved: () => void;
}

export default function EpisodeEditor({ main, videos, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [original] = useState(() => videos.filter(v => v.episodeId === main.id)
    .sort((a, b) => a.partOrder - b.partOrder));
  const [parts, setParts] = useState(original);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const roots = new Set(videos.map(v => v.episodeId));
  const selected = new Set(parts.map(v => v.id));
  const available = videos.filter(v => v.id !== main.id && !selected.has(v.id) &&
    !roots.has(v.id) && (!v.episodeId || v.episodeId === main.id));
  const removed = original.filter(v => !selected.has(v.id));

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  function move(index: number, offset: number) {
    const ordered = [...parts];
    ordered.splice(index + offset, 0, ...ordered.splice(index, 1));
    setParts(ordered);
  }

  async function save() {
    setPending(true);
    setError('');
    try {
      await api.put(`/admin/videos/${main.id}/parts`, {
        previousPartIds: original.map(v => v.id),
        partIds: parts.map(v => v.id),
      });
      onSaved();
    } catch (err) {
      setError(isAxiosError(err) && err.response?.data?.error || 'Could not save these parts. Try again.');
      setPending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="episode-editor-title" onCancel={event => {
      event.preventDefault();
      if (!pending) onClose();
    }} className="m-auto max-h-[90dvh] w-[min(94vw,38rem)] overflow-y-auto rounded-2xl border border-white/15 bg-[#141416] p-5 text-white shadow-2xl backdrop:bg-black/75 sm:p-7">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="episode-editor-title" className="flex items-center gap-2 text-xl font-bold"><ListVideo className="text-rose-400" /> Episode parts</h2>
        <button type="button" onClick={onClose} disabled={pending} aria-label="Close episode editor" className="p-2 text-slate-400 hover:text-white"><X size={18} /></button>
      </div>
      <p className="mb-5 text-sm text-slate-400">The archive shows the main video once. Each part keeps its own link, comments and danmaku.</p>
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        <div className="rounded-xl border border-rose-500/30 bg-record/15 p-3">
          <div className="text-xs font-bold text-rose-300">P1 · Main · {main.status}</div>
          <div className="mt-1 break-words text-sm font-bold">{main.title}</div>
        </div>
        <ol className="space-y-2">
          {parts.map((part, index) => (
            <li key={part.id} className="flex items-center gap-1 rounded-xl bg-white/5 p-3">
              <div className="mr-auto min-w-0">
                <div className="text-xs text-slate-400">P{index + 2} · {part.status}</div>
                <div className="mt-1 break-words text-sm">{part.title}</div>
              </div>
              <button type="button" onClick={() => move(index, -1)} disabled={!index} aria-label={`Move ${part.title} up`} className="p-2 hover:text-rose-300 disabled:opacity-25"><ArrowUp size={16} /></button>
              <button type="button" onClick={() => move(index, 1)} disabled={index === parts.length - 1} aria-label={`Move ${part.title} down`} className="p-2 hover:text-rose-300 disabled:opacity-25"><ArrowDown size={16} /></button>
              <button type="button" onClick={() => setParts(parts.filter(p => p.id !== part.id))} aria-label={`Detach ${part.title}`} title="Detach without deleting" className="p-2 text-rose-300"><Unlink size={16} /></button>
            </li>
          ))}
        </ol>
        <label className="block text-xs font-bold text-slate-300">
          Add an existing video
          <select value="" disabled={!available.length} onChange={e => {
            const next = available.find(v => v.id === e.target.value);
            if (next) setParts([...parts, next]);
          }} className="mt-2 w-full rounded-xl border border-white/15 bg-onyx px-3 py-3 text-sm font-normal">
            <option value="" disabled>{available.length ? 'Select a standalone video…' : 'No standalone videos available'}</option>
            {available.map(v => <option key={v.id} value={v.id}>{v.title} · {v.status}</option>)}
          </select>
        </label>
        <p className="text-xs leading-relaxed text-slate-400">Only public parts of a public episode appear to viewers. To upload another part, select this episode in Queue Monitor.</p>
        {removed.length > 0 && <p className="text-sm text-amber-300">Detaching {removed.length} video(s). Public videos will appear separately in the archive. No files will be deleted.</p>}
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
        <div className="flex justify-end gap-3 pt-3">
          <button onClick={onClose} type="button" className="px-4 py-2 text-sm text-slate-300">Cancel</button>
          <button onClick={() => void save()} type="button" className="rounded-xl bg-record px-5 py-3 text-sm font-bold hover:bg-rose-600">{pending ? 'Saving…' : 'Save parts'}</button>
        </div>
      </fieldset>
    </dialog>
  );
}

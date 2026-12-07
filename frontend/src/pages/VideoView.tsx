import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { isAxiosError } from 'axios';
import api from '../lib/api';
import VideoPlayer from '../components/VideoPlayer';
import EmojiPicker, { Theme } from 'emoji-picker-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MessageSquare, Pin, Trash2, Send, Smile, Plus, ThumbsUp, ThumbsDown, Eye, Hash } from 'lucide-react';
import AuthorIdentity from '../components/AuthorIdentity';
import { canModerate, type ContentAuthor, type UserIdentity } from '../lib/user';
import EpisodeParts, { type Episode } from '../components/EpisodeParts';

interface VideoComment {
  id: string;
  text: string;
  createdAt: string;
  isPinned: boolean;
  user: ContentAuthor;
  userId: string;
}

interface Video {
  id: string;
  title: string;
  description: string;
  hlsPath: string;
  thumbnailPath: string;
  tags: string;
  views: number;
  likes: number;
  episode: Episode | null;
  comments: VideoComment[];
  reactions: { id: string, emoji: string, userId: string }[];
  votes: { userId: string, value: number }[];
}

const VideoView = () => {
  const { id } = useParams();
  const [autoNext, setAutoNext] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const commentDraft = useRef<HTMLInputElement>(null);
  const danmakuDraft = useRef<HTMLInputElement>(null);
  const [video, setVideo] = useState<Video | null>(null);
  const [unavailable, setUnavailable] = useState<string>();
  const [user, setUser] = useState<UserIdentity | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get<Video>(`/videos/${id}`, { signal }).then(({ data }) => {
      setVideo(data);
      setUnavailable(undefined);
      window.scrollTo(0, 0);
    }).catch(() => { if (!signal.aborted) setUnavailable(id); });
    api.get('/auth/me', { signal }).then(res => setUser(res.data.user))
      .catch(() => { if (!signal.aborted) setUser(null); });
    return () => controller.abort();
  }, [id]);

  if (unavailable === id) return <p role="alert">This video is unavailable. <Link className="underline" to="/">Back to archive</Link></p>;
  if (!video) return <div role="status" className="flex h-[50vh] items-center justify-center text-slate-400">Loading video…</div>;
  const parts = video.episode?.parts ?? [];
  const nextPart = parts[parts.findIndex(part => part.id === video.id) + 1];

  return (
    <div className="mx-auto max-w-5xl" aria-busy={video.id !== id} inert={video.id !== id}>
      <VideoPlayer
        src={`/vault${video.hlsPath}`}
        poster={`/vault${video.thumbnailPath}`}
        videoId={video.id}
        user={user}
        draftRef={danmakuDraft}
        autoPlay={location.state?.playPart === true}
        onEnded={() => {
          if (commentDraft.current?.value.trim() || danmakuDraft.current?.value.trim()) return;
          if (autoNext && nextPart && id === video.id) navigate(`/video/${nextPart.id}`, { state: { playPart: true } });
        }}
      />
      {video.episode && <EpisodeParts episode={video.episode} currentId={video.id} autoNext={autoNext} onAutoNext={setAutoNext} />}
      <Engagement key={video.id} initial={video} user={user} draftRef={commentDraft} />
    </div>
  );
};

function Engagement({ initial, user, draftRef }: {
  initial: Video; user: UserIdentity | null; draftRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [video, setVideo] = useState(initial);
  const { id } = video;
  const [commentText, setCommentText] = useState('');
  const [commentError, setCommentError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPicker, setShowPicker] = useState(false);

  const addReaction = async (emoji: string) => {
    if (!user) return;
    const res = await api.post(`/reactions/${id}`, { emoji });
    setShowPicker(false);
    setVideo(current => ({ ...current, reactions: res.status === 201
      ? [...current.reactions, res.data]
      : current.reactions.filter(r => r.userId !== user.id || r.emoji !== emoji) }));
  };

  const addVote = async (value: number) => {
    if (!user) return alert('Please login to vote');
    const { data } = await api.post(`/votes/${id}`, { value });
    setVideo(current => {
      const votes = current.votes.filter(v => v.userId !== user.id);
      if (myVote !== value) votes.push({ value, userId: user.id });
      return { ...current, likes: data.likes, votes };
    });
  };

  const addComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim() || submitting) return;
    setSubmitting(true);
    setCommentError('');
    try {
      const { data } = await api.post<VideoComment>(`/comments/${id}`, { text: commentText });
      setVideo(current => current && ({ ...current, comments: [data, ...current.comments] }));
      setCommentText('');
    } catch (error) {
      setCommentError(isAxiosError(error) && error.response?.data?.error || 'Could not send your comment.');
    } finally {
      setSubmitting(false);
    }
  };

  const deleteComment = async (commentId: string) => {
    try {
      await api.delete(`/comments/${commentId}`);
      setVideo(current => current && ({ ...current, comments: current.comments.filter(c => c.id !== commentId) }));
    } catch { setCommentError('Could not delete this comment. Refresh and try again.'); }
  };

  const pinComment = async (commentId: string) => {
    try {
      const { data } = await api.patch(`/comments/${commentId}/pin`);
      setVideo(current => current && ({ ...current, comments: current.comments.map(c =>
        c.id === commentId ? { ...c, isPinned: data.isPinned } : c) }));
    } catch { setCommentError('Could not pin this comment. Refresh and try again.'); }
  };

  const reactionGroups = video.reactions.reduce<Record<string, { count: number; me: boolean }>>((acc, r) => {
    if (!acc[r.emoji]) acc[r.emoji] = { count: 0, me: false };
    acc[r.emoji].count += 1;
    if (user && r.userId === user.id) acc[r.emoji].me = true;
    return acc;
  }, Object.create(null));

  const myVote = video.votes?.find(v => v.userId === user?.id)?.value;

  const sortedComments = [...video.comments].sort((a, b) =>
    Number(b.isPinned) - Number(a.isPinned) || Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return (
    <div className="flex flex-col gap-8 max-w-5xl mx-auto">
      <div className="w-full">
        {/* Engagement Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <button 
                onClick={() => user ? setShowPicker(!showPicker) : alert('Please login to react')}
                className="p-2 glass rounded-full hover:bg-white/10 transition-all text-slate-400 hover:text-white flex items-center gap-1 group"
              >
                <Smile size={20} className="group-hover:scale-110 transition-transform" />
                <Plus size={12} />
              </button>
              
              {showPicker && user && (
                <div className="absolute top-full left-0 mt-2 z-50">
                  <div className="fixed inset-0" onClick={() => setShowPicker(false)} />
                  <div className="relative shadow-2xl border border-white/10 rounded-2xl overflow-hidden">
                    <EmojiPicker 
                      theme={Theme.DARK}
                      onEmojiClick={(emojiData) => addReaction(emojiData.emoji)}
                      lazyLoadEmojis={true}
                    />
                  </div>
                </div>
              )}
            </div>

            {Object.entries(reactionGroups).map(([emoji, data]) => (
              <button
                key={emoji}
                onClick={() => user ? addReaction(emoji) : alert('Please login to react')}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full border transition-all ${
                  data.me 
                    ? 'bg-record/20 border-record/40 text-record shadow-[0_0_10px_rgba(190,18,60,0.2)]' 
                    : 'bg-white/5 border-white/10 text-slate-400 hover:border-white/20'
                }`}
              >
                <span className="text-lg">{emoji}</span>
                <span className="text-xs font-black">{data.count}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 glass p-1 rounded-full border border-white/5">
            <button 
              onClick={() => addVote(1)}
              className={`p-2.5 rounded-full transition-all flex items-center gap-2 ${myVote === 1 ? 'bg-record text-white shadow-lg' : 'hover:bg-white/5 text-slate-400'}`}
            >
              <ThumbsUp size={18} />
              <span className="text-xs font-black">{video.likes}</span>
            </button>
            <div className="w-px h-4 bg-white/10" />
            <button 
              onClick={() => addVote(-1)}
              className={`p-2.5 rounded-full transition-all ${myVote === -1 ? 'bg-record text-white shadow-lg' : 'hover:bg-white/5 text-slate-400'}`}
            >
              <ThumbsDown size={18} />
            </button>
          </div>
        </div>

        <div className="mt-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-4">
            <div>
              <h1 className="text-4xl font-black uppercase tracking-tighter italic">{video.title}</h1>
              <div className="flex items-center gap-4 text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mt-2">
                <span className="flex items-center gap-1.5 text-record"><Eye size={12} /> {video.views} Views</span>
                {video.tags && video.tags.split(',').map(tag => (
                  <span key={tag} className="flex items-center gap-1 bg-white/5 px-2 py-0.5 rounded text-slate-400">
                    <Hash size={10} /> {tag.trim()}
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="text-slate-400 text-lg leading-relaxed glass p-6 rounded-2xl prose prose-invert max-w-none">
            {video.description ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {video.description}
              </ReactMarkdown>
            ) : (
              "No session metadata provided."
            )}
          </div>
        </div>
      </div>

      {/* Comments Feed */}
      <div className="glass rounded-2xl p-6 flex flex-col">
        <h3 className="font-black text-[10px] uppercase tracking-widest text-slate-500 mb-6 flex items-center gap-2">
          <MessageSquare size={12} /> COMMENTS
        </h3>
        
        <div className="space-y-4 mb-6">
          {sortedComments.map((c) => (
            <div key={c.id} className={`p-4 rounded-xl border ${c.isPinned ? 'bg-record/10 border-record/30' : 'bg-white/5 border-white/5'}`}>
              <div className="flex justify-between items-start mb-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1 text-[10px] font-black uppercase tracking-widest text-slate-400">
                  <AuthorIdentity author={c.user} />
                  {c.isPinned && <Pin size={10} className="text-record" aria-label="Pinned comment" />}
                </div>
                <div className="flex gap-2">
                  {canModerate(user) && <button aria-label={c.isPinned ? 'Unpin comment' : 'Pin comment'} onClick={() => pinComment(c.id)} className="p-1 text-slate-400 hover:text-record"><Pin size={15} /></button>}
                  {(canModerate(user) || user?.id === c.userId) && <button aria-label="Delete comment" onClick={() => deleteComment(c.id)} className="p-1 text-slate-400 hover:text-record"><Trash2 size={15} /></button>}
                </div>
              </div>
              <p className="text-sm text-slate-200 [overflow-wrap:anywhere]">{c.text}</p>
            </div>
          ))}
        </div>

        <form onSubmit={addComment} className="relative">
          <input 
            value={commentText}
            ref={draftRef}
            onChange={(e) => { setCommentText(e.target.value); setCommentError(''); }}
            disabled={!user || submitting}
            placeholder={user ? "Submit comment..." : "Login to comment..."}
            className="w-full bg-onyx/50 border border-white/10 rounded-xl px-4 py-4 text-sm outline-none focus:border-record transition-all pr-12 disabled:opacity-50"
          />
          <button type="submit" aria-label="Send comment" disabled={!user || submitting} className="absolute right-3 top-1/2 -translate-y-1/2 text-record hover:text-white transition-colors disabled:opacity-50">
            <Send size={18} />
          </button>
        </form>
        {commentError && <p className="mt-2 text-sm text-rose-300" role="alert">{commentError}</p>}
      </div>
    </div>
  );
};

export default VideoView;

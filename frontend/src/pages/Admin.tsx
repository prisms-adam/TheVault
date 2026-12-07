import { useCallback, useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { Navigate } from 'react-router-dom';
import api from '../lib/api';
import { Upload, Loader2, Trash2, Pin, User as UserIcon, Hash, Plus, RotateCcw, Sparkles, CheckCircle2, Circle } from 'lucide-react';
import AuthorIdentity from '../components/AuthorIdentity';
import EpisodeEditor, { type AdminVideo } from '../components/EpisodeEditor';
import { canModerate, getUserDisplayName, type ContentAuthor, type UserIdentity } from '../lib/user';
import { formatDanmakuTime } from '../lib/danmaku';

interface AdminUser extends UserIdentity {
  createdAt: string;
}

interface AdminComment {
  id: string;
  text: string;
  user: ContentAuthor;
  video: { title: string };
  isPinned: boolean;
}

interface AdminDanmaku extends Omit<AdminComment, 'isPinned'> {
  time: number;
  mode: string;
}

interface Category { id: string; name: string; tagQuery: string; order: number }
interface BugReport {
  id: string;
  title: string;
  description: string | null;
  status: 'OPEN' | 'CLOSED';
  createdAt: string;
  fixedByUser: ContentAuthor | null;
  fixedAt: string | null;
}

const tabs = [
  { id: 'upload', label: 'Queue Monitor' },
  { id: 'videos', label: 'Videos' },
  { id: 'categories', label: 'Categories' },
  { id: 'users', label: 'Users' },
  { id: 'comments', label: 'Comments' },
  { id: 'danmaku', label: 'Danmaku' },
  { id: 'bugs', label: 'Bug List' },
] as const;

type Tab = typeof tabs[number]['id'];
const roleLabels = { user: 'User', moderator: 'Moderator', admin: 'Admin' };

function roleOf(user: UserIdentity) {
  return user.isAdmin ? 'admin' : user.isModerator ? 'moderator' : 'user';
}

function reportError(error: unknown, fallback: string) {
  alert(isAxiosError(error) && error.response?.data?.error || fallback);
}

const Admin = () => {
  const [viewer, setViewer] = useState<UserIdentity | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    const checkAccess = async () => {
      try {
        const { data } = await api.get('/auth/me');
        if (active) setViewer(data.user);
      } catch (error) {
        if (!active) return;
        const status = isAxiosError(error) ? error.response?.status : undefined;
        if (status === 401 || status === 403) setViewer(null);
        // Preserve a pending upload if an access refresh briefly loses connectivity.
        else setViewer(previous => previous ?? null);
      }
    };
    void checkAccess();
    const timer = setInterval(checkAccess, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  if (viewer === undefined) return <p role="status">Checking access…</p>;
  if (!viewer || !canModerate(viewer)) return <Navigate to="/" replace />;
  return <Console key={viewer.id + roleOf(viewer)} viewer={viewer} />;
};

const Console = ({ viewer }: { viewer: UserIdentity }) => {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<'idle' | 'uploading' | 'success' | 'error'>('idle');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  
  const [videos, setVideos] = useState<AdminVideo[]>([]);
  const [uploadEpisode, setUploadEpisode] = useState('');
  const [editingEpisode, setEditingEpisode] = useState<AdminVideo | null>(null);
  const roots = videos.filter(video => !video.episodeId);
  const mains = new Map(roots.map(video => [video.id, video]));
  const partCounts = new Map<string, number>();
  for (const { episodeId } of videos) {
    if (episodeId) partCounts.set(episodeId, (partCounts.get(episodeId) || 0) + 1);
  }
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [comments, setComments] = useState<AdminComment[]>([]);
  const [danmaku, setDanmaku] = useState<AdminDanmaku[]>([]);
  const [loadError, setLoadError] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [queue, setQueue] = useState<{ stats: Record<string, number> } | null>(null);
  const [bugs, setBugs] = useState<BugReport[]>([]);
  const [tab, setTab] = useState<Tab>(viewer.isAdmin ? 'upload' : 'comments');
  
  // Video editing state
  const [editingVideo, setEditingVideo] = useState<string | null>(null);
  const [editData, setEditData] = useState({ title: '', description: '', tags: '' });

  const fetchData = useCallback(async (signal?: AbortSignal) => {
    try {
      if (tab === 'comments' || tab === 'danmaku') {
        const { data } = await api.get(`/admin/${tab}`, { signal });
        if (tab === 'comments') setComments(data);
        else setDanmaku(data);
        setLoadError('');
        return;
      }
      if (!viewer.isAdmin) return;
      const [vRes, uRes, qRes, catRes, bugsRes] = await Promise.all([
        api.get('/admin/videos', { signal }),
        api.get('/admin/users', { signal }),
        api.get('/admin/queue', { signal }),
        api.get('/admin/categories', { signal }),
        api.get('/admin/bugs', { signal })
      ]);
      setVideos(vRes.data);
      setUsers(uRes.data);
      setQueue(qRes.data);
      setCategories(catRes.data);
      setBugs(bugsRes.data);
      setLoadError('');
    } catch {
      if (!signal?.aborted) setLoadError('Could not refresh this page. Retrying in 10 seconds.');
    }
  }, [tab, viewer.isAdmin]);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void fetchData(controller.signal);
    refresh();
    const interval = setInterval(refresh, 10000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [fetchData]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;

    setError(null);
    const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024; // 5GB
    if (file.size > MAX_FILE_SIZE) {
      setError(`File is too large (${(file.size / (1024 * 1024 * 1024)).toFixed(2)}GB). Max limit is 5GB.`);
      return;
    }

    setStatus('uploading');
    setUploadProgress(0);
    const formData = new FormData();
    formData.append('video', file);
    formData.append('title', title);
    formData.append('description', description);
    if (uploadEpisode) formData.append('episodeId', uploadEpisode);

    try {
      await api.post('/videos/upload', formData, {
        onUploadProgress: (progressEvent) => {
          const progress = progressEvent.total
            ? Math.round((progressEvent.loaded * 100) / progressEvent.total)
            : 0;
          setUploadProgress(progress);
        },
      });
      setStatus('success');
      setUploadProgress(100);
      setFile(null);
      setTitle('');
      setDescription('');
      setUploadEpisode('');
      fetchData();
    } catch (err) {
      setError(isAxiosError(err) && err.response?.data?.error || 'Upload failed. Please try again.');
      setStatus('error');
    }
  };

  const updateVideo = async (id: string, data: Partial<AdminVideo>) => {
    await api.patch(`/admin/videos/${id}`, data);
    fetchData();
  };

  const moderate = async (item: AdminComment | AdminDanmaku, action: 'pin' | 'delete') => {
    const kind = 'time' in item ? 'danmaku' : 'comments';
    try {
      if (action === 'pin') await api.patch(`/comments/${item.id}/pin`);
      else {
        if (!window.confirm(`Delete this ${kind === 'danmaku' ? 'danmaku' : 'comment'} by ${getUserDisplayName(item.user)}?`)) return;
        await api.delete(`/${kind}/${item.id}`);
      }
      await fetchData();
    } catch (error) {
      reportError(error, 'Could not update this message.');
    }
  };

  const retryVideo = async (id: string) => {
    try {
      await api.post(`/admin/videos/${id}/retry`);
      fetchData();
    } catch (err) {
      reportError(err, 'Failed to retry transcoding');
    }
  };

  const [editingUser, setEditingUser] = useState<string | null>(null);
  const [userEditData, setUserEditData] = useState({ username: '' });
  const [resetPasswordUser, setResetPasswordUser] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const startEditingUser = (user: AdminUser) => {
    if (user.isSchoolAccount) return;
    setEditingUser(user.id);
    setUserEditData({ username: user.username });
  };

  const saveUserEdit = async (id: string) => {
    await api.patch(`/admin/users/${id}`, userEditData);
    setEditingUser(null);
    fetchData();
  };

  const resetPassword = async (id: string) => {
    if (!newPassword) return;
    await api.patch(`/admin/users/${id}/password`, { password: newPassword });
    setResetPasswordUser(null);
    setNewPassword('');
    alert("Password updated successfully.");
  };

  const deleteUser = async (id: string) => {
    if (window.confirm("CRITICAL: Delete this user and all their data permanently?")) {
      try {
        await api.delete(`/admin/users/${id}`);
        fetchData();
      } catch (err) {
        reportError(err, 'Failed to delete user');
      }
    }
  };

  const changeRole = async (user: AdminUser, role: keyof typeof roleLabels) => {
    const current = roleOf(user);
    if (user.id === viewer.id || role === current) return;
    const target = user.email || user.username;
    if (!window.confirm(`Change ${target} from ${roleLabels[current]} to ${roleLabels[role]}?`)) return;
    try {
      const { data } = await api.patch(`/admin/users/${user.id}`, { role });
      setUsers(list => list.map(item => item.id === user.id ? { ...item, ...data } : item));
    } catch (error) {
      reportError(error, 'Could not change this role.');
    }
  };

  // Category Management State
  const [newCat, setNewCat] = useState({ name: '', tagQuery: '', order: 0 });
  const [editingCat, setEditingCat] = useState<string | null>(null);

  const addCategory = async () => {
    if (!newCat.name || !newCat.tagQuery) return;
    await api.post('/admin/categories', newCat);
    setNewCat({ name: '', tagQuery: '', order: 0 });
    fetchData();
  };

  const deleteCategory = async (id: string) => {
    await api.delete(`/admin/categories/${id}`);
    fetchData();
  };

  const saveCatEdit = async (id: string, data: Partial<Category>) => {
    await api.patch(`/admin/categories/${id}`, data);
    setEditingCat(null);
    fetchData();
  };

  const startEditing = (video: AdminVideo) => {
    setEditingVideo(video.id);
    setEditData({ 
      title: video.title, 
      description: video.description || '',
      tags: video.tags || ''
    });
  };

  const deleteVideo = async (id: string) => {
    if (window.confirm("CRITICAL: This will permanently purge the video asset and all associated data. Proceed?")) {
      try {
        await api.delete(`/admin/videos/${id}`);
        fetchData();
      } catch (err) {
        reportError(err, 'Could not delete this video.');
      }
    }
  };

  const saveEdit = async (id: string) => {
    await api.patch(`/admin/videos/${id}`, editData);
    setEditingVideo(null);
    fetchData();
  };

  // Bug Report Management
  const [newBugTitle, setNewBugTitle] = useState('');
  const [newBugDesc, setNewBugDesc] = useState('');
  const [showClosedBugs, setShowClosedBugs] = useState(false);

  const addBug = async () => {
    if (!newBugTitle.trim()) return;
    await api.post('/admin/bugs', { title: newBugTitle, description: newBugDesc });
    setNewBugTitle('');
    setNewBugDesc('');
    fetchData();
  };

  const toggleBugStatus = async (bug: BugReport) => {
    const newStatus = bug.status === 'OPEN' ? 'CLOSED' : 'OPEN';
    await api.patch(`/admin/bugs/${bug.id}`, { status: newStatus });
    fetchData();
  };

  const deleteBug = async (id: string) => {
    if (window.confirm('Delete this bug report?')) {
      await api.delete(`/admin/bugs/${id}`);
      fetchData();
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-12">
      <header className="flex flex-col gap-6">
        <div>
          <h1 className="text-4xl sm:text-5xl font-black uppercase tracking-tighter mb-2 italic">{viewer.isAdmin ? 'Admin Console' : 'Moderation'}</h1>
          <p className="text-slate-500 uppercase text-[10px] font-black tracking-[0.3em] ml-1">{viewer.isAdmin ? 'Master Control & Video Ingestion' : 'Comments & Danmaku'}</p>
        </div>
        <div className="flex flex-wrap gap-2 glass p-1 rounded-xl self-start">
          {tabs.filter(t => viewer.isAdmin || t.id === 'comments' || t.id === 'danmaku').map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-pressed={tab === t.id}
              className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${
                tab === t.id ? 'bg-record text-white shadow-lg' : 'hover:bg-white/5 text-slate-400'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>
      {loadError && <p role="alert" className="text-rose-400">{loadError}</p>}

      {tab === 'upload' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12">
          <section className="glass rounded-3xl p-8 border-record/20 border">
            <h3 className="text-record font-black uppercase text-xs tracking-[0.2em] mb-8 flex items-center gap-2">
              <Upload size={14} /> Source Ingestion
            </h3>
            <form onSubmit={handleUpload} className="space-y-6">
              <label className="block min-w-0 text-[10px] font-black uppercase tracking-widest text-slate-400">
                Episode
                <select className="mt-2 block w-full rounded-xl border border-white/10 bg-onyx px-4 py-3 text-sm font-normal tracking-normal text-white" disabled={status === 'uploading'} value={uploadEpisode} onChange={e => setUploadEpisode(e.target.value)}>
                  <option value="">Standalone video or new main episode</option>
                  {roots.map(v => <option key={v.id} value={v.id}>Add part to {v.title}</option>)}
                </select>
                {uploadEpisode && <span className="mt-2 block text-xs font-normal normal-case tracking-normal">This upload will be the last part. Reorder it under Videos → Episode parts.</span>}
              </label>
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 ml-1">Archive Title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Studio Session #001" className="w-full bg-onyx/50 border border-white/10 rounded-xl px-4 py-3 text-sm focus:border-record transition-all outline-none" />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 ml-1">Metadata / Description</label>
                <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="Session details..." className="w-full bg-onyx/50 border border-white/10 rounded-xl px-4 py-3 text-sm focus:border-record transition-all outline-none resize-none" />
              </div>
              <div className="relative group">
                <input type="file" onChange={(e) => {
                  setFile(e.target.files?.[0] || null);
                  setError(null);
                }} className="absolute inset-0 opacity-0 cursor-pointer z-10" />
                <div className={`border-2 border-dashed rounded-2xl p-8 flex flex-col items-center justify-center transition-all bg-white/[0.02] ${error ? 'border-record/50 bg-record/5' : 'border-white/10 group-hover:border-record/30'}`}>
                  <Upload className={`${error ? 'text-record' : 'text-slate-600'} mb-4 group-hover:text-record transition-colors`} />
                  <span className={`text-xs font-black uppercase tracking-widest ${error ? 'text-record' : 'text-slate-400'}`}>
                    {file ? file.name : "Select High-Bitrate Master (Max 5GB)"}
                  </span>
                  {error && <span className="text-[10px] font-bold text-record mt-2 uppercase tracking-tighter">{error}</span>}
                </div>
              </div>
              <button 
                disabled={status === 'uploading' || !file} 
                className="w-full relative overflow-hidden bg-slate-800 disabled:cursor-not-allowed text-white font-black uppercase py-4 rounded-2xl transition-all flex items-center justify-center gap-3"
              >
                {status === 'uploading' && (
                  <div 
                    className="absolute inset-0 bg-record/40 transition-all duration-300" 
                    style={{ width: `${uploadProgress}%` }}
                  />
                )}
                
                <span className="relative z-10 flex items-center gap-3">
                  {status === 'uploading' ? (
                    <>
                      <Loader2 className="animate-spin" size={20} />
                      INGESTING {uploadProgress}%
                    </>
                  ) : status === 'success' ? (
                    "UPLOAD COMPLETE"
                  ) : (
                    "Initialize Upload"
                  )}
                </span>
              </button>
            </form>
          </section>

          <section className="space-y-8">
            <div className="glass rounded-3xl p-8">
              <h3 className="text-slate-400 font-black uppercase text-xs tracking-[0.2em] mb-6 italic">Queue Monitor</h3>
              <div className="space-y-6">
                <div className="flex justify-between text-[10px] font-black uppercase tracking-widest">
                  <span className="text-green-500">Active: {queue?.stats?.active || 0}</span>
                  <span className="text-slate-400">Waiting: {queue?.stats?.waiting || 0}</span>
                  <span className="text-record">Failed: {queue?.stats?.failed || 0}</span>
                </div>
                <div className="h-1.5 w-full bg-onyx rounded-full overflow-hidden">
                  <div className={`h-full bg-record ${(queue?.stats.active ?? 0) > 0 ? 'animate-pulse w-full' : 'w-0'}`} />
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {tab === 'videos' && (
        <div className="glass rounded-3xl overflow-x-auto border border-white/5">
          {editingEpisode && <EpisodeEditor main={editingEpisode} videos={videos} onClose={() => setEditingEpisode(null)}
            onSaved={() => { setEditingEpisode(null); void fetchData(); }} />}
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-white/5 text-[10px] font-black uppercase tracking-widest text-slate-500">
              <th className="p-6">Video Asset</th>
              <th className="p-6">Status</th>
              <th className="p-6">Tags</th>
              <th className="p-6 text-right">Actions</th>
              </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
              {videos.map(v => (
              <tr key={v.id} className="hover:bg-white/[0.02] transition-colors">
                <td className="p-6">
                  {editingVideo === v.id ? (
                    <div className="space-y-2">
                      <input 
                        value={editData.title}
                        onChange={(e) => setEditData({...editData, title: e.target.value})}
                        className="bg-onyx border border-record/30 rounded px-2 py-1 text-xs w-full outline-none"
                      />
                      <textarea 
                        value={editData.description}
                        onChange={(e) => setEditData({...editData, description: e.target.value})}
                        className="bg-onyx border border-record/30 rounded px-2 py-1 text-[10px] w-full h-12 outline-none"
                      />
                      <div className="flex gap-2">
                        <button onClick={() => saveEdit(v.id)} className="text-[9px] font-black uppercase text-green-500 hover:text-white transition-colors">Save</button>
                        <button onClick={() => setEditingVideo(null)} className="text-[9px] font-black uppercase text-slate-500 hover:text-white transition-colors">Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="font-bold text-sm">{v.title}</div>
                      <button type="button" className="mt-2 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs font-medium text-slate-300 hover:border-rose-400 hover:text-white"
                        onClick={() => setEditingEpisode(mains.get(v.episodeId || v.id) ?? null)}>
                        {v.episodeId ? `Part of ${mains.get(v.episodeId)?.title}` : `Episode parts${partCounts.has(v.id) ? ' · ' + (1 + partCounts.get(v.id)!) : ''}`}
                      </button>
                      <div className="text-[10px] text-slate-500 uppercase tracking-widest mt-1">{new Date(v.createdAt).toLocaleDateString()}</div>
                    </>
                  )}
                </td>
                <td className="p-6">
                  <button 
                    onClick={() => updateVideo(v.id, { status: v.status === 'PUBLIC' ? 'HIDDEN' : 'PUBLIC' })}
                    disabled={!['PUBLIC', 'HIDDEN'].includes(v.status)}
                    className={`text-[10px] font-black px-2 py-1 rounded uppercase transition-all ${v.status === 'PUBLIC' ? 'bg-green-500/20 text-green-500' : 'bg-record/20 text-record'}`}
                  >
                    {v.status}
                  </button>
                </td>
                <td className="p-6">
                  {editingVideo === v.id ? (
                    <input 
                      value={editData.tags}
                      onChange={(e) => setEditData({...editData, tags: e.target.value})}
                      placeholder="tag1, tag2"
                      className="bg-onyx border border-record/30 rounded px-2 py-1 text-[10px] w-full outline-none"
                    />
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {v.tags?.split(',').map((t: string) => t.trim() && (
                        <span key={t} className="text-[9px] bg-white/5 px-1.5 py-0.5 rounded text-slate-400 font-black uppercase">{t}</span>
                      ))}
                    </div>
                  )}
                </td>
                <td className="p-6 text-right space-x-2">
                  {(v.status === 'ERROR' || v.status === 'PROCESSING') && (
                    <button onClick={() => retryVideo(v.id)} title="Retry Transcoding" className="p-2 glass rounded-lg text-yellow-500 hover:text-white hover:bg-yellow-500/20 transition-all">
                      <RotateCcw size={14} />
                    </button>
                  )}
                  <button onClick={() => startEditing(v)} className="p-2 glass rounded-lg text-slate-400 hover:text-white">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-edit"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z"/></svg>
                  </button>
                  <button onClick={() => updateVideo(v.id, { isFeatured: !v.isFeatured })} className={`p-2 rounded-lg transition-all ${v.isFeatured ? 'bg-record text-white shadow-[0_0_10px_rgba(190,18,60,0.5)]' : 'glass text-slate-400'}`}>
                    <Pin size={14} />
                  </button>
                  <button onClick={() => updateVideo(v.id, { isNew: !v.isNew })} className={`p-2 rounded-lg transition-all ${v.isNew ? 'bg-yellow-500 text-black shadow-[0_0_10px_rgba(234,179,8,0.5)]' : 'glass text-slate-400'}`}>
                    <Sparkles size={14} />
                  </button>
                  <button onClick={() => deleteVideo(v.id)} aria-label={`Delete ${v.title}`} disabled={partCounts.has(v.id)} title={partCounts.has(v.id) ? 'Detach all parts first' : 'Delete video'} className="p-2 glass rounded-lg text-slate-400 hover:bg-record hover:text-white transition-all disabled:opacity-30 disabled:cursor-not-allowed">
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
              ))}
              </tbody>

          </table>
        </div>
      )}

      {tab === 'categories' && (
        <div className="space-y-8">
          <section className="glass rounded-3xl p-8 border border-white/5">
            <h3 className="text-slate-400 font-black uppercase text-xs tracking-[0.2em] mb-8 italic flex items-center gap-2">
              <Plus size={14} /> Create New Section
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <input value={newCat.name} onChange={e => setNewCat({...newCat, name: e.target.value})} placeholder="Section Name (e.g. Action News)" className="md:col-span-2 bg-onyx/50 border border-white/10 rounded-xl px-4 py-3 text-sm outline-none focus:border-record transition-all" />
              <input value={newCat.tagQuery} onChange={e => setNewCat({...newCat, tagQuery: e.target.value})} placeholder="Tag Filter (e.g. news)" className="bg-onyx/50 border border-white/10 rounded-xl px-4 py-3 text-sm outline-none focus:border-record transition-all" />
              <button onClick={addCategory} className="bg-record text-white font-black uppercase text-[10px] tracking-widest rounded-xl hover:shadow-[0_0_20px_rgba(190,18,60,0.3)] transition-all">Add Section</button>
            </div>
          </section>

          <div className="glass rounded-3xl overflow-hidden border border-white/5">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-white/5 text-[10px] font-black uppercase tracking-widest text-slate-500">
                  <th className="p-6">Section Name</th>
                  <th className="p-6">Tag Filter</th>
                  <th className="p-6">Display Order</th>
                  <th className="p-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {categories.map(cat => (
                  <tr key={cat.id} className="hover:bg-white/[0.02] transition-colors">
                    <td className="p-6">
                      {editingCat === cat.id ? (
                        <input value={cat.name} onChange={e => saveCatEdit(cat.id, { name: e.target.value })} className="bg-onyx border border-record/30 rounded px-2 py-1 text-xs outline-none" />
                      ) : (
                        <span className="font-bold">{cat.name}</span>
                      )}
                    </td>
                    <td className="p-6">
                      <span className="text-[10px] font-black uppercase text-slate-500 flex items-center gap-1"><Hash size={10} /> {cat.tagQuery}</span>
                    </td>
                    <td className="p-6">
                      <input type="number" value={cat.order} onChange={e => saveCatEdit(cat.id, { order: parseInt(e.target.value) })} className="bg-onyx border border-white/10 rounded px-2 py-1 text-xs w-16 outline-none" />
                    </td>
                    <td className="p-6 text-right space-x-2">
                      <button onClick={() => deleteCategory(cat.id)} className="p-2 glass rounded-lg text-slate-400 hover:bg-record hover:text-white transition-all">
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'users' && (
        <div className="glass rounded-3xl overflow-x-auto border border-white/5">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-white/5 text-[10px] font-black uppercase tracking-widest text-slate-500">
                <th className="p-6">Identity</th>
                <th className="p-6">Enrolled</th>
                <th className="p-6">Security</th>
                <th className="p-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {users.map(u => (
                <tr key={u.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="p-6">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 flex-shrink-0"><UserIcon size={16} /></div>
                      {editingUser === u.id && !u.isSchoolAccount ? (
                        <div className="flex gap-2">
                          <input 
                            value={userEditData.username}
                            onChange={(e) => setUserEditData({ username: e.target.value })}
                            className="bg-onyx border border-record/30 rounded px-2 py-1 text-xs outline-none"
                          />
                          <button onClick={() => saveUserEdit(u.id)} className="text-[10px] text-green-500 font-black">Save</button>
                          <button onClick={() => setEditingUser(null)} className="text-[10px] text-slate-500 font-black">Cancel</button>
                        </div>
                      ) : (
                        <AuthorIdentity author={u} className="flex-wrap font-bold" />
                      )}
                    </div>
                  </td>
                  <td className="p-6 text-xs text-slate-500">{new Date(u.createdAt).toLocaleDateString()}</td>
                  <td className="p-6">
                    {u.isSchoolAccount ? (
                      <span className="text-[10px] font-black uppercase tracking-widest text-sky-400">Managed by Google</span>
                    ) : resetPasswordUser === u.id ? (
                      <div className="flex gap-2">
                        <input 
                          type="password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="New Pwd"
                          className="bg-onyx border border-record/30 rounded px-2 py-1 text-[10px] w-24 outline-none"
                        />
                        <button onClick={() => resetPassword(u.id)} className="text-[10px] text-record font-black uppercase">Apply</button>
                        <button onClick={() => setResetPasswordUser(null)} className="text-[10px] text-slate-500 font-black uppercase">X</button>
                      </div>
                    ) : (
                      <button onClick={() => setResetPasswordUser(u.id)} className="text-[10px] font-black uppercase tracking-widest text-slate-500 hover:text-white transition-colors">Reset Key</button>
                    )}
                  </td>
                  <td className="p-6 text-right space-x-4 whitespace-nowrap">
                    {u.id === viewer.id ? (
                      <span className="text-sm font-bold text-slate-300">Admin (you)</span>
                    ) : (
                      <select
                        aria-label={`Role for ${u.email || u.username}`}
                        className="rounded-lg border border-white/15 bg-onyx px-3 py-2 text-xs font-bold"
                        value={roleOf(u)}
                        onChange={e => void changeRole(u, e.target.value as keyof typeof roleLabels)}
                      >
                        {Object.entries(roleLabels).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                    )}
                    {!u.isSchoolAccount && (
                      <button onClick={() => startEditingUser(u)} className="text-slate-500 hover:text-white transition-colors" aria-label={`Edit ${u.username}`}>
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-edit"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z"/></svg>
                      </button>
                    )}
                    {u.id !== viewer.id && (
                      <button aria-label={`Delete ${u.email || u.username}`} onClick={() => deleteUser(u.id)} className="text-slate-500 hover:text-record transition-colors">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'bugs' && (
        <div className="space-y-8">
          {/* Add New Bug */}
          <section className="glass rounded-3xl p-8 border border-white/5">
            <h3 className="text-slate-400 font-black uppercase text-xs tracking-[0.2em] mb-6 italic flex items-center gap-2">
              <Plus size={14} /> Report New Bug
            </h3>
            <div className="space-y-4">
              <input 
                value={newBugTitle}
                onChange={e => setNewBugTitle(e.target.value)}
                placeholder="Bug title (required)"
                className="w-full bg-onyx/50 border border-white/10 rounded-xl px-4 py-3 text-sm outline-none focus:border-record transition-all"
              />
              <textarea 
                value={newBugDesc}
                onChange={e => setNewBugDesc(e.target.value)}
                placeholder="Detailed description (optional)"
                rows={3}
                className="w-full bg-onyx/50 border border-white/10 rounded-xl px-4 py-3 text-sm outline-none focus:border-record transition-all resize-none"
              />
              <button 
                onClick={addBug}
                disabled={!newBugTitle.trim()}
                className="bg-record text-white font-black uppercase text-[10px] tracking-widest rounded-xl hover:shadow-[0_0_20px_rgba(190,18,60,0.3)] transition-all px-6 py-3 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Submit Bug Report
              </button>
            </div>
          </section>

          {/* Open Bugs */}
          <section className="glass rounded-3xl overflow-hidden border border-white/5">
            <div className="bg-record/10 p-6 border-b border-record/20">
              <h3 className="text-record font-black uppercase text-xs tracking-[0.2em] flex items-center gap-2">
                <Circle size={14} /> Open Bugs
              </h3>
            </div>
            <div className="divide-y divide-white/5">
              {bugs.filter(b => b.status === 'OPEN').length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-sm">No open bugs. Great job!</div>
              ) : (
                bugs.filter(b => b.status === 'OPEN').map(bug => (
                  <div key={bug.id} className="p-6 hover:bg-white/[0.02] transition-colors">
                    <div className="flex items-start gap-4">
                      <button 
                        onClick={() => toggleBugStatus(bug)}
                        className="mt-1 p-1.5 rounded-lg bg-green-500/20 text-green-500 hover:bg-green-500/30 transition-all flex-shrink-0"
                        title="Mark as fixed"
                      >
                        <CheckCircle2 size={18} />
                      </button>
                      <div className="flex-1">
                        <div className="flex items-center gap-3 mb-1">
                          <span className="font-bold text-sm">{bug.title}</span>
                          <span className="text-[9px] font-black uppercase bg-record/20 text-record px-1.5 py-0.5 rounded">OPEN</span>
                        </div>
                        {bug.description && (
                          <p className="text-xs text-slate-400 mt-1">{bug.description}</p>
                        )}
                        <div className="text-[9px] text-slate-600 uppercase mt-2">
                          Created: {new Date(bug.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <button 
                        onClick={() => deleteBug(bug.id)}
                        className="p-2 glass rounded-lg text-slate-500 hover:bg-record hover:text-white transition-all"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Closed Bugs */}
          <section className="glass rounded-3xl overflow-hidden border border-white/5">
            <button 
              onClick={() => setShowClosedBugs(!showClosedBugs)}
              className="w-full bg-white/5 p-6 flex items-center justify-between hover:bg-white/10 transition-colors"
            >
              <h3 className="text-slate-400 font-black uppercase text-xs tracking-[0.2em] flex items-center gap-2">
                <CheckCircle2 size={14} /> Closed Bugs ({bugs.filter(b => b.status === 'CLOSED').length})
              </h3>
              <span className="text-slate-500 text-xs">{showClosedBugs ? '▲' : '▼'}</span>
            </button>
            {showClosedBugs && (
              <div className="divide-y divide-white/5">
                {bugs.filter(b => b.status === 'CLOSED').length === 0 ? (
                  <div className="p-8 text-center text-slate-500 text-sm">No closed bugs yet.</div>
                ) : (
                  bugs.filter(b => b.status === 'CLOSED').map(bug => (
                    <div key={bug.id} className="p-6 hover:bg-white/[0.02] transition-colors opacity-75">
                      <div className="flex items-start gap-4">
                        <div className="mt-1 p-1.5 rounded-lg bg-green-500/20 text-green-500 flex-shrink-0">
                          <CheckCircle2 size={18} />
                        </div>
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-1">
                            <span className="font-bold text-sm text-slate-300 line-through">{bug.title}</span>
                            <span className="text-[9px] font-black uppercase bg-green-500/20 text-green-500 px-1.5 py-0.5 rounded">CLOSED</span>
                          </div>
                          {bug.description && (
                            <p className="text-xs text-slate-500 mt-1">{bug.description}</p>
                          )}
                          <div className="flex items-center gap-4 text-[9px] text-slate-600 uppercase mt-2">
                            <span>Fixed by: <span className="text-slate-400">{bug.fixedByUser?.username || 'Unknown'}</span></span>
                            <span>On: {bug.fixedAt ? new Date(bug.fixedAt).toLocaleString() : 'N/A'}</span>
                          </div>
                        </div>
                        <button 
                          onClick={() => deleteBug(bug.id)}
                          className="p-2 glass rounded-lg text-slate-500 hover:bg-record hover:text-white transition-all"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {(tab === 'comments' || tab === 'danmaku') && (
        <section className="glass divide-y divide-white/10 rounded-3xl border border-white/5">
          {(tab === 'comments' ? comments : danmaku).length === 0 && !loadError && (
            <p className="p-6 text-sm text-slate-400">No {tab} to review.</p>
          )}
          {(tab === 'comments' ? comments : danmaku).map(item => (
            <article key={item.id} className="flex items-start justify-between gap-3 p-4 sm:p-6">
              <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
                <p className="text-xs font-semibold text-slate-400">
                  {item.video.title}
                  {'time' in item && <span className="ml-2 text-sky-400">{formatDanmakuTime(item.time)} · {item.mode}</span>}
                </p>
                <p className="whitespace-pre-wrap text-sm text-slate-200">{item.text}</p>
                <AuthorIdentity author={item.user} className="text-xs text-slate-400" />
              </div>
              <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                {'isPinned' in item && (
                  <button
                    aria-label={item.isPinned ? 'Unpin comment' : 'Pin comment'}
                    aria-pressed={item.isPinned}
                    onClick={() => void moderate(item, 'pin')}
                    className={`rounded-lg p-3 hover:bg-white/10 ${item.isPinned ? 'bg-record text-white' : 'glass text-slate-300'}`}
                  >
                    <Pin size={16} />
                  </button>
                )}
                <button
                  aria-label={'time' in item ? 'Delete danmaku' : 'Delete comment'}
                  onClick={() => void moderate(item, 'delete')}
                  className="glass rounded-lg p-3 text-rose-400 hover:bg-record hover:text-white"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};

export default Admin;

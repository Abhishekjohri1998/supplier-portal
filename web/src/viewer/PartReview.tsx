import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { type Anchor, api, type Comment, useAction } from '../api';
import { Button, Empty, formatCount, formatDate, formatSize, Loaded, Problem } from '../ui';
import { resetReview, useReview } from './store';

const Viewer = lazy(() => import('./Viewer'));

/** The 3D part next to one comment thread. The buyer opens it per supplier; a supplier has only its own. */
export function PartReview({ rfqId, threadKey, commentsPath, modelUrl, canComment, attribution }: {
  rfqId: string; threadKey: string; commentsPath: string; modelUrl: string; canComment: boolean; attribution?: string;
}) {
  const comments = useQuery({ queryKey: ['comments', rfqId, threadKey], queryFn: () => api<Comment[]>(commentsPath) });
  const roots = useMemo(() => comments.data?.filter((c) => c.anchor) ?? [], [comments.data]);
  const set = useReview((s) => s.set);
  useEffect(() => resetReview, []);
  useEffect(() => set({ selected: null, draft: null }), [threadKey, set]);
  useEffect(() => set({ pins: roots.map((c, i) => ({ id: c._id, label: String(i + 1), anchor: c.anchor! })) }), [roots, set]);
  return (
    <div className="review">
      <div>
        <Suspense fallback={<div className="stage"><p className="empty">Loading viewer…</p></div>}><Viewer url={modelUrl} /></Suspense>
        <Tools />
        {attribution && <p className="muted small">{attribution}</p>}
      </div>
      <Loaded query={comments}>{(all) => <Thread all={all} roots={roots} path={commentsPath} canComment={canComment} />}</Loaded>
    </div>
  );
}

function Tools() {
  const { explode, section, fitRequest, info, benchmark, set } = useReview();
  return (
    <div className="tools">
      <Button onClick={() => set({ fitRequest: fitRequest + 1, selected: null })}>Fit to view</Button>
      <label>Exploded view<input type="range" min={0} max={1} step={0.01} value={explode} onChange={(e) => set({ explode: e.target.valueAsNumber })} /></label>
      <label><input type="checkbox" checked={section !== null} onChange={(e) => set({ section: e.target.checked ? 0.5 : null })} />Section
        <input type="range" min={0} max={1} step={0.005} disabled={section === null} value={section ?? 0.5} aria-label="Section position" onChange={(e) => set({ section: e.target.valueAsNumber })} />
      </label>
      {info && (
        <span className="muted small">
          {formatCount(Math.round(info.triangles))} triangles · {formatSize(info.bytes)} · shown in {(info.loadMs / 1000).toFixed(1)} s
          {' · '}
          {benchmark === 'running' ? 'measuring…' : (
            <>{typeof benchmark === 'object' && `${benchmark.fps} fps (95% of frames within ${benchmark.slowest} ms) · `}<Button tone="link" onClick={() => set({ benchmark: 'running' })}>Measure frame rate</Button></>
          )}
        </span>
      )}
    </div>
  );
}

function Thread({ all, roots, path, canComment }: { all: Comment[]; roots: Comment[]; path: string; canComment: boolean }) {
  const { selected, draft, info, set } = useReview();
  const add = useAction((input: { body: string; anchor?: Anchor; parentId?: string }) => api<Comment>(path, { body: input }), {
    onSuccess: (c) => set({ draft: null, selected: c.parentId ?? c._id }),
  });
  return (
    <aside className="thread">
      <h3>Comments on the part</h3>
      {draft ? (
        <div className="comment new"><b>New comment on {readable(draft.node)}</b><Write key={draft.position.join()} label="Comment" busy={add.isPending} onSend={(body) => add.mutate({ body, anchor: draft })} onCancel={() => set({ draft: null })} /></div>
      ) : canComment ? <p className="muted">Click the model to pin a comment to that point.</p> : null}
      <Problem error={add.error} />
      {roots.length === 0 && !draft && <Empty>No comments yet.</Empty>}
      <ol>
        {roots.map((c, i) => {
          const open = c._id === selected;
          return (
            <li key={c._id} className={`comment ${open ? 'open' : ''}`}>
              <button type="button" className="pinned" aria-expanded={open} onClick={() => set({ selected: open ? null : c._id, draft: null })}>
                <i>{i + 1}</i><span><b>{c.author.name}</b> on {readable(c.anchor!.node)}<br />{c.body}<br /><small className="muted">{formatDate(c.createdAt)}{info && !info.nodes.has(c.anchor!.node) && ' · this part is not in the current model'}</small></span>
              </button>
              {all.filter((r) => r.parentId === c._id).map((r) => <p key={r._id} className="reply"><b>{r.author.name}</b> {r.body} <small className="muted">{formatDate(r.createdAt)}</small></p>)}
              {open && canComment && <Write label="Reply" busy={add.isPending} onSend={(body) => add.mutate({ body, parentId: c._id })} />}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

function Write({ label, busy, onSend, onCancel }: { label: string; busy: boolean; onSend: (body: string) => void; onCancel?: () => void }) {
  const [body, setBody] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (body.trim()) { onSend(body); if (!onCancel) setBody(''); } }}>
      <textarea aria-label={label} rows={2} maxLength={2000} autoFocus={!!onCancel} value={body} onChange={(e) => setBody(e.target.value)} />
      <Button type="submit" tone="primary" busy={busy} disabled={!body.trim()}>{label}</Button>
      {onCancel && <Button tone="link" onClick={onCancel}>Cancel</Button>}
    </form>
  );
}

/** "BodyDoorLColor1" reads better as "Body door L color 1". */
const readable = (node: string) => {
  const words = node.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z])(\d)/gi, '$1 $2').split(' ');
  return words.map((w, i) => (i && w.length > 1 ? w.toLowerCase() : w)).join(' ');
};

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ChevronDown, ChevronUp, Eye, EyeOff, Search, Sparkles, Square, X } from 'lucide-react';
import type { ConversationMapData, MapDiscussion, MapMessage, MapSearchHit } from '../shared/conversation-map';
import { labelFont, useMapAnnotations } from './useMapAnnotations';
import { inkHeight } from '../shared/map-layout';
import { useAppState } from './client';
import { MarkdownBlocks } from './StreamingMarkdown';
import { useMapSplitResize } from './useMapSplitResize';
import type { Message, Stream } from '../shared/types';

const kindLabels = { user: '用户', assistant: 'AI', note: '笔记', document: '文档' };

// Follow a visible message through reflow, without fighting manual scrolling.
function keepMapFocus(view: HTMLElement, selected?: string) {
  const canvas = view.querySelector<HTMLElement>('.conversation-map-canvas');
  if (!canvas || (!selected && !view.scrollLeft && !view.scrollTop)) return;
  const motion = canvas.getAnimations();
  if (!motion.length) return;
  const bounds = view.getBoundingClientRect();
  let best = Infinity, anchor: HTMLElement | undefined;
  for (const node of canvas.querySelectorAll<HTMLElement>('[data-map-message]')) {
    const { left, top } = node.getBoundingClientRect();
    if (left < bounds.left || left > bounds.right || top < bounds.top || top > bounds.bottom) continue;
    const distance = node.dataset.mapMessage === selected ? 0 :
      Math.hypot(left - bounds.left - bounds.width / 2, top - bounds.top - bounds.height / 2);
    if (distance < best) { best = distance; anchor = node; }
    if (!best) break;
  }
  if (!anchor) return;
  const target = anchor, origin = target.getBoundingClientRect();
  const follow = () => {
    const rect = target.getBoundingClientRect();
    view.scrollBy({ left: rect.left - origin.left, top: rect.top - origin.top, behavior: 'instant' });
  };
  const observer = new ResizeObserver(follow);
  const stop = () => {
    observer.disconnect();
    view.removeEventListener('wheel', stop);
    view.removeEventListener('pointerdown', stop);
  };
  observer.observe(canvas);
  view.addEventListener('wheel', stop, { passive: true });
  view.addEventListener('pointerdown', stop);
  void Promise.allSettled(motion.map(a => a.finished)).then(stop);
  return stop;
}

export function ConversationMap({ sessionId, open, selectedId, searchHost, onClose, onJump }: { sessionId: string; open: boolean; selectedId?: string | null; searchHost: HTMLElement | null; onClose: () => void; onJump: (message: MapMessage, data: ConversationMapData, hit?: MapSearchHit) => Promise<void> }) {
  const state = useAppState();
  const [data, setData] = useState<ConversationMapData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [jumping, setJumping] = useState(false);
  const [query, setQuery] = useState('');
  const [searchHits, setSearchHits] = useState<MapSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [resultIndex, setResultIndex] = useState(0);
  const [selection, setSelection] = useState<{ id: string; hit?: MapSearchHit } | null>(null);
  const [messagePreview, setMessagePreview] = useState<Message | null>(null);
  const previewStreams = useMemo(() => new Map<string, Stream>(), [sessionId, state.streams]);
  const hadPreview = useRef(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const contentPreview = useRef<HTMLDivElement>(null);
  const [hoverPreview, setHoverPreview] = useState<{ message: MapMessage; group?: MapDiscussion; left: number; top: number } | null>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideHoverPreview = () => { clearTimeout(hoverTimer.current); setHoverPreview(null); };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  useEffect(hideHoverPreview, [open, selection, data]);
  const viewport = useRef<HTMLDivElement>(null);
  const splitBody = useRef<HTMLDivElement>(null);
  const split = useMapSplitResize(splitBody, open && !!selection);
  const layer = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState(43);
  useEffect(() => { setSelection(null); setMessagePreview(null); }, [sessionId, open]);
  useLayoutEffect(() => {
    const header = layer.current?.parentElement?.querySelector<HTMLElement>('.topbar');
    if (!header) return;
    const update = () => setHeaderHeight(header.offsetHeight);
    const observer = new ResizeObserver(update);
    observer.observe(header); update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!open) return;
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [open, onClose]);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setLoading(true); setError('');
    void fetch(`/api/sessions/${sessionId}/map`, { signal: abort.signal }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || '无法读取对话地图');
      if (!abort.signal.aborted) { setData(result); }
    }).catch(error => { if (!abort.signal.aborted) setError(error.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [sessionId, open, state.streams, state.sessions]);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => { if (event.ctrlKey || event.metaKey) event.preventDefault(); };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);
  const annotations = useMapAnnotations(sessionId, open, data, (revision, groups) => {
    setData(previous => previous?.revision === revision ? { ...previous, annotations: { groups, pendingIds: [] } } : previous);
  });
  const { layout, discussions, shown: marked, incremental, progress, busy } = annotations;
  const updating = busy && incremental;
  const ready = data?.revision && data.messages.length && !data.messages.some(m => m.status === 'queued' || m.status === 'streaming');
  const action = incremental ? '更新标记' : 'AI 标记';
  const actionTitle = busy ? '停止标记' : incremental ? `重新整理新增或变化的内容及相邻分组，共 ${annotations.pending.size} 条消息，可能产生费用`
    : discussions.length ? (marked ? '隐藏 AI 标记' : '显示已保存的 AI 标记')
    : !ready ? '等待消息生成完成' : '使用输入框选中的模型整理当前对话及分支。长对话会分批请求，可能产生费用';
  useLayoutEffect(() => {
    if (open && viewport.current) return keepMapFocus(viewport.current, selection?.id);
  }, [open, layout, selection?.id]);
  const groups = useMemo(() => {
    const byMessage = new Map<string, string>();
    for (const group of discussions) {
      if (group.messageIds.length < 2) continue;
      for (const id of group.messageIds) byMessage.set(id, group.first.id);
    }
    return byMessage;
  }, [discussions]);
  const selectedGroup = marked && selection && groups.get(selection.id);
  useEffect(hideHoverPreview, [marked, busy]);
  const points = layout?.points;
  const branches = useMemo(() => new Map(data?.branches.map(branch => [branch.anchor.stream_id, branch])), [data]);
  const matches = useMemo(() => new Set(searchHits.map(hit => hit.messageId)), [searchHits]);
  const currentHit = searchHits[resultIndex];
  const selectedMessage = data?.messages.find(message => message.id === selection?.id);
  const cachedPreviewStream = selectedMessage && (state.streams[selectedMessage.streamId] || previewStreams.get(selectedMessage.streamId));
  const previewMessage = cachedPreviewStream?.messages.find(message => message.id === selectedMessage?.id) || (messagePreview?.id === selectedMessage?.id ? messagePreview : null);
  const selectedBranch = selectedMessage && branches.get(selectedMessage.streamId);
  const selectedQuote = selectedBranch && selectedBranch.parentMessageId === selectedMessage?.parentId ? selectedBranch.anchor.selected_text : undefined;
  const liveText = selectedMessage && Object.values(state.jobs).find(job => job.messageId === selectedMessage.id)?.text;
  useEffect(() => {
    setMessagePreview(null); setPreviewError(''); setPreviewLoading(false);
    if (!open || !selectedMessage) return;
    const select = (stream: Stream) => stream.messages.find(message => message.id === selectedMessage.id);
    const cached = state.streams[selectedMessage.streamId] || previewStreams.get(selectedMessage.streamId);
    const message = cached && select(cached);
    if (message) { setMessagePreview(message); return; }
    const abort = new AbortController();
    setPreviewLoading(true);
    void fetch(`/api/streams/${selectedMessage.streamId}`, { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('无法读取完整消息');
      const stream = await response.json() as Stream;
      const message = select(stream);
      if (!message) throw new Error('消息已不可用');
      if (!abort.signal.aborted) { previewStreams.set(selectedMessage.streamId, stream); setMessagePreview(message); }
    }).catch(error => { if (!abort.signal.aborted) setPreviewError(error.message); })
      .finally(() => { if (!abort.signal.aborted) setPreviewLoading(false); });
    return () => abort.abort();
  }, [open, selectedMessage, state.streams, previewStreams]);
  useLayoutEffect(() => {
    const element = contentPreview.current;
    if (!element) return;
    const target = selection?.hit?.quote ? element.querySelector<HTMLElement>('.map-detail-quote') : selection?.hit?.slotId ? element.querySelector<HTMLElement>(`[data-preview-slot="${CSS.escape(selection.hit.slotId)}"]`) : null;
    element.scrollTop = target ? element.scrollTop + target.getBoundingClientRect().top - element.getBoundingClientRect().top - 12 : 0;
  }, [selection, previewMessage]);
  const centerNode = (id: string) => {
    const element = viewport.current, node = element?.querySelector<HTMLElement>(`[data-map-message="${CSS.escape(id)}"]`);
    if (!element || !node) return;
    const bounds = node.getBoundingClientRect(), area = element.getBoundingClientRect();
    element.scrollTo({ left: element.scrollLeft + bounds.left - area.left + bounds.width / 2 - element.clientWidth / 2, top: element.scrollTop + bounds.top - area.top + bounds.height / 2 - element.clientHeight / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  useEffect(() => {
    const needle = query.trim();
    setSearchHits([]); setResultIndex(0); setSearchError('');
    setSelection(current => current?.hit ? { id: current.id } : current);
    if (!open || !needle) { setSearching(false); return; }
    setSearching(true);
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void fetch(`/api/sessions/${sessionId}/map/search?q=${encodeURIComponent(needle)}`, { signal: abort.signal }).then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || '搜索失败');
        if (!abort.signal.aborted) setSearchHits(result);
      }).catch(error => { if (!abort.signal.aborted) setSearchError(error.message); }).finally(() => { if (!abort.signal.aborted) setSearching(false); });
    }, 220);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query, sessionId, open, data?.revision]);
  useEffect(() => {
    if (open && currentHit) { setSelection({ id: currentHit.messageId, hit: currentHit }); }
  }, [open, currentHit]);
  useEffect(() => {
    if (selectedGroup) annotations.setGroupOpen(selectedGroup, true);
  }, [selectedGroup]);
  useEffect(() => {
    if (open && selection && (selection.hit || !hadPreview.current)) centerNode(selection.id);
    hadPreview.current = open && !!selection;
  }, [open, selection]);
  const moveResult = (direction: number) => {
    if (!searchHits.length) return;
    const next = (resultIndex + direction + searchHits.length) % searchHits.length;
    setResultIndex(next);
  };
  const jump = (message: MapMessage, hit?: MapSearchHit) => {
    if (!data || jumping) return;
    setJumping(true);
    void onJump(message, data, hit).finally(() => setJumping(false));
  };
  const showHoverPreview = (message: MapMessage, x: number, y: number, delay = 160, group?: MapDiscussion) => {
    hideHoverPreview();
    if (!open || selectedMessage) return;
    const show = () => setHoverPreview(group ? { message, group, left: x, top: y } : { message, left: Math.max(8, Math.min(x + 302 <= innerWidth - 8 ? x + 32 : x - 302, innerWidth - 278)), top: Math.max(8, y + 264 <= innerHeight - 8 ? y + 28 : y - 264) });
    if (delay) hoverTimer.current = setTimeout(show, delay); else show();
  };
  useLayoutEffect(() => {
    const tip = tooltip.current, view = viewport.current;
    if (!tip || !view || !hoverPreview?.group) return;
    const { left: x, top: y } = hoverPreview;
    const bounds = view.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const obstacles = Array.from(view.querySelectorAll('.map-question:not([inert]),.map-group-bar:not([inert]),.conversation-map-node:not([inert])'),
      el => el.getBoundingClientRect()).filter(r => r.bottom >= bounds.top && r.top <= bounds.bottom);
    let score = Infinity;
    for (const dx of [22, -width - 22, -width / 2]) {
      for (const dy of [-height / 2, 18, -height - 18]) {
        const left = Math.max(bounds.left + 6, Math.min(x + dx, bounds.right - width - 6));
        const top = Math.max(bounds.top + 6, Math.min(y + dy, bounds.bottom - height - 6));
        const coversPointer = left - 8 < x && x < left + width + 8 && top - 8 < y && y < top + height + 8;
        const collisions = obstacles.filter(r => left < r.right && r.left < left + width && top < r.bottom && r.top < top + height);
        const cost = collisions.length + (coversPointer ? 1000 : 0);
        if (cost < score) {
          score = cost;
          tip.style.left = Math.round(left) + 'px'; tip.style.top = Math.round(top) + 'px';
        }
      }
    }
  }, [hoverPreview]);
  const hoverBranch = hoverPreview && branches.get(hoverPreview.message.streamId);
  const hoverQuote = hoverBranch?.parentMessageId === hoverPreview?.message.parentId ? hoverBranch?.anchor.selected_text : undefined;
  const hoverText = hoverPreview && Object.values(state.jobs).find(job => job.messageId === hoverPreview.message.id)?.text;
  return <div ref={layer} className={`conversation-map-layer ${open ? 'open' : ''}`} style={{ top: headerHeight }} aria-hidden={!open} inert={!open}>
    <button className={`conversation-map-backdrop ${state.settings?.blurBackdrop ? 'blurred' : ''}`} tabIndex={-1} aria-label="关闭对话地图" onClick={onClose}/>
    <section id="conversation-map-panel" className="conversation-map-panel" aria-label="对话地图">
    {open && searchHost && createPortal(<div className="map-search-controls">
      {incremental && !busy && <button type="button" className="map-annotate map-visibility" onClick={annotations.toggleVisibility}
        aria-label={marked ? '隐藏 AI 标记' : '显示 AI 标记'} title={marked ? '隐藏 AI 标记' : '显示 AI 标记'}>
        {marked ? <Eye size={14}/> : <EyeOff size={14}/>}
      </button>}
      <button className="map-annotate" type="button" aria-busy={busy} onClick={annotations.toggle}
        aria-label={busy ? '停止标记' : action} aria-pressed={!!marked}
        disabled={!busy && (!ready || !!error || loading)} title={actionTitle}>
        {busy ? <><span className="map-stop"><Square size={8} fill="currentColor"/></span>
          <span aria-live="polite">{updating ? '更新中' : '标记中'}{progress && progress.completed > 0 && ` ${progress.completed}/${progress.total}`}</span>
        </> : <><Sparkles size={14}/>{action}</>}
      </button>
      <label className="map-search-field"><Search size={14}/><input type="search" aria-label="搜索对话地图" placeholder="搜索消息和引用内容" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); moveResult(event.shiftKey ? -1 : 1); } if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); } }}/>{query && <button aria-label="清除地图搜索" onClick={() => setQuery('')}><X size={13}/></button>}</label>
      {query.trim() && <><output className="map-search-count" aria-live="polite">{searching ? '搜索中…' : searchError || (searchHits.length ? `${resultIndex + 1} / ${searchHits.length}` : '无结果')}</output><div className="map-search-actions"><button aria-label="上一个搜索结果" disabled={!searchHits.length} onClick={() => moveResult(-1)}><ChevronUp size={15}/></button><button aria-label="下一个搜索结果" disabled={!searchHits.length} onClick={() => moveResult(1)}><ChevronDown size={15}/></button><button aria-label="打开搜索结果" disabled={!currentHit || jumping} onClick={() => { const message = currentHit && points?.get(currentHit.messageId); if (message) jump(message, currentHit); }}><ArrowUpRight size={15}/></button></div></>}
    </div>, searchHost)}
    <div ref={splitBody} className={`conversation-map-body ${selectedMessage ? 'has-preview' : ''} ${split.resizing ? 'resizing' : ''}`} style={{ '--map-split': `${split.ratio * 100}%`, '--map-preview-width': `${split.width * (1 - split.ratio)}px` } as CSSProperties}>
    <div className="conversation-map-clip"><div className="conversation-map-scroll" ref={viewport} onScroll={hideHoverPreview} onMouseLeave={hideHoverPreview}>
      {error ? <p className="conversation-map-status" role="alert">{error}</p> : !layout ? <p className="conversation-map-status" role="status">{loading ? '正在读取地图…' : ''}</p> : !layout.nodes.length ? <p className="conversation-map-status">暂无消息</p> : <div className="conversation-map-stage"><div className={`conversation-map-canvas map-annotated ${marked ? 'map-labeled' : ''} ${query.trim() && !searching && !searchError ? 'searching' : ''}`} style={{ width: layout.width, height: layout.height }}>
        <svg width={layout.width} height={layout.height} aria-hidden="true">
          {layout.edges.map(edge => <path key={edge.id} className={points?.get(edge.id)?.streamId === data?.rootStreamId ? 'map-trunk' : undefined} d={edge.path}/>)}
          {layout.forks.map(fork => <circle key={'fork-' + fork.id} className={points?.get(fork.id)?.streamId === data?.rootStreamId ? 'map-trunk' : undefined} cx={fork.x} cy={fork.y} r={2.5}/>)}
        </svg>
        {discussions.map(group => {
          const { first, label, messageIds } = group;
          const single = messageIds.length === 1;
          const start = annotations.compact!.points.get(first.id)!;
          const end = annotations.compact!.points.get(messageIds.at(-1)!)!;
          const compactTop = start.y - inkHeight(start) / 2;
          const replacing = updating && annotations.pending.has(first.id);
          const expanded = replacing || single || annotations.expanded.has(first.id) || selectedGroup === first.id;
          const toggle = () => {
            hideHoverPreview();
            if (single) { setSelection({ id: first.id }); return; }
            if (selectedGroup === first.id) setSelection(null);
            annotations.setGroupOpen(first.id, !expanded);
          };
          const action = single ? '预览' : expanded ? '收起' : '展开';
          const common = {
            'aria-label': `${action}，${group.question}，${messageIds.length} 条消息`,
            'aria-expanded': single ? undefined : expanded, disabled: jumping,
            onClick: toggle, onBlur: hideHoverPreview, onMouseLeave: hideHoverPreview,
            onMouseEnter: (event: React.MouseEvent) => showHoverPreview(first, event.clientX, event.clientY, 180, group),
            onFocus: (event: React.FocusEvent) => {
              if (!event.currentTarget.matches(':focus-visible')) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              showHoverPreview(first, bounds.right, bounds.top, 0, group);
            }
          };
          return <div key={first.id} className="map-discussion" data-depth={Math.min(group.depth, 3)}
            style={{
              '--bar-left': first.x + 'px', '--bar-top': group.top + 'px', '--bar-height': group.height + 'px',
              '--label-top': first.y + label.top + 'px',
              '--compact-left': start.x + 'px', '--compact-top': compactTop + 'px',
              '--compact-height': end.y + inkHeight(end) / 2 - compactTop + 'px',
              '--compact-label-top': start.y + label.top + 'px',
            } as CSSProperties}
            data-search-match={messageIds.some(id => matches.has(id)) || undefined}>
            {!single && <button {...common} inert={!marked || expanded} className="map-group-bar" tabIndex={-1} aria-current={selectedId && messageIds.includes(selectedId) ? 'location' : undefined}><span>{messageIds.length}</span></button>}
            <button {...common} inert={!marked || replacing} className="map-question" style={{ width: label.width, fontFamily: labelFont }}>
              {label.lines.join('\n')}
            </button>
          </div>;
        })}
        {layout.nodes.map((node, index) => {
          const groupId = groups.get(node.id);
          const processing = busy && (!incremental || annotations.pending.has(node.id));
          const active = processing && (annotations.active.size ? annotations.active.has(node.id) : index < 64 || incremental);
          const covered = !processing && marked && !!groupId && selectedGroup !== groupId && !annotations.expanded.has(groupId);
          return <button key={node.id} inert={covered} data-processing={processing ? (active ? "active" : "pending") : undefined} className={`conversation-map-node map-node-${node.kind} ${currentHit?.messageId === node.id ? 'map-search-current' : ''}`} data-map-message={node.id} data-search-match={matches.has(node.id) || undefined} style={{ left: node.x, top: node.y }} data-main={node.streamId === data?.rootStreamId || undefined} aria-label={`${kindLabels[node.kind]}：${node.preview.slice(0, 60) || '生成中'}`} aria-current={selectedId === node.id ? 'location' : undefined} aria-pressed={selection?.id === node.id} disabled={jumping} onFocus={event => { const bounds = event.currentTarget.getBoundingClientRect(); showHoverPreview(node, bounds.right, bounds.bottom, 0); }} onBlur={hideHoverPreview} onMouseLeave={hideHoverPreview} onClick={() => { hideHoverPreview(); setSelection({ id: node.id }); }} onDoubleClick={() => jump(node, selection?.id === node.id ? selection.hit : undefined)}><span style={{ height: inkHeight(node), animationDelay: active ? `-${(12 - index % 12) * 100}ms` : undefined }} onMouseEnter={event => showHoverPreview(node, event.clientX, event.clientY)} onMouseLeave={hideHoverPreview}/></button>;
        })}
      </div></div>}
    </div></div>
    <div className="map-preview-pane" inert={!selectedMessage} aria-hidden={!selectedMessage}>
    {selectedMessage && <aside className="map-message-detail" aria-label="消息内容预览">
      <header><span>{kindLabels[selectedMessage.kind]}</span><div>
        <button className="icon-button" aria-label="跳转到消息" title="跳转到消息" disabled={jumping} onClick={() => jump(selectedMessage, selection?.hit)}><ArrowUpRight size={15}/></button>
        <button className="icon-button" aria-label="关闭消息预览" title="关闭消息预览" onClick={() => { setSelection(null); }}><X size={15}/></button>
      </div></header>
      <div className="map-message-detail-content" ref={contentPreview}>
        {selectedQuote && <blockquote className={`map-detail-quote ${selection?.hit?.quote ? 'map-preview-match' : ''}`}><span>引用</span><p>{selectedQuote}</p></blockquote>}
        {previewLoading && <p role="status" className="conversation-map-status">正在读取消息…</p>}
        {previewError && <p role="alert" className="conversation-map-status">{previewError}，以下仅显示消息摘要。</p>}
        {liveText ? <MarkdownBlocks source={liveText}/> : previewMessage?.slots.length ? previewMessage.slots.map(slot => <div key={slot.id} data-preview-slot={slot.id} className={selection?.hit?.slotId === slot.id && selection?.hit?.nodeId === slot.node.id ? 'map-preview-match' : undefined}><MarkdownBlocks source={slot.node.markdown} firstMeta={slot.meta}/></div>) : <MarkdownBlocks source={previewMessage?.content_markdown || selectedMessage.preview || (selectedMessage.status === 'streaming' || selectedMessage.status === 'queued' ? '正在生成…' : '')}/>}
        {!!previewMessage?.attachments?.length && <div className="map-detail-attachments">{previewMessage.attachments.map(attachment => <span key={attachment.id}>{attachment.name}</span>)}</div>}
      </div>
    </aside>}
    </div>
    <div className={`map-split-handle ${split.ready ? 'ready' : ''}`} role="separator" aria-label="调整地图与预览比例" aria-orientation="vertical" aria-valuemin={Math.round(split.minimum * 100)} aria-valuemax={Math.round(split.maximum * 100)} aria-valuenow={Math.round(split.ratio * 100)} tabIndex={selectedMessage ? 0 : -1} aria-hidden={!selectedMessage} onPointerEnter={split.enter} onPointerLeave={split.leave} onPointerDown={split.start} onPointerMove={split.move} onPointerUp={split.stop} onPointerCancel={split.stop} onLostPointerCapture={split.stop} onKeyDown={event => { if (split.keyboard(event.key)) event.preventDefault(); }}/>
    </div>
    </section>
    {open && !selectedMessage && hoverPreview && createPortal(<div ref={tooltip} className={`conversation-map-preview ${hoverPreview.group ? 'map-summary-tip' : ''}`} role="tooltip" style={{ left: hoverPreview.left, top: hoverPreview.top }}><span>{hoverPreview.group ? hoverPreview.group.messageIds.length + ' 条消息' : kindLabels[hoverPreview.message.kind]}</span>{hoverQuote && <blockquote className="map-preview-quote"><span>引用</span><p>{hoverQuote}</p></blockquote>}<div>{hoverPreview.group ? hoverPreview.group.question + '\n' + hoverPreview.group.answer : hoverText || hoverPreview.message.preview || '正在生成…'}</div></div>, document.body)}
  </div>;
}

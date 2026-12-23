import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationMapData, MapDiscussion, MapProgress } from '../shared/conversation-map';
import { readSSE } from '../shared/sse';
import { layoutConversationMap } from '../shared/map-layout';
import { composerModelId } from './SendComposer';
import { notify } from './client';

export const labelFont = '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif';

export function useMapAnnotations(sessionId: string, open: boolean, data: ConversationMapData | null,
  save: (revision: string, groups: MapDiscussion[]) => void) {
  const request = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<MapProgress>();
  const [hidden, setHidden] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const busy = !!progress;
  const saved = data?.annotations;
  const pending = useMemo(() => new Set(saved?.pendingIds), [saved]);
  const incremental = pending.size > 0;
  const active = useMemo(() => new Set(progress?.activeIds), [progress]);

  useEffect(() => {
    setHidden(false); setProgress(undefined); setExpanded(new Set());
    return () => { request.current?.abort(); request.current = null; };
  }, [open, sessionId, data?.revision]);

  const toggleVisibility = () => setHidden(value => !value);
  const toggle = async () => {
    if (request.current) { request.current.abort(); return; }
    if (saved && !incremental) { toggleVisibility(); return; }
    if (!open || !data?.revision) return;
    const modelId = composerModelId(data.rootStreamId);
    if (!modelId) { notify('请先在输入框选择对话模型'); return; }
    const controller = new AbortController();
    request.current = controller;
    setProgress({ completed: 0, total: 0, activeIds: [] });
    try {
      const response = await fetch(`/api/sessions/${sessionId}/map/annotations`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, signal: controller.signal,
        body: JSON.stringify({ modelId, revision: data.revision })
      });
      const groups = await readAnnotations(response, value => {
        if (!controller.signal.aborted) setProgress(value);
      });
      if (!controller.signal.aborted) {
        save(data.revision, groups);
        setExpanded(previous => new Set([...previous].filter(id => !pending.has(id))));
        setHidden(false);
      }
    } catch (error) {
      if (!controller.signal.aborted) notify((error as Error).message);
    } finally {
      if (request.current === controller) { request.current = null; setProgress(undefined); }
    }
  };

  const compact = useMemo(() => data && layoutConversationMap(data), [data]);
  const annotated = useMemo(() => {
    if (!data || !saved?.groups.length) return null;
    const context = document.createElement('canvas').getContext('2d')!;
    return layoutConversationMap(data, {
      groups: saved.groups,
      measure(text, main) {
        context.font = `${main ? 500 : 400} 11px ${labelFont}`;
        return context.measureText(text).width;
      }
    });
  }, [data, saved]);
  const shown = !!annotated && !hidden;
  const layout = shown ? annotated : compact;
  const setGroupOpen = (id: string, value: boolean) => setExpanded(previous => {
    if (previous.has(id) === value) return previous;
    const next = new Set(previous);
    if (value) next.add(id); else next.delete(id);
    return next;
  });
  return { busy, progress, active, pending, incremental, toggle, toggleVisibility, layout, compact, discussions: annotated?.discussions ?? compact?.discussions ?? [],
    shown, expanded, setGroupOpen };
}

async function readAnnotations(response: Response, onProgress: (progress: MapProgress) => void): Promise<MapDiscussion[]> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || '无法生成地图标记');
    return body.groups;
  }
  for await (const event of readSSE(response.body!)) {
    const value = JSON.parse(event.data);
    if (event.event === 'progress') onProgress(value);
    if (event.event === 'error') throw new Error(value.message);
    if (event.event === 'complete') return value.groups;
  }
  throw new Error('标记中断，已保留上次的结果');
}

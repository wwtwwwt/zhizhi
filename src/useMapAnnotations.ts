import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationMapData, MapDiscussion } from '../shared/conversation-map';
import { layoutConversationMap, placeDiscussions } from '../shared/map-layout';
import { composerModelId } from './SendComposer';
import { notify } from './client';

export const labelFont = '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif';

export function useMapAnnotations(sessionId: string, open: boolean, data: ConversationMapData | null) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ revision: string; modelId: string; groups: MapDiscussion[] }>();
  const [shown, setShown] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setShown(false); setBusy(false); setResult(undefined); setExpanded(new Set());
    return () => { request.current?.abort(); request.current = null; };
  }, [open, sessionId, data?.revision]);

  const toggle = async () => {
    if (request.current) { request.current.abort(); return; }
    if (shown) { setShown(false); return; }
    if (!open || !data?.revision) return;
    const modelId = composerModelId(data.rootStreamId);
    if (!modelId) { notify('请先在输入框选择对话模型'); return; }
    if (result?.revision === data.revision && result.modelId === modelId) { setShown(true); return; }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const response = await fetch(`/api/sessions/${sessionId}/map/annotations`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ modelId, revision: data.revision })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || '无法生成地图标记');
      if (!controller.signal.aborted) {
        setResult({ revision: data.revision, modelId, groups: body.groups });
        setExpanded(new Set());
        setShown(true);
      }
    } catch (error) {
      if (!controller.signal.aborted) notify((error as Error).message);
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };

  const layout = useMemo(() => data && layoutConversationMap(data), [data]);
  const discussions = useMemo(() => {
    if (!layout || !result || result.revision !== data?.revision) return [];
    const context = document.createElement('canvas').getContext('2d')!;
    return placeDiscussions(layout, result.groups, (text, main) => {
      context.font = `${main ? 500 : 400} 11px ${labelFont}`;
      return context.measureText(text).width;
    });
  }, [layout, result, data?.revision]);
  const setGroupOpen = (id: string, value: boolean) => setExpanded(previous => {
    if (previous.has(id) === value) return previous;
    const next = new Set(previous);
    if (value) next.add(id); else next.delete(id);
    return next;
  });
  return { busy, toggle, layout, discussions, shown: shown && !!discussions.length, expanded, setGroupOpen };
}

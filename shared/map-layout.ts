import type { ConversationMapData, MapDiscussion, MapMessage, MapPoint } from './conversation-map';

type Measure = (text: string, main: boolean) => number;
const labelWidth = 98, lineHeight = 14;
type Track = { ids: string[]; parent?: string; depth: number };

export function inkHeight(message: MapMessage) {
  const length = message.length ?? message.preview.length;
  return Math.min(17, 8 + Math.round(2 * Math.log2(Math.max(1, length / 65))));
}

const words = new Intl.Segmenter('zh', { granularity: 'word' });
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

// Balance short labels on word boundaries. Bound longer answers or identifiers
// to two lines; the complete question is available in the accessible label.
function wrap(text: string, width: (s: string) => number) {
  const max = labelWidth;
  if (width(text) <= max) return [text];
  let best = Infinity, lines: string[] = [];
  for (const { index } of words.segment(text)) {
    const a = text.slice(0, index).trim(), b = text.slice(index).trim();
    if (!a || !b || /^[，。、？！：）」]/.test(b)) continue;
    const score = Math.max(width(a), width(b));
    if (score <= max && score < best) { lines = [a, b]; best = score; }
  }
  if (lines.length) return lines;
  let line = '';
  for (const { segment } of graphemes.segment(text)) {
    if (width(line + segment) > max) {
      if (lines.length) {
        const chars = Array.from(graphemes.segment(line), part => part.segment);
        while (chars.length && width(chars.join('') + '…') > max) chars.pop();
        return [...lines, chars.join('') + '…'];
      }
      lines.push(line); line = '';
    }
    line += segment;
  }
  return [...lines, line];
}

export function layoutConversationMap(data: ConversationMapData, annotations?: { groups: MapDiscussion[]; measure: Measure }) {
  const tracks = new Map<string, Track>(), children = new Map<string, string[]>();
  const points = new Map<string, MapPoint>(), bends = new Map<string, number>();
  for (const m of data.messages) {
    if (!tracks.has(m.streamId)) tracks.set(m.streamId, { ids: [], depth: 0 });
    tracks.get(m.streamId)!.ids.push(m.id);
    points.set(m.id, { ...m, x: 0, y: 0 });
  }
  for (const { anchor, parentMessageId } of data.branches) {
    const child = tracks.get(anchor.stream_id);
    if (!child) continue;
    child.parent = parentMessageId;
    if (!children.has(parentMessageId)) children.set(parentMessageId, []);
    children.get(parentMessageId)!.push(anchor.stream_id);
  }
  // The same packing algorithm serves both modes. Only actual titles take up
  // space, and only after the entire set of annotations has arrived.
  const labels = new Map<string, { lines: string[]; width: number; top: number; bottom: number }>();
  if (annotations) {
    for (const { messageIds, question } of annotations.groups) {
      const id = messageIds[0], main = points.get(id)!.streamId === data.rootStreamId;
      const width = (text: string) => annotations.measure(text, main);
      const lines = wrap(question, width);
      const center = messageIds.length > 1 && !children.has(id) ? 10 : 0;
      const half = lineHeight * lines.length / 2;
      labels.set(id, { lines, width: Math.ceil(Math.max(...lines.map(width))) + 2, top: center - half, bottom: center + half });
    }
  }
  const compact = !labels.size;
  const forkGap = compact ? 18 : 24;

  function pack(spacing: number) {
    // Process the continuation before side branches, then later forks before
    // earlier ones. Each band stores the right contour already occupied by any
    // stem, label or connector. Empty vertical ranges can reuse a previous lane.
    const band = 4, right = new Map<number, number>();
    function range(top: number, bottom: number, reserve?: number) {
      let bound = 0;
      for (let i = Math.floor(top / band); i <= Math.floor(bottom / band); i++) {
        const edge = right.get(i) ?? 0;
        bound = Math.max(bound, edge);
        if (reserve !== undefined && reserve > edge) right.set(i, reserve);
      }
      return bound;
    }
    const queue = tracks.has(data.rootStreamId) ? [data.rootStreamId] : [];
    let width = 0, height = 0;
    while (queue.length) {
      const streamId = queue.pop()!, track = tracks.get(streamId)!;
      const parent = track.parent && points.get(track.parent);
      const start = parent ? bends.get(parent.id)! : 0;
      const { ids } = track;
      let y = parent ? start + forkGap : 24;
      if (parent) track.depth = tracks.get(parent.streamId)!.depth + 1;
      for (const [index, id] of ids.entries()) {
        points.get(id)!.y = y;
        const bottom = Math.max(10, (labels.get(id)?.bottom ?? 0) + 3);
        const next = ids[index + 1];
        const space = Math.max(10, 3 - (labels.get(next)?.top ?? 0));
        const forks = children.get(id);
        if (forks) {
          for (let i = forks.length - 1; i >= 0; i--) queue.push(forks[i]);
          const bend = y + Math.ceil((bottom + 5) / band) * band;
          bends.set(id, bend);
          y = bend + forkGap;
          // Adjacent fans compete for the same horizontal space. Allow one
          // to pass below the other, without stretching a question/reply pair.
          if (forks.length > 1 && labels.has(next) && (children.has(next) || children.has(ids[index + 2]))) {
            y += spacing;
          }
        } else {
          y += labels.has(next) ? Math.max(28, bottom + space + 6) : points.get(id)!.kind === 'assistant' ? (compact ? 24 : 28) : 20;
        }
      }
      const last = ids.at(-1)!, end = points.get(last)!.y + Math.max(10, labels.get(last)?.bottom ?? 0);
      const extent = Math.max(end, (bends.get(last) ?? 0) + 3);
      const x = parent ? Math.max(parent.x + (compact ? 34 : 44), range(start - 2, extent + 3) + (compact ? 22 : 16)) : 24;
      range(start - 2, extent + 3, x + 10);
      height = Math.max(height, extent);
      width = Math.max(width, x + 10);
      for (const id of ids) {
        const p = points.get(id)!, label = labels.get(id);
        p.x = x;
        if (label) {
          const edge = x + 13 + label.width;
          range(p.y + label.top - 3, p.y + label.bottom + 3, edge);
          width = Math.max(width, edge);
        }
      }
    }
    return { width, height };
  }

  // Compare a bounded number of layouts.
  const candidates = compact ? [] : [0, 48, 104, 160];
  let best = 0, score = Infinity;
  for (const spacing of candidates) {
    const size = pack(spacing);
    const cost = size.width + size.height * .35;
    if (cost < score) { best = spacing; score = cost; }
  }
  const { width, height } = pack(best);
  const nodes = [...points.values()];
  const edges = nodes.flatMap(node => {
    const parent = node.parentId && points.get(node.parentId);
    if (!parent) return [];
    const path = parent.x === node.x ? `M${node.x} ${parent.y}V${node.y}`
      : `M${parent.x} ${parent.y}V${bends.get(parent.id)}H${node.x}V${node.y}`;
    return [{ id: node.id, path }];
  });
  const forks = [...bends].map(([id, y]) => ({ id, x: points.get(id)!.x, y }));
  const discussions = (annotations?.groups ?? []).map(group => {
    const first = points.get(group.messageIds[0])!, last = points.get(group.messageIds.at(-1)!)!;
    const label = labels.get(first.id)!;
    const top = first.y - inkHeight(first) / 2;
    return { ...group, first, label, top, height: last.y + inkHeight(last) / 2 - top, depth: tracks.get(first.streamId)!.depth };
  });
  return { nodes, points, edges, width: width + (compact ? 14 : 24), height: height + 22, discussions, forks };
}

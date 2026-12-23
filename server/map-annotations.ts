import { z } from 'zod';
import { mapSnapshot, saveMapGroups } from './map-cache';
import { estimateMessages, modelBudget } from '../shared/models';
import type { ChatMessage } from '../shared/types';
import { isMapPair, type ConversationMapData, type MapDiscussion, type MapMessage, type MapProgress } from '../shared/conversation-map';
import { renderPrompt } from './prompts';
import { streamChat } from './providers/chat';
import { AppError, type Store } from './store';

type Unit = { stream: number; kind: MapMessage['kind']; members: MapMessage[]; quote?: string };

// Pair only adjacent questions and replies on the same path. A dangling question,
// standalone reply, note or document still has its own place on the map.
export function mapUnits(data: ConversationMapData) {
  const streams = new Map<string, Unit[]>();
  const quotes = new Map(data.branches.map(b => [b.anchor.stream_id, b.anchor.selected_text]));
  for (const message of data.messages) {
    let units = streams.get(message.streamId);
    if (!units) { units = []; streams.set(message.streamId, units); }
    const last = units.at(-1);
    if (last?.members.length === 1 && isMapPair(last.members[0], message)) {
      last.members.push(message);
    } else {
      units.push({ stream: last?.stream ?? streams.size, kind: message.kind, members: [message], quote: units.length ? undefined : quotes.get(message.streamId) });
    }
  }
  return Array.from(streams.values()).flat();
}

const isolated = (unit: Unit) => unit.kind === 'note' || unit.kind === 'document';
const canJoin = (a: Unit, b: Unit) => a.stream === b.stream && !isolated(a) && !isolated(b);
const line = (max: number) => z.string().trim().min(1).max(max).transform(s => s.replace(/\s+/g, ' '));
const output = z.object({
  groups: z.array(z.object({ end: z.number().int().positive(), question: line(100), answer: line(300) })).min(1)
});
const invalid = () => new AppError(502, 'INVALID_MAP_LABELS', '模型返回的标记不完整或分组无效，已保留原地图');

export function parseDiscussions(raw: string, batch: Unit[]): MapDiscussion[] {
  let value: unknown;
  try { value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')); }
  catch { throw invalid(); }
  const parsed = output.safeParse(value);
  if (!parsed.success) throw invalid();
  let start = 0;
  const result = parsed.data.groups.map(({ end, question, answer }) => {
    if (end <= start || end > batch.length) throw invalid();
    const units = batch.slice(start, end);
    if (units.some((u, i) => i > 0 && !canJoin(units[i - 1], u))) throw invalid();
    start = end;
    return { messageIds: units.flatMap(u => u.members.map(m => m.id)), question, answer };
  });
  if (start !== batch.length) throw invalid();
  return result;
}

function excerpt(text: string, length: number) {
  const trimmed = text.trim();
  if (trimmed.length <= length) return trimmed;
  const tail = Math.floor(length / 4);
  return trimmed.slice(0, length - tail).replace(/[\uD800-\uDBFF]$/, '') + '…' + trimmed.slice(-tail).replace(/^[\uDC00-\uDFFF]/, '');
}

export async function annotateMap(store: Store, sessionId: string, modelId: string, revision: string,
  signal: AbortSignal, progress?: (value: MapProgress) => void) {
  const { data, versions, pendingIds, kept, positions } = mapSnapshot(store, sessionId, true);
  const check = (current: ConversationMapData) => {
    if (current.revision !== revision) throw new AppError(409, 'MAP_CHANGED', '对话内容已变化，请重新标记');
  };
  check(data);
  if (!data.messages.length || data.messages.some(m => m.status === 'queued' || m.status === 'streaming')) {
    throw new AppError(409, 'MAP_NOT_READY', '请等待对话生成完成后再标记');
  }
  if (!pendingIds.length) return kept;
  const pending = new Set(pendingIds);
  // Give disjoint spans distinct path numbers even if they share a stream.
  // This prevents a model group from bridging a preserved discussion.
  const units: Unit[] = [];
  let segment = 0, previous: Unit | undefined;
  for (const unit of mapUnits(data)) {
    if (!unit.members.some(m => pending.has(m.id))) { previous = undefined; continue; }
    if (previous?.stream !== unit.stream) segment++;
    units.push({ ...unit, stream: segment });
    previous = unit;
  }
  const changed = await summarize(store, modelId, units, signal, progress);
  signal.throwIfAborted();
  check(store.conversationMap(sessionId));
  const groups = kept.concat(changed).sort((a, b) => positions.get(a.messageIds[0])! - positions.get(b.messageIds[0])!);
  const ids = groups.flatMap(group => group.messageIds);
  if (ids.length !== data.messages.length || ids.some((id, i) => id !== data.messages[i].id)) throw invalid();
  saveMapGroups(store, sessionId, groups, versions);
  return groups;
}

async function summarize(store: Store, modelId: string, units: Unit[], signal: AbortSignal,
  progress?: (value: MapProgress) => void) {
  const model = store.models.get(modelId);
  if (model.provider === 'fake') {
    return units.map(({ members }) => ({
      messageIds: members.map(m => m.id),
      question: excerpt(members[0].preview, 16) || '模拟标记',
      answer: excerpt(members.at(-1)!.preview, 52) || '模拟摘要'
    }));
  }
  const key = store.models.key(modelId);
  const budget = modelBudget(model);
  const capacity = Math.min(24000, budget.limit - budget.output);
  const batchSize = Math.max(1, Math.min(32, Math.floor(budget.output / 115)));
  const system = renderPrompt('mapDiscussions');
  const results: MapDiscussion[] = [];
  let cursor = 0;
  while (cursor < units.length) {
    signal.throwIfAborted();
    // Reconsider just the previous group's summary across a batch boundary.
    // Its entire membership stays together even if the batches are merged.
    const start = cursor;
    const batch: Unit[] = [];
    const inputs: object[] = [];
    const current = units[cursor];
    if (cursor && batchSize > 1 && canJoin(units[cursor - 1], current)) {
      const prev = results.at(-1)!;
      batch.push(units[cursor - 1]);
      inputs.push({ index: 1, stream: current.stream, previous: { question: prev.question, answer: prev.answer } });
    }
    const carry = batch.length;
    const prompt = (entries: object[]): ChatMessage[] => [
      { role: 'system', content: system }, { role: 'user', content: JSON.stringify(entries) }
    ];
    while (batch.length < batchSize && cursor < units.length) {
      const unit = units[cursor];
      const input = (size: number) => ({
        index: batch.length + 1, stream: unit.stream, kind: unit.kind,
        quote: unit.quote && excerpt(unit.quote, Math.min(size, 180)),
        messages: unit.members.map(m => ({ role: m.kind, text: excerpt(m.preview, size) }))
      });
      let size = 900, entry = input(size);
      while (estimateMessages(prompt([...inputs, entry])) > capacity && batch.length === carry && size > 80) {
        size = Math.floor(size / 2);
        entry = input(size);
      }
      if (estimateMessages(prompt([...inputs, entry])) > capacity) break;
      batch.push(unit); inputs.push(entry); cursor++;
    }
    if (batch.length === carry) throw new AppError(400, 'MAP_CONTEXT_LIMIT', '模型上下文可用空间不足，请调整上下文或输出上限');
    progress?.({ completed: start, total: units.length, activeIds: batch.slice(carry).flatMap(unit => unit.members.map(m => m.id)) });
    let raw = '';
    for await (const part of streamChat({
      messages: prompt(inputs), settings: { modelConfig: model }, apiKey: key, signal,
      kind: 'map', depth: 0, fakeUrl: '', onUsageStart: () => store.usage.start(model)
    })) {
      raw += part;
      if (raw.length > 65536) throw invalid();
    }
    signal.throwIfAborted();
    const groups = parseDiscussions(raw, batch);
    if (carry) {
      const previous = results.pop()!;
      groups[0].messageIds = previous.messageIds.concat(groups[0].messageIds.slice(batch[0].members.length));
    }
    results.push(...groups);
  }
  return results;
}

import { afterEach, beforeEach, expect, test } from 'vitest';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSSE } from '../shared/sse';
import { createApp } from '../server/app';
import { Store } from '../server/store';
import { mapSnapshot, mapKey } from '../server/map-cache';
import { withNetwork } from '../server/network';
import { annotateMap, mapUnits, parseDiscussions } from '../server/map-annotations';
import { inkHeight, layoutConversationMap } from '../shared/map-layout';
import type { ConversationMapData, MapMessage } from '../shared/conversation-map';

let dir: string, store: Store;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'map-mock-')); store = new Store(dir); });
afterEach(() => { store.db.close(); rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const data: ConversationMapData = { messages: [], branches: [], rootStreamId: 'root' };
  const path = (streamId: string, parentId: string | null, kinds: MapMessage['kind'][]) => {
    if (parentId) data.branches.push({
      anchor: { id: streamId, source_node_id: parentId, stream_id: streamId, selected_text: '原句', start_offset: 0, end_offset: 2 },
      parentMessageId: parentId, parentStreamId: data.messages.find(m => m.id === parentId)!.streamId
    });
    for (const [i, kind] of kinds.entries()) {
      const id = streamId + i;
      data.messages.push({ id, parentId, streamId, role: kind === 'assistant' ? 'assistant' : 'user', kind, status: 'complete', preview: id });
      parentId = id;
    }
  };
  path('root', null, ['document', 'user', 'assistant', 'user', 'assistant']);
  path('a', 'root2', ['note', 'user', 'assistant']);
  path('b', 'root2', ['user', 'assistant']);
  path('c', 'root4', ['user']);
  path('d', 'a2', ['user', 'assistant']);
  return data;
}

test('partition is exhaustive, preserves pairs, isolates documents/notes and never crosses streams', () => {
  const data = fixture(), units = mapUnits(data);
  expect(units.map(u => u.members.length)).toEqual([1, 2, 2, 1, 2, 2, 1, 2]);
  expect(units[3].quote).toBe('原句');
  expect(units[4].quote).toBeUndefined();
  const parse = (ends: number[]) => parseDiscussions(JSON.stringify({ groups: ends.map(end => ({ end, question: '目标？', answer: '结论' })) }), units);
  const groups = parse([1, 3, 4, 5, 6, 7, 8]);
  expect(groups[1].messageIds).toEqual(['root1', 'root2', 'root3', 'root4']);
  expect(groups.flatMap(g => g.messageIds)).toEqual(data.messages.map(m => m.id));
  for (const ends of [[2, 3, 4, 5, 6, 7, 8], [1, 3, 5, 6, 7, 8], [1, 3, 4, 6, 7, 8], [1, 1, 3], [1, 3, 4, 5, 6, 7]]) {
    expect(() => parse(ends)).toThrow('分组无效');
  }
  expect(() => parseDiscussions('just text', units)).toThrow('分组无效');
  const compact = layoutConversationMap(data);
  const layout = layoutConversationMap(data, { groups, measure: text => text.length * 11 });
  const { discussions } = layout;
  expect(compact.width).toBeLessThan(layout.width);
  expect(compact.height).toBeLessThan(layout.height);
  expect(compact.nodes.map(n => [n.id, n.parentId])).toEqual(layout.nodes.map(n => [n.id, n.parentId]));
  expect(compact.edges.map(e => e.path.replace(/[0-9]+/g, ''))).toEqual(layout.edges.map(e => e.path.replace(/[0-9]+/g, '')));
  const byId = new Map(layout.nodes.map(node => [node.id, node]));
  const end = byId.get('root4')!, start = byId.get('root1')!;
  expect(discussions[1].height).toBe(end.y - start.y + (inkHeight(start) + inkHeight(end)) / 2);
  for (const edge of layout.edges) {
    const child = byId.get(edge.id)!, parent = byId.get(child.parentId!)!;
    expect(edge.path.startsWith(`M${parent.x} ${parent.y}V`)).toBe(true);
    expect(child.y).toBeGreaterThan(parent.y);
    if (child.streamId !== parent.streamId) expect(child.x).toBeGreaterThan(parent.x);
  }
  expect(byId.get('d0')!.x).toBeLessThan(byId.get('b0')!.x);
});

test.each(['chat','responses','messages'] as const)('manual marking via %s batches, merges boundaries and accounts for requests without creating messages', async apiType => {
  const session = store.createSession();
  for (let i = 0; i < 4; i++) {
    const g = store.appendQuestion(session.root_stream_id, '问题' + i, randomUUID());
    store.run("UPDATE generations SET status='streaming' WHERE id=?", g.generationId);
    store.finish(g.generationId, '回复' + '内容'.repeat(900) + '最终结论');
  }
  const model = store.models.save({ name: '标记', provider: 'openai', model: 'chosen', baseUrl: 'https://stub.invalid/v1', apiType, supportsImages: false, parameters: [{ key: 'max_tokens', value: 256, enabled: true }] });
  const received: string[] = [];
  const server = createServer(createApp(store, { networkRequest: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe('chosen');
    expect(body.tools).toBeUndefined();
    const input = JSON.parse((body.input || body.messages).at(-1).content);
    received.push(JSON.stringify(input));
    const text = received.length === 5 ? 'invalid' : JSON.stringify({ groups: [{ end: input.length, question: '同一个目标？', answer: '最终结论' }] });
    const events = apiType === 'chat' ? [{ choices: [{ delta: { content: text } }] }, '[DONE]']
      : apiType === 'responses' ? [{ type: 'response.output_text.delta', delta: text }, { type: 'response.completed' }]
      : [{ type: 'content_block_delta', delta: { type: 'text_delta', text } }, { type: 'message_stop' }];
    return new Response(events.map(e => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
  } }).app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/sessions/${session.id}/map`;
    const data = await (await fetch(url)).json();
    expect(received).toHaveLength(0);
    const mark = () => fetch(url + '/annotations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId: model.id, revision: data.revision }) });
    const result = await (await mark()).json();
    expect(result.groups).toEqual([{ messageIds: data.messages.map((m: MapMessage) => m.id), question: '同一个目标？', answer: '最终结论' }]);
    expect(received).toHaveLength(3);
    expect(received[0]).toContain('最终结论');
    expect(received[1]).toContain('previous');
    expect(store.usage.summary(30).totals.requests).toBe(3);
    expect(store.conversationMap(session.id)).toEqual(data);
    expect((await (await fetch(url)).json()).annotations).toEqual({ groups: result.groups, pendingIds: [] });
    expect(await (await mark()).json()).toEqual(result);
    expect(received).toHaveLength(3);
    const extra = store.appendQuestion(session.root_stream_id, '新问题', randomUUID());
    store.run("UPDATE generations SET status='streaming' WHERE id=?", extra.generationId);
    store.finish(extra.generationId, '新回答');
    const updated = await (await fetch(url)).json();
    const stream = await fetch(url + '/annotations', { method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ modelId: model.id, revision: updated.revision }) });
    const events = [];
    for await (const event of readSSE(stream.body!)) events.push({ name: event.event, value: JSON.parse(event.data) });
    expect(events.map(e => e.name)).toEqual(['progress', 'progress', 'error']);
    expect(events[0].value).toMatchObject({ completed: 0, total: 5 });
    expect(events[1].value).toMatchObject({ completed: 2, total: 5 });
    expect(events[1].value.activeIds).toEqual(result.groups[0].messageIds.slice(4, 6));
    expect((await (await fetch(url)).json()).annotations).toEqual(updated.annotations);
    expect(received).toHaveLength(5);
    const slot = store.stream(session.root_stream_id).messages[1].slots[0];
    store.changeBlock(slot.id, slot.node.id, '已修正');
    expect((await mark()).status).toBe(409);
    expect((await (await fetch(url)).json()).annotations).toBeUndefined();
    await fetch(url.slice(0, -4), { method: 'DELETE' });
    expect(store.one('SELECT * FROM settings WHERE key=?', mapKey(session.id))).toBeUndefined();
    expect(received).toHaveLength(5);
  } finally { server.close(); }
});

test('restart restores summaries, new branches and appended turns invalidate only directly adjacent groups', async () => {
  const session = store.createSession();
  const add = (text: string) => {
    const g = store.appendQuestion(session.root_stream_id, text, randomUUID());
    store.run("UPDATE generations SET status='streaming' WHERE id=?", g.generationId);
    store.finish(g.generationId, '原文' + text);
    return g;
  };
  const mark = (model = 'fake', signal = new AbortController().signal) =>
    annotateMap(store, session.id, model, store.conversationMap(session.id).revision!, signal);
  const first = add('第一组');
  add('保持不变');
  const third = add('末尾');
  const groups = await mark();
  store.db.close();
  store = new Store(dir);
  expect(mapSnapshot(store, session.id).data.annotations).toEqual({ groups, pendingIds: [] });

  const source = store.stream(first.streamId).messages[1].slots[0].node;
  const note = store.createBranch(source.id, 0, 2, '原文', '分支笔记', randomUUID(), 'note');
  const added = add('追加问题');
  const { data, kept, pendingIds } = mapSnapshot(store, session.id);
  expect(data.annotations?.groups).toEqual(groups);
  expect(kept).toEqual([groups[1]]);
  const noteId = store.stream(note.streamId).messages[0].id;
  expect(pendingIds).toEqual([first.questionMessageId, first.messageId, third.questionMessageId,
    third.messageId, added.questionMessageId, added.messageId, noteId]);

  const model = store.models.save({ name: '增量', provider: 'openai', model: 'stub', baseUrl: 'https://stub.invalid/v1',
    apiType: 'chat', supportsImages: false, parameters: [] });
  const run = (ends: number[]) => withNetwork(async (_url, init) => {
    const input = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
    expect(input.map((u: { stream: number }) => u.stream)).toEqual([1, 2, 2, 3]);
    expect(input.at(-1).quote).toBe('原文');
    expect(JSON.stringify(input)).not.toContain('保持不变');
    const text = JSON.stringify({ groups: ends.map(end => ({ end, question: '新问题' + end, answer: '新结论' })) });
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  }, () => mark(model.id));
  await expect(run([3, 4])).rejects.toThrow('分组无效');
  await expect(mark(model.id, AbortSignal.abort())).rejects.toThrow();
  expect(mapSnapshot(store, session.id).data.annotations?.groups).toEqual(groups);
  const updated = await run([1, 3, 4]);
  expect(updated[1]).toEqual(groups[1]);
  expect(updated[2].messageIds).toEqual(pendingIds.slice(2, 6));
  expect(mapSnapshot(store, session.id).pendingIds).toEqual([]);
  store.deleteBranch(note.branch!.id);
  expect(mapSnapshot(store, session.id).data.annotations?.groups).toEqual(updated.slice(0, 3));
  expect(store.one('SELECT value_json FROM settings WHERE key=?', mapKey(session.id))?.value_json).not.toContain(noteId);
  store.clearData();
  expect(store.one('SELECT * FROM settings WHERE key=?', mapKey(session.id))).toBeUndefined();
});

import { expect, test } from 'vitest';
import { RequestTraceCache } from '../server/request-traces';
import { requestGroups, tokenBreakdown, type ModelExchange } from '../shared/request-details';

test('cache keeps the ten latest messages, evicts all their steps together and revokes old observers', () => {
  const cache = new RequestTraceCache();
  const first = cache.begin('first');
  const raw = JSON.stringify({ model: 'stub', messages: [{ role: 'user', content: '问题' }] });
  const observe = first('chat', raw)!;
  observe({ choices: [{ delta: { role: 'assistant' } }] }, null);
  observe({ choices: [{ delta: { content: '已收到' } }] }, { input: 120, output: 0 });
  observe({ choices: [{ delta: { content: '回答' } }] }, { input: null, output: 5 });
  first('chat', raw);
  expect(cache.get('first')).toMatchObject([
    { sequence: 1, api: 'chat', usage: { input: 120, output: 5 }, output: [{ id: 'answer', items: [{ value: { role: 'assistant', content: '已收到回答' } }] }] },
    { sequence: 2 },
  ]);
  for (let index = 0; index < 9; index++) cache.begin(String(index))('messages', '{}');
  expect(cache.count('first')).toBe(2);
  cache.begin('unstarted');
  expect(cache.count('first')).toBe(2);
  cache.begin('newest')('responses', '{}');
  expect(cache.count('first')).toBe(0);
  first('chat', raw);
  expect(cache.count('first')).toBe(0);
  cache.clear();
  observe({}, { input: 1, output: 1 });
  expect(cache.count('first')).toBe(0);
  expect(cache.count('newest')).toBe(0);
});

test('Responses keeps the text block shape before completion and takes annotations from the completed block', () => {
  const cache = new RequestTraceCache();
  const observe = cache.begin('answer')('responses', '{}')!;
  const answer = () => cache.get('answer')[0].output.find(group => group.id === 'answer')!.items[0].value;
  observe({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: '第一段' }, null);
  expect(answer()).toEqual({ type: 'output_text', text: '第一段' });

  const completed = {
    type: 'output_text', text: '第一段和第二段',
    annotations: [{ type: 'url_citation', url: 'https://example.com', title: '来源', start_index: 0, end_index: 3 }],
  };
  observe({ type: 'response.content_part.done', output_index: 0, content_index: 0, part: completed }, null);
  expect(answer()).toEqual(completed);
  expect(cache.get('answer')[0].output[0].characters).toBe(7);
});

test('input shares count mixed text and tool content separately and exclude data URLs, opaque signatures and transport parameters', () => {
  const body = {
    model: 'stub',
    system: [{ type: 'text', text: '规则' }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: '<memory>\n偏好\n</memory>' }] },
      { role: 'user', content: [{ type: 'text', text: '问题🌱' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '想法', signature: 'opaque'.repeat(200) }, { type: 'tool_use', id: 'call', name: 'search', input: { q: '词' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: '结果' }, { type: 'text', text: '补充' }] },
    ],
    tools: [{ name: 'search', input_schema: { properties: { q: { type: 'string' } } } }],
  };
  const groups = requestGroups(body);
  const get = (id: string) => groups.find(group => group.id === id)!;
  expect(get('system').characters).toBe(2);
  expect(get('memory').characters).toBeGreaterThan(0);
  expect(get('conversation').characters).toBe(5);
  expect(get('results').characters).toBe(2);
  expect(get('reasoning').characters).toBe(2);
  expect(get('media').characters).toBe(0);
  expect(get('parameters').characters).toBe(0);
  expect(get('tools').characters).toBeGreaterThan(get('calls').characters);
});

test('combined bar weights steps by reported token counts before allocating characters within each direction', () => {
  const request = (sequence: number, input: string, counts: ModelExchange['usage']): ModelExchange => ({
    sequence, api: 'chat', usage: counts,
    input: requestGroups(sequence === 1 ? { system: input } : { input }),
    output: [{ id: 'answer', label: '回答正文', items: [], characters: 5 }],
  });
  const exchanges = [request(1, 'a', { input: 90, output: 5 }), request(2, 'b'.repeat(100), { input: 10, output: 5 })];
  const result = tokenBreakdown(exchanges);
  expect(result.segments.map(segment => [segment.id, segment.weight])).toEqual([['input-system', 90], ['input-conversation', 10], ['output-answer', 10]]);
  expect(result.total).toBe(110);
  exchanges[1].reasoningTokens = 3;
  expect(tokenBreakdown(exchanges).segments.map(segment => [segment.id, segment.weight])).toEqual([
    ['input-system', 90], ['input-conversation', 10], ['output-reasoning', 3], ['output-answer', 7],
  ]);
  exchanges[1].usage.output = null;
  expect(tokenBreakdown(exchanges)).toMatchObject({ allReported: false, total: 111 });
});

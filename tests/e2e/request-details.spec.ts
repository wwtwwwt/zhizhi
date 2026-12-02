import { expect, test, type APIRequestContext } from '@playwright/test';
import type { GenerationResult, Stream } from '../../shared/types';
import { requestGroups, type ModelExchange } from '../../shared/request-details';

async function finish(request: APIRequestContext, result: GenerationResult) {
  const response = await request.get(`/api/generations/${result.generationId}/events`);
  expect(response.ok()).toBe(true);
  await response.body();
}

test('cached main and branch messages show the details button next to the request count and expose input and output', async ({ page, request }) => {
  await request.put('/api/settings', { data: { showMessageTokens: true, fakeDelay: 0 } });
  await request.put('/api/usage', { data: { enabled: true } });
  const models = await (await request.get('/api/models')).json();
  const model = models.find((value: { provider: string }) => value.provider === 'fake');
  const session = await (await request.post('/api/sessions', { data: { title: '原始请求详情检查' } })).json();
  try {
    const generation = await (await request.post(`/api/streams/${session.root_stream_id}/messages`, {
      data: { text: 'RAW主问题', modelId: model.id, requestId: crypto.randomUUID() },
    })).json();
    await finish(request, generation);
    const stream: Stream = await (await request.get(`/api/streams/${session.root_stream_id}`)).json();
    const node = stream.messages.find(message => message.role === 'assistant')!.slots.find(slot => slot.node.selection_text.length > 2)!.node;
    const branch = await (await request.post('/api/branches', {
      data: {
        sourceNodeId: node.id, start: 0, end: 2, selectedText: node.selection_text.slice(0, 2),
        question: 'RAW分支问题', modelId: model.id, requestId: crypto.randomUUID(),
        attachments: [{ name: '资料.txt', kind: 'text', mime: 'text/plain', data: '正文资料' }],
      },
    })).json();
    await finish(request, branch);
    await page.goto('/');
    await page.evaluate(id => localStorage.setItem('lastSession', id), session.id);
    await page.reload();

    const counter = page.locator('.workspace .message-usage-summary');
    await counter.hover();
    const row = counter.locator('.message-usage-requests');
    await expect(row).toContainText('1 次模型请求');
    const action = row.getByRole('button', { name: '查看详情', exact: true });
    await expect(action).toBeVisible();
    const horizontal = await row.evaluate(element => {
      const text = element.querySelector('small')!.getBoundingClientRect();
      const button = element.querySelector('button')!.getBoundingClientRect();
      return button.left >= text.right && Math.abs(button.y + button.height / 2 - text.y - text.height / 2) < 2;
    });
    expect(horizontal).toBe(true);
    await action.click();

    const dialog = page.getByRole('dialog', { name: '请求详情', exact: true });
    await expect(dialog.getByRole('img', { name: '输入与输出 Token 占比' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: /^发送的请求/ })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: /^模型的返回/ })).toBeVisible();
    await expect(dialog.getByText('Token 占比可能不准确。')).toHaveCount(0);
    await expect(dialog.getByText('完整原始 JSON', { exact: true })).toHaveCount(0);
    const answer = dialog.locator('.request-direction').last().locator('pre');
    await expect(answer).not.toBeEmpty();
    expect(JSON.parse((await answer.textContent())!)).toEqual([{ content: expect.any(String) }]);
    await dialog.getByText('对话内容', { exact: true }).click();
    const question = dialog.locator('pre').filter({ hasText: 'RAW主问题' });
    await expect(question).toBeVisible();
    expect(JSON.parse((await question.textContent())!)).toEqual([{ role: 'user', content: 'RAW主问题' }]);
    await dialog.getByText('请求参数', { exact: true }).click();
    await expect(dialog.locator('pre').filter({ hasText: '"stream": true' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.locator(`.workspace mark[data-branch="${branch.branch.id}"]`).click();
    const branchDialog = page.locator('.branch-dialog.top-layer');
    const child = branchDialog.locator('.message-usage-summary');
    await child.hover();
    await child.getByRole('button', { name: '查看详情', exact: true }).click();
    await expect(dialog.getByText('此轮包含图片或文件，Token 占比可能不准确。')).toBeVisible();
    await dialog.getByText('对话内容', { exact: true }).click();
    await expect(dialog.locator('pre').filter({ hasText: 'RAW分支问题' })).toBeVisible();
    await dialog.getByText('图片与文件', { exact: true }).click();
    await expect(dialog.locator('pre').filter({ hasText: '正文资料' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(branchDialog).toBeVisible();
  } finally {
    await request.put('/api/settings', { data: { showMessageTokens: false } });
    await request.delete(`/api/sessions/${session.id}`);
  }
});

test('the breakdown shows reported input and output, expands tool steps and hides the entry after eviction', async ({ page, request }) => {
  await request.put('/api/settings', { data: { showMessageTokens: true, theme: 'dark' } });
  const session = await (await request.post('/api/documents/import', {
    data: { name: '循环请求检查.md', markdown: '合成回答', resources: [] },
  })).json();
  await page.route(`**/api/streams/${session.root_stream_id}`, async route => {
    const response = await route.fetch();
    const stream: Stream = await response.json();
    stream.messages[0] = {
      ...stream.messages[0], role: 'assistant', document_name: null,
      usage: { input: 120, output: 30, total: 150, requests: 2, reportedRequests: 2, inputReportedRequests: 2, outputReportedRequests: 2 },
    };
    await route.fulfill({ response, json: stream });
  });
  const systemMessages = [{ role: 'developer', content: '系统规则' }, { role: 'developer', content: '项目规则' }];
  const tools = [{ type: 'function', name: 'memory_read' }];
  const outputText = { type: 'output_text', text: '回答。', annotations: [] };
  const exchanges: ModelExchange[] = [
    {
      sequence: 1, api: 'responses', usage: { input: 40, output: 10 },
      input: requestGroups({ input: [...systemMessages, { role: 'user', content: '查资料' }], tools }),
      output: [{ id: 'calls', label: '工具调用', characters: 2, items: [{ label: 'memory_read', value: '{}', characters: 2 }] }],
    },
    {
      sequence: 2, api: 'responses', usage: { input: 80, output: 20 },
      input: requestGroups({ input: [{ type: 'function_call_output', call_id: 'call', output: '工具资料' }] }),
      output: [{ id: 'answer', label: '回答正文', characters: 3, items: [{ label: '模型正文', value: outputText, characters: 3 }] }],
    },
  ];
  let unavailable = false;
  await page.route('**/api/messages/*/requests/status', route => route.fulfill({ json: { requestCount: unavailable ? 0 : 2 } }));
  await page.route('**/api/messages/*/requests', route => route.fulfill({ json: { requests: unavailable ? [] : exchanges } }));
  try {
    await page.goto('/');
    await page.evaluate(id => localStorage.setItem('lastSession', id), session.id);
    await page.reload();
    const counter = page.locator('.workspace .message-usage-summary');
    const action = counter.getByRole('button', { name: '查看详情', exact: true });
    await counter.hover();
    await action.click();
    const dialog = page.getByRole('dialog', { name: '请求详情', exact: true });
    await expect(dialog.locator('.request-token-totals')).toContainText('输入 120 Token');
    await expect(dialog.locator('.request-token-totals')).toContainText('输出 30 Token');
    await expect(dialog.locator('.request-breakdown-legend')).toContainText('输入 · 工具结果 约 53%');
    await dialog.getByText('系统提示', { exact: true }).click();
    const system = dialog.locator('pre').filter({ hasText: '系统规则' });
    await expect(system).toContainText('项目规则');
    expect(JSON.parse((await system.textContent())!)).toEqual(systemMessages);
    await dialog.getByText('工具定义', { exact: true }).click();
    const definitions = dialog.locator('pre').filter({ hasText: 'memory_read' });
    await expect(definitions).toHaveCount(1);
    expect(JSON.parse((await definitions.textContent())!)).toEqual(tools);
    await dialog.getByText('第 2 次请求', { exact: true }).click();
    const answerBlock = dialog.locator('pre').filter({ hasText: '回答。' });
    await expect(answerBlock).toBeVisible();
    expect(JSON.parse((await answerBlock.textContent())!)).toEqual([outputText]);
    await dialog.getByText('工具结果', { exact: true }).click();
    await expect(dialog.locator('pre').filter({ hasText: '工具资料' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    unavailable = true;
    await page.mouse.move(0, 0);
    const checked = page.waitForResponse('**/api/messages/*/requests/status');
    await counter.hover();
    await checked;
    await expect(counter.getByRole('tooltip')).toContainText('2 次模型请求');
    await expect(action).toHaveCount(0);
  } finally {
    await request.put('/api/settings', { data: { showMessageTokens: false, theme: 'system' } });
    await request.delete(`/api/sessions/${session.id}`);
  }
});

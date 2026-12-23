import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { ConversationMapData } from '../../shared/conversation-map';

test('large maps stay compact until labels arrive and animate branches with their connectors', async ({ page, request }) => {
  const session = await (await request.post('/api/sessions', { data: { title: '大地图' } })).json();
  const data: ConversationMapData = { revision: 'a'.repeat(64), rootStreamId: session.root_stream_id, messages: [], branches: [] };
  for (let index = 0; index < 40; index++) data.messages.push({ id: `root-${index}`, streamId: data.rootStreamId, parentId: index ? `root-${index - 1}` : null, role: 'assistant', kind: 'assistant', status: 'complete', preview: '主消息' });
  for (let index = 0; index < 40; index++) {
    const streamId = `branch-${index}`;
    data.branches.push({ anchor: { id: streamId, stream_id: streamId, source_node_id: 'source', start_offset: index, end_offset: index + 1, selected_text: '分支' }, parentMessageId: 'root-0', parentStreamId: data.rootStreamId });
    data.messages.push({ id: streamId, streamId, parentId: 'root-0', role: 'user', kind: 'note', status: 'complete', preview: '笔记' });
  }
  await page.route(`**/api/sessions/${session.id}/map`, route => route.fulfill({ json: data }));
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/map/annotations', async route => {
    await pending;
    await route.fulfill({ json: { groups: data.messages.map(m => ({
      messageIds: [m.id], question: '怎样理解这个分支？', answer: '测试'
    })) } });
  });
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('lastSession', id), session.id);
  await page.reload();
  await page.getByRole('button', { name: '对话地图', exact: true }).click();
  const viewport = page.locator('.conversation-map-scroll');
  await expect(viewport.locator('.conversation-map-node')).toHaveCount(80);
  await viewport.hover();
  await page.mouse.wheel(180, 180);
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => viewport.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const canvas = viewport.locator('.conversation-map-canvas');
  const size = await canvas.boundingBox();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  expect((await canvas.boundingBox())?.width).toBe(size?.width);
  expect((await canvas.boundingBox())?.height).toBe(size?.height);
  const mark = page.getByRole('button', { name: 'AI 标记' });
  await mark.click();
  await expect(page.getByRole('button', { name: '停止标记' })).toBeVisible();
  expect((await canvas.boundingBox())?.width).toBe(size?.width);
  // Keep a middle branch in view while the model finishes.
  const focus = viewport.locator('[data-map-message="branch-19"]');
  await viewport.evaluate(view => { view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2; view.scrollTop = 0; });
  const before = (await focus.boundingBox())!.x;
  // Sample the first expansion in the browser, including SVG presentation attributes.
  await canvas.evaluate(el => {
    el.addEventListener('transitionrun', function sample(event) {
      if (event.target !== el || (event as TransitionEvent).propertyName !== 'width') return;
      el.removeEventListener('transitionrun', sample);
      for (const animation of el.getAnimations({ subtree: true })) animation.currentTime = 125;
      const path = el.querySelectorAll('path')[40]!;
      const end = path.getPointAtLength(path.getTotalLength());
      const dot = el.querySelector<HTMLElement>('[data-map-message="branch-1"]')!;
      const fork = el.querySelector('circle')!;
      el.setAttribute('data-motion', JSON.stringify({
        width: el.clientWidth, x: dot.offsetLeft, y: dot.offsetTop, edgeX: end.x, edgeY: end.y,
        bend: path.getPointAtLength(80).y, fork: parseFloat(getComputedStyle(fork).cy),
      }));
    });
  });
  finish();
  await expect(canvas).toHaveAttribute('data-motion', /width/);
  const motion = JSON.parse((await canvas.getAttribute('data-motion'))!);
  await expect.poll(() => canvas.evaluate(el => el.getAnimations().length)).toBe(0);
  expect(Math.abs((await focus.boundingBox())!.x - before)).toBeLessThan(110);
  expect(motion.width).toBeGreaterThan(size!.width);
  expect(motion.width).toBeLessThan((await canvas.boundingBox())!.width);
  expect(Math.abs(motion.x - motion.edgeX)).toBeLessThan(1);
  expect(Math.abs(motion.y - motion.edgeY)).toBeLessThan(1);
  expect(Math.abs(motion.bend - motion.fork)).toBeLessThan(1);
  await mark.click();
  await expect.poll(() => canvas.evaluate(el => el.clientWidth)).toBe(size!.width);
});

test('map panel opens below topbar, previews dots and navigates root and nested branch messages', async ({ page, request }) => {
  await request.put('/api/settings', { data: { fakeDelay: 0, blurBackdrop: false } });
  const imported = await (await request.post('/api/documents/import', { data: { name: '地图验证.md', markdown: `## 导入文档\n\n${'这是主对话的长文档，用于验证地图定位。'.repeat(200)}`, resources: [] } })).json();
  const root = await (await request.post(`/api/streams/${imported.root_stream_id}/messages`, { data: { text: '主问题', modelId: 'fake', requestId: randomUUID() } })).json();
  await (await request.get(`/api/generations/${root.generationId}/events`)).text();
  const rootStream = await (await request.get(`/api/streams/${root.streamId}`)).json();
  const source = rootStream.messages.at(-1).slots[0].node;
  const branch = await (await request.post('/api/branches', { data: { sourceNodeId: source.id, start: 0, end: 2, selectedText: source.selection_text.slice(0, 2), question: '地图中的分支问题', modelId: 'fake', requestId: randomUUID() } })).json();
  await (await request.get(`/api/generations/${branch.generationId}/events`)).text();
  const branchStream = await (await request.get(`/api/streams/${branch.streamId}`)).json();
  const branchSource = branchStream.messages.at(-1).slots[0].node;
  const note = await (await request.post('/api/branches', { data: { sourceNodeId: branchSource.id, start: 0, end: 2, selectedText: branchSource.selection_text.slice(0, 2), question: '**深层笔记内容**', kind: 'note', requestId: randomUUID() } })).json();
  const map = await (await request.get(`/api/sessions/${imported.id}/map`)).json() as ConversationMapData;
  const noteMessage = map.messages.find(message => message.streamId === note.streamId)!;
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('lastSession', id), imported.id);
  await page.reload();
  const toggle = page.getByRole('button', { name: '对话地图', exact: true });
  await expect(page.locator(`.workspace [data-preview-branch="${branch.branch.id}"] .preview-size`)).toHaveText('3 条消息 · 1 个子分支');
  expect(await page.locator('.workspace .conversation-reading').evaluate(element=>getComputedStyle(element).maskImage)).toContain('calc(100% - 4px)');
  const readingBefore = await page.locator('.workspace .conversation-scroll').boundingBox();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const panel = page.getByRole('region', { name: '对话地图', exact: true });
  await expect(panel.locator('.conversation-map-node')).toHaveCount(map.messages.length);
  const geometry = await panel.evaluate(element => ({ top: element.getBoundingClientRect().top, header: document.querySelector('.topbar')!.getBoundingClientRect().bottom, height: element.getBoundingClientRect().height, available: element.parentElement!.getBoundingClientRect().height }));
  expect(geometry.top).toBe(geometry.header);
  expect(Math.abs(geometry.height / geometry.available - .9)).toBeLessThan(.01);
  expect(await page.locator('.workspace .conversation-scroll').boundingBox()).toEqual(readingBefore);
  expect(await page.locator('.conversation-map-backdrop').evaluate(element => getComputedStyle(element).backdropFilter)).toBe('none');
  const rootNode = panel.locator(`[data-map-message="${map.messages[0].id}"]`);
  await expect(rootNode).toHaveAttribute('aria-current', 'location');
  const canvasBefore = await panel.locator('.conversation-map-canvas').boundingBox();
  await rootNode.hover();
  await expect(page.getByRole('tooltip')).toContainText('主对话的长文档');
  expect(await panel.locator('svg path').evaluateAll(paths => paths.every(path => !/[QC]/.test(path.getAttribute('d') || '')))).toBe(true);
  const initialSelection = await rootNode.evaluate(async element => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return element.getAttribute('aria-pressed');
  });
  expect(initialSelection).toBe('true');
  const detail = panel.getByRole('complementary', { name: '消息内容预览' });
  await expect(detail).toContainText('主对话的长文档');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const canvasAfter = await panel.locator('.conversation-map-canvas').boundingBox();
  expect(canvasAfter!.width).toBe(canvasBefore!.width);
  expect(canvasAfter!.height).toBe(canvasBefore!.height);
  expect(canvasAfter!.x).toBeLessThan(canvasBefore!.x);
  const panes = await panel.evaluate(element => {
    const map = element.querySelector('.conversation-map-clip')!.getBoundingClientRect();
    const preview = element.querySelector('.map-message-detail')!.getBoundingClientRect();
    return { mapRight: map.right, previewLeft: preview.left, mapTop: map.top, previewTop: preview.top };
  });
  expect(panes.mapRight).toBe(panes.previewLeft);
  expect(panes.mapTop).toBe(panes.previewTop);
  const separator = panel.getByRole('separator', { name: '调整地图与预览比例' });
  await expect.poll(() => panel.locator('.conversation-map-body').evaluate(element => element.getAnimations().length)).toBe(0);
  const transition = await panel.locator('.conversation-map-body').evaluate(element => ({ property: getComputedStyle(element).transitionProperty, duration: getComputedStyle(element).transitionDuration }));
  expect(transition.property).toBe('grid-template-columns');
  expect(transition.duration).toBe('0.28s');
  expect(await detail.locator('header').evaluate(element => element.getBoundingClientRect().height)).toBeLessThan(36);
  const initialRatio = Number(await separator.getAttribute('aria-valuenow'));
  await separator.hover();
  await expect(separator).toHaveClass(/ready/);
  const handle = await separator.boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + 80);
  await page.mouse.down();
  await page.mouse.move(handle!.x + 84, handle!.y + 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Number(await separator.getAttribute('aria-valuenow'))).toBeGreaterThan(initialRatio);
  await expect(page.locator('html')).not.toHaveClass(/map-split-resizing/);
  await separator.focus();
  await page.keyboard.press('End');
  await expect.poll(async () => separator.getAttribute('aria-valuenow')).toBe(await separator.getAttribute('aria-valuemax'));
  await page.keyboard.press('Home');
  await expect.poll(async () => separator.getAttribute('aria-valuenow')).toBe(await separator.getAttribute('aria-valuemin'));
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => Number(localStorage.getItem('mapSplitRatio')))).toBeGreaterThan(0);
  await rootNode.dblclick();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => page.locator('.workspace .conversation-scroll').evaluate(element => element.scrollTop)).toBe(0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await toggle.click();
  await rootNode.dblclick();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  let notePreviewRequests = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === `/api/streams/${note.streamId}`) notePreviewRequests++; });
  const branchQuestion = map.messages.find(message => message.id === branch.questionMessageId)!;
  await panel.locator(`[data-map-message="${branchQuestion.id}"]`).click();
  await expect(detail.locator('.map-detail-quote')).toContainText(source.selection_text.slice(0, 2));
  await panel.locator(`[data-map-message="${noteMessage.id}"]`).click();
  await expect(detail.locator('.map-detail-quote')).toContainText(branchSource.selection_text.slice(0, 2));
  await expect(detail.locator('strong')).toHaveText('深层笔记内容');
  await panel.locator(`[data-map-message="${branchQuestion.id}"]`).hover();
  await page.waitForTimeout(200);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  const branchNode = panel.locator(`[data-map-message="${branchQuestion.id}"]`);
  const instantSelection = await branchNode.evaluate(async element => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return element.getAttribute('aria-pressed');
  });
  expect(instantSelection).toBe('true');
  await panel.locator(`[data-map-message="${noteMessage.id}"]`).click();
  await expect(detail.locator('strong')).toHaveText('深层笔记内容');
  expect(notePreviewRequests).toBe(1);
  await detail.getByRole('button', { name: '关闭消息预览' }).click();
  await expect(detail).toHaveCount(0);
  await panel.locator(`[data-map-message="${noteMessage.id}"]`).hover();
  await expect(page.getByRole('tooltip')).toContainText('深层笔记内容');
  await expect(page.locator('.map-preview-quote')).toContainText(branchSource.selection_text.slice(0, 2));
  const search = page.getByRole('searchbox', { name: '搜索对话地图' });
  await expect(page.locator('.topbar-map-controls').getByRole('searchbox')).toBeVisible();
  await expect(panel.locator('.conversation-map-toolbar')).toHaveCount(0);
  await search.fill('深层笔记内容');
  await expect(page.locator('.map-search-count')).toHaveText('1 / 1');
  await expect(detail).toContainText('深层笔记内容');
  await expect(detail.locator('strong')).toHaveText('深层笔记内容');
  await expect(detail.locator('.map-preview-match')).toHaveCount(1);
  await expect(panel.locator(`[data-map-message="${noteMessage.id}"]`)).toHaveAttribute('data-search-match', 'true');
  await search.fill('找不到的地图内容');
  await expect(page.locator('.map-search-count')).toHaveText('无结果');
  await page.getByRole('button', { name: '清除地图搜索' }).click();
  await expect(search).toHaveValue('');
  await expect(panel.locator('.conversation-map-toolbar')).toHaveCount(0);
  await search.fill('深层笔记内容');
  await expect(page.locator('.map-search-count')).toHaveText('1 / 1');
  await page.getByRole('button', { name: '打开搜索结果' }).click();
  await expect(page.locator('.branch-dialog')).toHaveCount(2);
  await expect(page.locator(`.top-layer [data-message="${noteMessage.id}"]`)).toContainText('深层笔记内容');
  await expect(page.locator('.top-layer .search-jump-highlight')).toHaveAttribute('data-slot', /.+/);
  // Give the note a long document so every tested size exercises scrolling.
  await page.locator('.top-layer .messages').evaluate(element=>{const spacer=document.createElement('div');spacer.style.height='1800px';element.append(spacer);});
  // Clip the stationary parent, including the compositor's scrolling layer edge.
  for (const height of [440, 601.125, 601.375, 702.5]) {
    await page.locator('.top-layer').evaluate((element,height) => { (element as HTMLElement).style.height = `${height}px`; },height);
    expect(await page.locator('.branch-dialog .conversation-reading').evaluateAll(elements => elements.every(element=>{
      const style=getComputedStyle(element);
      return style.maskImage.includes('calc(100% - 4px)') && style.clipPath==='inset(0px 0px 1px)';
    }))).toBe(true);
    const reading=page.locator('.top-layer .conversation-scroll');
    await reading.evaluate(element=>element.scrollTop=element.scrollHeight/2);
    expect(await reading.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  }

  await expect(page.locator('.search-jump-highlight')).toHaveCount(0);
  await page.locator('.top-layer').getByRole('button', { name: '主对话', exact: true }).click();
  await expect(page.locator('.branch-dialog')).toHaveCount(0);
  await toggle.click();
  const backdrop = page.getByRole('button', { name: '关闭对话地图', exact: true });
  const backdropBounds = await backdrop.boundingBox();
  await page.mouse.click(backdropBounds!.x + 12, backdropBounds!.y + backdropBounds!.height - 12);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: /^文档：/ })).toHaveCount(0);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await page.getByRole('checkbox', { name: '窗口背景模糊', exact: true }).check();
  await page.getByRole('button', { name: '回到对话', exact: true }).click();
  await toggle.click();
  await expect(page.locator('.conversation-map-backdrop')).toHaveClass(/blurred/);
  expect(await page.locator('.conversation-map-backdrop').evaluate(element => getComputedStyle(element).backdropFilter)).toBe('blur(3px)');
  await toggle.click();
  await expect(panel).toBeHidden();
});

test('AI markers are opt-in, use the current composer, expand in place and reveal search hits', async ({ page, request }) => {
  const session = await (await request.post('/api/sessions', { data: { title: '标记测试' } })).json();
  await request.put('/api/settings', { data: { fakeDelay: 0 } });
  const generation = await (await request.post(`/api/streams/${session.root_stream_id}/messages`, {
    data: { text: '定位标记问题', modelId: 'fake', requestId: randomUUID() }
  })).json();
  await (await request.get(`/api/generations/${generation.generationId}/events`)).text();
  const modelName = `地图模拟接口-${randomUUID().slice(0, 8)}`;
  const model = await (await request.post('/api/models', { data: {
    name: modelName, baseUrl: 'http://127.0.0.1:1/v1', model: 'stub-model', supportsImages: false,
    apiType: 'chat', parameters: []
  } })).json();
  expect(model.id).toBeTruthy();
  const calls: string[] = [];
  await page.route('**/map/annotations', async route => {
    calls.push(route.request().postDataJSON().modelId);
    await route.fulfill({ json: { groups: [{ messageIds: [generation.questionMessageId, generation.messageId], question: '如何定位？', answer: '使用搜索。' }] } });
  });
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('lastSession', id), session.id);
  await page.reload();
  await page.getByRole('button', { name: '切换模型' }).click();
  await page.getByRole('menuitemradio', { name: modelName, exact: true }).click();
  const toggle = page.getByRole('button', { name: '对话地图', exact: true });
  const mark = page.getByRole('button', { name: 'AI 标记' });
  const group = page.locator('.map-group-bar');
  const dots = page.locator('.conversation-map-node:visible');
  const question = page.locator('.map-question:visible');
  const canvas = page.locator('.conversation-map-canvas');
  const geometry = () => canvas.evaluate(el => ({
    size: [el.clientWidth, el.clientHeight],
    nodes: Array.from(el.querySelectorAll<HTMLElement>('.conversation-map-node'), n => [n.offsetLeft, n.offsetTop, n.firstElementChild!.clientHeight]),
    paths: Array.from(el.querySelectorAll('path'), path => path.getAttribute('d'))
  }));
  await toggle.click();
  await expect(dots).toHaveCount(2);
  await expect(question).toHaveCount(0);
  expect(calls).toEqual([]);
  const original = await geometry();
  await mark.click();
  await expect(group).toHaveText('2');
  await expect(group).toHaveCSS('opacity', '1');
  expect(calls).toEqual([model.id]);
  await expect(dots).toHaveCount(0);
  await expect(question).toHaveText('如何定位？');
  await expect.poll(() => canvas.evaluate(el => el.getAnimations().length)).toBe(0);
  const labeled = await geometry();
  expect(labeled.size[0]).toBeGreaterThan(original.size[0]);
  // Reverse halfway through the fade. The cover should be replaced by its
  // dots at the same position, without jumping to either end of the fade.
  const fade = await mark.evaluate(async button => {
    if (!(button instanceof HTMLButtonElement)) throw new Error("Expected the AI marker button");
    const cover = document.querySelector<HTMLElement>('.map-group-bar')!;
    const dot = document.querySelector<HTMLElement>('.conversation-map-node')!;
    const alpha = (el: HTMLElement) => Number(getComputedStyle(el).opacity);
    button.click();
    await Promise.resolve();
    const fading = [cover, dot].map(el => el.getAnimations().find(a =>
      a instanceof CSSTransition && a.transitionProperty === 'opacity')!);
    for (const animation of fading) animation.currentTime = 75;
    const before = alpha(cover), underneath = alpha(dot);
    button.click();
    await Promise.resolve();
    return { before, underneath, after: alpha(cover) };
  });
  expect(fade.before).toBeGreaterThan(0);
  expect(fade.before).toBeLessThan(1);
  expect(fade.underneath).toBeCloseTo(1 - fade.before);
  expect(fade.after).toBeCloseTo(fade.before);
  await expect(group).toHaveCSS('opacity', '1');
  await expect.poll(geometry).toEqual(labeled);
  const box = await canvas.boundingBox();
  await group.hover();
  await expect(page.getByRole('tooltip')).toContainText('使用搜索。');
  await group.click();
  await expect(dots).toHaveCount(2);
  expect(await canvas.boundingBox()).toEqual(box);
  await question.click();
  await expect(dots).toHaveCount(0);
  await page.getByRole('searchbox', { name: '搜索对话地图' }).fill('定位标记问题');
  await expect(page.locator('.map-search-current')).toBeVisible();
  await expect(page.locator('.map-message-detail')).toContainText('定位标记问题');
  await mark.click();
  await expect(question).toHaveCount(0);
  await expect.poll(geometry).toEqual(original);
  await mark.click();
  await expect(question).toHaveCount(1);
  expect(calls).toHaveLength(1);
  await expect.poll(geometry).toEqual(labeled);
  await toggle.click();
  await toggle.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await expect(question).toHaveCount(0);
  expect(calls).toHaveLength(1);
  await page.route('**/map/annotations', async route => {
    await new Promise<void>(resolve => setTimeout(resolve, 500));
    await route.fulfill({ json: { groups: [] } });
  });
  await mark.click();
  await page.getByRole('button', { name: '停止标记' }).click();
  await expect(mark).toBeEnabled();
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await expect(dots).toHaveCount(2);
  await page.route('**/map/annotations', route => route.fulfill({
    status: 502, json: { error: { message: '模型返回的标记不完整或分组无效，已保留原地图' } }
  }));
  await mark.click();
  await expect(page.getByText('模型返回的标记不完整或分组无效，已保留原地图')).toBeVisible();
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await expect(dots).toHaveCount(2);
  await expect(question).toHaveCount(0);
});

test('saved summaries reopen automatically and the update animates only the changed area', async ({ page, request }) => {
  const session = await (await request.post('/api/sessions', { data: { title: '增量标记' } })).json();
  await request.put('/api/settings', { data: { fakeDelay: 0 } });
  const add = async (text: string) => {
    const result = await (await request.post(`/api/streams/${session.root_stream_id}/messages`, {
      data: { text, modelId: 'fake', requestId: randomUUID() }
    })).json();
    await (await request.get(`/api/generations/${result.generationId}/events`)).text();
  };
  await add('第一组');
  await add('第二组');
  const toggle = page.getByRole('button', { name: '对话地图', exact: true });
  const mark = page.getByRole('button', { name: 'AI 标记', exact: true });
  const update = page.getByRole('button', { name: '更新标记' });
  const labels = page.locator('.map-question:visible');
  let calls = 0;
  page.on('request', r => { if (r.url().endsWith('/map/annotations')) calls++; });
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('lastSession', id), session.id);
  await page.reload();
  await toggle.click();
  await mark.click();
  await expect(labels).toHaveText(['第一组', '第二组']);
  await page.reload();
  await toggle.click();
  await expect(labels).toHaveText(['第一组', '第二组']);
  expect(calls).toBe(1);
  await toggle.click();
  await add('第三组');
  await toggle.click();
  await expect(update).toBeEnabled();
  await expect(labels).toHaveText(['第一组', '第二组']);
  await expect(page.locator('.conversation-map-node:visible')).toHaveCount(2);
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/map/annotations', async route => {
    await waiting;
    if (!route.request().failure()) await route.continue();
  }, { times: 1 });
  await update.click();
  await expect(labels).toHaveText(['第一组']);
  await expect(page.locator('[data-processing=active]')).toHaveCount(4);
  await expect(page.locator('[data-processing=active] span').first()).toHaveCSS('animation-name', 'map-scan');
  await page.getByRole('button', { name: '停止标记' }).click();
  await expect(labels).toHaveText(['第一组', '第二组']);
  finish();
  await update.click();
  await expect(labels).toHaveText(['第一组', '第二组', '第三组']);
  await expect(page.locator('[data-processing]')).toHaveCount(0);
  await page.reload();
  await toggle.click();
  await expect(labels).toHaveText(['第一组', '第二组', '第三组']);
  expect(calls).toBe(3);
});

import { expect, test } from '@playwright/test';
import type { Message, Session } from '../../shared/types';

test('outline fades between answers and disappears for an answer without headings', async ({ page, request }) => {
  await request.put('/api/settings', { data: { showOutline: true } });
  const paragraph = '用于验证多条消息之间的目录切换。'.repeat(200);
  const sessions: Session[] = [];
  for (const markdown of [`## 前一回答\n\n${paragraph}`, `## 后一回答\n\n${paragraph}`, paragraph]) {
    sessions.push(await (await request.post('/api/documents/import', { data: { name: '目录过渡.md', markdown, resources: [] } })).json());
  }
  const messages: Message[] = [];
  for (const session of sessions) {
    const stream = await (await request.get(`/api/streams/${session.root_stream_id}`)).json();
    messages.push({ ...stream.messages[0], role: 'assistant', ordinal: messages.length });
  }
  await page.route(`**/api/streams/${sessions[0].root_stream_id}`, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), messages } });
  });
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('lastSession', id), sessions[0].id);
  await page.reload();
  const outline = page.getByRole('navigation', { name: '当前回答目录' });
  await expect(outline).toContainText('前一回答');
  const jump = async (index: number) => page.locator('.workspace .conversation-scroll').evaluate((element, index) => {
    const message = element.querySelectorAll<HTMLElement>('[data-message]')[index];
    element.scrollTo({ top: element.scrollTop + message.getBoundingClientRect().top - element.getBoundingClientRect().top - 8, behavior: 'instant' });
  }, index);
  await jump(1);
  await expect(outline).toContainText('后一回答');
  await expect.poll(() => outline.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
  await jump(2);
  await expect(page.locator('.workspace .message-outline')).toHaveCount(0);
  await jump(0);
  await expect(outline).toContainText('前一回答');
  await page.emulateMedia({reducedMotion:'reduce'});
  const controls=page.getByRole('navigation',{name:'阅读定位',exact:true});
  await expect(controls.getByRole('button')).toHaveCount(4);
  const firstControl=controls.getByRole('button').first();
  await expect.poll(()=>firstControl.evaluate(el=>getComputedStyle(el).opacity)).toBe('0');
  await page.locator('.workspace .conversation-scroll').hover({position:{x:50,y:100}});await page.mouse.wheel(0,1);
  await expect.poll(()=>firstControl.evaluate(el=>getComputedStyle(el).opacity)).toBe('1');
  await expect.poll(()=>firstControl.evaluate(el=>getComputedStyle(el).opacity)).toBe('0');
  await controls.hover();await expect.poll(()=>firstControl.evaluate(el=>getComputedStyle(el).opacity)).toBe('1');

  await controls.getByRole('button',{name:'定位到下一条消息',exact:true}).click();await expect(outline).toContainText('后一回答');
  await controls.getByRole('button',{name:'定位到上一条消息',exact:true}).click();await expect(outline).toContainText('前一回答');
  const bottom=controls.getByRole('button',{name:'定位到底部',exact:true});
  const muted=await bottom.evaluate(el=>getComputedStyle(el).color);await bottom.hover();
  await expect.poll(()=>bottom.evaluate(el=>getComputedStyle(el).color)).not.toBe(muted);
  await bottom.click();
  await expect.poll(()=>page.locator('.workspace .conversation-scroll').evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThan(2);
  await controls.getByRole('button',{name:'定位到顶端',exact:true}).click();
  await expect.poll(()=>page.locator('.workspace .conversation-scroll').evaluate(el=>el.scrollTop)).toBe(0);
});

test('answer outline tracks headings, jumps, collapses and hides short messages', async ({ page, request }) => {
  await request.put('/api/settings', { data: { showOutline: true, theme: 'light' } });
  const paragraph = '这是一段用于验证目录定位的长正文，滚动到标题时应保持目录可见。'.repeat(70);
  const markdown = `## 第一部分\n\n${paragraph}\n\n### 细节说明\n\n${paragraph}\n\n## 第二部分\n\n${paragraph}\n\n\`\`\`md\n## 代码中的标题\n\`\`\``;
  const response = await request.post('/api/documents/import', { data: { name: '目录验证.md', markdown, resources: [] } });
  const imported = await response.json();
  await page.route('**/api/streams/*', async route => {
    const response = await route.fetch();
    const stream = await response.json();
    stream.messages.forEach((message: { role: string }) => { message.role = 'assistant'; });
    await route.fulfill({ response, json: stream });
  });
  await page.goto('/');
  await page.evaluate(id => localStorage.setItem('lastSession', id), imported.id);
  await page.reload();
  const outline = page.getByRole('navigation', { name: '当前回答目录' });
  await expect(outline).toBeVisible();
  await expect(outline.locator('.message-outline-items button')).toHaveCount(3);
  const surface = await outline.evaluate(element => ({ background: getComputedStyle(element).backgroundColor, page: getComputedStyle(element.closest('.workspace')!).backgroundColor }));
  expect(surface.background).toContain(surface.page);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const dark = await outline.evaluate(element => {
    const style = getComputedStyle(element), selection = getComputedStyle(document.querySelector('.message-content p')!, '::selection');
    return { background: style.backgroundColor, page: getComputedStyle(element.closest('.workspace')!).backgroundColor, image: style.backgroundImage, mask: style.maskImage, shadow: style.boxShadow, selection: selection.backgroundColor, text: selection.color };
  });
  expect(dark.background).toBe(dark.page);
  expect(dark.image).toBe('none');
  expect(dark.mask).toContain('linear-gradient');
  expect(dark.shadow).toBe('none');
  expect(dark.selection).toBe('rgb(64, 85, 119)');
  expect(dark.text).toBe('rgb(240, 240, 240)');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  const heading = page.locator('.workspace .message-content h2').first();
  await heading.hover();
  await expect(heading).toHaveAttribute('data-marker-fits', 'true');
  await expect.poll(() => heading.evaluate(element => getComputedStyle(element, '::after').opacity)).toBe('1');
  expect(await heading.evaluate(element => getComputedStyle(element, '::after').content)).toBe('"##"');
  await expect(heading).toHaveText('第一部分');
  await heading.evaluate(element => { element.style.width = '80px'; });
  await expect(heading).toHaveAttribute('data-marker-fits', 'false');
  await heading.evaluate(element => { element.style.removeProperty('width'); });
  await outline.getByRole('button', { name: '第二部分', exact: true }).click();
  await expect(outline.getByRole('button', { name: '第二部分', exact: true })).toHaveAttribute('aria-current', 'location');
  const distance = await page.locator('.workspace .message-content h2').last().evaluate(element => element.getBoundingClientRect().top - element.closest('.conversation-scroll')!.getBoundingClientRect().top);
  expect(Math.abs(distance - 12)).toBeLessThan(3);
  await outline.getByRole('button', { name: '收起目录', exact: true }).click();
  await expect(outline.getByRole('button', { name: '展开目录', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(outline.getByRole('button', { name: '第二部分', exact: true })).toHaveCount(0);
  await expect.poll(() => outline.locator('.message-outline-collapse').evaluate(element => element.getBoundingClientRect().height)).toBe(0);
  await outline.getByRole('button', { name: '展开目录', exact: true }).click();
  await expect(outline.locator('.message-outline-items button')).toHaveCount(3);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await page.getByRole('checkbox', { name: '显示回答目录', exact: true }).uncheck();
  await expect.poll(async () => (await (await request.get('/api/settings')).json()).showOutline).toBe(false);
  await page.getByRole('button', { name: '回到对话', exact: true }).click();
  await expect(outline).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.workspace .message-content h2').first()).toBeVisible();
  await expect(outline).toHaveCount(0);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await page.getByRole('checkbox', { name: '显示回答目录', exact: true }).check();
  await page.getByRole('button', { name: '回到对话', exact: true }).click();
  await expect(outline).toBeVisible();
  const short = await (await request.post('/api/documents/import', { data: { name: '短回答.md', markdown: '## 标题\n\n短正文。', resources: [] } })).json();
  await page.evaluate(id => localStorage.setItem('lastSession', id), short.id);
  await page.reload();
  await expect(page.locator('.workspace .message-content h2')).toBeVisible();
  await expect(outline).toHaveCount(0);
});


test('imported article shows an outline without changing its user role',async({page,request})=>{
  await request.put('/api/settings',{data:{showOutline:true}});
  const paragraph='导入文章目录验证。'.repeat(350);
  const imported=await(await request.post('/api/documents/import',{data:{name:'文章.md',markdown:`# 文章标题\n\n## 背景介绍\n\n${paragraph}\n\n### 详细过程\n\n${paragraph}\n\n## 总结\n\n${paragraph}`,resources:[]}})).json();
  await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),imported.id);await page.reload();
  await expect(page.locator('[data-document].message-user')).toHaveCount(1);
  const outline=page.getByRole('navigation',{name:'当前回答目录'});
  await expect(outline).toBeVisible();await expect(outline.locator('.message-outline-items button')).toHaveCount(3);
  await outline.getByRole('button',{name:'总结',exact:true}).click();
  await expect(outline.getByRole('button',{name:'总结',exact:true})).toHaveAttribute('aria-current','location');
  await outline.getByRole('button',{name:'收起目录',exact:true}).click();
  await expect(outline.getByRole('button',{name:'展开目录',exact:true})).toBeVisible();
});


test('long document outline compacts to six rows and navigation appears with two AI messages',async({page,request})=>{
  await request.put('/api/settings',{data:{showOutline:true}});
  const markdown=Array.from({length:12},(_,i)=>`## 章节${i+1}\n\n${'长论文正文。'.repeat(80)}\n\n### 子节${i+1}\n\n${'细节段落。'.repeat(80)}`).join('\n\n');
  const imported=await(await request.post('/api/documents/import',{data:{name:'长论文.md',markdown,resources:[]}})).json();
  await page.route(`**/api/streams/${imported.root_stream_id}`,async route=>{
    const response=await route.fetch(),stream=await response.json();
    stream.messages[0].role='assistant';stream.messages.push({...stream.messages[0],id:'second-outline-message',ordinal:1,slots:[],document_name:null,content_markdown:'',status:'complete'});
    await route.fulfill({response,json:stream});
  });
  await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),imported.id);await page.reload();
  await expect(page.getByRole('navigation',{name:'消息定位'}).getByRole('button')).toHaveCount(2);
  const outline=page.getByRole('navigation',{name:'当前回答目录'});
  await expect(outline.locator('.message-outline-items button')).toHaveCount(24);
  await outline.getByRole('button',{name:'精简目录',exact:true}).click();
  await expect(outline.getByRole('button', {name:/^章节/})).toHaveCount(12);
  const hidden=outline.locator('.outline-entry-sub').first();
  await expect.poll(()=>hidden.evaluate(el=>el.getBoundingClientRect().height)).toBe(0);
  expect(await hidden.evaluate(el=>getComputedStyle(el).transitionDuration)).toContain('0.2s');
  const items=outline.locator('.message-outline-items');
  const sizes=await items.evaluate(el=>({height:el.clientHeight,total:el.scrollHeight,row:el.querySelector('button')!.getBoundingClientRect().height}));
  expect(sizes.height).toBeLessThanOrEqual(sizes.row*6+5);expect(sizes.total).toBeGreaterThan(sizes.height);
  await items.hover();await page.mouse.wheel(0,200);await expect.poll(()=>items.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await outline.getByRole('button',{name:'显示全部标题',exact:true}).click();await expect(outline.locator('.outline-subheading')).toHaveCount(12);
  await request.delete(`/api/sessions/${imported.id}`);
});


test('outline adapts its two levels to the highest heading in the current message',async({page,request})=>{
  await request.put('/api/settings',{data:{showOutline:true}});
  await page.emulateMedia({reducedMotion:'reduce'});
  for (const level of [1,2,3,5,6]) {
    const paragraph='自动识别目录层级的长正文。'.repeat(220);
    const markdown=`${'#'.repeat(level)} 主标题\n\n${paragraph}\n\n${level<6?'#'.repeat(level+1)+' 子标题\n\n'+paragraph:''}\n\n${level<5?'#'.repeat(level+2)+' 深层标题\n\n'+paragraph:''}`;
    const session=await(await request.post('/api/documents/import',{data:{name:'自适应目录.md',markdown,resources:[]}})).json();
    await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
    const outline=page.getByRole('navigation',{name:'当前回答目录'});
    await expect(outline.getByRole('button',{name:'主标题',exact:true})).toBeVisible();
    await expect(outline.locator('.message-outline-items button')).toHaveCount(level===6?1:2);
    if(level<6)await expect(outline.locator('.outline-subheading')).toHaveText('子标题');
    await outline.getByRole('button',{name:'精简目录',exact:true}).click();
    await expect(outline.getByRole('button',{name:'主标题',exact:true})).toBeVisible();
    await expect(outline.getByRole('button',{name:'子标题',exact:true})).toHaveCount(0);
    await outline.getByRole('button',{name:'显示全部标题',exact:true}).click();
    if(level<6){
      await outline.getByRole('button',{name:'子标题',exact:true}).click();
      await expect(outline.getByRole('button',{name:'子标题',exact:true})).toHaveAttribute('aria-current','location');
      await outline.getByRole('button',{name:'精简目录',exact:true}).click();
      await expect(outline.getByRole('button',{name:'主标题',exact:true})).toHaveAttribute('aria-current','location');
    }
  }
});

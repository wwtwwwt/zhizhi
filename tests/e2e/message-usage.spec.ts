import { expect, test } from '@playwright/test';
import type { Stream } from '../../shared/types';
import type { MessageUsage } from '../../shared/usage';

test('message usage is opt-in, persists the preference and shows combined totals in main and branch replies',async({page,request})=>{
  await request.put('/api/settings',{data:{showMessageTokens:false,theme:'light'}});
  const session=await(await request.post('/api/documents/import',{data:{name:'用量验证.md',markdown:'合成回答，验证消息用量。',resources:[]}})).json();
  const source:Stream=await(await request.get(`/api/streams/${session.root_stream_id}`)).json();
  const branch=await(await request.post('/api/branches',{data:{sourceNodeId:source.messages[0].slots[0].node.id,start:0,end:2,selectedText:'合成',kind:'note',question:'分支回答',requestId:crypto.randomUUID()}})).json();
  const usage:MessageUsage={requests:3,reportedRequests:3,input:1200,cachedInput:768,output:300,total:1500,inputReportedRequests:3,outputReportedRequests:3};
  await page.route('**/api/streams/*',async route=>{
    const response=await route.fetch(),stream:Stream=await response.json();
    stream.messages=stream.messages.map(message=>({...message,role:'assistant',document_name:null,usage:stream.id===branch.streamId?{...usage,requests:1,reportedRequests:1,input:200,cachedInput:0,output:50,total:250,inputReportedRequests:1,outputReportedRequests:1}:usage}));
    await route.fulfill({response,json:stream});
  });
  try{
    await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
    await expect(page.locator('.workspace .message-assistant')).toHaveCount(1);await expect(page.locator('.message-usage')).toHaveCount(0);
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'通用',exact:true}).click();
    const toggle=page.getByRole('checkbox',{name:'显示消息 Token 用量',exact:true});await expect(toggle).not.toBeChecked();await toggle.check();
    await expect.poll(async()=> (await(await request.get('/api/settings')).json()).showMessageTokens).toBe(true);
    await page.getByRole('button',{name:'回到对话',exact:true}).click();
    const main=page.locator('.workspace .message-usage-summary');await expect(main).toContainText('1,500 Token');
    await expect(main.getByRole('tooltip')).toBeHidden();await main.hover();
    await expect(main.getByRole('tooltip')).toBeVisible();await expect(main.getByRole('tooltip')).toContainText('输入 1,200');await expect(main.getByRole('tooltip')).toContainText('输出 300');await expect(main.getByRole('tooltip')).toContainText('3 次模型请求，含工具循环');
    await expect(main.getByRole('tooltip').locator('.message-usage-cache')).toHaveText('缓存命中 768（64%）');
    const geometry=await main.evaluate(element=>{const usage=element.getBoundingClientRect(),body=element.closest('.message-content')!.getBoundingClientRect();return {right:Math.abs(usage.right-body.right),top:usage.top};});expect(geometry.right).toBeLessThan(2);
    await page.reload();await expect(main).toContainText('1,500 Token');
    await page.locator('.workspace mark').click();const dialog=page.getByRole('dialog',{name:'分支 1：合成',exact:true});
    const child=dialog.locator('.message-usage-summary');await expect(child).toContainText('250 Token');await child.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(child).toBeFocused();await expect(child.getByRole('tooltip')).toContainText('输入 200');await expect(child.getByRole('tooltip')).toContainText('输出 50');
    await expect(child.getByRole('tooltip')).not.toContainText('缓存命中');
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'通用',exact:true}).click();await page.getByRole('checkbox',{name:'显示消息 Token 用量',exact:true}).uncheck();await page.getByRole('button',{name:'回到对话',exact:true}).click();await expect(page.locator('.message-usage')).toHaveCount(0);
  }finally{await request.put('/api/settings',{data:{showMessageTokens:false}});await request.delete(`/api/sessions/${session.id}`);}
});

test('partial and absent token reports are explicit, with a readable dark tooltip and no user-message counter',async({page,request})=>{
  await request.put('/api/settings',{data:{showMessageTokens:true,theme:'dark'}});
  const session=await(await request.post('/api/documents/import',{data:{name:'缺失用量.md',markdown:'回答正文。',resources:[]}})).json();
  await page.route(`**/api/streams/${session.root_stream_id}`,async route=>{
    const response=await route.fetch(),stream:Stream=await response.json(),original=stream.messages[0];
    stream.messages=[{...original,document_name:null},{...original,id:crypto.randomUUID(),ordinal:1,role:'assistant',document_name:null,usage:{requests:2,reportedRequests:1,input:100,output:0,total:100,inputReportedRequests:1,outputReportedRequests:0}},{...original,id:crypto.randomUUID(),ordinal:2,role:'assistant',document_name:null,slots:[],usage:null}];
    await route.fulfill({response,json:stream});
  });
  try{
    await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
    await expect(page.locator('.message-user .message-usage')).toHaveCount(0);
    const summaries=page.locator('.workspace .message-usage-summary');await expect(summaries).toHaveCount(2);
    await expect(summaries.first()).toContainText('已知 100 Token');await summaries.first().hover();const tooltip=summaries.first().getByRole('tooltip');
    await expect(tooltip).toContainText('输入 100（部分）');await expect(tooltip).toContainText('输出 未返回');await expect(tooltip).toContainText('服务商用量未完整返回');
    expect(await tooltip.evaluate(element=>getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    await expect(summaries.last()).toContainText('— Token');await summaries.last().hover();await expect(summaries.last().getByRole('tooltip')).toContainText('不做估算');
  }finally{await request.put('/api/settings',{data:{showMessageTokens:false,theme:'system'}});await request.delete(`/api/sessions/${session.id}`);}
});

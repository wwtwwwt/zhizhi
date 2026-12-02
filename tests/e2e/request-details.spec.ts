import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import type { GenerationResult, Stream } from '../../shared/types';

async function finish(request:APIRequestContext,result:GenerationResult){const response=await request.get(`/api/generations/${result.generationId}/events`);expect(response.ok()).toBe(true);await response.body();}
test('raw request details open from the token tooltip in main and branch messages, fold content and copy the exact sent body',async({page,request})=>{
  await request.put('/api/settings',{data:{showMessageTokens:true,fakeDelay:0}});await request.put('/api/usage',{data:{enabled:true}});
  const models=await(await request.get('/api/models')).json(),model=models.find((value:any)=>value.provider==='fake');
  const session=await(await request.post('/api/sessions',{data:{title:'原始请求详情检查'}})).json();
  try{
    const generation=await(await request.post(`/api/streams/${session.root_stream_id}/messages`,{data:{text:'RAW主问题',modelId:model.id,requestId:crypto.randomUUID()}})).json();await finish(request,generation);
    const stream:Stream=await(await request.get(`/api/streams/${session.root_stream_id}`)).json();
    const node=stream.messages.find(message=>message.role==='assistant')!.slots.find(slot=>slot.node.selection_text.length>2)!.node;
    const branch=await(await request.post('/api/branches',{data:{sourceNodeId:node.id,start:0,end:2,selectedText:node.selection_text.slice(0,2),question:'RAW分支问题',modelId:model.id,requestId:crypto.randomUUID()}})).json();await finish(request,branch);
    const captured=await(await request.get(`/api/messages/${generation.messageId}/requests`)).json();expect(captured.requests).toHaveLength(1);
    await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
    const counter=page.locator('.workspace .message-usage-summary');await counter.hover();await counter.getByRole('button',{name:'查看详情',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'请求详情',exact:true});await expect(dialog).toBeVisible();await expect(dialog).toContainText('共 1 次模型请求');
    const system=dialog.locator('.request-fold').filter({has:page.locator(':scope > summary > span',{hasText:'系统提示'})});await expect(system).not.toHaveAttribute('open','');
    await dialog.getByText('系统提示',{exact:true}).click();await dialog.getByText('messages[0] · system',{exact:true}).click();await expect(system.locator('pre')).not.toBeEmpty();
    await dialog.getByText('对话内容',{exact:true}).click();await dialog.getByText('messages[1] · user',{exact:true}).click();await expect(dialog.locator('pre').filter({hasText:'RAW主问题'})).toHaveCount(1);
    await dialog.getByText('完整原始 JSON',{exact:true}).click();await expect(dialog.locator('.request-raw pre')).toHaveText(captured.requests[0].raw);
    await page.evaluate(()=>{Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async(value:string)=>{(window as any).copiedRequest=value;}});});await dialog.getByRole('button',{name:'复制原始 JSON',exact:true}).click();expect(await page.evaluate(()=>(window as any).copiedRequest)).toBe(captured.requests[0].raw);
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
    await page.locator(`.workspace mark[data-branch="${branch.branch.id}"]`).click();
    const branchDialog=page.locator('.branch-dialog.top-layer');const child=branchDialog.locator('.message-usage-summary');await child.hover();await child.getByRole('button',{name:'查看详情',exact:true}).click();
    await expect(dialog).toBeVisible();await expect(dialog).toContainText('共 1 次模型请求');await dialog.getByText('完整原始 JSON',{exact:true}).click();await expect(dialog.locator('.request-raw pre')).toContainText('RAW分支问题');
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(branchDialog).toBeVisible();
  }finally{await request.put('/api/settings',{data:{showMessageTokens:false}});await request.delete(`/api/sessions/${session.id}`);}
});

test('tool-loop details keep each request, classify native Responses fields and explain unavailable historical payloads',async({page,request})=>{
  await request.put('/api/settings',{data:{showMessageTokens:true,theme:'dark'}});
  const session=await(await request.post('/api/documents/import',{data:{name:'循环请求检查.md',markdown:'合成回答',resources:[]}})).json();
  await page.route(`**/api/streams/${session.root_stream_id}`,async route=>{const response=await route.fetch(),stream:Stream=await response.json();stream.messages[0]={...stream.messages[0],role:'assistant',document_name:null};await route.fulfill({response,json:stream});});
  const bodies=[{model:'stub',instructions:'系统规则',input:[{role:'user',content:[{type:'input_text',text:'<memory>常驻偏好</memory>'}]},{role:'user',content:'查资料'}],tools:[{type:'function',name:'memory_read',parameters:{type:'object'}}],store:false},{model:'stub',instructions:'系统规则',input:[{type:'function_call',call_id:'call',name:'memory_read',arguments:'{}'},{type:'function_call_output',call_id:'call',output:'工具资料'},{type:'reasoning',encrypted_content:'opaque-synthetic-signature'}],store:false}];
  let unavailable=false;
  await page.route(`**/api/messages/*/requests`,async route=>route.fulfill({json:{generationId:'synthetic',requests:unavailable?[]:bodies.map((body,index)=>({sequence:index+1,api:'responses',sentAt:new Date().toISOString(),raw:JSON.stringify(body),bytes:JSON.stringify(body).length})),reason:unavailable?'此消息没有可用的原始请求。重启后缓存已清除。':undefined}}));
  try{
    await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();const counter=page.locator('.workspace .message-usage-summary');await counter.hover();await counter.getByRole('button',{name:'查看详情',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'请求详情',exact:true});await expect(dialog).toContainText('共 2 次模型请求');await expect(dialog.getByText('记忆资料',{exact:true})).toBeVisible();await expect(dialog.getByText('工具定义',{exact:true})).toBeVisible();
    await dialog.getByText('第 2 次请求',{exact:true}).click();await expect(dialog.getByText('工具调用',{exact:true})).toBeVisible();await expect(dialog.getByText('工具结果',{exact:true})).toBeVisible();await expect(dialog.getByText('推理协议',{exact:true})).toBeVisible();
    await dialog.getByText('工具结果',{exact:true}).click();await dialog.getByText('input[1] · function_call_output',{exact:true}).click();await expect(dialog.locator('pre')).toContainText('工具资料');
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);unavailable=true;await counter.hover();await counter.getByRole('button',{name:'查看详情',exact:true}).click();await expect(dialog).toContainText('重启后缓存已清除');await expect(dialog.locator('.request-step')).toHaveCount(0);
  }finally{await request.put('/api/settings',{data:{showMessageTokens:false,theme:'system'}});await request.delete(`/api/sessions/${session.id}`);}
});

import {test,expect} from '@playwright/test';
test('memory management autosaves, filters, disables without deletion and clears after confirmation',async({page,request})=>{
 await request.delete('/api/memory',{data:{confirm:'CLEAR_MEMORY'}});await request.put('/api/settings',{data:{memoryEnabled:false}});
 const document=await(await request.post('/api/documents/import',{data:{name:'记忆来源.md',markdown:'学习 SCIP 变量状态。',resources:[]}})).json();
 const stream=await(await request.get(`/api/streams/${document.root_stream_id}`)).json();const source=stream.messages[0];
 const topic=await(await request.post('/api/memory/topics',{data:{title:'SCIP 学习记录',category:'运筹优化',summary:'变量和 LP 列的区别',keywords:['SCIP'],entries:[{section:'变量状态',kind:'inference',text:'可能需要举例说明。',evidence:'用户继续追问',sources:[{messageId:source.id,nodeId:source.slots[0].node.id,excerpt:'学习 SCIP 变量状态。'}]}],removeEntryIds:[]}})).json();
 await page.goto('/settings');await page.getByRole('tab',{name:'记忆 Beta',exact:true}).click();
 const memoryToggle=page.getByRole('checkbox',{name:'启用记忆',exact:true});
 await expect(memoryToggle).not.toBeChecked();await memoryToggle.check();
 await expect.poll(async()=> (await(await request.get('/api/settings')).json()).memoryEnabled).toBe(true);
 await expect(page.locator('.memory-topic-list .memory-topic')).toHaveCount(1);
 await page.getByRole('textbox',{name:'搜索记忆',exact:true}).fill('不存在');await expect(page.locator('.memory-topic-list .memory-topic')).toHaveCount(0);
 await page.getByRole('textbox',{name:'搜索记忆',exact:true}).fill('SCIP');await page.locator('.memory-topic-list .memory-topic').click();
 await page.getByRole('textbox',{name:'记忆内容',exact:true}).fill('用户已明确说理解了变量状态。');await page.getByRole('combobox',{name:'依据类型',exact:true}).selectOption('user');
 await expect.poll(async()=>{const value=await(await request.get(`/api/memory/topics/${topic.id}`)).json();return value.entries[0].text;}).toBe('用户已明确说理解了变量状态。');
 await page.getByText('来源与更新时间',{exact:true}).click();await page.getByRole('button',{name:'来源对话',exact:true}).click();
 await expect(page).toHaveURL(/\/$/);await expect(page.locator('.workspace [data-message]')).toContainText('学习 SCIP 变量状态。');
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'记忆 Beta',exact:true}).click();
 await page.getByRole('checkbox',{name:'启用记忆',exact:true}).uncheck();
 await expect.poll(async()=> (await(await request.get('/api/settings')).json()).memoryEnabled).toBe(false);
 expect((await(await request.get('/api/memory')).json()).topics).toHaveLength(1);
 await page.locator('.memory-topic-list .memory-topic').click();await page.getByRole('button',{name:'删除记忆主题',exact:true}).click();await page.getByRole('button',{name:'取消',exact:true}).click();
 await page.getByRole('button',{name:'全部主题',exact:true}).click();await page.getByRole('button',{name:'清空全部记忆',exact:true}).click();
 const confirm=page.getByRole('dialog',{name:'清空全部记忆',exact:true});await expect(confirm).toBeVisible();
 await confirm.getByRole('button',{name:'取消',exact:true}).click();expect((await(await request.get('/api/memory')).json()).topics).toHaveLength(1);
 await page.getByRole('button',{name:'清空全部记忆',exact:true}).click();await page.getByRole('button',{name:'确认清空记忆',exact:true}).click();
 await expect(page.getByText('暂无记忆。',{exact:true})).toBeVisible();
 await request.delete(`/api/sessions/${document.id}`);
});

test('concurrent memory edits preserve the local draft until explicitly reloaded',async({page,request})=>{
 const topic=await(await request.post('/api/memory/topics',{data:{title:'并发记忆编辑',category:'preferences',summary:'旧摘要',keywords:[],entries:[{section:'confirmed',kind:'user',text:'旧内容',evidence:'用户说明',sources:[{excerpt:'原始依据'}]}],removeEntryIds:[]}})).json();
 await page.goto('/settings');await page.getByRole('tab',{name:'记忆 Beta',exact:true}).click();await page.locator('.memory-topic-list .memory-topic').filter({hasText:'并发记忆编辑'}).click();
 await request.put(`/api/memory/topics/${topic.id}`,{data:{expectedRevision:topic.revision,summary:'另一分支修改的摘要',entries:[],removeEntryIds:[]}});
 const editor=page.getByRole('textbox',{name:'记忆内容',exact:true});await editor.fill('本地尚未保存的修改');
 await expect(page.getByRole('button',{name:'载入最新版本（放弃未保存修改）',exact:true})).toBeVisible();await expect(editor).toHaveValue('本地尚未保存的修改');
 await page.getByRole('button',{name:'全部主题',exact:true}).click();await expect(editor).toHaveValue('本地尚未保存的修改');
 await page.getByRole('button',{name:'载入最新版本（放弃未保存修改）',exact:true}).click();await expect(page.getByRole('textbox',{name:'记忆摘要',exact:true})).toHaveValue('另一分支修改的摘要');
 await page.getByRole('button',{name:'删除记忆主题',exact:true}).click();await page.getByRole('button',{name:'确认删除主题',exact:true}).click();
 await expect(page.locator('.memory-topic-list .memory-topic').filter({hasText:'并发记忆编辑'})).toHaveCount(0);
});


test('main memory editor autosaves permanent instructions while topic classifications are free text',async({page,request})=>{
 await request.delete('/api/memory',{data:{confirm:'CLEAR_MEMORY'}});
 await page.goto('/settings');await page.getByRole('tab',{name:'记忆 Beta',exact:true}).click();
 await page.getByRole('button',{name:/常驻记忆 · MEMORY.md/}).click();
 await page.getByRole('textbox',{name:'常驻记忆正文',exact:true}).fill('## 表达偏好\n回答时先给具体例子。');
 await expect.poll(async()=> (await(await request.get('/api/memory/main')).json()).content).toBe('## 表达偏好\n回答时先给具体例子。');
 await page.getByRole('button',{name:'全部主题',exact:true}).click();
 const topic=await(await request.post('/api/memory/topics',{data:{title:'图神经网络论文',category:'机器学习',summary:'研究学习型预求解',keywords:['GNN'],entries:[{section:'研究假设',kind:'inference',text:'需要比较基线。',evidence:'讨论实验设计',sources:[]}],removeEntryIds:[]}})).json();
 await page.getByRole('button',{name:'刷新记忆',exact:true}).click();await page.locator('.memory-topic-list .memory-topic').filter({hasText:'图神经网络论文'}).click();
 await page.getByRole('textbox',{name:'主题分类',exact:true}).fill('组合优化与机器学习');
 await page.getByRole('textbox',{name:'条目分组',exact:true}).fill('实验设计');
 await expect.poll(async()=> (await(await request.get(`/api/memory/topics/${topic.id}`)).json()).category).toBe('组合优化与机器学习');
 expect((await(await request.get('/api/memory/main')).json()).content).toContain('先给具体例子');
 await request.delete('/api/memory',{data:{confirm:'CLEAR_MEMORY'}});
});

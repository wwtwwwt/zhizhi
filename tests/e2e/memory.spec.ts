import {test,expect} from '@playwright/test';
test('memory management autosaves, filters, disables without deletion and clears after confirmation',async({page,request})=>{
 await request.delete('/api/memory',{data:{confirm:'CLEAR_MEMORY'}});await request.put('/api/settings',{data:{memoryEnabled:true}});
 const document=await(await request.post('/api/documents/import',{data:{name:'记忆来源.md',markdown:'学习 SCIP 变量状态。',resources:[]}})).json();
 const stream=await(await request.get(`/api/streams/${document.root_stream_id}`)).json();const source=stream.messages[0];
 const topic=await(await request.post('/api/memory/topics',{data:{title:'SCIP 学习记录',category:'learning',summary:'变量和 LP 列的区别',keywords:['SCIP'],entries:[{section:'learning',kind:'inference',text:'可能需要举例说明。',evidence:'用户继续追问',sources:[{messageId:source.id,nodeId:source.slots[0].node.id,excerpt:'学习 SCIP 变量状态。'}]}],removeEntryIds:[]}})).json();
 await page.goto('/settings');await page.getByRole('tab',{name:'记忆',exact:true}).click();
 await expect(page.getByRole('checkbox',{name:'启用记忆',exact:true})).toBeChecked();
 await expect(page.locator('.memory-topic')).toHaveCount(1);
 await page.getByRole('textbox',{name:'搜索记忆',exact:true}).fill('不存在');await expect(page.locator('.memory-topic')).toHaveCount(0);
 await page.getByRole('textbox',{name:'搜索记忆',exact:true}).fill('SCIP');await page.locator('.memory-topic').click();
 await page.getByRole('textbox',{name:'记忆内容',exact:true}).fill('用户已明确说理解了变量状态。');await page.getByRole('combobox',{name:'依据类型',exact:true}).selectOption('user');
 await expect.poll(async()=>{const value=await(await request.get(`/api/memory/topics/${topic.id}`)).json();return value.entries[0].text;}).toBe('用户已明确说理解了变量状态。');
 await page.getByText('来源与更新时间',{exact:true}).click();await page.getByRole('button',{name:'来源对话',exact:true}).click();
 await expect(page).toHaveURL(/\/$/);await expect(page.locator('.workspace [data-message]')).toContainText('学习 SCIP 变量状态。');
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'记忆',exact:true}).click();
 await page.getByRole('checkbox',{name:'启用记忆',exact:true}).uncheck();
 await expect.poll(async()=> (await(await request.get('/api/settings')).json()).memoryEnabled).toBe(false);
 expect((await(await request.get('/api/memory')).json()).topics).toHaveLength(1);
 await page.locator('.memory-topic').click();await page.getByRole('button',{name:'删除记忆主题',exact:true}).click();await page.getByRole('button',{name:'取消',exact:true}).click();
 await page.getByRole('button',{name:'全部主题',exact:true}).click();await page.getByRole('button',{name:'清空全部记忆',exact:true}).click();
 const confirm=page.getByRole('dialog',{name:'清空全部记忆',exact:true});await expect(confirm).toBeVisible();
 await confirm.getByRole('button',{name:'取消',exact:true}).click();expect((await(await request.get('/api/memory')).json()).topics).toHaveLength(1);
 await page.getByRole('button',{name:'清空全部记忆',exact:true}).click();await page.getByRole('button',{name:'确认清空记忆',exact:true}).click();
 await expect(page.getByText('暂无记忆，后续对话中会按需记录。',{exact:true})).toBeVisible();
 await request.put('/api/settings',{data:{memoryEnabled:true}});await request.delete(`/api/sessions/${document.id}`);
});

test('concurrent memory edits preserve the local draft until explicitly reloaded',async({page,request})=>{
 const topic=await(await request.post('/api/memory/topics',{data:{title:'并发记忆编辑',category:'preferences',summary:'旧摘要',keywords:[],entries:[{section:'confirmed',kind:'user',text:'旧内容',evidence:'用户说明',sources:[{excerpt:'原始依据'}]}],removeEntryIds:[]}})).json();
 await page.goto('/settings');await page.getByRole('tab',{name:'记忆',exact:true}).click();await page.locator('.memory-topic').filter({hasText:'并发记忆编辑'}).click();
 await request.put(`/api/memory/topics/${topic.id}`,{data:{expectedRevision:topic.revision,summary:'另一分支修改的摘要',entries:[],removeEntryIds:[]}});
 const editor=page.getByRole('textbox',{name:'记忆内容',exact:true});await editor.fill('本地尚未保存的修改');
 await expect(page.getByRole('button',{name:'载入最新版本（放弃未保存修改）',exact:true})).toBeVisible();await expect(editor).toHaveValue('本地尚未保存的修改');
 await page.getByRole('button',{name:'全部主题',exact:true}).click();await expect(editor).toHaveValue('本地尚未保存的修改');
 await page.getByRole('button',{name:'载入最新版本（放弃未保存修改）',exact:true}).click();await expect(page.getByRole('textbox',{name:'记忆摘要',exact:true})).toHaveValue('另一分支修改的摘要');
 await page.getByRole('button',{name:'删除记忆主题',exact:true}).click();await page.getByRole('button',{name:'确认删除主题',exact:true}).click();
 await expect(page.locator('.memory-topic').filter({hasText:'并发记忆编辑'})).toHaveCount(0);
});

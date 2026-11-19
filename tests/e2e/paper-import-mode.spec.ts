import {expect,test} from '@playwright/test';
test('paper import mode autosaves and document dialog explains the selected route',async({page,request})=>{
 await request.put('/api/settings',{data:{paperImportMode:'arxiv'}});
 await page.goto('/settings');await page.getByRole('tab',{name:'通用',exact:true}).click();
 const select=page.getByRole('combobox',{name:'论文导入方式',exact:true});await expect(select).toHaveValue('arxiv');
 await select.selectOption('inktomd');await expect.poll(async()=>(await(await request.get('/api/settings')).json()).paperImportMode).toBe('inktomd');
 await page.reload();await page.getByRole('tab',{name:'通用',exact:true}).click();await expect(select).toHaveValue('inktomd');
 await page.getByRole('button',{name:'回到对话',exact:true}).click();await page.locator('button.new-chat').click();await page.getByRole('button',{name:'导入文档',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'导入文档',exact:true})).toContainText('使用 InkToMd 转换论文');await page.getByRole('button',{name:'关闭导入文档',exact:true}).click();
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'通用',exact:true}).click();await select.selectOption('arxiv');await expect.poll(async()=>(await(await request.get('/api/settings')).json()).paperImportMode).toBe('arxiv');
 await page.getByRole('button',{name:'回到对话',exact:true}).click();await page.getByRole('button',{name:'导入文档',exact:true}).click();await expect(page.getByRole('dialog',{name:'导入文档',exact:true})).toContainText('直接读取 arXiv 官方 HTML 全文');
});

import {expect,test} from '@playwright/test';
test('paper import only offers official HTML and accepts arxiv DOI input',async({page,request})=>{
 await page.goto('/settings');await page.getByRole('tab',{name:'通用',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'论文导入方式',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'回到对话',exact:true}).click();await page.locator('button.new-chat').click();await page.getByRole('button',{name:'导入文档',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'导入文档',exact:true});await expect(dialog).toContainText('输入 arXiv 链接或编号，即可导入论文。');await expect(dialog).not.toContainText('InkToMd');
 const session=await(await request.post('/api/documents/import',{data:{name:'测试论文.md',markdown:'# 测试论文\n\n正文',resources:[]}})).json();
 let sent:any;await page.route('**/api/documents/paper',async route=>{sent=route.request().postDataJSON();await route.fulfill({json:session});});
 await dialog.getByRole('textbox',{name:'论文链接或 arXiv ID',exact:true}).fill('10.48550/arXiv.2608.23353');await dialog.getByRole('button',{name:'导入论文',exact:true}).click();
 await expect.poll(()=>sent?.url).toBe('10.48550/arXiv.2608.23353');await expect(dialog).toHaveCount(0);await expect(page.locator('[data-document]')).toContainText('测试论文');
 await request.delete(`/api/sessions/${session.id}`);
});

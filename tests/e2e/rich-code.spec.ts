import { test, expect } from '@playwright/test';

test('rich code defaults to isolated preview, toggles source and respects HTML security setting',async({page,request})=>{
  await request.put('/api/settings',{data:{htmlPreview:true,theme:'light'}});
  const markdown=['```mermaid','graph TD','A[开始] --> B[结束]','```','','```svg','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="gray"/><script>parent.hacked=true</script></svg>','```','','```html','<style>body{color:rgb(40,40,40)}</style><h2>HTML 内容</h2><script>parent.hacked=true</script><img src="https://example.invalid/tracker">','```','','```python','print("hello")','```'].join('\n');
  const session=await (await request.post('/api/documents/import',{data:{name:'图表.md',markdown,resources:[]}})).json();
  await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
  const blocks=page.locator('.workspace .rich-code-block');await expect(blocks).toHaveCount(4);
  await expect(blocks.nth(0).getByAltText('Mermaid 图表')).toBeVisible();
  await expect.poll(()=>blocks.nth(0).locator('img').evaluate(e=>(e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(blocks.nth(1).getByAltText('SVG 图形')).toBeVisible();
  const frame=blocks.nth(2).locator('iframe');await expect(frame).toHaveAttribute('sandbox','');
  await expect(frame.contentFrame().getByRole('heading',{name:'HTML 内容'})).toBeVisible();
  expect(await page.evaluate(()=>('hacked' in window))).toBe(false);
  expect(await frame.contentFrame().locator('script').count()).toBe(0);
  await blocks.nth(0).getByRole('button').click();await expect(blocks.nth(0).locator('pre')).toContainText('graph TD');
  await blocks.nth(0).getByRole('button').click();await expect(blocks.nth(0).locator('img')).toBeVisible();
  await expect(blocks.nth(3).locator('.code-block-tools')).toHaveText('python');
  await expect(blocks.nth(3).getByRole('button')).toHaveCount(0);
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'通用',exact:true}).click();
  await page.getByRole('combobox',{name:'外观',exact:true}).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.getByRole('checkbox',{name:'HTML 代码块预览',exact:true}).uncheck();
  await expect.poll(async()=> (await (await request.get('/api/settings')).json()).htmlPreview).toBe(false);
  await page.getByRole('button',{name:'回到对话',exact:true}).click();
  await expect(page.locator('.workspace .html-code-preview')).toHaveCount(0);
  await expect(page.locator('.workspace .rich-code-block').nth(0).locator('img')).toBeVisible();
  await expect(page.locator('.workspace .rich-code-block').nth(2).locator('pre')).toContainText('<h2>HTML 内容</h2>');
});

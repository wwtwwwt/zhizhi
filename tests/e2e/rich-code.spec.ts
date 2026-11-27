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
  await blocks.nth(0).getByRole('button',{name:'查看代码块源码',exact:true}).click();await expect(blocks.nth(0).locator('pre')).toContainText('graph TD');
  await blocks.nth(0).getByRole('button',{name:'预览代码块',exact:true}).click();await expect(blocks.nth(0).locator('img')).toBeVisible();
  await expect(blocks.nth(3).locator('.code-block-tools')).toHaveText('python');
  await expect(blocks.nth(3).getByRole('button',{name:'复制全部代码',exact:true})).toBeVisible();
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


test('tall Mermaid fits the document, zooms and opens the shared full-screen viewer',async({page,request})=>{
  await request.put('/api/settings',{data:{theme:'light'}});
  const diagram=`flowchart TB
    subgraph A["离线训练"]
      I["训练集 MIP 实例"] --> SA["模拟退火搜索配置"]
      SA --> L["实例—较优配置标签"]
      L --> N["训练图神经网络与多任务预测网络"]
    end
    subgraph B["在线使用"]
      U["新 MIP 实例"] --> G["构建变量—约束二部图"]
      G --> P["训练好的网络预测配置"]
      P --> S["设置 SCIP 预求解参数"]
      S --> R["运行预求解与后续求解"]
    end
    N -.-> P`;
  const session=await(await request.post('/api/documents/import',{data:{name:'高图.md',markdown:'```mermaid\n'+diagram+'\n```',resources:[]}})).json();
  await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
  const block=page.locator('.workspace .rich-code-block'),image=block.getByAltText('Mermaid 图表');
  await expect(image).toBeVisible();await expect.poll(()=>image.evaluate(e=>(e as HTMLImageElement).naturalHeight)).toBeGreaterThan(0);
  await expect.poll(()=>image.evaluate(e=>e.getBoundingClientRect().height)).toBeLessThanOrEqual(420.1);
  const original=await image.boundingBox();
  const proportions=await image.evaluate(e=>{const i=e as HTMLImageElement;return {display:i.width/i.height,natural:i.naturalWidth/i.naturalHeight};});
  expect(Math.abs(proportions.display-proportions.natural)).toBeLessThan(.02);
  await block.getByRole('button',{name:'放大图表',exact:true}).click();
  await expect(block.getByLabel('图表缩放比例')).toHaveText('125%');
  expect((await image.boundingBox())!.height).toBeGreaterThan(original!.height*1.2);
  await block.getByRole('button',{name:'重置图表缩放',exact:true}).click();
  await expect(block.getByLabel('图表缩放比例')).toHaveText('100%');
  await page.setViewportSize({width:850,height:650});
  await expect.poll(()=>image.evaluate(e=>e.getBoundingClientRect().height)).toBeLessThanOrEqual(357.6);
  await block.getByRole('button',{name:'全屏预览图表',exact:true}).click();
  const viewer=page.getByRole('dialog',{name:'图片查看器',exact:true});await expect(viewer).toBeVisible();
  await viewer.getByRole('button',{name:'放大图片',exact:true}).click();await expect(viewer.getByLabel('图片缩放比例')).toHaveText('125%');
  await viewer.locator('.image-viewer-scroll').dispatchEvent('wheel',{deltaY:-10,ctrlKey:true});
  await expect(viewer.getByLabel('图片缩放比例')).toHaveText('138%');
  await page.keyboard.press('Escape');await expect(viewer).toHaveCount(0);
  await image.click();await expect(viewer).toBeVisible();
  await viewer.getByRole('button',{name:'关闭图片查看器',exact:true}).click();await expect(viewer).toHaveCount(0);
});


test('code selection ignores toolbar labels and copies the exact selected source',async({page,request})=>{
  const code='tx = scip.getTransformedVar(x)\nprint(tx.getStatus())';
  const session=await(await request.post('/api/documents/import',{data:{name:'代码复制.md',markdown:'```python\n'+code+'\n```\n\n后面的正文。',resources:[]}})).json();
  await page.goto('/');await page.evaluate(id=>localStorage.setItem('lastSession',id),session.id);await page.reload();
  await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{(window as any).__copiedCode=text;}}});});
  const block=page.locator('.workspace .rich-code-block');
  const select=async(text:string)=>{
    await block.locator('code').evaluate((element,text)=>{
      const leaf=element.querySelector('[data-offset]')!.firstChild!;
      const start=leaf.textContent!.indexOf(text),range=document.createRange();
      range.setStart(leaf,start);range.setEnd(leaf,start+text.length);
      getSelection()!.removeAllRanges();getSelection()!.addRange(range);
      element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    },text);
  };
  await select('getStatus');
  const toolbar=page.getByRole('toolbar',{name:'选区操作',exact:true});
  await toolbar.getByRole('button',{name:'复制',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__copiedCode)).toBe('getStatus');
  // A normal copy event must use the same canonical offsets as the popover.
  const clipboard=await block.locator('code').evaluate(element=>{
    const transfer=new DataTransfer(),event=new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:transfer});
    element.dispatchEvent(event);return transfer.getData('text/plain');
  });
  expect(clipboard).toBe('getStatus');
  await select('scip.getTransformedVar');
  await toolbar.getByRole('button',{name:'复制',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__copiedCode)).toBe('scip.getTransformedVar');
  await block.getByRole('button',{name:'复制全部代码',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__copiedCode)).toBe(code);
  const spacing=await block.evaluate(element=>{
    const pre=element.querySelector('pre')!,code=pre.querySelector('code')!,tools=element.querySelector('.code-block-tools')!;
    return {padding:parseFloat(getComputedStyle(pre).paddingTop),top:code.getBoundingClientRect().top-element.getBoundingClientRect().top,right:tools.getBoundingClientRect().left};
  });
  expect(spacing.padding).toBeLessThanOrEqual(10);expect(spacing.top).toBeLessThan(18);
});

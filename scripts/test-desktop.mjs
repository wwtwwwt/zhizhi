import { _electron as electron, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
const dataDir=await mkdtemp(join(tmpdir(),'zhizhi-desktop-'));
const executablePath=process.env.ZHIZHI_TEST_EXECUTABLE;
const env={...process.env,ZHIZHI_DATA_DIR:dataDir};
delete env.ELECTRON_RUN_AS_NODE;delete env.ZHIZHI_DESKTOP_DEV;
const hot=process.env.ZHIZHI_TEST_HOT==='1';
let vite;
if(hot){
  env.ZHIZHI_DESKTOP_DEV='1';
  vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1'],{env,stdio:'ignore'});
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch('http://127.0.0.1:5174')).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
  if(!ready){vite.kill();throw new Error('桌面开发 Vite 未启动');}
}
let desktop;
async function launch(){
  desktop=await electron.launch({...(executablePath?{executablePath,args:[]}:{args:['.']}),env,timeout:30000});
  const page=await desktop.firstWindow();await page.waitForLoadState('domcontentloaded');
  return page;
}
async function close(){
  const child=desktop.process();
  const exited=new Promise(resolve=>child.once('exit',resolve));
  await(await desktop.firstWindow()).evaluate(()=>window.close());
  await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>reject(new Error('关闭窗口后应用未退出')),10000).unref())]);
  desktop=undefined;
}
try{
  const page=await launch();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const runtime=await desktop.evaluate(({app})=>({packaged:app.isPackaged,path:app.getPath('userData'),node:process.versions.node}));
  expect(runtime.path).toBe(dataDir);if(executablePath)expect(runtime.packaged).toBe(true);
  const origin=new URL(page.url()).origin;
  if(process.platform==='darwin'){
    await expect(page.locator('html')).toHaveClass(/native-mac-sidebar/);
    await expect(page.locator('html')).not.toHaveClass(/native-sidebar-blur/);
    await page.evaluate(async()=>{await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sidebarBlur:true})});});
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/native-sidebar-blur/);
    await page.evaluate(async()=>{await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sidebarBlur:false})});});
    await page.reload();
    await expect(page.locator('html')).not.toHaveClass(/native-sidebar-blur/);
  }

  if (process.platform === 'darwin' || process.platform === 'win32') {
    // Reproduce a light native material underneath a manually dark app theme.
    await desktop.evaluate(({nativeTheme})=>{nativeTheme.themeSource='light';});
    await page.evaluate(async()=>{await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sidebarBlur:true,theme:'dark'})});});
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
    await expect(page.locator('html')).toHaveClass(/native-sidebar-blur/);
    await expect.poll(()=>desktop.evaluate(({nativeTheme})=>({source:nativeTheme.themeSource,dark:nativeTheme.shouldUseDarkColors}))).toEqual({source:'dark',dark:true});
    const palette=await page.locator('.sidebar').evaluate(element=>{const style=getComputedStyle(element);return {surface:style.backgroundColor,text:style.color,line:style.borderRightColor};});
    expect(palette).toEqual({surface:'rgba(255, 255, 255, 0.05)',text:'rgb(222, 222, 222)',line:'rgba(255, 255, 255, 0.086)'});
    await page.locator('.new-chat').hover();
    expect(await page.locator('.new-chat').evaluate(element=>getComputedStyle(element).backgroundColor)).toBe('rgba(255, 255, 255, 0.07)');
    await page.evaluate(async()=>{await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:'light'})});});
    await page.reload();
    await expect.poll(()=>desktop.evaluate(({nativeTheme})=>nativeTheme.themeSource)).toBe('light');
    await expect.poll(()=>page.locator('.sidebar').evaluate(element=>getComputedStyle(element).backgroundColor)).toBe('rgba(255, 255, 255, 0.4)');
    await page.evaluate(async()=>{await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sidebarBlur:false,theme:'system'})});});
    await page.reload();
    await expect.poll(()=>desktop.evaluate(({nativeTheme})=>nativeTheme.themeSource)).toBe('system');
    await expect(page.locator('html')).not.toHaveClass(/native-sidebar-blur/);
  }

  expect((await fetch(origin+'/api/health')).status).toBe(401);
  const model=await page.evaluate(async()=>{
    const response=await fetch('/api/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Desktop Stub',model:'stub',baseUrl:'http://127.0.0.1:9999/v1',supportsImages:false,parameters:[],apiKey:'desktop-smoke-key'})});
    if(!response.ok)throw new Error(await response.text());return response.json();
  });
  expect(model.hasApiKey).toBe(true);expect(JSON.stringify(model)).not.toContain('desktop-smoke-key');
  const secrets=await readFile(join(dataDir,'secrets.json'),'utf8');expect(secrets).not.toContain('desktop-smoke-key');expect(JSON.parse(secrets).encrypted).toBeTruthy();
  await page.locator('.workspace .unified-composer textarea').fill('桌面模拟测试');
  await page.getByRole('button',{name:'发送问题',exact:true}).click();
  await expect(page.locator('.workspace .message-assistant [data-node]').first()).toBeVisible();
  await expect(page.getByRole('button',{name:'停止生成',exact:true})).toHaveCount(0);
  // Tall branch dialogs overlap the native titlebar's draggable region on macOS.
  // Use synthetic note content and the actual pointer to verify the close target.
  await page.evaluate(async()=>{
    const sessions=await(await fetch('/api/sessions')).json();
    const stream=await(await fetch(`/api/streams/${sessions[0].root_stream_id}`)).json();
    const node=stream.messages.find(message=>message.role==='assistant').slots[0].node;
    const response=await fetch('/api/branches',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sourceNodeId:node.id,start:0,end:2,selectedText:node.selection_text.slice(0,2),kind:'note',question:('## 标题\n\n正文内容\n\n').repeat(80),requestId:crypto.randomUUID()})});
    if(!response.ok)throw new Error(await response.text());
    localStorage.setItem('dialogSize',JSON.stringify({width:1000,height:innerHeight-35}));
  });
  await page.reload();
  await page.locator('.workspace mark[data-branch]').first().click();
  const branch=page.locator('.branch-dialog.top-layer');
  await expect(branch).toHaveClass(/entered/);
  expect(await branch.evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
  if(process.platform==='darwin'){
    expect(await page.locator('.topbar').evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
    const drag=await page.locator('.branch-outside-dismiss').evaluate(element=>{
      const style=getComputedStyle(element,'::before');
      return {region:style.getPropertyValue('-webkit-app-region'),height:parseFloat(style.height),left:parseFloat(style.left)};
    });
    const panel=await branch.boundingBox();
    expect(drag.region).toBe('drag');
    expect(drag.height).toBeGreaterThan(0);
    expect(drag.height).toBeLessThan(panel.y);
    expect(drag.left).toBe(96);
  }
  const viewport=branch.locator('.conversation-scroll');
  expect(await viewport.evaluate(element=>getComputedStyle(element.parentElement).maskImage)).toContain('calc(100% - 4px)');
  expect(await viewport.evaluate(element=>getComputedStyle(element.parentElement).clipPath)).toBe('inset(0px 0px 1px)');
  await viewport.evaluate(element=>element.scrollTop=element.scrollHeight/2);
  const closeButton=branch.getByRole('button',{name:'关闭分支',exact:true});
  const bounds=await closeButton.boundingBox();
  expect(await closeButton.evaluate(element=>{const r=element.getBoundingClientRect();return element.contains(document.elementFromPoint(r.x+r.width/2,r.y+3));})).toBe(true);
  await page.mouse.click(bounds.x+bounds.width/2,bounds.y+3);
  await expect(branch).toHaveCount(0);
  if(process.platform==='darwin')expect(await page.locator('.topbar').evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('drag');
  await page.evaluate(async()=>{
    const response=await fetch('/api/documents/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'图表测试.md',markdown:'```mermaid\nflowchart TB\nA[开始] --> B[结束]\n```',resources:[]})});
    const session=await response.json();if(!response.ok)throw new Error(JSON.stringify(session));localStorage.setItem('lastSession',session.id);
  });
  await page.reload();
  await page.getByRole('button',{name:'全屏预览图表',exact:true}).click();
  const viewer=page.getByRole('dialog',{name:'图片查看器',exact:true});
  await expect(viewer).toBeVisible();
  if(process.platform==='darwin')expect(await page.locator('.topbar').evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
  const zoomIn=viewer.getByRole('button',{name:'放大图片',exact:true}),zoomBounds=await zoomIn.boundingBox();
  await page.mouse.click(zoomBounds.x+zoomBounds.width/2,zoomBounds.y+3);
  await expect(viewer.getByLabel('图片缩放比例')).toHaveText('125%');
  const closeViewer=viewer.getByRole('button',{name:'关闭图片查看器',exact:true}),closeBounds=await closeViewer.boundingBox();
  await page.mouse.click(closeBounds.x+closeBounds.width/2,closeBounds.y+3);await expect(viewer).toHaveCount(0);
  if(process.platform==='darwin')expect(await page.locator('.topbar').evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('drag');
  await page.reload();
  await page.locator('.workspace .unified-composer').getByRole('button',{name:'切换模型',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Desktop Stub',exact:true}).click();
  const memoryTopic=await page.evaluate(async()=>{
    const response=await fetch('/api/memory/topics',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'桌面记忆检查',category:'preferences',keywords:['示例'],summary:'优先具体例子',entries:[{section:'confirmed',kind:'user',text:'先用具体例子解释',evidence:'桌面合成测试',sources:[{excerpt:'先举例'}]}],removeEntryIds:[]})});
    if(!response.ok)throw new Error(await response.text());return response.json();
  });
  await page.evaluate(async()=>{const main=await(await fetch('/api/memory/main')).json();const response=await fetch('/api/memory/main',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:main.revision,content:'## 表达偏好\n请先举例。'})});if(!response.ok)throw new Error(await response.text());});
  await close();expect((await fetch((hot?'http://127.0.0.1:3002':origin)+'/api/health').catch(()=>null))).toBe(null);
  const reopened=await launch();expect(new URL(reopened.url()).origin).toBe(origin);
  await expect(reopened.locator('.workspace .unified-composer').getByRole('button',{name:'切换模型',exact:true})).toHaveText('Desktop Stub');
  const models=await reopened.evaluate(async()=>await(await fetch('/api/models')).json());expect(models.find(m=>m.id===model.id).hasApiKey).toBe(true);
  // Reading hasApiKey exercises actual safeStorage decryption after a full app restart.
  const restoredMemory=await reopened.evaluate(async id=>await(await fetch(`/api/memory/topics/${id}`)).json(),memoryTopic.id);expect(restoredMemory.entries[0].text).toBe('先用具体例子解释');
  expect(await reopened.evaluate(async()=> (await(await fetch('/api/memory/main')).json()).content)).toBe('## 表达偏好\n请先举例。');
  expect(errors).toEqual([]);await close();
  console.log('Desktop smoke passed: runtime, authenticated API, encrypted keys, fake streaming, restart persistence, close-to-quit.',runtime);
}finally{if(desktop)await desktop.close();vite?.kill('SIGTERM');await rm(dataDir,{recursive:true,force:true});}

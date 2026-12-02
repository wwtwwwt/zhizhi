import {beforeEach,afterEach,test,expect} from 'vitest';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,symlinkSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {Store} from '../server/store';
import {createMemoryTools} from '../server/memory-tools';
import {createApp} from '../server/app';
import type {MemoryUpdate} from '../shared/memory';
let dir:string,store:Store;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'zhizhi-memory-'));store=new Store(dir);});
afterEach(()=>{store.db.close();rmSync(dir,{recursive:true,force:true});});
const input=():MemoryUpdate=>({title:'SCIP 学习',category:'运筹优化',keywords:['SCIP','变量状态'],summary:'讨论变量状态与 LP 列的区别，仍需具体例子核对。',entries:[{section:'学习进展与判断',kind:'inference',text:'可能需要结合代码解释。',evidence:'用户持续追问变量和列之间的关系，尚未确认掌握。',sources:[{excerpt:'变量是不是总有 LP 列？'}]}],removeEntryIds:[]});
const tools=(extra:Partial<Parameters<typeof createMemoryTools>[0]>={})=>createMemoryTools({registry:store.memory,epoch:store.memory.epoch(),signal:new AbortController().signal,sources:[{messageId:randomUUID(),excerpt:'本轮用户提问'}],urls:()=>[],beforeTool:()=>{},...extra});
const context={toolCallId:'test',messages:[]} as any;
test('main Markdown and free-form topics persist independently without rebuilding the main body',()=>{
 expect(store.settings().memoryEnabled).toBe(false);expect(store.memory.list()).toEqual([]);
 const topic=store.memory.update(input());
 const path=join(dir,'memory','topics',topic.id+'.md'),text=readFileSync(path,'utf8');
 expect(text).toContain('## 学习进展与判断');expect(text).toContain('模型推测');expect(text).toContain('## 来源');
 const main=store.memory.readMain();store.memory.updateMain({expectedRevision:main.revision,content:'## 表达偏好\n先举例，再讲原理。'});
 const mainPath=join(dir,'memory','MEMORY.md'),before=readFileSync(mainPath,'utf8');
 store.memory.update({...input(),category:'机器学习 / 图神经网络',title:'新的研究主题'});
 expect(readFileSync(mainPath,'utf8')).toBe(before);store.db.close();store=new Store(dir);
 expect(readFileSync(mainPath,'utf8')).toBe(before);expect(store.memory.read(topic.id)).toEqual(topic);
 expect(store.memory.context('不相关的问题',100)).toContain('先举例，再讲原理。');
 expect(store.storageInfo().files.some(file=>file.name.endsWith(topic.id+'.md'))).toBe(true);
});
test('revision conflicts never lose updates; merging removes only specified entries',()=>{
 const first=store.memory.update(input()),a=first.entries[0];
 const second=store.memory.update({topicId:first.id,expectedRevision:first.revision,entries:[{...a,text:'用户明确说已理解。',kind:'user'}],removeEntryIds:[]});
 expect(()=>store.memory.update({topicId:first.id,expectedRevision:first.revision,entries:[],removeEntryIds:[a.id]})).toThrow('重新读取');
 const third=store.memory.update({topicId:first.id,expectedRevision:second.revision,entries:[{...input().entries[0],section:'pending'}],removeEntryIds:[a.id]});
 expect(third.entries).toHaveLength(1);expect(third.entries[0].id).not.toBe(a.id);
 expect(readdirSync(join(dir,'memory','topics')).some(name=>name.endsWith('.tmp'))).toBe(false);
 store.memory.delete(first.id,third.revision);expect(store.memory.list()).toHaveLength(0);
});
test('bounded index preserves whole items and can still search omitted topics; reads paginate',async()=>{
 store.saveSettings({...store.settings(),memoryEnabled:true});
 for(let i=0;i<18;i++)store.memory.update({...input(),title:'主题'+i,summary:'摘要'.repeat(100)});
 const selected=store.memory.update({...input(),title:'与问题相关的 MIP',keywords:['MIP'],summary:'重要线索'});
 const index=store.memory.index('MIP',1000);expect(index).toContain(selected.id);expect(index).toContain('memory_search');
 const result=store.memory.search('主题',0);expect(result.results).toHaveLength(8);expect(result.nextOffset).toBe(8);
 const topic=store.memory.update({...input(),entries:Array.from({length:4},()=>({...input().entries[0],text:'甲'.repeat(5000)}))});
 const service=tools(),first=await service.memory_read.execute!({topicId:topic.id,offset:0},context) as any;
 expect(first.content.length).toBe(10000);expect(first.nextOffset).toBe(10000);
 const next=await service.memory_read.execute!({topicId:topic.id,offset:first.nextOffset},context) as any;expect(next.content).toBeTruthy();
});
test('tool updates are durable on cancellation; disabled and cleared epochs cannot refill',async()=>{
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const controller=new AbortController(),service=tools({signal:controller.signal});
 const created=await service.memory_update!.execute!(input(),context) as any;expect(created.topicId).toBeTruthy();
 controller.abort();expect(store.memory.read(created.topicId).entries[0].sources[0].messageId).toBeTruthy();
 const stale=tools();store.saveSettings({...store.settings(),memoryEnabled:false});store.saveSettings({...store.settings(),memoryEnabled:true});
 await expect(stale.memory_update!.execute!(input(),context)).rejects.toThrow('关闭或清空');
 const beforeClear=tools();store.memory.clear();await expect(beforeClear.memory_search.execute!({query:'SCIP',offset:0},context)).rejects.toThrow('关闭或清空');expect(store.memory.list()).toEqual([]);
});
test('rewrite exposes read tools only; path escapes and unavailable sources are rejected',async()=>{
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const readonly=tools({readonly:true});expect(readonly.memory_update).toBeUndefined();expect(readonly.memory_delete).toBeUndefined();
 const service=tools();const bad=await service.memory_update!.execute!({...input(),entries:[{...input().entries[0],sources:[{messageId:randomUUID(),excerpt:'不是当前对话'}]}]},context) as any;
 expect(bad.code).toBe('MEMORY_SOURCE');expect(store.memory.list()).toEqual([]);
 expect(()=>store.memory.read('../../secrets')).toThrow('标识');
 store.memory.readMain();const id=randomUUID();symlinkSync(join(dir,'secrets.json'),join(dir,'memory','topics',id+'.md'));expect(()=>store.memory.read(id)).toThrow('符号链接');
});
test('deleting chats keeps memory and unavailable provenance, global clear removes it',()=>{
 const session=store.createSession(),task=store.appendQuestion(session.root_stream_id,'学习 SCIP',randomUUID());store.run("UPDATE generations SET status='streaming' WHERE id=?",task.generationId);store.finish(task.generationId,'回答');
 const message=store.stream(session.root_stream_id).messages[0],node=message.slots[0].node;
 const topic=store.memory.update({...input(),entries:[{...input().entries[0],sources:[{messageId:message.id,nodeId:node.id,excerpt:'学习 SCIP'}]}]});
 expect(store.memory.sourceAvailability(topic).entries[0].sources[0].available).toBe(true);
 store.run('DELETE FROM sessions WHERE id=?',session.id);expect(store.memory.read(topic.id)).toBeTruthy();expect(store.memory.sourceAvailability(topic).entries[0].sources[0].available).toBe(false);
 store.clearData();expect(store.memory.list()).toEqual([]);
});
test('memory API validates confirmation and revisions; disable retains files',async()=>{
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const server=createServer(createApp(store).app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 const topic=store.memory.update(input());
 try{
  const status=await fetch(base+'/memory');expect(status.headers.get('cache-control')).toBe('no-store');expect((await status.json()).enabled).toBe(true);
  expect((await fetch(base+'/memory',{method:'DELETE',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  const response=await fetch(base+'/settings',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({memoryEnabled:false})});expect((await response.json()).memoryEnabled).toBe(false);expect(store.memory.list()).toHaveLength(1);
  expect((await fetch(base+`/memory/topics/${topic.id}`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({summary:'修改',expectedRevision:randomUUID()})})).status).toBe(409);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});


test('topics remain readable after many incremental updates and the compact index stays bounded',()=>{
 const first=store.memory.update(input());
 const second=store.memory.update({topicId:first.id,expectedRevision:first.revision,entries:Array.from({length:45},()=>input().entries[0]),removeEntryIds:[]});
 expect(store.memory.read(second.id).entries).toHaveLength(46);
 for(let i=0;i<8;i++)store.memory.update({...input(),title:'偏好'+i,category:'preferences',summary:'长摘要'.repeat(100)});
 expect(store.memory.index('',800).length).toBeLessThanOrEqual(800);
});


test('forgetting entries removes stale summaries and deleting the final entry removes the topic',()=>{
 const first=store.memory.update({...input(),summary:'秘密旧偏好',entries:[{...input().entries[0],text:'秘密旧偏好'},{...input().entries[0],text:'保留的新偏好'}]});
 store.memory.delete(first.id,first.revision,[first.entries[0].id]);
 const next=store.memory.read(first.id);expect(next.summary).not.toContain('秘密旧偏好');expect(store.memory.index()).not.toContain('秘密旧偏好');
 store.memory.delete(next.id,next.revision,[next.entries[0].id]);expect(store.memory.list()).toHaveLength(0);expect(()=>store.memory.read(next.id)).toThrow('不存在');
});


test('main is editable through the same tools and conflict checking, and is never silently truncated',async()=>{
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const main=store.memory.readMain(),service=tools();
 const updated=await service.memory_update!.execute!({topicId:'main',expectedRevision:main.revision,content:'## 通用约定\n解释时优先举例。',entries:[],removeEntryIds:[]},context) as any;
 expect(updated.topicId).toBe('main');expect(store.memory.context('完全无关',80)).toContain('解释时优先举例。');
 const read=await service.memory_read.execute!({topicId:'main',offset:0},context) as any;expect(read.content).toContain('优先举例');
 expect(()=>store.memory.updateMain({expectedRevision:main.revision,content:'覆盖'})).toThrow('重新读取');
 await service.memory_delete!.execute!({topicId:'main',expectedRevision:updated.revision},context);
 expect(store.memory.readMain().content).toBe('');expect(store.memory.readMain().sources).toEqual([]);
 expect(()=>store.memory.updateMain({expectedRevision:store.memory.readMain().revision,content:'字'.repeat(4001)})).toThrow('精简');
 const tooLarge=await service.memory_update!.execute!({topicId:'main',expectedRevision:store.memory.readMain().revision,content:'字'.repeat(4001),entries:[],removeEntryIds:[]},context) as any;expect(tooLarge.code).toBe('MEMORY_MAIN_TOO_LARGE');
});

test('previous generated index promotes preferences once without deleting research topics',()=>{
 const preference=store.memory.update({...input(),category:'preferences',title:'表达偏好',entries:[{...input().entries[0],kind:'user',text:'先举例。'}]});
 const research=store.memory.update(input());
 writeFileSync(join(dir,'memory','MEMORY.md'),'# 记忆索引\n旧自动生成内容');store.db.close();store=new Store(dir);
 expect(store.memory.readMain().content).toContain('先举例。');expect(store.memory.readMain().content).not.toContain('SCIP');
 expect(store.memory.read(research.id).id).toBe(research.id);expect(store.memory.read(preference.id).id).toBe(preference.id);
});

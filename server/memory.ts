import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync, renameSync, unlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { memoryUpdateSchema } from './memory-schema';
import { memorySectionNames, type MemoryTopic, type MemoryEntry, type MemorySummary, type MemoryUpdate } from '../shared/memory';
import { AppError, type Store } from './store';
const uuid=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const kinds={user:'用户明确说明',observation:'对话观察',inference:'模型推测',reference:'资料结论'};
export class MemoryRegistry {
  readonly dir:string;
  constructor(private store:Store) {this.dir=join(store.dir,'memory');if(existsSync(this.dir))this.rebuildIndex();}
  private prepare() {
    for(const path of [this.dir,join(this.dir,'topics')]) {
      if(existsSync(path) && (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory()))throw new AppError(400,'MEMORY_PATH','记忆目录无效');
      mkdirSync(path,{recursive:true,mode:0o700});
    }
  }
  private path(id:string) {if(!uuid.test(id))throw new AppError(400,'MEMORY_ID','记忆标识无效');this.prepare();const path=join(this.dir,'topics',id+'.md');if(lstatSync(path,{throwIfNoEntry:false})?.isSymbolicLink())throw new AppError(400,'MEMORY_PATH','记忆文件不能是符号链接');return path;}
  private atomic(path:string,value:string) {const temp=path+'.'+randomUUID()+'.tmp';try{writeFileSync(temp,value,{mode:0o600,flag:'wx'});renameSync(temp,path);}finally{if(existsSync(temp))unlinkSync(temp);}}
  epoch():string {const old=this.store.one("SELECT value_json FROM settings WHERE key='memory-epoch'");if(old)return JSON.parse(old.value_json);const epoch=randomUUID();this.store.run("INSERT INTO settings VALUES('memory-epoch',?)",JSON.stringify(epoch));return epoch;}
  invalidate(){const epoch=randomUUID();this.store.run("INSERT INTO settings VALUES('memory-epoch',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",JSON.stringify(epoch));}
  assertLease(epoch:string){if(!this.store.settings().memoryEnabled || epoch!==this.epoch())throw new AppError(409,'MEMORY_DISABLED','记忆已关闭或清空，本轮不再访问记忆');}
  list(query=''):MemorySummary[] {
    if(!existsSync(this.dir))return [];
    this.prepare();const needle=query.toLowerCase().trim();
    return readdirSync(join(this.dir,'topics')).filter(name=>uuid.test(name.slice(0,-3))&&name.endsWith('.md')).map(name=>this.read(name.slice(0,-3))).filter(topic=>!needle||JSON.stringify(topic).toLowerCase().includes(needle)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(({entries,...topic})=>({...topic,entryCount:entries.length}));
  }
  read(id:string):MemoryTopic {
    const path=this.path(id);if(!existsSync(path))throw new AppError(404,'MEMORY_NOT_FOUND','记忆主题不存在');
    const source=readFileSync(path,'utf8'),header=/^<!-- memory-topic (.+) -->\n/.exec(source);
    if(!header)throw new AppError(400,'MEMORY_FORMAT','记忆文件格式无效');
    const meta=JSON.parse(header[1]);
    const entries=[...source.matchAll(/<!-- memory-entry (.+) -->\n([\s\S]*?)\n<!-- memory-end -->/g)].map(match=>({...JSON.parse(match[1]),text:match[2]}));
    const topic={...meta,entries} as MemoryTopic;
    memoryUpdateSchema.parse({...topic,topicId:topic.id,entries});
    if(topic.entries.some(entry=>!uuid.test(entry.id)) || new Set(topic.entries.map(entry=>entry.id)).size!==topic.entries.length || topic.id!==id || !uuid.test(topic.revision))throw new AppError(400,'MEMORY_FORMAT','记忆文件标识无效');
    return topic;
  }
  private encode(topic:MemoryTopic) {
    const {entries,...meta}=topic;
    const sections=Object.entries(memorySectionNames).map(([key,title])=>`## ${title}\n\n`+entries.filter(entry=>entry.section===key).map(({text,...entry})=>`<!-- memory-entry ${JSON.stringify(entry)} -->\n${text}\n<!-- memory-end -->\n\n*${kinds[entry.kind]} · ${entry.updatedAt}*\n\n依据：${entry.evidence}`).join('\n\n')).join('\n\n');
    const sources=entries.flatMap(entry=>entry.sources.map(source=>`- ${source.label||source.url||source.messageId||'对话'}：${source.excerpt}${source.url?`（${source.url}）`:''}`)).join('\n');
    return `<!-- memory-topic ${JSON.stringify(meta)} -->\n# ${topic.title}\n\n分类：${topic.category}\n关键词：${topic.keywords.join('、')}\n摘要：${topic.summary}\n更新：${topic.updatedAt}\n\n${sections}\n\n## 来源\n\n${sources}\n`;
  }
  update(input:MemoryUpdate):MemoryTopic {
    const data=memoryUpdateSchema.parse(input),old=data.topicId?this.read(data.topicId):undefined;
    if(old && data.expectedRevision!==old.revision)throw new AppError(409,'MEMORY_CONFLICT','记忆已更新，请重新读取后合并修改');
    if(!old && (!data.title||!data.category||!data.summary||!data.entries.length))throw new AppError(400,'MEMORY_REQUIRED','新主题需要标题、分类、摘要及至少一条记忆');
    const entries=new Map(old?.entries.map(entry=>[entry.id,entry])||[]),updatedAt=new Date().toISOString();
    for(const id of data.removeEntryIds) {if(!entries.delete(id))throw new AppError(404,'MEMORY_ENTRY','记忆条目不存在');}
    for(const entry of data.entries){if(entry.id&&!entries.has(entry.id))throw new AppError(404,'MEMORY_ENTRY','记忆条目不存在');entries.set(entry.id||randomUUID(),{...entry,id:entry.id||'',updatedAt});}
    const topic:MemoryTopic={id:old?.id||randomUUID(),revision:randomUUID(),title:data.title||old!.title,category:data.category||old!.category,summary:data.summary||(data.entries.length||data.removeEntryIds.length?[...entries.values()].map(entry=>`${kinds[entry.kind]}：${entry.text}`).join('；').slice(0,400):old!.summary),keywords:data.keywords||old?.keywords||[],updatedAt,entries:[...entries].map(([id,entry])=>({...entry,id}))};
    // Removing the final entry also removes the topic, so the old summary cannot resurrect it.
    if(old&&!topic.entries.length){unlinkSync(this.path(topic.id));this.rebuildIndex();return topic;}
    this.atomic(this.path(topic.id),this.encode(topic));this.rebuildIndex();return topic;
  }
  delete(topicId:string,revision:string,entryIds?:string[]){const topic=this.read(topicId);if(topic.revision!==revision)throw new AppError(409,'MEMORY_CONFLICT','记忆已更新，请重新读取');if(entryIds?.length)return this.update({topicId,expectedRevision:revision,removeEntryIds:entryIds,entries:[]});unlinkSync(this.path(topicId));this.rebuildIndex();return {deleted:true};}
  clear(){this.invalidate();this.prepare();rmSync(join(this.dir,'topics'),{recursive:true,force:true});this.rebuildIndex();}
  index(query='',maxChars=5000) {
    const terms=[...new Set((query.toLowerCase().match(/[a-z\d_]+|[\p{Script=Han}]{2,}/gu)||[]).flatMap(term=>term.length>4&&/\p{Script=Han}/u.test(term)?Array.from({length:term.length-1},(_,i)=>term.slice(i,i+2)):[term]))];
    const topics=this.list().map(topic=>({topic,score:terms.filter(term=>`${topic.title} ${topic.summary} ${topic.keywords.join(' ')}`.toLowerCase().includes(term)).length})).sort((a,b)=>b.score-a.score||b.topic.updatedAt.localeCompare(a.topic.updatedAt)).map(item=>item.topic);
    const lines=['# 记忆索引'];
    const push=(line:string,limit=maxChars-80)=>{if(lines.join('\n').length+line.length+1>limit)return false;lines.push(line);return true;};
    push('\n## 稳定偏好与背景');
    for(const topic of topics.filter(t=>['profile','preferences'].includes(t.category)).slice(0,4))push(`- ${topic.title}：${topic.summary}`,Math.floor(maxChars*.4));
    push('\n## 当前持续事项');
    for(const topic of topics.filter(t=>t.category==='tasks').slice(0,3))push(`- ${topic.title}：${topic.summary}`,Math.floor(maxChars*.6));
    push('\n## 主题索引');let kept=0;
    for(const topic of topics){const line=`- [${topic.title}](topics/${topic.id}.md)\n  摘要：${topic.summary}\n  关键词：${topic.keywords.join('、')} · 更新：${topic.updatedAt}`;if(push(line))kept++;}
    if(kept<topics.length)lines.push(`\n另有 ${topics.length-kept} 个主题可用 memory_search 搜索。`);
    if(!topics.length)lines.push('暂无记忆，从本轮开始按需积累。');return lines.join('\n');
  }
  rebuildIndex(){this.prepare();this.atomic(join(this.dir,'MEMORY.md'),this.index('',Number.MAX_SAFE_INTEGER));}
  search(query:string,offset=0){const all=this.list().map(topic=>this.read(topic.id)).filter(topic=>JSON.stringify(topic).toLowerCase().includes(query.toLowerCase()));const results=all.slice(offset,offset+8).map(topic=>({id:topic.id,title:topic.title,summary:topic.summary,revision:topic.revision,matches:topic.entries.filter(e=>`${e.text} ${e.evidence}`.toLowerCase().includes(query.toLowerCase())).slice(0,3).map(e=>({id:e.id,text:e.text.slice(0,500)}))}));return {results,nextOffset:offset+8<all.length?offset+8:null};}
  sourceAvailability(topic:MemoryTopic){return {...topic,entries:topic.entries.map(entry=>({...entry,sources:entry.sources.map(source=>({...source,available:source.nodeId?!!this.store.one('SELECT id FROM block_slots WHERE active_node_id=? AND deleted_at IS NULL',source.nodeId):source.messageId?!!this.store.one('SELECT id FROM messages WHERE id=?',source.messageId):!!source.url}))}))};}
  files(){if(!existsSync(this.dir))return [];this.prepare();return ['MEMORY.md',...readdirSync(join(this.dir,'topics')).filter(name=>name.endsWith('.md')&&uuid.test(name.slice(0,-3)))].map(name=>name==='MEMORY.md'?join(this.dir,name):this.path(name.slice(0,-3))).filter(existsSync).map(path=>({name:'memory/'+path.slice(this.dir.length+1),path,bytes:lstatSync(path).size}));}
}

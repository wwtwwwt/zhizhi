import { useEffect, useRef, useState } from 'react';
import { Trash2, RefreshCw, ArrowLeft } from 'lucide-react';
import { api, patch, notify, useAppState } from './client';
import { useAutoSave } from './useAutoSave';
import { AutoSaveStatus } from './AutoSaveStatus';
import { WindowPanel } from './WindowPanel';
import { memoryCategoryNames, memorySectionNames, type MemoryTopic, type MemorySummary } from '../shared/memory';
const kindNames={user:'用户明确说明',observation:'对话观察',inference:'模型推测',reference:'资料结论'};
export function MemorySettings(){
  const state=useAppState();
  const [topics,setTopics]=useState<MemorySummary[]>([]),[query,setQuery]=useState(''),[category,setCategory]=useState(''),[selected,setSelected]=useState<MemoryTopic|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[clear,setClear]=useState(false);
  const request=useRef(0);
  const refresh=async()=>{const current=++request.current;try{const data=await api<{topics:MemorySummary[]}>('/memory');if(current===request.current){setTopics(data.topics);setError('');}}catch(e){if(current===request.current)setError((e as Error).message);}};
  useEffect(()=>{void refresh();const focus=()=>void refresh();window.addEventListener('focus',focus);return()=>{request.current++;window.removeEventListener('focus',focus);};},[]);
  const open=async(id:string)=>{const current=++request.current;try{const topic=await api<MemoryTopic>(`/memory/topics/${id}`);if(current===request.current)setSelected(topic);}catch(e){notify((e as Error).message);}};
  const changeEnabled=async(enabled:boolean)=>{const previous=state.settings;if(previous)patch({settings:{...previous,memoryEnabled:enabled}});setBusy(true);try{const settings=await api<NonNullable<typeof state.settings>>('/settings','PUT',{memoryEnabled:enabled});patch({settings});}catch(e){if(previous)patch({settings:previous});notify((e as Error).message);}finally{setBusy(false);}};
  const visible=topics.filter(topic=>(!category||topic.category===category)&&`${topic.title} ${topic.summary} ${topic.keywords.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="memory-settings">
    <label className="setting-row"><span className="setting-label">启用记忆</span><input aria-label="启用记忆" className="setting-toggle" type="checkbox" disabled={busy} checked={state.settings?.memoryEnabled!==false} onChange={e=>void changeEnabled(e.target.checked)}/></label>
    <p className="memory-description">记忆保存在本机，跨对话共享。读取的部分会随请求发送给当前模型服务商。关闭后保留已有记忆。</p>
    {error&&<p className="config-error" role="alert">{error}</p>}
    {selected?<MemoryEditor key={selected.id+selected.revision} topic={selected} onBack={()=>{setSelected(null);void refresh();}} onReload={()=>void open(selected.id)} onChanged={()=>void refresh()}/>:<>
      <div className="memory-toolbar"><input aria-label="搜索记忆" placeholder="搜索主题、关键词" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="记忆分类" value={category} onChange={e=>setCategory(e.target.value)}><option value="">全部分类</option>{Object.entries(memoryCategoryNames).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select><button className="icon-button" aria-label="刷新记忆" onClick={()=>void refresh()}><RefreshCw size={14}/></button></div>
      <div className="memory-topic-list">{visible.map(topic=><button key={topic.id} className="memory-topic" onClick={()=>void open(topic.id)}><strong>{topic.title}</strong><span>{topic.summary}</span><small>{memoryCategoryNames[topic.category]} · {topic.entryCount} 条记忆 · {new Date(topic.updatedAt).toLocaleDateString()}</small></button>)}{!visible.length&&<p className="usage-empty">{topics.length?'没有匹配的主题':'暂无记忆，后续对话中会按需记录。'}</p>}</div>
    </>}
    <div className="memory-footer"><span>删除聊天不会自动删除记忆。</span><button className="usage-text-action" disabled={!topics.length} onClick={()=>setClear(true)}>清空全部记忆</button></div>
    {clear&&<WindowPanel title="清空全部记忆" onClose={()=>{if(!busy)setClear(false);}}><div className="usage-confirm"><p>将删除全部记忆主题和索引内容。已有聊天及回答保留，此操作无法撤销。</p><div className="dialog-actions"><button className="secondary-button" disabled={busy} onClick={()=>setClear(false)}>取消</button><button className="danger-button" disabled={busy} onClick={async()=>{setBusy(true);try{await api('/memory','DELETE',{confirm:'CLEAR_MEMORY'});setClear(false);setSelected(null);await refresh();notify('记忆已清空');}catch(e){notify((e as Error).message);}finally{setBusy(false);}}}>确认清空记忆</button></div></div></WindowPanel>}
  </div>;
}
function MemoryEditor({topic,onBack,onReload,onChanged}:{topic:MemoryTopic;onBack:()=>void;onReload:()=>void;onChanged:()=>void}){
  const [value,setValue]=useState({title:topic.title,summary:topic.summary,category:topic.category,keywords:topic.keywords.join('、'),entries:topic.entries});
  const revision=useRef(topic.revision),savedIds=useRef(topic.entries.map(entry=>entry.id)),saveFailed=useRef(false);
  const [deleting,setDeleting]=useState(false),[saveError,setSaveError]=useState('');
  const auto=useAutoSave(value,async draft=>{
    saveFailed.current=false;
    try{
    const result=await api<MemoryTopic>(`/memory/topics/${topic.id}`,'PUT',{topicId:topic.id,expectedRevision:revision.current,title:draft.title,summary:draft.summary,category:draft.category,keywords:draft.keywords.split(/[、,，]/).map(text=>text.trim()).filter(Boolean),entries:draft.entries,removeEntryIds:savedIds.current.filter(id=>!draft.entries.some(entry=>entry.id===id))});
    revision.current=result.revision;savedIds.current=result.entries.map(entry=>entry.id);setSaveError('');if(!result.entries.length){onBack();return;}onChanged();
    }catch(error){saveFailed.current=true;setSaveError((error as Error).message);throw error;}
  });
  const updateEntry=(id:string,update:Partial<MemoryTopic['entries'][number]>)=>setValue({...value,entries:value.entries.map(entry=>entry.id===id?{...entry,...update}:entry)});
  return <div className="memory-editor" onBlur={event=>{if((event.target as HTMLElement).matches('input,textarea,select'))void auto.flush();}}>
    <div className="memory-editor-actions"><button className="back-link" onClick={async()=>{await auto.flush();if(!saveFailed.current)onBack();}}><ArrowLeft size={13}/>全部主题</button><button className="icon-button" aria-label="删除记忆主题" onClick={()=>setDeleting(true)}><Trash2 size={14}/></button></div>
    <label className="field">主题<input aria-label="记忆主题" value={value.title} maxLength={120} onChange={e=>setValue({...value,title:e.target.value})}/></label>
    <label className="field">摘要<textarea aria-label="记忆摘要" value={value.summary} maxLength={400} rows={2} onChange={e=>setValue({...value,summary:e.target.value})}/></label>
    <div className="memory-toolbar"><select aria-label="主题分类" value={value.category} onChange={e=>setValue({...value,category:e.target.value as typeof value.category})}>{Object.entries(memoryCategoryNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select><input aria-label="记忆关键词" value={value.keywords} onChange={e=>setValue({...value,keywords:e.target.value})}/></div>
    {value.entries.map(entry=><section className="memory-entry" key={entry.id}>
      <div className="memory-toolbar"><select aria-label="条目分组" value={entry.section} onChange={e=>updateEntry(entry.id,{section:e.target.value as typeof entry.section})}>{Object.entries(memorySectionNames).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select><select aria-label="依据类型" value={entry.kind} onChange={e=>updateEntry(entry.id,{kind:e.target.value as typeof entry.kind})}>{Object.entries(kindNames).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select><button className="icon-button" aria-label="删除记忆条目" onClick={()=>setValue({...value,entries:value.entries.filter(item=>item.id!==entry.id)})}><Trash2 size={13}/></button></div>
      <textarea aria-label="记忆内容" value={entry.text} maxLength={6000} rows={4} onChange={e=>updateEntry(entry.id,{text:e.target.value})}/>
      <label className="field">依据<textarea aria-label="记忆依据" value={entry.evidence} maxLength={1800} rows={2} onChange={e=>updateEntry(entry.id,{evidence:e.target.value})}/></label>
      <details className="memory-sources"><summary>来源与更新时间</summary><time>{new Date(entry.updatedAt).toLocaleString()}</time>{entry.sources.map((source,index)=><div key={index}>{source.url?<a href={source.url} target="_blank" rel="noreferrer">{source.label||source.url}</a>:<button className="usage-text-action" disabled={source.available===false||!source.messageId} onClick={()=>window.dispatchEvent(new CustomEvent('zhizhi-memory-source',{detail:source.messageId}))}>来源对话{source.available===false?'（已不存在或当前不可见）':''}</button>}<p>{source.excerpt}</p></div>)}</details>
    </section>)}
    <AutoSaveStatus status={auto.status} error={auto.error}/>{saveError&&<button className="secondary-button" onClick={onReload}>载入最新版本（放弃未保存修改）</button>}
    {deleting&&<WindowPanel title="删除记忆主题" onClose={()=>setDeleting(false)}><div className="usage-confirm"><p>删除“{topic.title}”及其中全部条目？</p><div className="dialog-actions"><button className="secondary-button" onClick={()=>setDeleting(false)}>取消</button><button className="danger-button" onClick={async()=>{await auto.flush();try{await api(`/memory/topics/${topic.id}`,'DELETE',{expectedRevision:revision.current});onBack();}catch(e){notify((e as Error).message);}}}>确认删除主题</button></div></div></WindowPanel>}
  </div>;
}

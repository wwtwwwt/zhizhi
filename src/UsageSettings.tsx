import { useEffect, useState } from 'react';
import { api, notify, clearMessageUsage } from './client';
import { UsageCalendar } from './UsageCalendar';
import { WindowPanel } from './WindowPanel';
import { formatTokens, type UsageSummary, type UsageDay, type UsageMetric } from '../shared/usage';

const integer=(value:number)=>value.toLocaleString();
const shortDate=(value:string)=>value.slice(5).replace('-','/');
export function UsageSettings() {
  const [days,setDays]=useState(30),[data,setData]=useState<UsageSummary|null>(null),[error,setError]=useState('');
  const [confirming,setConfirming]=useState(false),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  const [year, setYear] = useState<number>();
  const [metric,setMetric]=useState<UsageMetric>('tokens');
  const query = year === undefined ? `days=${days}` : `year=${year}`;
  useEffect(()=>{
    let active=true;let controller:AbortController|undefined;
    const load=async()=>{controller?.abort();controller=new AbortController();const current=controller;try{
      const response=await fetch(`/api/usage?${query}`,{signal:current.signal});if(!response.ok)throw new Error('无法读取用量统计');
      const value=await response.json();if(active && !current.signal.aborted){setData(value);setError('');}
    }catch(e){if(active && !current.signal.aborted)setError((e as Error).message);}};
    void load();const timer=setInterval(()=>void load(),15000);window.addEventListener('focus',load);
    return()=>{active=false;controller?.abort();clearInterval(timer);window.removeEventListener('focus',load);};
  },[query,revision]);
  const change=async(enabled:boolean)=>{
    setBusy(true);try{await api('/usage','PUT',{enabled,confirmClear:!enabled});if(!enabled){clearMessageUsage();setYear(undefined);}setConfirming(false);setData(null);setRevision(value=>value+1);}
    catch(e){notify((e as Error).message);}finally{setBusy(false);}
  };
  return <div className="usage-settings">
    {error && <p role="alert" className="config-error">{error}</p>}
    {!data ? <p className="usage-empty">正在读取统计…</p> : !data.enabled ? <div className="usage-empty usage-disabled">用量统计已关闭</div> : <>
      <div className="usage-toolbar"><h3>用量概览</h3><div className="usage-range-controls">
        <div className="usage-period" role="group" aria-label="统计时段">{([30,90,365] as const).map(value=><button type="button" key={value} aria-pressed={year===undefined && days===value} onClick={()=>{setYear(undefined);setDays(value);}}>{value===365?'最近一年':`最近 ${value} 天`}</button>)}</div>
        {data.years.length > 0 && <select className="usage-year" aria-label="统计年份" value={year ?? ''}
          onChange={event => setYear(event.target.value ? Number(event.target.value) : undefined)}>
          <option value="">按年份</option>
          {data.years.map(value => <option key={value} value={value}>{value} 年</option>)}
        </select>}
      </div></div>
      <div className="usage-overview">{[{label:'总 Token',value:formatTokens(data.totals.total)},{label:'输入 Token',value:formatTokens(data.totals.input)},{label:'输出 Token',value:formatTokens(data.totals.output)},{label:'请求次数',value:integer(data.totals.requests)}].map(item=><div className="usage-stat" key={item.label}><span>{item.label}</span><strong>{item.value}</strong></div>)}</div>
      <div className="usage-facts"><span>活跃 <strong>{data.activeDays}</strong> 天</span><span>日均 <strong>{formatTokens(data.totals.total / data.days)}</strong></span><span>高峰日 <strong>{data.peak?`${shortDate(data.peak.date)} · ${formatTokens(data.peak.total)}`:'—'}</strong></span><span>用量最高 <strong title={data.models[0]?.model}>{data.models[0]?.total?data.models[0].name:'—'}</strong></span></div>
      <section className="usage-section" aria-labelledby="usage-daily-heading"><div className="usage-section-heading"><h3 id="usage-daily-heading">每日用量</h3><div className="usage-period" role="group" aria-label="每日用量指标"><button aria-pressed={metric==='tokens'} onClick={()=>setMetric('tokens')}>Token</button><button aria-pressed={metric==='requests'} onClick={()=>setMetric('requests')}>请求数</button></div></div>
        <UsageCalendar key={query} daily={data.daily} metric={metric} />
        {data.totals.requests ? <UsageChart daily={data.daily} metric={metric}/> : <p className="usage-empty">尚无调用记录，开始对话后会在这里显示。</p>}
        {metric==='tokens' && !!data.totals.requests && <div className="usage-legend"><span><i/>输入</span><span><i/>输出</span></div>}
      </section>
      <section className="usage-section"><div className="usage-section-heading"><h3>模型用量</h3><span>{data.models.length} 个模型</span></div>
        {data.models.length ? <div className="usage-table-scroll"><table className="usage-table"><thead><tr><th>模型</th><th>请求</th><th>输入 Token</th><th>输出 Token</th><th>总 Token</th></tr></thead><tbody>{data.models.map(model=><tr key={model.id}><td><strong title={model.name}>{model.name}</strong><small title={model.model}>{model.model}</small><div className="usage-model-track"><span style={{width:`${data.totals.total?model.total/data.totals.total*100:0}%`}}/></div></td><td>{integer(model.requests)}</td><td>{formatTokens(model.input)}</td><td>{formatTokens(model.output)}</td><td>{formatTokens(model.total)}</td></tr>)}</tbody></table></div> : <p className="usage-empty">暂无模型用量</p>}
      </section>
      {data.totals.reportedRequests<data.totals.requests && <p className="usage-note">{integer(data.totals.requests-data.totals.reportedRequests)} 次请求未返回 Token 用量，Token 统计可能不完整；不使用估算值补齐。</p>}
    </>}
    <footer className="usage-footer">数据仅保存在本机，不上传统计信息。{data && <><span> </span><button className="usage-text-action" type="button" disabled={busy} onClick={()=>data.enabled?setConfirming(true):void change(true)}>{data.enabled?'关闭统计':'开启统计'}</button></>}</footer>
    {confirming && <WindowPanel title="关闭用量统计" onClose={()=>{if(!busy)setConfirming(false);}}><div className="usage-confirm"><p>关闭后将删除全部历史统计数据，并停止记录新的用量。此操作无法撤销。</p><p className="usage-note">聊天记录和模型配置不受影响；重新开启后将从零开始记录。</p><div className="model-editor-actions"><button className="secondary-button" disabled={busy} onClick={()=>setConfirming(false)}>取消</button><button className="danger-button" disabled={busy} onClick={()=>void change(false)}>{busy?'正在关闭…':'删除统计并关闭'}</button></div></div></WindowPanel>}
  </div>;
}
function UsageChart({daily,metric}:{daily:UsageDay[];metric:UsageMetric}) {
  // A year is grouped by seven days so the chart stays readable in the sidebar layout.
  const group=daily.length>90?7:daily.length>30?3:1;
  const buckets=Array.from({length:Math.ceil(daily.length/group)},(_,i)=>{
    const rows=daily.slice(i*group,(i+1)*group);return {from:rows[0].date,to:rows.at(-1)!.date,input:rows.reduce((n,r)=>n+r.input,0),output:rows.reduce((n,r)=>n+r.output,0),requests:rows.reduce((n,r)=>n+r.requests,0)};
  });
  const max=Math.max(1,...buckets.map(row=>metric==='tokens'?row.input+row.output:row.requests)),width=700,height=150,step=width/buckets.length;
  return <><div className="usage-chart-scale"><span>{metric==='tokens'?formatTokens(max):integer(max)}</span><span>{group===1?'按天':`每 ${group} 天汇总`}</span></div><svg className="usage-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={metric==='tokens'?'输入和输出 Token 趋势':'请求次数趋势'} preserveAspectRatio="none">
    {[0,.5,1].map(level=><line key={level} x1={0} x2={width} y1={height*(1-level)} y2={height*(1-level)} className="usage-chart-grid"/>)}
    {buckets.map((row,index)=>{
      const input=(metric==='tokens'?row.input:row.requests)/max*(height-8),output=(metric==='tokens'?row.output:0)/max*(height-8);
      return <g key={row.from}><title>{row.from}{row.from!==row.to?` 至 ${row.to}`:''}：输入 {formatTokens(row.input)}，输出 {formatTokens(row.output)}，{row.requests} 次请求</title><rect x={index*step+step*.18} y={height-input} width={step*.64} height={input} className="usage-chart-input"/><rect x={index*step+step*.18} y={height-input-output} width={step*.64} height={output} className="usage-chart-output"/></g>;
    })}</svg><div className="usage-chart-labels"><span>{shortDate(daily[0].date)}</span><span>{shortDate(daily[Math.floor(daily.length/2)].date)}</span><span>{shortDate(daily.at(-1)!.date)}</span></div></>;
}

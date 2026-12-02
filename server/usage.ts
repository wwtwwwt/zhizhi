import { randomUUID } from 'node:crypto';
import type { Store } from './store';
import type { ModelConfig } from '../shared/models';
import { localDay, type MessageUsage, type TokenUsage, type UsageCalendarData, type UsageDay, type UsageModel, type UsageSummary, type UsageTotals } from '../shared/usage';

export const usageSchema = `CREATE TABLE IF NOT EXISTS usage_daily(
  day TEXT NOT NULL, model_id TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0, reported INTEGER NOT NULL DEFAULT 0,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,model_id)
);`;
const empty = ():UsageTotals => ({requests:0,reportedRequests:0,input:0,output:0,total:0});
export class UsageRegistry {
  constructor(private store:Store) {}
  state():{enabled:boolean;epoch:string} {
    const value=this.store.one("SELECT value_json FROM settings WHERE key='usage-state'");
    if(value)return JSON.parse(value.value_json);
    const initial={enabled:true,epoch:randomUUID()};this.save(initial);return initial;
  }
  private save(state:{enabled:boolean;epoch:string}) {this.store.run("INSERT INTO settings VALUES('usage-state',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",JSON.stringify(state));}
  setEnabled(enabled:boolean) {
    return this.store.tx(()=>{
      const state=this.state();
      if(!enabled){this.store.run('DELETE FROM usage_daily');this.store.run("UPDATE generations SET settings_json=json_remove(settings_json,'$.usage') WHERE json_type(settings_json,'$.usage') IS NOT NULL");this.save({enabled:false,epoch:randomUUID()});}
      else if(!state.enabled)this.save({enabled:true,epoch:randomUUID()});
      return {enabled};
    });
  }
  private addMessageUsage(generationId:string|undefined,delta:Partial<MessageUsage>) {
    if(!generationId)return;
    const row=this.store.one("SELECT json_extract(settings_json,'$.usage') AS usage_json FROM generations WHERE id=?",generationId);
    if(!row)return;
    const next:MessageUsage={...empty(),inputReportedRequests:0,outputReportedRequests:0,...JSON.parse(row.usage_json||'{}')};
    for (const key of Object.keys(delta) as (keyof MessageUsage)[]) {
      next[key] = (next[key] ?? 0) + (delta[key] ?? 0);
    }
    this.store.run("UPDATE generations SET settings_json=json_set(settings_json,'$.usage',json(?)) WHERE id=?",JSON.stringify(next),generationId);
  }
  start(model:ModelConfig,generationId?:string):((usage:TokenUsage)=>void)|undefined {
    if(model.provider==='fake')return;
    const state=this.state();if(!state.enabled)return;
    const day=localDay();
    this.store.run(`INSERT INTO usage_daily(day,model_id,name,model,requests) VALUES(?,?,?,?,1)
      ON CONFLICT(day,model_id) DO UPDATE SET requests=requests+1,name=excluded.name,model=excluded.model`,day,model.id,model.name,model.model);
    this.addMessageUsage(generationId,{requests:1});
    let input = 0, output = 0, cachedInput = 0;
    let inputReported = false, outputReported = false;
    return usage => {
      const current = this.state();
      if (!current.enabled || current.epoch !== state.epoch) return;
      const inputDelta = Math.max(0, (usage.input ?? 0) - input);
      const outputDelta = Math.max(0, (usage.output ?? 0) - output);
      const cacheDelta = Math.max(0, (usage.cachedInput ?? 0) - cachedInput);
      const firstInput = !inputReported && usage.input !== null;
      const firstOutput = !outputReported && usage.output !== null;
      if (!inputDelta && !outputDelta && !cacheDelta && !firstInput && !firstOutput) return;
      const reportDelta = !inputReported && !outputReported && (firstInput || firstOutput) ? 1 : 0;
      if (inputDelta || outputDelta || reportDelta) {
        this.store.run('UPDATE usage_daily SET input=input+?,output=output+?,reported=reported+? WHERE day=? AND model_id=?',
          inputDelta, outputDelta, reportDelta, day, model.id);
      }
      this.addMessageUsage(generationId, {
        input: inputDelta, output: outputDelta, total: inputDelta + outputDelta, reportedRequests: reportDelta,
        inputReportedRequests: Number(firstInput), outputReportedRequests: Number(firstOutput),
        ...(cacheDelta ? { cachedInput: cacheDelta } : {}),
      });
      input += inputDelta;
      output += outputDelta;
      cachedInput += cacheDelta;
      inputReported ||= firstInput;
      outputReported ||= firstOutput;
    };
  }
  calendar(year?: number, today = new Date()): UsageCalendarData {
    if (!this.state().enabled) return { years: [], daily: [] };
    const start = new Date(today);
    const end = new Date(today);
    if (year === undefined) start.setDate(start.getDate() - 364);
    else {
      start.setFullYear(year, 0, 1);
      if (year < today.getFullYear()) end.setFullYear(year, 11, 31);
    }
    const lastDay = localDay(end);
    const rows = this.store.all(`SELECT day, SUM(requests) AS requests, SUM(reported) AS reported,
      SUM(input) AS input, SUM(output) AS output FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY day`, localDay(start), lastDay);
    const byDate = new Map(rows.map(row => [row.day, row]));
    const daily: UsageDay[] = [];
    for (const day = start; localDay(day) <= lastDay; day.setDate(day.getDate() + 1)) {
      const date = localDay(day);
      const row = byDate.get(date);
      daily.push(row ? { date, requests: row.requests, reportedRequests: row.reported, input: row.input, output: row.output, total: row.input + row.output }
        : { date, ...empty() });
    }
    const years = this.store.all(`SELECT DISTINCT CAST(substr(day, 1, 4) AS INTEGER) AS year
      FROM usage_daily WHERE day <= ? AND requests > 0 ORDER BY year DESC`, localDay(today)).map(row => row.year);
    return { years, daily };
  }
  summary(days:number,today=new Date()):UsageSummary {
    const enabled=this.state().enabled;
    const daily:UsageDay[]=Array.from({length:days},(_,index)=>{const date=new Date(today);date.setDate(date.getDate()-days+index+1);return {...empty(),date:localDay(date)};});
    const dates=new Map(daily.map(day=>[day.date,day])),models=new Map<string,UsageModel>(),totals=empty();
    for(const row of this.store.all('SELECT * FROM usage_daily WHERE day>=? AND day<=? ORDER BY day',daily[0].date,daily.at(-1)!.date)) {
      let model=models.get(row.model_id);
      if(!model){model={...empty(),id:row.model_id,name:row.name,model:row.model};models.set(row.model_id,model);}
      model.name=row.name;model.model=row.model;
      for(const value of [totals,dates.get(row.day)!,model]){value.requests+=row.requests;value.reportedRequests+=row.reported;value.input+=row.input;value.output+=row.output;value.total+=row.input+row.output;}
    }
    return {enabled,days,totals,daily,models:[...models.values()].sort((a,b)=>b.total-a.total || b.requests-a.requests),activeDays:daily.filter(day=>day.requests>0).length,peak:daily.reduce<UsageDay|null>((peak,day)=>day.total>0&&(!peak || day.total>peak.total)?day:peak,null)};
  }
}

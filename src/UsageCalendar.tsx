import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { UsageDay, UsageMetric } from '../shared/usage';

const weekdays = [{ row: 1, label: '周一' }, { row: 3, label: '周三' }, { row: 5, label: '周五' }];
const dayOffsets: Partial<Record<string, number>> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
const dayLabel = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeZone: 'UTC' });
const integer = new Intl.NumberFormat('zh-CN');

export function UsageCalendar({ daily, metric }: { daily: UsageDay[]; metric: UsageMetric }) {
  const [focused, setFocused] = useState<string>();
  const [preview, setPreview] = useState<{ date: string; anchor: HTMLElement }>();
  if (!daily.length) return null;
  const lastDay = daily[daily.length - 1].date;
  const start = daily[0].date;
  const offset = new Date(start).getUTCDay();
  const weeks = Math.ceil((offset + daily.length) / 7);
  const value = (day: UsageDay) => metric === 'tokens' ? day.total : day.requests;
  const max = Math.max(1, ...daily.map(value));
  const metricLabel = metric === 'tokens' ? 'Token 用量' : '请求数';
  const focusedDay = daily.some(day => day.date === focused) ? focused : lastDay;
  const selected = daily.find(day => day.date === preview?.date);
  const months = daily.flatMap(({ date }, index) => index === 0 || date.endsWith('-01')
    ? [{ date, week: Math.floor((offset + index) / 7), label: `${Number(date.slice(5, 7))}月` }] : []);
  const monthLabels = months[1]?.week < 3 ? months.slice(1) : months;

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { setPreview(undefined); return; }
    const index = Number((event.target as HTMLElement).dataset.dayIndex);
    const shift = dayOffsets[event.key];
    if (!Number.isInteger(index) || shift === undefined) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-day-index="${index + shift}"]`)?.focus();
  }

  return <div className="usage-calendar">
    <div className="usage-calendar-plot">
      <div className="usage-calendar-grid" role="group" aria-label={`按日查看${metricLabel}`} onKeyDown={moveFocus}
        style={{ '--usage-weeks': weeks } as CSSProperties}>
        {monthLabels.map(month => <span key={month.date} className="usage-calendar-month" aria-hidden="true"
          style={{ gridColumn: `${month.week + 2} / span ${Math.min(3, weeks - month.week)}`, justifySelf: weeks - month.week < 3 ? 'end' : 'start' }}>
          {month.label}
        </span>)}
        {weekdays.map(({ row, label }) => <span key={row} className="usage-calendar-weekday" aria-hidden="true" style={{ gridRow: row + 2 }}>{label}</span>)}
        {daily.map((day, index) => {
          const position = index + offset;
          const level = Math.ceil(value(day) / max * 4);
          const describe = (anchor: HTMLElement) => setPreview({ date: day.date, anchor });
          const clear = () => setPreview(current => current?.date === day.date ? undefined : current);
          return <button key={day.date} type="button" className="usage-calendar-cell" data-level={level} data-day-index={index}
            aria-label={`${dayLabel.format(new Date(day.date))}，${daySummary(day)}`}
            style={{ gridColumn: Math.floor(position / 7) + 2, gridRow: position % 7 + 2 }} tabIndex={day.date === focusedDay ? 0 : -1}
            onPointerEnter={event => describe(event.currentTarget)} onPointerLeave={event => { if (!event.currentTarget.matches(':focus-visible')) clear(); }}
            onFocus={event => { setFocused(day.date); describe(event.currentTarget); }} onBlur={clear} onClick={event => describe(event.currentTarget)} />;
        })}
      </div>
      <div className="usage-calendar-legend" role="img" aria-label={`当天${metricLabel}从少到多`}>
        <span>少</span>{[0, 1, 2, 3, 4].map(level => <i key={level} data-level={level} />)}<span>多</span>
      </div>
    </div>
    {preview && selected && <DayTooltip day={selected} anchor={preview.anchor} />}
  </div>;
}

function daySummary(day: UsageDay) {
  if (!day.requests) return '无调用记录';
  const requests = `${integer.format(day.requests)} 次请求`;
  if (!day.reportedRequests) return `${requests}，未返回 Token 用量`;
  return `${integer.format(day.total)} Token，${requests}`;
}

function DayTooltip({ day, anchor }: { day: UsageDay; anchor: HTMLElement }) {
  const tooltip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = tooltip.current!;
    const panel = anchor.closest('.settings-page');
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = panel?.getBoundingClientRect();
      const visible = rect.top < Math.min(bounds?.bottom ?? window.innerHeight, window.innerHeight)
        && rect.bottom > Math.max(bounds?.top ?? 0, 0);
      element.style.visibility = visible ? '' : 'hidden';
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      element.style.left = `${Math.max(8, Math.min(rect.left + (rect.width - width) / 2, window.innerWidth - width - 8))}px`;
      element.style.top = `${rect.top > height + 12 ? rect.top - height - 8 : rect.bottom + 8}px`;
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [day, anchor]);

  return createPortal(<div ref={tooltip} className="usage-calendar-tooltip" role="tooltip">
    <strong>{dayLabel.format(new Date(day.date))}</strong>
    <span>{daySummary(day)}</span>
    {day.reportedRequests > 0 && <span>输入 {integer.format(day.input)} · 输出 {integer.format(day.output)}</span>}
    {day.reportedRequests > 0 && day.reportedRequests < day.requests && <span>部分请求未返回用量</span>}
  </div>, document.body);
}

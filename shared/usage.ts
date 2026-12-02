export type TokenUsage = { input: number | null; output: number | null; cachedInput?: number };
export type UsageTotals = { requests: number; reportedRequests: number; input: number; output: number; total: number };
export type MessageUsage = UsageTotals & { inputReportedRequests: number; outputReportedRequests: number; cachedInput?: number };
export type UsageDay = UsageTotals & { date: string };
export type UsageCalendarData = { years: number[]; daily: UsageDay[] };
export type UsageModel = UsageTotals & { id: string; name: string; model: string };
export type UsageSummary = {
  enabled: boolean; days: number; totals: UsageTotals; daily: UsageDay[]; models: UsageModel[];
  activeDays: number; peak: UsageDay | null;
};
export function formatTokens(value: number) {
  const unit = value >= 1e6 ? 'M' : 'K', divisor = value >= 1e6 ? 1e6 : 1e3;
  return `${Number((value / divisor).toFixed(value >= divisor * 100 ? 0 : value >= divisor * 10 ? 1 : value < divisor ? 3 : 2))}${unit}`;
}
export function formatMessageTokens(value: number) {
  return value > 10_000 ? formatTokens(value) : value.toLocaleString();
}
export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

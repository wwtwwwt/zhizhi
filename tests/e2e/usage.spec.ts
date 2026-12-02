import {expect,test} from '@playwright/test';
import { localDay } from '../../shared/usage';

test('usage page shows compact token metrics, ranges and bottom controls with mandatory clear confirmation',async({page})=>{
 let enabled=true,cleared=false;
 const empty={requests:0,reportedRequests:0,input:0,output:0,total:0};
 await page.route('**/api/usage*',async route=>{
  if(route.request().method()==='PUT'){
   const body=route.request().postDataJSON();if(!body.enabled)expect(body.confirmClear).toBe(true);
   enabled=body.enabled;cleared ||= !enabled;await route.fulfill({json:{enabled}});return;
  }
  const query = new URL(route.request().url()).searchParams;
  const historical = query.get('year') === '2024';
  const days = historical ? 366 : Number(query.get('days') || 30);
  const totals = cleared ? empty : historical
   ? { requests: 12, reportedRequests: 10, input: 500, output: 100, total: 600 }
   : { requests: 12, reportedRequests: 10, input: 1200000, output: 250000, total: 1450000 };
  const daily = Array.from({ length: days }, (_, i) => {
   const date = historical ? new Date(2024, 0, i + 1) : new Date(2026, 11, 2 - days + i + 1);
   if (!cleared && i === days - 1) return { ...totals, requests: 11, date: localDay(date) };
   if (!cleared && i === days - 8) return { ...empty, requests: 1, date: localDay(date) };
   return { ...empty, date: localDay(date) };
  });
  await route.fulfill({json:{enabled,days,totals,daily,years:cleared?[]:[2026,2024],models:cleared?[]:[{...totals,id:'test-model',name:historical?'历史用量模型':'用量测试模型',model:'test/model'}],activeDays:cleared?0:2,peak:cleared?null:daily.at(-1)}});
 });
 await page.goto('/settings');await page.getByRole('tab',{name:'模型用量统计',exact:true}).click();
 const panel=page.getByRole('tabpanel',{name:'模型用量统计',exact:true});
 await expect(panel.locator('.usage-stat').first()).toContainText('1.45M');await expect(panel.locator('.usage-stat').nth(2)).toContainText('250K');await expect(panel.locator('.usage-table')).toContainText('用量测试模型');
 await expect(panel).toContainText('2 次请求未返回 Token 用量');await expect(panel).not.toContainText('连通性测试');
 const section = panel.getByRole('region', { name: '每日用量', exact: true });
 const calendar = section.locator('.usage-calendar');
 const cells = calendar.locator('.usage-calendar-cell');
 await expect(cells).toHaveCount(30);
 await expect(cells.last()).toHaveAttribute('data-level', '4');
 await cells.last().hover();
 const tooltip = page.getByRole('tooltip');
 await expect(tooltip).toContainText('1,450,000 Token，11 次请求');
 await expect(tooltip).toContainText('部分请求未返回用量');
 await cells.last().focus();
 await page.keyboard.press('ArrowLeft');
 await expect(cells.nth(22)).toBeFocused();
 await expect(tooltip).toContainText('未返回 Token 用量');
 await page.keyboard.press('Escape');
 await expect(tooltip).toHaveCount(0);
 const year = panel.getByRole('combobox', { name: '统计年份', exact: true });
 await year.selectOption('2024');
 await expect(cells).toHaveCount(366);
 await expect(cells.nth(59)).toHaveAccessibleName(/2024年2月29日/);
 await expect(panel.locator('.usage-stat').first()).toContainText('0.6K');
 await expect(panel.locator('.usage-table')).toContainText('历史用量模型');
 for (const width of [1440, 820, 560]) {
  await page.setViewportSize({ width, height: 900 });
  expect(await calendar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const cell = await cells.last().boundingBox();
  expect(cell?.width).toBeGreaterThan(0);
  expect(cell?.width).toBeCloseTo(cell!.height, 0);
 }
 const range=panel.getByRole('group',{name:'统计时段'}).getByRole('button',{name:'最近一年',exact:true});
 await range.click();await expect(range).toHaveAttribute('aria-pressed','true');
 await expect(year).toHaveValue('');
 await expect(cells).toHaveCount(365);
 await expect(cells.nth(357)).toHaveAttribute('data-level', '0');
 await expect(panel).toContainText('每 7 天汇总');
 await section.getByRole('button',{name:'请求数',exact:true}).click();
 await expect(section.getByRole('img',{name:'请求次数趋势'})).toBeVisible();
 await expect(cells.nth(357)).toHaveAttribute('data-level', '1');
 const footer=panel.locator('footer');await expect(footer).toContainText('数据仅保存在本机，不上传统计信息。');
 await footer.getByRole('button',{name:'关闭统计',exact:true}).click();const confirm=page.getByRole('dialog',{name:'关闭用量统计',exact:true});await expect(confirm).toContainText('删除全部历史统计数据');
 await confirm.getByRole('button',{name:'取消',exact:true}).click();await expect(confirm).toHaveCount(0);expect(enabled).toBe(true);
 await footer.getByRole('button',{name:'关闭统计',exact:true}).click();await page.getByRole('button',{name:'删除统计并关闭',exact:true}).click();await expect(panel).toContainText('用量统计已关闭');await expect(footer.getByRole('button',{name:'开启统计',exact:true})).toBeVisible();expect(cleared).toBe(true);
 await footer.getByRole('button',{name:'开启统计',exact:true}).click();await expect(panel.locator('.usage-stat').first()).toContainText('0K');await expect(panel).toContainText('尚无调用记录');
 await expect(cells).toHaveCount(365);
 await expect(calendar.locator('[data-level="4"].usage-calendar-cell')).toHaveCount(0);
 await expect(year).toHaveCount(0);
});

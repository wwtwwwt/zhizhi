import {expect,test} from '@playwright/test';

test('usage page shows compact token metrics, ranges and bottom controls with mandatory clear confirmation',async({page})=>{
 let enabled=true,cleared=false;
 const empty={requests:0,reportedRequests:0,input:0,output:0,total:0};
 await page.route('**/api/usage*',async route=>{
  if(route.request().method()==='PUT'){
   const body=route.request().postDataJSON();if(!body.enabled)expect(body.confirmClear).toBe(true);
   enabled=body.enabled;cleared ||= !enabled;await route.fulfill({json:{enabled}});return;
  }
  const days=Number(new URL(route.request().url()).searchParams.get('days') || 30),totals={requests:cleared?0:12,reportedRequests:cleared?0:10,input:cleared?0:1200000,output:cleared?0:250000,total:cleared?0:1450000};
  const daily=Array.from({length:days},(_,i)=>{const date=new Date();date.setDate(date.getDate()-days+i+1);const key=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;return {...(i===days-1?totals:{requests:0,reportedRequests:0,input:0,output:0,total:0}),date:key};});
  await route.fulfill({json:{enabled,days,totals,daily,models:cleared?[]:[{...totals,id:'test-model',name:'用量测试模型',model:'test/model'}],activeDays:cleared?0:1,peak:cleared?null:daily.at(-1)}});
 });
 await page.route('**/api/usage/calendar*', async route => {
  const year = new URL(route.request().url()).searchParams.get('year');
  const count = year === '2024' ? 366 : 365;
  const daily = Array.from({ length: count }, (_, i) => {
   const date = new Date(Date.UTC(year === '2024' ? 2024 : 2025, year ? 0 : 11, (year ? 1 : 3) + i)).toISOString().slice(0, 10);
   if (!cleared && i === count - 1) return { ...empty, date, requests: 2, reportedRequests: 1, input: 850, output: 350, total: 1200 };
   if (!cleared && i === count - 8) return { ...empty, date, requests: 1 };
   return { ...empty, date };
  });
  await route.fulfill({ json: { years: cleared ? [] : [2026, 2024], daily: enabled ? daily : [] } });
 });
 await page.goto('/settings');await page.getByRole('tab',{name:'模型用量统计',exact:true}).click();
 const panel=page.getByRole('tabpanel',{name:'模型用量统计',exact:true});
 await expect(panel.locator('.usage-stat').first()).toContainText('1.45M');await expect(panel.locator('.usage-stat').nth(2)).toContainText('250K');await expect(panel.locator('.usage-table')).toContainText('用量测试模型');
 await expect(panel).toContainText('2 次请求未返回 Token 用量');await expect(panel).not.toContainText('连通性测试');
 const calendar = panel.getByRole('region', { name: '用量日历', exact: true });
 const cells = calendar.locator('.usage-calendar-cell');
 await expect(cells).toHaveCount(365);
 await expect(calendar).toContainText('1.2K Token');
 await expect(cells.last()).toHaveAttribute('data-level', '4');
 await cells.last().hover();
 const tooltip = page.getByRole('tooltip');
 await expect(tooltip).toContainText('1,200 Token，2 次请求');
 await expect(tooltip).toContainText('部分请求未返回用量');
 await cells.last().focus();
 await page.keyboard.press('ArrowLeft');
 await expect(cells.nth(357)).toBeFocused();
 await expect(tooltip).toContainText('未返回 Token 用量');
 await page.keyboard.press('Escape');
 await expect(tooltip).toHaveCount(0);
 const year = calendar.getByRole('button', { name: '2024', exact: true });
 await year.click();
 await expect(year).toHaveAttribute('aria-pressed', 'true');
 await expect(cells).toHaveCount(366);
 await expect(cells.nth(59)).toHaveAccessibleName(/2024年2月29日/);
 await page.setViewportSize({ width: 820, height: 900 });
 expect(await calendar.locator('.usage-calendar-scroll').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
 expect(await calendar.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true);
 const range=panel.getByRole('group',{name:'统计时段'}).getByRole('button',{name:'最近一年',exact:true});
 await range.click();await expect(range).toHaveAttribute('aria-pressed','true');
 await expect(year).toHaveAttribute('aria-pressed','true');
 await expect(panel).toContainText('每 7 天汇总');await panel.getByRole('button',{name:'请求数',exact:true}).click();await expect(panel.getByRole('img',{name:'请求次数趋势'})).toBeVisible();
 const footer=panel.locator('footer');await expect(footer).toContainText('数据仅保存在本机，不上传统计信息。');
 await footer.getByRole('button',{name:'关闭统计',exact:true}).click();const confirm=page.getByRole('dialog',{name:'关闭用量统计',exact:true});await expect(confirm).toContainText('删除全部历史统计数据');
 await confirm.getByRole('button',{name:'取消',exact:true}).click();await expect(confirm).toHaveCount(0);expect(enabled).toBe(true);
 await footer.getByRole('button',{name:'关闭统计',exact:true}).click();await page.getByRole('button',{name:'删除统计并关闭',exact:true}).click();await expect(panel).toContainText('用量统计已关闭');await expect(footer.getByRole('button',{name:'开启统计',exact:true})).toBeVisible();expect(cleared).toBe(true);
 await footer.getByRole('button',{name:'开启统计',exact:true}).click();await expect(panel.locator('.usage-stat').first()).toContainText('0K');await expect(panel).toContainText('尚无调用记录');
 await expect(cells).toHaveCount(365);
 await expect(calendar.locator('[data-level="4"].usage-calendar-cell')).toHaveCount(0);
 await expect(year).toHaveCount(0);
});

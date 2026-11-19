import {expect,test} from '@playwright/test';

test('usage page shows compact token metrics, ranges and bottom controls with mandatory clear confirmation',async({page})=>{
 let enabled=true,cleared=false;
 await page.route('**/api/usage*',async route=>{
  if(route.request().method()==='PUT'){
   const body=route.request().postDataJSON();if(!body.enabled)expect(body.confirmClear).toBe(true);
   enabled=body.enabled;cleared ||= !enabled;await route.fulfill({json:{enabled}});return;
  }
  const days=Number(new URL(route.request().url()).searchParams.get('days') || 30),totals={requests:cleared?0:12,reportedRequests:cleared?0:10,input:cleared?0:1200000,output:cleared?0:250000,total:cleared?0:1450000};
  const daily=Array.from({length:days},(_,i)=>{const date=new Date();date.setDate(date.getDate()-days+i+1);const key=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;return {...(i===days-1?totals:{requests:0,reportedRequests:0,input:0,output:0,total:0}),date:key};});
  await route.fulfill({json:{enabled,days,totals,daily,models:cleared?[]:[{...totals,id:'test-model',name:'用量测试模型',model:'test/model'}],activeDays:cleared?0:1,peak:cleared?null:daily.at(-1)}});
 });
 await page.goto('/settings');await page.getByRole('tab',{name:'模型用量统计',exact:true}).click();
 const panel=page.getByRole('tabpanel',{name:'模型用量统计',exact:true});
 await expect(panel.locator('.usage-stat').first()).toContainText('1.45M');await expect(panel.locator('.usage-stat').nth(2)).toContainText('250K');await expect(panel.locator('.usage-table')).toContainText('用量测试模型');
 await expect(panel).toContainText('2 次请求未返回 Token 用量');await expect(panel).not.toContainText('连通性测试');
 await panel.getByRole('button',{name:'最近一年',exact:true}).click();await expect(panel.getByRole('button',{name:'最近一年',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(panel).toContainText('每 7 天汇总');await panel.getByRole('button',{name:'请求数',exact:true}).click();await expect(panel.getByRole('img',{name:'请求次数趋势'})).toBeVisible();
 const footer=panel.locator('footer');await expect(footer).toContainText('数据仅保存在本机，不上传统计信息。');
 await footer.getByRole('button',{name:'关闭统计',exact:true}).click();const confirm=page.getByRole('dialog',{name:'关闭用量统计',exact:true});await expect(confirm).toContainText('删除全部历史统计数据');
 await confirm.getByRole('button',{name:'取消',exact:true}).click();await expect(confirm).toHaveCount(0);expect(enabled).toBe(true);
 await footer.getByRole('button',{name:'关闭统计',exact:true}).click();await page.getByRole('button',{name:'删除统计并关闭',exact:true}).click();await expect(panel).toContainText('用量统计已关闭');await expect(footer.getByRole('button',{name:'开启统计',exact:true})).toBeVisible();expect(cleared).toBe(true);
 await footer.getByRole('button',{name:'开启统计',exact:true}).click();await expect(panel.locator('.usage-stat').first()).toContainText('0K');await expect(panel).toContainText('尚无调用记录');
});

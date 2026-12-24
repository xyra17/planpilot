import {test, expect} from "@playwright/test";

test("工作区备份显示时间、导出状态和恢复预览", async ({page}, info) => {
  await page.addInitScript(() => {
    Object.assign(window, {planpilotDesktop:{
      onModelDownloadProgress:()=>()=>{}, getEnvironment:async()=>({deviceName:"Mac"}),
      getModelPreferences:async()=>({models:[]}), getPrivateSpacePreferences:async()=>({}),
      workspaceBackup:async(action:string,name?:string)=>{
        if(action==="list") return {rows:[{name:"daily-2026-12-17.ppbackup",created:Date.now(),size:8192}]};
        if(action==="restore"){ if(!name)throw Error();return null;}
        return {};
      },
    }});
  });
  await page.route("**/api/**", route=>route.fulfill({status:401,json:{}}));
  await page.goto("/studio/settings");
  const panel=page.locator("#settings-backups");
  await panel.getByRole("button",{name:"管理备份"}).click();
  await panel.getByText("导出当前备份").click();
  await expect(panel.getByRole("status")).toContainText("已导出");
  await panel.getByText("从文件恢复").click();
  await expect(panel.getByRole("status")).toContainText("无法恢复");
  await panel.getByText("预览恢复").click();
  await expect(panel.getByRole("status")).toBeEmpty();
  for(const [theme,width] of [["base",1360],["dark",1360],["notebook",375]] as const){
    await page.setViewportSize({width,height:850});
    await page.locator("html").evaluate((el,value)=>el.dataset.theme=value,theme);
    await panel.scrollIntoViewIfNeeded();
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
    await panel.screenshot({path:info.outputPath(theme+".png")});
  }
});

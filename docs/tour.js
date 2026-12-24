const views = {
  today: ['workspace', '下午两点，留 45 分钟写初稿', '今天还要跟客户确认交付时间。点「时间规划」，对照空闲时段和预计用时，先预览，再决定怎么排。'],
  week: ['week', '周五的任务预计要花多久？', '点周五的柱子，就能在下方看到当天的安排。对照每天的预计用时和完成情况，再决定把临时加进来的会放在哪天。'],
  project: ['project', '交付同事还没回消息', '在「等待回复」记下要复核的异常处理案例，选好跟进日期。再打开项目，任务清单和等谁回复就在同一页。'],
  library: ['library', '写报告时，翻出当初的访谈提纲', '工作资料可以按事项筛选。选中「客户调研报告」，查看关联的提纲。常用的采购评审模板可以单独放进个人文件夹。'],
  notes: ['notes', '三场访谈，客户最关心什么？', '打开「客户调研访谈纪要」，就能看到交付状态和异常处理这两个重点。登录后还可以从记录中提取待办，勾选后再创建。'],
  assistant: ['assistant', '这次只聊客户调研报告', '在「本轮聚焦」里选择项目。可以让 Pilo 理清下一步、检查交付风险，或起草一份周报。常用的对话可以收藏在左侧。']
};
const controls = document.querySelectorAll('[data-view]');
const select = id => document.getElementById(id);
function showView(key) {
  const [file, title, note] = views[key];
  const path = 'images/' + file + '.png';
  for (const button of controls) {
    button.setAttribute('aria-pressed', String(button.dataset.view === key));
    if (button.dataset.view === key) select('shot').alt = button.textContent + '，' + title;
  }
  select('shot').src = select('original').href = select('zoom').href = path;
  select('view-title').textContent = title;
  select('view-note').textContent = note;
}
for (const button of controls) button.addEventListener('click', () => {
  showView(button.dataset.view);
  history.replaceState(null, '', '#' + button.dataset.view);
});
function navigate() {
  const key = location.hash.slice(1);
  if (Object.hasOwn(views, key)) {
    showView(key);
    select('tour').scrollIntoView();
  } else if (key === 'architecture') {
    select('architecture').open = true;
    select('architecture').scrollIntoView();
  }
}
addEventListener('hashchange', navigate);
document.querySelector('a[href="#assistant"]').addEventListener('click', () => {
  if (location.hash === '#assistant') navigate();
});
document.querySelector('nav a[href="#architecture"]').addEventListener('click', () => {
  select('architecture').open = true;
});
navigate();
const choices = document.querySelectorAll('[data-case]');
for (const choice of choices) choice.addEventListener('click', () => {
  for (const button of choices) {
    button.setAttribute('aria-pressed', String(button === choice));
    select(button.dataset.case).hidden = button !== choice;
  }
});

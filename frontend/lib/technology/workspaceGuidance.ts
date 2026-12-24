export type GuidanceAction = { label: string; prompt: string };
export type GuidanceNote = { label: string; title: string; hint: string; sections: { title: string; prompt: string }[] };

const general = {
  name: "通用工作台",
  description: "适合日常任务、事项跟进和项目交付。",
  search: "搜索任务、事项、记录或资料…",
  today: { example: "例如，确认客户的交付时间", empty: "先记下要做的事，稍后可关联事项或安排时间。" },
  followUp: {
    intro: "跟进截止日期、当前进展和阻塞",
    name: "例如：周五前交付客户调研报告",
    progress: "例如：已完成访谈，初稿待整理",
    acceptance: "例如：提交一份调研报告，附访谈纪要和三条结论",
    blocker: "例如：等财务确认预算后才能提交",
    person: "例如，项目负责人",
    request: "例如，确认验收时间",
    planExample: "例如：周三预审初稿，周五前交付终稿",
    planSuggestions: ["先确认交付标准", "优先解决阻塞和依赖", "给评审和返工留时间"],
  },
  knowledge: {
    intro: "把需求、参考文档和交付文件关联到跟进事项",
    folder: "例如：项目资料",
    purpose: "例如，收纳供应商报价和验收清单",
    title: "为这份资料命名",
    edit: "开始整理这份资料…",
    question: "例如，这份合同的交付日期是什么？",
    edition: "例如，2026 年 12 月修订版",
    exclusions: "例如，不含第三方服务费用",
  },
  notes: {
    intro: "记录关键决定、行动项和交付依据",
    title: "为这条工作记录命名",
    start: "先写下第一句话，保存时可自动生成标题",
    templates: [
      { label: "记会议结论", title: "会议纪要", hint: "记下决定、负责人和日期", sections: [{ title: "达成的决定", prompt: "哪些结论已经确认？" }, { title: "行动项", prompt: "记下动作、负责人和截止日期。" }] },
      { label: "记进展", title: "项目进展", hint: "记录完成项与阻塞", sections: [{ title: "已完成", prompt: "记录具体成果与出处。" }, { title: "下一步", prompt: "记录下一步和需要协助的地方。" }] },
      { label: "记待确认问题", title: "问题跟进", hint: "明确疑问和核实方式", sections: [{ title: "待确认", prompt: "把疑问写成可以核实的问题。" }, { title: "确认安排", prompt: "找谁、查什么、什么时候再跟进？" }] },
    ] satisfies GuidanceNote[],
  },
  coach: {
    example: "例如，帮我梳理项目交付前的待办",
    primary: [
      { label: "理清下一步", prompt: "请根据当前关注事项和已有记录，列出最小的下一步行动、依赖和验收标准。信息不足时先问我。" },
      { label: "检查交付风险", prompt: "结合已知截止日期、未完成任务和我记录的阻塞，检查交付风险并建议处理顺序。" },
    ] satisfies GuidanceAction[],
    more: [
      { label: "复盘进展", prompt: "帮我复盘最近一周的完成情况、变化和下一步" },
      { label: "梳理阻塞", prompt: "结合近期任务和工作记录，梳理影响交付的依赖与阻塞" },
      { label: "拆分交付", prompt: "把当前事项拆成可验收的交付阶段，并给出今天能做的第一步" },
    ] satisfies GuidanceAction[],
  },
  onboarding: { focus: "交付客户调研报告", tasks: ["核对客户反馈", "整理会议结论", "确认验收安排"], advice: "最近有两项交付，建议优先确认验收日期。" },
};

export type WorkspaceGuidance = typeof general;

const presales: WorkspaceGuidance = {
  name: "AI 售前 · 入职与演示",
  description: "从产品学习和内部试讲，到客户需求澄清、Demo 和问答复盘。",
  search: "搜索产品资料、客户演示、待办或记录…",
  today: { example: "例如，练习 10 分钟知识库问答 Demo", empty: "安排一项产品学习或演示准备，试讲后记下卡点。" },
  followUp: {
    intro: "跟进产品学习、客户演示、需求澄清和 PoC",
    name: "例如：周五前完成 AI 知识助手内部试讲",
    progress: "例如：已走通演示主流程，待核对权限配置",
    acceptance: "例如：用 10 分钟讲清客户痛点、演示流程、效果与能力边界",
    blocker: "例如：等待产品同事确认私有化部署的版本限制",
    person: "例如，产品负责人",
    request: "例如，确认演示环境支持的模型和部署方式",
    planExample: "例如，周三读完产品手册并验证流程，周四完成内部试讲，周五演示前确认环境和备用方案",
    planSuggestions: ["先梳理受众与客户场景", "读产品资料后安排实操", "加入内部试讲与异议演练", "留时间验证演示环境和能力边界"],
  },
  knowledge: {
    intro: "归档产品手册、演示脚本、客户场景、FAQ 与 PoC 资料",
    folder: "例如：产品入职手册与客户 Demo",
    purpose: "例如，收纳产品介绍、可用案例和常见异议答法",
    title: "例如，知识库问答演示脚本",
    edit: "写下客户场景、演示步骤和能力边界…",
    question: "例如，这份产品手册如何描述知识库权限和部署条件？",
    edition: "例如，支持内测的 2.3 版",
    exclusions: "例如，本次演示暂不覆盖离线模型部署",
  },
  notes: {
    intro: "沉淀产品学习、客户需求、演示反馈和待核实的产品口径",
    title: "例如，AI 知识助手试讲复盘",
    start: "记下一个学到的产品能力、一个例子或一个待核实的问题。",
    templates: [
      { label: "产品学习", title: "产品学习记录", hint: "从资料读懂到能够讲清", sections: [{ title: "给客户的一句话", prompt: "面向什么客户，解决什么业务问题？" }, { title: "资料与验证", prompt: "注明手册章节、当前版本和亲手试过的步骤。" }, { title: "能力边界与待确认", prompt: "哪些条件需要满足？哪些还要请产品同事确认？" }] },
      { label: "演示复盘", title: "产品演示复盘", hint: "记录客户反应和下一轮改法", sections: [{ title: "客户场景与目标", prompt: "谁参加，想验证什么？" }, { title: "Demo 与客户提问", prompt: "哪些环节顺利？哪些问题需要补证据？" }, { title: "约定与行动", prompt: "记下后续材料、负责人和日期。" }] },
      { label: "客户需求澄清", title: "客户需求澄清", hint: "明确场景、约束与验收", sections: [{ title: "业务现状", prompt: "记录当前流程、数据和最痛的环节。" }, { title: "验收口径", prompt: "记录客户认可的成功标准与部署约束。" }, { title: "落地前待确认", prompt: "谁确认产品边界？何时回客户？" }] },
    ],
  },
  coach: {
    example: "例如，帮我准备 10 分钟的 AI 知识助手客户演示",
    primary: [
      { label: "准备客户演示", prompt: "结合当前事项和可引用的产品资料，设计一场 10 分钟的客户演示。给出开场痛点、故事线、操作步骤、客户价值和备用方案。资料不足先问受众与场景，未证实的能力标待核实。" },
      { label: "模拟客户问答", prompt: "扮演客户，一次问我一个有关使用场景、效果验证、数据权限或部署的追问。等我回答后指出证据缺口，给出更稳妥的表达。只从已有资料确认产品能力。" },
    ],
    more: [
      { label: "安排入职学习", prompt: "用已有产品资料设计一周 AI 售前入职学习安排，每天给一个可练习的场景和一个可以验证的产出。先列草稿并标注待补资料。" },
      { label: "梳理 PoC 验收", prompt: "把当前客户需求拆成可验证的 PoC 场景、数据前置条件、评估口径和责任人。明确产品边界与未确认项。" },
      { label: "复盘客户演示", prompt: "根据演示记录归纳客户问了什么、哪些已答复、还要查哪些产品口径与下一步要跟进什么。用记录中的证据。" },
    ],
  },
  onboarding: { focus: "完成 AI 产品内部试讲", tasks: ["读产品手册并画出演示流程", "录一版 10 分钟 Demo", "向产品同事核对能力边界"], advice: "用一个客户场景试讲，再回到产品手册核实容易被问到的细节。" },
};

export const BUILTIN_GUIDANCE = { general, presales } as const;
export const WEEKLY_WORK_REPORT_PROMPT = "基于本周能查到的实际工作记录，起草一份周报，包含已完成、进行中、阻塞与下周计划。标明缺少的证据，只生成草稿。";

function matchesGuidance(value: unknown, sample: unknown): boolean {
  if (typeof sample === "string") return typeof value === "string" && value.trim().length > 0 && value.length <= 2000;
  if (Array.isArray(sample)) {
    return Array.isArray(value) && value.length > 0 && value.length <= 8
      && value.every((item) => matchesGuidance(item, sample[0]));
  }
  return Boolean(sample && value && typeof sample === "object" && typeof value === "object" && !Array.isArray(value)
    && Object.entries(sample).every(([key, item]) => matchesGuidance((value as Record<string, unknown>)[key], item)));
}

export function parseWorkspaceGuidance(content: string): WorkspaceGuidance {
  if (content.length > 50000) throw new Error("岗位配置文件过大");
  const record: unknown = JSON.parse(content);
  if (!record || typeof record !== "object" || !("version" in record) || record.version !== 1
    || !("guidance" in record) || !matchesGuidance(record.guidance, general)) {
    throw new Error("岗位配置格式不完整，请从导出的配置开始修改");
  }
  return record.guidance as WorkspaceGuidance;
}

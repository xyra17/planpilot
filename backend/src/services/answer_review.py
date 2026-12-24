"""Deterministic consistency checks, not a claim of semantic correctness."""

import re

DOC = re.compile(
    r"我的资料|我上传|知识库|(?:对照|对比|根据|检索|查找|结合|引用|比较|这份|两份).{0,18}(?:资料|文档|笔记|文件)|(?:资料|文档|笔记|文件).{0,8}(?:里|中|提到|写了)"
)
FACT = re.compile(
    r"(?<![\d.])(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d+(?:\.\d+)?\s*(?:%|万元|元|小时|分钟|学分|学时|人次))"
)
TITLE = re.compile("《([^《》\\n]{1,140})》")


def current_answer(messages, turn, expected):
    if turn and turn != expected:
        return ""
    for item in reversed(messages):
        kind = getattr(item, "type", "")
        if kind == "human":
            break
        if kind == "ai" and not getattr(item, "tool_calls", None):
            return str(item.content or "")
    return ""


def check(text, question, context, *, corrected=False):
    checks = []
    issues = []
    if corrected:
        issues.append("已按工作记录或执行状态修正原回答")
    daily = context.get("today_tasks") or {}
    if daily.get("available") and "completed" in daily and "remaining" in daily:
        checks.append("今日任务数量")
        for name, pattern in [
            ("remaining", r"(?:今天|今日)(?:的任务)?(?:还有|还剩|剩余)\s*(\d+)\s*项"),
            ("completed", r"(?:今天|今日)(?:已经|已)?完成了?\s*(\d+)\s*项"),
        ]:
            if any(int(n) != daily[name] for n in re.findall(pattern, text)):
                text = f"今日清单还有 {daily['remaining']} 项待办，已完成 {daily['completed']} 项。"
                issues.append("已用今日清单修正数量")
                break
    if context.get("work_period", {}).get("scheduled") is not None:
        checks.append("复盘任务总数")
    sources = context.get("knowledge_sources") or []
    if DOC.search(question) and not re.search(
        "翻译|润色|虚构|示例|模板|改写|生成一份|怎么上传", question
    ):
        checks.append("来源标题、日期、金额与明确状态")

        def clean(s):
            return re.sub(r"\s+", "", str(s)).replace("％", "%")

        by_title = {}
        for s in sources:
            if s.get("title") and s.get("snippet"):
                by_title.setdefault(clean(s["title"]), []).append(clean(s["snippet"]))
        if not by_title and not re.search(
            "我上传|我的资料|对照文档|知识库|根据.{0,4}(?:资料|文档|文件)|这份文档", question
        ):
            checks.pop()
        elif not by_title:
            issues.append("本轮没有可核对的原文")
            text = "本轮没有检索到可核对的原文，暂时无法据此下结论。请提供资料标题、关键词或直接粘贴相关段落。"
        else:
            retained = []
            removed = 0
            found = False
            for sentence in re.split(r"(?<=[。！？\n；])", text):
                problem = None
                # Keep each citation attached to its own claims even within a sentence.
                for part in re.split(r"(?=《)", sentence):
                    titles = [clean(t) for t in TITLE.findall(part)]
                    if any(t not in by_title for t in titles):
                        problem = "引用标题与检索结果不符"
                        break
                    found = found or bool(titles)
                    evidence = [p for t in (titles or by_title) for p in by_title[t]]
                    claim = clean(TITLE.sub("", part))
                    for value in FACT.findall(claim):
                        if not any(
                            re.search(r"(?<![0-9.])" + re.escape(value), p) for p in evidence
                        ):
                            problem = "部分数值无法从对应片段核实"
                            break
                    if problem:
                        break
                    for state, action in re.findall(
                        r"(尚未|还未|未|已经|已)(通过|批准|确认|签署|交付|完成|验收|付款)", claim
                    ):
                        affirmative = state.startswith("已")
                        opposite = ("未" if affirmative else "已(?:经)?") + action
                        if any(re.search(opposite, p) for p in evidence):
                            problem = "完成或确认状态与资料冲突"
                            break
                    if problem:
                        break
                if problem:
                    removed += 1
                    if problem not in issues:
                        issues.append(problem)
                else:
                    retained.append(sentence)
            if removed:
                text = "".join(retained).strip()
                text = (
                    text + "\n\n" if text else ""
                ) + f"有 {removed} 处结论与资料不符或无法核实，已撤下。请展开检索片段核对原文。"
            elif not found:
                issues.append("回答未逐项标明《来源标题》，请对照原文")
            if len({s.get("id") or s.get("title") for s in sources}) < 2 and re.search(
                "两份|多份|两篇|跨文档", question
            ):
                text = "只检索到一份可用资料，无法完成多份对照。请补充另一份资料的标题或原文。"
                issues.append("对照来源不足")
    return text, dict(
        checks=checks,
        issues=issues,
        status="attention" if issues else "checked" if checks else "skipped",
    )

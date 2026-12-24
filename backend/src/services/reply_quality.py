"""Low-cost checks for verifiable constraints; one optional repair, no tool execution."""

import re

from langchain_core.messages import SystemMessage


def capacity_answer(q):
    """Only handle explicit sequential duration lists with an unambiguous budget."""
    match = re.fullmatch(
        r"[^，。？,?]{0,15}?(?:可用|只有|有|剩下|剩余|还剩)(\d{1,4})(分钟|小时)[，,]"
        r"([^。？?]{1,120})[，,](?:时间)?(?:够吗|够不够|够用吗|来得及吗|能做完吗|能完成吗)[？?]?",
        q,
    )
    if not match or re.search(
        "同时|并行|重叠|或者|任选|其中|包括|包含|已做|已经|提前|至少|最多|大约|[至到~～+×倍]|每|只剩|半小时|可选|不算|取消|减去|不用|无需",
        q,
    ):
        return None
    budget = int(match[1]) * (60 if match[2] == "小时" else 1)
    tasks = re.split("[和与、，,]|以及|再", match[3])
    if not 2 <= len(tasks) <= 8:
        return None
    total = 0
    for task in tasks:
        duration = re.fullmatch(r"[^0-9.负-]{0,32}?(\d{1,4})(分钟|小时)[^0-9.]{0,32}", task)
        if not duration:
            return None
        total += int(duration[1]) * (60 if duration[2] == "小时" else 1)
    if total > budget:
        return f"不够。按顺序做共需 {total} 分钟，比可用时间多 {total - budget} 分钟。"
    if total == budget:
        return f"刚好够。按顺序做共需 {total} 分钟，没有缓冲时间。"
    return f"够。按顺序做共需 {total} 分钟，还剩 {budget - total} 分钟。"


def exact_value(question):
    q = re.sub(r"\s+", "", question)
    if answer := capacity_answer(q):
        return answer
    match = re.fullmatch(
        r"(?:今天)?可用(\d{1,4})分钟[，,]已安排(\d{1,4})分钟(?:和|、)(\d{1,4})分钟[。？，,]还?剩(?:多少|几)分钟[？?，,]只(?:给|输出)数字[。]?",
        q,
    )
    if match:
        budget, a, b = map(int, match.groups())
        if budget >= a + b:
            return str(budget - a - b)
    match = re.fullmatch(
        r"(?:上午)?([01]?\d|2[0-3])[:：]([0-5]\d)开始[^，,。\d]{0,24}[，,]持续(\d{1,3})分钟[。？，,]几点结束[？?]只给HH:MM[。]?",
        q,
    )
    if match:
        h, m, duration = map(int, match.groups())
        end = h * 60 + m + duration
        if end < 1440:
            return f"{end // 60:02d}:{end % 60:02d}"
    return None


def extract_only(question, answer):
    """Normalize a single supported span, never infer a missing filename extension."""
    if not isinstance(answer, str):
        return None
    if re.search(r"只(?:给|输出|回答).{0,10}日期.{0,8}M月D日", question):
        dates = re.findall(r"(?<!\d)(?:1[0-2]|0?[1-9])月(?:3[01]|[12]\d|0?[1-9])日", answer)
        if len(dates) == 1 and dates[0] in question:
            return dates[0]
    if re.search(r"只(?:给|输出|回答).{0,15}文件名[。！ ]*$", question):
        name = re.sub(r"^(?:[^：:\n]{0,18}文件名[：:]|文件名是)\s*", "", answer.strip()).strip(
            "。 《》“”"
        )
        if name and name in question:
            return name
        stem = re.sub(r"\.[a-zA-Z0-9]{1,8}$", "", name)
        if (
            stem
            and stem in question
            and not re.search(re.escape(stem) + r"\.[a-zA-Z0-9]", question)
        ):
            return stem
    return None


def issues(question, answer):
    if not isinstance(answer, str) or not answer.strip():
        return ["没有正文"]
    text = answer.strip()
    problems = []
    if re.search(r"只(?:给|输出|回答).{0,10}日期.{0,8}M月D日", question):
        if not re.fullmatch(r"\d{1,2}月\d{1,2}日", text) or (
            re.search(r"\d月\d{1,2}日", question) and text not in question
        ):
            problems.append("只提取原文明确生效的日期，排除备选和旧日期")
    if re.search(r"只(?:给|输出|回答).{0,15}文件名[。！ ]*$", question) and text not in question:
        problems.append("仅摘录原文文件名，禁止补写扩展名")
    if re.search(r"只(?:给|输出|回答)(?:一个)?数字[。！! ]*$", question) and not re.fullmatch(
        r"-?\d+(?:\.\d+)?", text
    ):
        problems.append("只输出数字")
    if re.search(r"只(?:给|输出|回答)百分比[。！! ]*$", question) and not re.fullmatch(
        r"\d+(?:\.\d+)?[%％]", text
    ):
        problems.append("只输出百分比")
    if re.search(r"(?:只(?:给|要|输出|用)|用|给)(?:我)?一句(?:话|准确|忠于|简短|。|$)", question):
        if len(re.findall(r"[。！？!?]+(?=\s*[^。！？!?\s])", text)) or "\n" in text:
            problems.append("只交付一句完整正文，不附说明和前缀")
    count = re.search(
        r"(?:列出|给出|只给|列举)([2-8二三四五六七八两])(?:条|点|项|个)[^，。！？,?]{0,12}?(?:建议|原因|方案|选项|步骤|风险)",
        question,
    )
    if count and not re.search("不编号|不要编号|一段话|不要分点|不用列表|表格", question):
        n = (
            "零一二三四五六七八".find(count[1].replace("两", "二"))
            if not count[1].isdigit()
            else int(count[1])
        )
        if len(re.findall(r"(?m)^\s*(?:[-*•]|\d+[.、）)]|[一二三四五六七八]、)", text)) != n:
            problems.append(f"请逐行列出{n}项并编号")
    if re.search("分别|同时|先.+再", question):
        required = [
            k
            for k in ("风险", "建议", "优点", "缺点", "原因", "对策", "成本", "收益")
            if k in question
        ]
        if len(required) > 1 and any(k not in text for k in required):
            problems.append("逐项回答并标注" + "、".join(required))
    if re.match(r"^(?:作为一个?AI|请提供更多信息|我无法回答这个问题)[。！!]*$", text):
        problems.append("直接回应问题，信息不足时指出具体缺口")
    return problems


async def repair(response, messages, question, factory):
    exact = exact_value(question)
    if exact is not None:
        return response.model_copy(update={"content": exact}), (
            "已按输入重新核算" if response.content != exact else ""
        )
    span = extract_only(question, response.content)
    if span and span != response.content:
        return response.model_copy(update={"content": span}), "已按原文核对输出格式"
    errors = issues(question, response.content)
    if not errors:
        return response, ""
    prompt = (
        messages[0].content
        + "\n重新回答，仅修正以下问题："
        + "；".join(errors)
        + "。不得编造事实或调用工具。"
    )
    try:
        retry = await factory().ainvoke([SystemMessage(content=prompt), *messages[1:]])
        if not retry.tool_calls and (span := extract_only(question, retry.content)):
            retry = retry.model_copy(update={"content": span})
        if not retry.tool_calls and not issues(question, retry.content):
            return retry, "已重新生成并检查格式与覆盖范围"
    except Exception:
        pass
    return response, "仍需核对：" + "；".join(errors)


def allow_flash_repair(turn, preferences, *, has_private_context):
    from src.core.agent_v2.model_scope import local_only
    from src.services.chat_memory import UNSAFE
    from src.services.runtime_model_config import get_runtime_model_config

    if (
        local_only.get()
        or preferences.get("model", "auto") != "auto"
        or preferences.get("memory") == "session"
        or has_private_context
        or turn.material
        or turn.writing
        or UNSAFE.search(turn.instruction.rstrip("？?"))
        or not re.match(r"^(?:请)?(?:解释|介绍|列举|什么是|给出|列出)", turn.instruction)
        or re.search(
            r"我|本人|公司|客户|项目|私人|保密|本地|不要联网|不联网|别联网|[《“]", turn.instruction
        )
    ):
        return False
    cfg = get_runtime_model_config()
    return bool(cfg.cloud_enabled and cfg.is_deepseek and cfg.cloud_api_key)

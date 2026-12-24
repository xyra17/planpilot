"""Separate a user's instruction from pasted material before specialist routing."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date

_COMMAND = re.compile(
    r"^(?:请|麻烦|帮我|把|将|给我|按日期|按照日期|根据以上|根据上述|只分析|不要|别|翻译|改写|润色|概括|总结|整理|提取|分析|考考我|出一道题)"
)
_IMPORT = re.compile(
    r"(?:加入|添加到?|录入|放到|导入|记入|加到|创建|新建|生成|新增).{0,50}(?:任务跟进|任务|待办)"
)
_DATE = re.compile(r"^(?:(\d{4})[-./年])?(\d{1,2})[-./月](\d{1,2})日?(?=\s|$|[,，:：])")
_TIME = re.compile(r"^(\d{1,2})[:：](\d{2})\s*[-—–~～至到]\s*(\d{1,2})[:：](\d{2})")
_QUIZ = re.compile(
    r"^(?:请|麻烦|能否|可以|帮我|给我|来|想|我想|再|现在|你|一下|个|一场|一个|做|用|出){0,6}(?:(?:针对|围绕).{1,28})?"
    r"(?:考考我|考我|测测我|测试我|检验我|检测我|出(?:一|几|两|[1-9])?道题|出题考我|小测(?:验)?|测验一下)"
    r"(?:考考我|考我|吧|吗|一下|看看|关于.{1,40}|.{0,32}掌握.{0,10})?[。！？!?]*$"
)


_QUOTED = re.compile(r'“[^”\n]*”|"[^"\n]*"|「[^」\n]*」|『[^』\n]*』|《[^》\n]*》|`[^`\n]*`')
_EDIT = re.compile(
    r"^(?:(?:请|麻烦|你|帮我|给我|先|只|仅|把|将)\s*)*"
    r"(?:(?:用|译成)(?:中文|英文|英语|日语|法语|汉语|日文))?(?:翻译|润色|改写|校对|纠错|总结|概括|解释|摘录|提取|写一篇|写一段|写一封|写个模板|拟一份|举例|模拟|什么是)"
    r"|(?:文案|这段话|这句话|原文|这段文字|这份材料|这封邮件|这篇文章|引文|“标题”).{0,10}(?:翻译|改写|润色|改成|译成|总结|扩写|缩写)"
)


def command_text(text: str) -> str:
    """Keep the object position, but never interpret a title as an instruction."""
    return _QUOTED.sub("“标题”", text)


@dataclass(frozen=True)
class Turn:
    instruction: str
    material: str = ""

    @property
    def command(self) -> str:
        return command_text(self.instruction)

    @property
    def writing(self) -> bool:
        return bool(
            _EDIT.search(self.command)
            or re.search(
                r"(?:帮我|请|给我|把|将).{0,40}(?:翻译成|翻成|译成|改写成|润色一下|改成英文|写成邮件)",
                self.command,
            )
        )

    @property
    def search_requested(self) -> bool:
        return bool(
            not self.writing
            and not re.search(
                r"不要|别搜|不用搜|无需|不联网|不搜索|仅根据|只根据|知识库|我的笔记|我的资料",
                self.command,
            )
            and re.search(
                r"联网|网上查|搜索|查找.{0,10}(?:公开|网上|资料|文献)|推荐书|推荐课程|课程推荐|学习资源|最新资料",
                self.command,
            )
        )

    @property
    def meeting_import(self) -> bool:
        return bool(
            self.material
            and _IMPORT.search(self.command)
            and not self.writing
            and (
                re.search(r"会议|启动会|例会|开会|日程", self.instruction)
                or (
                    re.search(r"这些|上面|以上|下面|以下|上述|按日期|按时间", self.instruction)
                    and re.search(r"会议|启动会|例会|开会|日程", self.material)
                )
            )
            and not re.search(
                r"不要|别加|不加入|不添加|不创建|仅总结|只总结|只分析|如何|怎么|假如|如果|是否|能不能|[？?]",
                self.instruction,
            )
        )


def split_turn(message: str) -> Turn:
    text = message.strip()
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) > 1:
        # An instruction introducing a quoted block takes precedence over
        # commands inside it, including a quiz or a mutation on its last line.
        if (_COMMAND.match(lines[0]) or _EDIT.search(lines[0])) and lines[0].endswith(("：", ":")):
            return Turn(lines[0], "\n".join(lines[1:]))
        if _EDIT.search(lines[0]) and re.search("以下|下列|下面|这段|这份|原文", lines[0]):
            return Turn(lines[0], "\n".join(lines[1:]))
        if _COMMAND.match(lines[-1]) or (_IMPORT.search(lines[-1]) and not _TIME.match(lines[-1])):
            return Turn(lines[-1], "\n".join(lines[:-1]))
        if _COMMAND.match(lines[0]):
            return Turn(lines[0], "\n".join(lines[1:]))
        return Turn("", text)
    # A pasted schedule and the request can be separated by punctuation
    # instead of a newline. Do not treat ordinary single-task commands as a batch.
    if _DATE.match(text):
        final = re.search(r"[。；;，, ]((?:请|帮我|麻烦|把|将)[^。；;\n]{1,120}[。]?)$", text)
        if final and _IMPORT.search(final[1]):
            return Turn(final[1], text[: final.start()])
    return Turn(text)


def asks_for_quiz(text: str) -> bool:
    if (
        text in {"小测", "小测验"}
        or len(text) > 120
        or re.search(r"不想|不要|不用|别|无需|取消|禁止|不必|不考|不出题", text)
    ):
        return False
    clause = re.split(r"[，,。；;！!]", text.rstrip("。！!"))[-1].strip()
    return bool(_QUIZ.fullmatch(clause))


def meeting_rows(material: str, today: date) -> tuple[list[dict], list[str]]:
    """Parse date headings and time ranges, retaining source times in task titles."""
    rows, issues = {}, []
    current = None
    lines = re.split(r"\n|[；;]\s*(?=\d{1,4}[-./年月:：])", material)
    for index, line in enumerate(lines):
        line = re.sub(r"^(?:[-*•]\s+|\d+[、)]\s*)", "", line.strip())
        day = _DATE.match(line)
        if day:
            year, month, number = day.groups()
            try:
                current = date(int(year or today.year), int(month), int(number))
            except ValueError:
                current = None
                issues.append("日期无效")
            line = line[day.end() :].lstrip(" ，,：:")
        slot = _TIME.match(line)
        if not slot:
            if re.match(r"^\d{1,2}[:：]\d{2}", line) or (
                day and re.search("启动会|会议|例会", line)
            ):
                issues.append("缺少完整起止时间")
            continue
        h, m, hh, mm = map(int, slot.groups())
        minutes = (hh - h) * 60 + mm - m
        if not current or max(h, hh) > 23 or max(m, mm) > 59 or minutes <= 0:
            issues.append("缺少日期或时间范围无效")
            continue
        subject = line[slot.end() :].strip(" ，,：:-")
        if not subject and index + 1 < len(lines):
            candidate = lines[index + 1].strip()
            if not (_DATE.match(candidate) or _TIME.match(candidate)):
                subject = candidate
        if not subject:
            issues.append("缺少会议名称")
            continue
        title = re.split(r"[。；;·]|(?<=启动会)[，,\s]", subject, maxsplit=1)[0].strip()
        if not title:
            issues.append("缺少会议名称")
            continue
        title = f"{h:02}:{m:02}–{hh:02}:{mm:02} {title}"
        key = (current.isoformat(), title)
        rows[key] = {"scheduled_date": key[0], "title": title, "estimated_mins": minutes}
    if not rows:
        issues.append("未识别到带日期、时间和名称的会议")
    if len(rows) > 30:
        issues.append("请分批提交，每批最多 30 场")
    return [rows[k] for k in sorted(rows)], list(dict.fromkeys(issues))

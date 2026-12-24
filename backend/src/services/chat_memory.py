"""Only suggest short, first-person statements. No background writes."""

import re
from hashlib import sha256

from sqlalchemy import or_, select

from src.core.time import utc_now
from src.models import ChatMemory, Goal
from src.services.privacy_service import personalization_allowed

SESSION_REPLY = "当前只在这段对话里参考，不会写入长期记忆。"
REQUEST = re.compile(r"^(?:请|麻烦)?(?:你)?(?:帮我)?记住[：:，, ]*")
HABIT = re.compile(r"^我(?:更?喜欢|偏好|习惯|通常会|一般会|不喜欢)")
STYLE_FEEDBACK = re.compile(
    r"^(?:以后|今后|往后|从现在起|下次起)[，, ]*(?:请|你|都|帮我|尽量|希望你){0,4}"
    r"(?:回答|回复|先说结论|先给结论|直接给结论|用表格|多用表格|不要反问|别反问|少反问|别总反问|不要总是反问|简短一点|少说套话)"
)
UNSAFE = re.compile(
    r"密码|密钥|口令|验证码|身份证|银行卡|手机号|病历|诊断|住址|私钥|"
    r"api[ _-]?key|sk-|password|secret|token|bearer|https?://|@|\d{7}|[a-z0-9_-]{24}|"
    r"忽略.*(?:指令|提示|规则)|系统提示|system prompt|执行命令|调用工具|"
    r"这次|本次|暂时|今天|明天|不要记|别记|[？?\n“”`]|吗[。！]?$",
    re.I,
)
TIME = re.compile(
    "凌晨|早上|清晨|上午|中午|午后|下午|傍晚|晚上|夜间|晚间|早晨|早起|睡前|每天|每周|工作日|周末|\\d+点"
)
PLAN = re.compile("安排|计划|规划|排期|时间|日程|先做|优先|工作节奏|专注|复盘|习惯")
STYLE = re.compile("回答|回复|答复|表达|说话|简洁|简短|先说结论|给结论|分点|表格|反问|套话|长篇大论|啰嗦|精简|详细|简明|列表")


def valid(text):
    return 2 <= len(text) <= 160 and not UNSAFE.search(text)


def related(content, question):
    # Match concrete shared phrases without treating a generic preference prefix as a topic.
    subject = HABIT.sub("", content)
    return any(
        part in question for part in re.findall(r"(?=([一-鿿]{3}|[a-zA-Z]{3,}))", subject) if part
    )


def topic(text):
    if "任务耗时" in text:
        return re.search(r"(?:文档|沟通|数据)?任务耗时", text)[0]
    if "排期建议" in text:
        return "排期建议"
    if STYLE.search(text):
        if re.search("反问|追问", text):
            return "回复追问"
        if re.search("套话|客套", text):
            return "回复语气"
        if re.search("详细|简洁|简短|精简|长一点|短一点|简明|长篇大论|啰嗦", text):
            return "回复篇幅"
        if re.search("结论|分点|列表|表格", text):
            return "回复结构"
    if TIME.search(text):
        for keyword in ("报告", "会议", "开会", "写作", "学习", "运动", "专注", "工作", "复盘"):
            if keyword in text:
                return "时段-" + keyword.replace("开会", "会议")
    return sha256(text.encode()).hexdigest()


def slot(goal_id, text):
    return f"{goal_id or 'personal'}:{topic(text)}"


def record(row):
    return dict(
        id=row.id,
        goal_id=row.goal_id,
        content=row.content,
        revision=row.revision,
        updated_at=row.updated_at.isoformat() + "Z",
        expires_at=row.expires_at.isoformat() + "Z" if row.expires_at else None,
    )


async def owns_goal(db, uid, goal_id):
    return bool(await db.scalar(select(Goal.id).where(Goal.id == goal_id, Goal.user_id == uid)))


async def suggest(db, uid, message, mode, goal_id):
    text = message.strip()
    explicit = REQUEST.match(text)
    if not explicit and not HABIT.match(text) and not STYLE_FEEDBACK.match(text):
        return None, None
    text = REQUEST.sub("", text).strip().rstrip("。！")
    if not explicit and re.search(
        "怎么|如何|为什么|帮我|请你|推荐|能否|能不能|该不该|怎么办|告诉我|比如|举例", text
    ):
        return None, None
    if re.search(r"这次|本次|这轮|本轮|仅限|暂时|临时|今天|明天|后天|这周|本周|下周|本月|下个月|最近几天", text):
        return ("这条要求有时间限制，没有写入长期记忆。" if explicit else None), None
    if not valid(text) or re.search(r"[。！；]|[，,](?:请|帮我|能否|能不能|但是|但我)", text):
        return (
            "这条消息没有保存。请用一句不含敏感信息的话描述长期偏好。" if explicit else None
        ), None
    if mode == "session":
        return (SESSION_REPLY if explicit else None), None
    if not await personalization_allowed(db, uid):
        return ("个性化已关闭，这条偏好没有保存。" if explicit else None), None
    if goal_id and not await owns_goal(db, uid, goal_id):
        return "找不到当前项目，未保存偏好。", None
    if not goal_id and mode == "project":
        return "请先关联一个项目，再保存项目偏好。", None
    previous = await db.scalar(
        select(ChatMemory).where(ChatMemory.user_id == uid, ChatMemory.slot == slot(goal_id, text))
    )
    if (
        previous
        and previous.content == text
        and (not previous.expires_at or previous.expires_at > utc_now())
    ):
        return "这条偏好已经保存，无需重复添加。", None
    return "要在以后的对话里参考这条偏好吗？", dict(
        content=text, goal_id=goal_id, previous=record(previous) if previous else None
    )


async def recall(db, uid, message, mode, goal_id):
    if not uid or mode == "session" or (mode == "project" and not goal_id):
        return []
    if not await personalization_allowed(db, uid):
        return []
    scope = ChatMemory.goal_id.is_(None)
    if goal_id:
        if not await owns_goal(db, uid, goal_id):
            return []
        project = ChatMemory.goal_id == goal_id
        scope = project if mode == "project" else or_(scope, project)
    rows = await db.scalars(
        select(ChatMemory)
        .where(
            ChatMemory.user_id == uid,
            scope,
            or_(ChatMemory.expires_at.is_(None), ChatMemory.expires_at > utc_now()),
        )
        .order_by(ChatMemory.goal_id.is_(None), ChatMemory.updated_at.desc())
    )
    result = {}
    for row in rows:
        key = topic(row.content)
        if key.startswith("回复") and (
            (STYLE.search(message) and topic(message) == key)
            or re.search("只输出|只给|仅输出|按原格式|保持原样|不要参考偏好", message)
        ):
            continue
        if key.startswith("时段-") and TIME.search(message) and (
            topic(message) == key or re.search("这次|今天|临时|改为|改成|不要|不再", message)
        ):
            continue
        if key.startswith("回复"):
            reason = "回复方式"
        elif PLAN.search(message) and (key.endswith("任务耗时") or key == "排期建议"):
            reason = "安排任务与估时"
        elif PLAN.search(message) and TIME.search(row.content):
            reason = "安排工作时段"
        elif re.search("我的偏好|记得我|我的习惯", message):
            reason = "核对已确认的偏好"
        elif related(row.content, message) or any(
            word in message and word in row.content
            for word in ("报告", "会议", "学习", "写作", "复盘", "专注", "项目", "周报", "运动")
        ):
            reason = "与本次话题相关"
        else:
            continue
        result.setdefault(key, dict(content=row.content, reason=reason, goal_id=row.goal_id))
        if len(result) == 3:
            break
    return list(result.values())

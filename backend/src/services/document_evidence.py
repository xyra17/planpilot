"""Keep Chinese query phrases and surface complementary, attributable passages."""

import re


def terms(message):
    text = message[:500]
    quoted = re.findall(r"[《“「](.{2,48}?)[》”」]", text)
    text = re.sub(
        r"请帮我|请|帮我|找出|查找|检索|搜索|查看|对照|对比|比较|分析|说明|归纳|总结|根据|结合|列出|概括|提取|上传|知识库|资料|文档|文件|原文|笔记|记录|引用|相关|分别|有什么|有哪些|是什么|是否|一致|不同|差异|相同|各自|关于|中的|里面|以及|并|的|和|与|中提到|两份|两篇|我们|我想知道|我|给出|具体|内容|要求吗",
        " ",
        text,
    )
    parts = re.findall(r"[a-zA-Z0-9_.-]{2,}|[一-鿿]{2,}", text)
    phrases = list(dict.fromkeys([*quoted, *parts]))
    for p in parts:
        if len(p) >= 4 and re.fullmatch("[一-鿿]+", p):
            phrases.extend([p[-4:], p[:4], p[-2:], p[:2]])
    return " ".join(list(dict.fromkeys(phrases))[:12]) or message[:200]


def diversify(rows, limit):
    first = []
    rest = []
    seen = set()
    excerpts = set()
    for r in rows:
        if not r.snippet.strip() or (r.id, r.snippet.strip()) in excerpts:
            continue
        excerpts.add((r.id, r.snippet.strip()))
        (rest if r.id in seen else first).append(r)
        seen.add(r.id)
    return (first + rest)[:limit]

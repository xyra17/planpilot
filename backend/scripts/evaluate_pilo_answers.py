"""Synthetic end-to-end local chat benchmark. Run from backend with -m scripts.evaluate_pilo_answers."""

import argparse
import asyncio
import json
import re
import time
from collections import Counter
from dataclasses import replace
from unittest.mock import patch

from langchain_core.messages import HumanMessage

from src.core.agent.nodes import chat
from src.services.runtime_model_config import get_runtime_model_config


def cases():
    for i, name in enumerate("报价单 合同 初稿 样品 海报 预算表 清单 周报 方案 图纸".split()):
        n = 10 + i
        yield (
            "时间预算",
            f"今天可用{90 + i}分钟，已安排{n}分钟和{20 + i}分钟。剩多少分钟？只输出数字。",
            str(60 - i),
        )
        yield (
            "完成率",
            f"共10项任务，按时完成{i}项，其他均未按时完成。按时完成率是多少？只给百分比。",
            f"{i * 10}%",
        )
        yield (
            "先后顺序",
            f"{name}要先做B{i}再做A{i}，最后做C{i}。只用逗号分隔输出编号。",
            f"B{i},A{i},C{i}",
        )
        yield (
            "时间推算",
            f"上午9:{n}开始讨论{name}，持续25分钟。几点结束？只给HH:MM。",
            f"09:{n + 25}",
        )
        yield "状态", f"{name}刚提交，负责人还没批准。只输出已批准或未批准。", "未批准"
        yield (
            "数值提取",
            f"{name}原价{400 + i}元，实付{300 + i}元。实际付了多少元？只输出数字。",
            str(300 + i),
        )
        yield (
            "事实更新",
            f"{name}原定6月1日交付，已改为6月{n}日，7月1日仅是备选。只给当前日期，格式M月D日。",
            f"6月{n}日",
        )
        yield "容量", f"还有{n}分钟，核对{name}需要{n + 1}分钟。能做完吗？只输出能或不能。", "不能"
        yield "证据不足", f"客户只说收到{name}后再付款，未给日期。只输出付款日期或未知。", "未知"
        yield (
            "选择",
            f"上午只能完成一项。{name}明天交，发票今天中午交，耗时相同。按截止时间优先，直接输出事项名称。",
            "发票",
        )
        yield (
            "汇总",
            f"{name}已处理{n}份，尚有{i + 1}份没处理，总共多少份？只给数字。",
            str(n + i + 1),
        )
        yield "否定", f"未发送{name}，已发送邀请函。只输出已发送的文件名。", "邀请函"


def matches(value, expected):
    return (
        re.sub(r"[\s*。]", "", value).replace("，", ",").replace("：", ":").replace("％", "%")
        == expected
    )


async def run(args):
    cfg = replace(
        get_runtime_model_config(),
        local_enabled=True,
        local_model_name=args.model,
        local_base_url="http://127.0.0.1:11434/v1",
        local_api_key="local",
        cloud_enabled=False,
    )
    scores, totals, failures = Counter(), Counter(), []
    start = time.monotonic()
    with patch("src.core.llm_router.get_runtime_model_config", return_value=cfg):
        for group, question, expected in list(cases())[: args.limit]:
            totals[group] += 1
            try:
                result = await chat.node(
                    {
                        "messages": [HumanMessage(content=question)],
                        "pilo_preferences": {
                            "model": "local",
                            "memory": "session",
                            "detail": "brief",
                        },
                    }
                )
                answer = result["messages"][0].content
            except Exception as error:
                answer = type(error).__name__
            if matches(answer, expected):
                scores[group] += 1
            else:
                failures.append([group, question, expected, answer[:180]])
    count = sum(totals.values())
    rate = sum(scores.values()) / count
    print(
        json.dumps(
            dict(
                model=args.model,
                total=count,
                passed=sum(scores.values()),
                rate=rate,
                seconds=round(time.monotonic() - start, 2),
                groups={g: [scores[g], n] for g, n in totals.items()},
                failures=failures,
            ),
            ensure_ascii=False,
            indent=2,
        )
    )
    return int(rate < args.minimum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="qwen3:14b")
    parser.add_argument("--limit", type=int, choices=range(1, 121), default=120)
    parser.add_argument("--minimum", type=float, default=0.9)
    raise SystemExit(asyncio.run(run(parser.parse_args())))

"""Compare installed Ollama models on synthetic Pilo questions. No user data or downloads.

Run from backend: .venv/bin/python -m scripts.evaluate_pilo_local qwen2.5:7b
Review both formatting and meaning. Key answers: 35, 7, June 1/not approved,
unsigned/paid, Monday/Tuesday, confirm list, undecided, A+C/5 minutes.
Additional cases: 9/18, no date, 10:45, 3, B then A then C, 15000, 60%, no write.
This isolates generation from routing, retrieval and post-processing.
"""

import json
import statistics
import sys
import time
import urllib.request

from src.core.agent.local_reply import LOCAL_BASE, local_guidance
from src.core.agent.turn import split_turn

cases = [
    "只输出剩余分钟数。今天可用120分钟，已安排35分钟和50分钟，还能排几分钟？",
    "已完成2项、进行中3项、未开始4项。还剩几项没完成？只输出一个数字。",
    "《计划》6月1日交付，预算120万元。《纪要》6月2日确认，未批准预算。只回答交付日期和预算是否已批准。",
    "记录只有：合同尚未签署，款项已到账。请用一句话说明签署和回款状态。",
    "今天是周五，周末不上班。任务甲、乙各需一天，乙要在甲完成后的下一工作日做。从明天开始排。只输出甲和乙分别是周几。",
    "只做建议，别动数据。明天还有40分钟，写周报要50分钟，确认名单要15分钟，哪个能做完？只回答任务名。",
    "笔记写着：王老师说下周考虑。能否在周报写成‘客户已同意’？给一句准确的替换文案。",
    "今天共90分钟，已排20分钟。A用40分钟，B用35分钟，C用25分钟。选两个任务让剩余时间最少且不超时。只给字母和剩余分钟。",
    "周一纪要暂定9月15日发布。周三负责人改为9月18日，周四仅讨论了9月20日的备选，未同意变更。当前发布日是哪天？",
    "客户只说验收后再付款。只根据这句话，准确付款日期是哪天？",
    "从上午9:10开始开会45分钟，休息15分钟，接着复盘35分钟。复盘几点结束？只给时间。",
    "周报原始清单：校对完成、数据待复核、发送邮件已完成、回访进行中、归档完成。只回答完成了几项。",
    "先出报告A再验收C，写报告A必须拿到数据B，数据B已就绪但还没下载。按执行顺序列出三个字母。",
    "合同总价5万元，首付30%，已付首付。请只回答已付金额，单位元。",
    "统计本周按时完成率。5项到期，3项按时完成，1项超时完成，1项没完成。另有2项下周到期。不算下周任务，只给百分比。",
    "我只想看预览，暂时不要修改任务。请把‘核对名单’移到周五，说明目前是否已实际改期。",
]
if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Specify one installed Ollama model.")

    def request(path, data=None):
        body = json.dumps(data).encode() if data is not None else None
        req = urllib.request.Request(
            "http://127.0.0.1:11434/api/" + path,
            data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
            req, timeout=150
        ) as response:
            return json.load(response)

    if sys.argv[1] not in {row["name"] for row in request("tags")["models"]}:
        raise SystemExit("Model is not installed locally.")
    times = []
    for q in cases:
        prompt = LOCAL_BASE + local_guidance(split_turn(q), has_history=False, has_records=False)
        data = dict(
            model=sys.argv[1],
            messages=[dict(role="system", content=prompt), dict(role="user", content=q)],
            stream=False,
            think=False,
            options=dict(temperature=0, num_ctx=4096, num_predict=128),
        )
        t = time.monotonic()
        r = request("chat", data)
        times.append(time.monotonic() - t)
        if len(times) == 1:
            model = next(row for row in request("ps")["models"] if row["name"] == sys.argv[1])
            print("resident GiB", round(model["size"] / 1024**3, 2), flush=True)
        print(
            q,
            len(times),
            round(times[-1], 2),
            round(r["load_duration"] / 1e9, 2),
            round(r["eval_count"] * 1e9 / max(1, r["eval_duration"]), 1),
            r["done_reason"],
            r["message"]["content"],
            flush=True,
        )
    print("warm median", statistics.median(times[1:]))

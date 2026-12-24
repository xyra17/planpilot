# Plan V2 非生产灰度与回滚手册

## 安全边界

- 后端分桶是唯一权威；前端只展示 `GET /api/v1/agent/plan-v2/assignment` 的结果。
- 默认配置为 `PLAN_V2_ENABLED=false`、`PLAN_V2_ROLLOUT_PERCENT=0`。
- 本手册只覆盖本地/预发布验证。生产开关、真实账号 allowlist 和流量提升需要发布负责人授权。
- 关闭总开关只阻止新建、编辑、确认和展开 V2，不删除既有计划或任务。

## 事件字典

| 事件 | 触发点 | 必备字段 | 隐私约束 |
|---|---|---|---|
| `PlanV2DraftGenerated` | 草案成功通过硬门槛并落库 | `generation_kind`, `model_success`, `fallback_used`, `hard_gate_passed`, `repair_count`, `latency_ms`, `kb_mode`, `task_count`, `rollout_bucket` | 不记录 prompt、答案或原文；`contains_user_content=false` |
| `PlanV2Activated` | 原子确认成功 | `created_count`, `replaced_count`, `contract_version` | 只记录计数 |
| `PlanV2WindowExpanded` | 下一窗口创建成功 | `generation_kind`, `fallback_used`, `created_count`, `evidence_task_count` | 执行证据留在计划历史；事件只记录计数 |
| `MasteryAssessmentSubmitted` | 验收评分完成或 fail-closed | `score`, `passed`, `result`, `weak_point_count`, `contains_user_content` | 学习者答案不落事件，只使用不可逆幂等哈希 |

## Dashboard 查询（PostgreSQL）

以下窗口统一使用 UTC，部署时由 Dashboard 注入 `$from` 与 `$to`：

```sql
-- 生成量、模型成功率、fallback 率、修复率、P95 延迟
SELECT
  count(*) AS drafts,
  avg((payload->>'model_success')::boolean::int)::numeric(6,4) AS model_success_rate,
  avg((payload->>'fallback_used')::boolean::int)::numeric(6,4) AS fallback_rate,
  avg(((payload->>'repair_count')::int > 0)::int)::numeric(6,4) AS repair_rate,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY (payload->>'latency_ms')::int) AS p95_latency_ms
FROM learning_events
WHERE event_type = 'PlanV2DraftGenerated'
  AND occurred_at >= $from AND occurred_at < $to;

-- 草案到确认转化（按 plan aggregate 去重）
WITH drafts AS (
  SELECT DISTINCT aggregate_id FROM learning_events
  WHERE event_type = 'PlanV2DraftGenerated'
    AND occurred_at >= $from AND occurred_at < $to
), activated AS (
  SELECT DISTINCT aggregate_id FROM learning_events
  WHERE event_type = 'PlanV2Activated'
    AND occurred_at >= $from AND occurred_at < $to
)
SELECT count(activated.aggregate_id)::numeric / NULLIF(count(drafts.aggregate_id), 0)
  AS activation_rate
FROM drafts LEFT JOIN activated USING (aggregate_id);

-- 下一窗口 fallback 率
SELECT
  count(*) AS expansions,
  avg((payload->>'fallback_used')::boolean::int)::numeric(6,4) AS fallback_rate
FROM learning_events
WHERE event_type = 'PlanV2WindowExpanded'
  AND occurred_at >= $from AND occurred_at < $to;

-- 验收分布；解析失败表现为 score=0/result=failed，但不会创建虚假弱项补救
SELECT payload->>'result' AS result, count(*)
FROM learning_events
WHERE event_type = 'MasteryAssessmentSubmitted'
  AND occurred_at >= $from AND occurred_at < $to
GROUP BY 1;
```

## 阶段与停止条件

1. Stage 0：总开关关闭；跑单元、PostgreSQL 集成、构建、E2E 与真实模型离线评测。
2. Dogfood：`ENABLED=true`、百分比 `0`、只加入内部账号；至少观察 30 份有效模型草案。
3. 1% → 5% → 25%：每阶段至少 24 小时且至少 100 份草案，取两者较晚者。
4. 100% 只能在所有门槛连续两个观察窗达标后评审，不由自动脚本执行。

立即停止提升并回滚到 V1 的任一条件：硬门槛失败大于 0；确认事务错误率 ≥1%；模型成功率 <90%；fallback 率 >10%；P95 生成延迟 >45 秒；V2 相对 V1 的确认率下降超过 10 个百分点；发现资料越权引用或用户答案持久化。

回滚顺序：设置 `PLAN_V2_ENABLED=false` → 设置百分比 `0` 并清空 allowlist → 更新配置版本 → 验证 assignment 全部返回 V1 → 保留既有 V2 数据用于审计，不做破坏性删除。可用 `python scripts/check_plan_v2_rollout.py` 重演开关逻辑。

## 真实模型准入

`python scripts/evaluate_plan_v2_live.py --cloud-model <服务端实际模型名> --disable-local-fallback`

报告中的 fallback 永远不计入模型成功。若模型不存在、超时或熔断，结论是 `HOLD`，不能用确定性 fallback 的通过率替代。

# PlanPilot trusted MLX model catalog

`catalog.json` 是 Desktop 内置的模型允许清单；`catalog.signature.json` 对目录原始字节提供 Ed25519 签名与 SHA-256。受信公钥钉在 `src/model-catalog.cjs`，不能由下载内容替换。

初始清单在 2026-09-06 通过 Hugging Face API 核对，包含 6 个 Qwen 官方 Apache-2.0、MLX 4-bit 文本模型：

| 模型 | 最低统一内存 | 推荐统一内存 |
| --- | ---: | ---: |
| Qwen3 0.6B | 8 GB | 8 GB |
| Qwen3 1.7B | 8 GB | 12 GB |
| Qwen3 4B | 12 GB | 16 GB |
| Qwen3 8B | 16 GB | 24 GB |
| Qwen3 14B | 24 GB | 32 GB |
| Qwen3 30B-A3B | 32 GB | 48 GB |

这些阈值是保守的初始产品建议，不是性能保证。推荐逻辑优先选择达到“推荐内存”的最大模型；只达到最低内存的更大模型会显示为兼容，但不会成为首选。

## 发布维护规则

1. 只使用官方发布者、40 位不可变 commit revision，不使用 `main`。
2. 从 Hugging Face 固定 revision 下载所有运行必需文件，逐文件记录实际字节数与 SHA-256；LFS/Xet `oid` 也必须与下载内容复核。
3. 核对许可证、gated/private 状态及 `mlx-lm` 兼容性。
4. 对最终 `catalog.json` 原始字节签名，并更新签名文件中的目录 SHA-256。
5. 私钥只能保存在发布 Secret 中，不能提交仓库。若轮换签名密钥，必须在应用代码中加入新的受信 keyId 与公钥，并通过正式应用更新发布。
6. 运行 `pnpm test`；测试会校验内置签名、目录结构、allowlist、设备边界和篡改拒绝行为。

模型文件下载到临时安装目录。只有全部文件通过流式大小限制和 SHA-256 后，目录才会原子移动到可选择位置；失败的安装不会覆盖已有模型。

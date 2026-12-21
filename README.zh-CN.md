<div align="center">

<a href="https://github.com/basionwang-bot/mosen-harness">
  <img src="./docs/hero-banner-zh.png" alt="Mosen Harness — 极速 TypeScript Agent Harness 与 Monolith Editorial 终端编程工具" width="100%" />
</a>

<br />

<p>
  <a href="https://github.com/basionwang-bot/mosen-harness/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/basionwang-bot/mosen-harness/ci.yml?branch=main&style=flat-square&label=CI&color=22C55E" alt="CI" />
  </a>
  <a href="https://github.com/basionwang-bot/mosen-harness/releases/latest">
    <img src="https://img.shields.io/github/v/release/basionwang-bot/mosen-harness?style=flat-square&label=Release&color=D97757" alt="Latest Release" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-Apache--2.0-1F2430?style=flat-square" alt="Apache-2.0 License" />
  </a>
  <a href="https://nodejs.org">
    <img src="https://img.shields.io/badge/Node-%3E%3D22-1F2430?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
  </a>
  <a href="https://github.com/basionwang-bot/mosen">
    <img src="https://img.shields.io/badge/Mosen%20生态-主仓库-1F2430?style=flat-square&logo=github" alt="Mosen 主仓库" />
  </a>
  <a href="https://github.com/basionwang-bot/mosen-harness/stargazers">
    <img src="https://img.shields.io/github/stars/basionwang-bot/mosen-harness?style=flat-square&label=Stars&color=D97757" alt="GitHub Stars" />
  </a>
</p>

🇨🇳 **简体中文** · 🇺🇸 [English](./README.md)

### [快速上手](#快速上手) · [终端界面一览](#monolith-editorial-终端体验) · [三赛道实测对比](#国际通用三赛道实测对比) · [引擎架构](#引擎架构) · [Mosen 主仓库](https://github.com/basionwang-bot/mosen)

<sub>洁净室自研 TypeScript Agent Harness（`@mosen/harness`）与极简刊物风终端编程工具（`@mosen/cli`）—— 对 `@earendil-works/pi-agent-core` 零依赖。</sub>

</div>

---

## 核心特性

1. **流式工具抢跑（Streaming Early Tool Execution）**
   - 监听 `toolcall_delta` 完整闭合 JSON 对象与 `toolcall_end` 双信号，对显式声明 `readOnly + speculativeSafe` 的只读工具立即后台预执行；
   - 严格串行屏障（遇到写/串行工具立即设障）、`AbortController` 抢占式取消挂死工具、并在 `message_end` 后按标准顺序提交事件与结果，零副作用污染。
2. **懒加载安全参数纠偏（Lazy Schema Repair）**
   - 仅在首次 Schema 校验失败时介入（正常调用零开销），自动修复数字/布尔字符串、JSON 字符串容器、无歧义 `snake_case ↔ camelCase` 字段映射与枚举大小写，同时严格防御 `__proto__`/`constructor`/`prototype` 原型污染。
3. **幂等只读微重试（Idempotent Transient Micro-Retry）**
   - 在单一逻辑工具生命周期内对只读/幂等工具的 `ETIMEDOUT` / `ECONNRESET` / `429` / `502` / `503` / `504` 自动做可中断短退避微重试，省掉一整轮 LLM 报错往返。
4. **鬼打墙检测与破局器（ThrashingGuard）**
   - 跨轮次识别重复失败、滑窗频发失败、连续错误与 A-B-A-B 振荡（绝不误伤同轮并行调用）；首击注入不破坏前缀缓存的恢复引导，持续空转时干净停止（`stopReason: "thrashing"`）。
5. **前缀缓存友好型上下文优化 + 大输出外置（ContextOptimizer & ToolOutputStore）**
   - 严守“只投影不改原文”原则（检查点与会话记录 100% 无损）；按步进水位折叠旧工具返回锁死 KV 前缀缓存；超大日志外置存储并同时识别真实换行与 JSON 转义 `\\n` 保留 `ERROR` 诊断行，配套 `read_tool_output` 工具按需切片回读。
6. **原生多轮前软熔断（`beforeModelCall`）+ Monolith Editorial 终端体验（`mosen`）**
   - 每轮调用模型前可动态裁剪 `maxOutputTokens` 或干净软停（`stopReason: "budget"`）；
   - `@mosen/cli` 采用零方框瑞士刊物排版 + 陶土暖橙单强调色（深色/浅色终端自动适配 + `/theme` 切换）。

---

## React 19 + Ink 8 终端体验

`@mosen/cli`（`mosen`）基于与 Claude Code / Gemini CLI 同款的 **React 19 + Ink 8（Yoga Flexbox）差分渲染架构** 构建，并通过按需拆包让 `--version` 与 `-p` 无头模式完全不加载 React/Yoga（冷启动 `~51 ms`）：

<p align="center">
  <img src="./docs/mosen-cli-preview.png" alt="Mosen Code CLI v0.3 — React 19 + Ink 8 深浅双主题界面" width="100%" />
  <br />
  <sub><strong>深色 &amp; 浅色双主题 React + Ink 8 界面</strong> —— <code>&lt;Static&gt;</code> 原生滚屏历史、就地刷新的并发工具卡片（流式抢跑 <code>⚡</code> 标亮）、永不消失的圆角常驻输入框与生成期提前排队、括号粘贴自动折叠（<code>?2004h</code>）、同步帧零闪烁（<code>?2026h</code>）、<code>Shift+Enter</code> 多行编辑、LCS Hunk Diff 审批弹窗与常驻底栏。</sub>
</p>

---

## 国际通用三赛道实测对比

<p align="center">
  <img src="./docs/benchmark-chart.png" alt="Mosen Harness 国际通用三赛道实测图表" width="100%" />
</p>

我们按照国际通用的系统基准与编码 Agent 评测规范（`hyperfine` 冷启动统计、Terminal-Bench / SWE-bench 风格的隔离沙箱 + 隐藏 Held-Out 测试集、以及确定性回环与成对 A/B 压力测试），公开全部原始数据与可复现脚本：

- 可复现多 CLI 评测脚本：[`benchmarks/cli-eval-suite.py`](./benchmarks/cli-eval-suite.py)
- 完整 60 轮端到端 + 9 款 CLI 原始快照：[`benchmarks/results/2026-12-cli-benchmark.json`](./benchmarks/results/2026-12-cli-benchmark.json)
- 离线确定性 Harness 微基准：`pnpm bench`（[`benchmarks/loopback-bench.ts`](./benchmarks/loopback-bench.ts)）

### 赛道 1：9 款主流 CLI 冷启动延迟（`hyperfine` 规范）

每款 CLI 在 Apple Silicon macOS（`Node.js v26.3.0`）上执行 2 轮预热（丢弃）+ 10 轮 `--version` 计时：

| 排名 | CLI | 版本 | 运行时形态 | `p50`（中位数） | `p95` | 均值 ± 标准差 |
|---:|---|---|---|---:|---:|---:|
| 1 | **Grok CLI** | `1.0.77` | 原生二进制 | `10.1 ms` | `10.5 ms` | `10.1 ± 0.3 ms` |
| 2 | **Codex CLI** | `0.179.0-alpha.5.1` | Rust 原生二进制 | `10.2 ms` | `10.3 ms` | `10.2 ± 0.3 ms` |
| 3 | **Claude Code** | `2.1.346` | 原生二进制 | `10.4 ms` | `19.7 ms` | `13.0 ± 4.3 ms` |
| 4 | **`mosen`（`@mosen/cli`）** | `0.1.0` | **Node.js（esbuild 单包）** | **`101.2 ms`** | **`131.9 ms`** | **`102.6 ± 27.7 ms`** |
| 5 | **OpenCode** | `1.17.11` | Go / Bun 二进制 | `235.6 ms` | `265.8 ms` | `241.3 ± 15.8 ms` |
| 6 | **Qwen Code** | `0.18.3` | Node.js CLI | `390.6 ms` | `444.7 ms` | `386.2 ± 38.0 ms` |
| 7 | **Kimi CLI** | `0.38.0` | Python / uv 二进制 | `453.2 ms` | `483.5 ms` | `443.3 ± 32.3 ms` |
| 8 | **Gemini CLI** | `0.46.0` | Node.js CLI | `604.1 ms` | `637.4 ms` | `594.5 ± 31.4 ms` |
| 9 | **Mimo CLI** | `0.1.1` | Node.js CLI | `623.7 ms` | `892.3 ms` | `675.1 ± 133.7 ms` |

### 赛道 2：受控端到端编码 Agent 评测（`N = 3` 轮随机顺序 × 5 类隔离任务）

> [!NOTE]
> **严格公平控制**：同模型组全部锁定 `gpt-6.2-sol` + `medium` 推理深度，全部显式关闭个人 MCP、浏览器插件、Hooks、子代理与磁盘会话；每次新建空白 `git init` 仓库，固定随机种子打乱顺序，原单测 SHA-256 防篡改，T3 / T5 在 **Agent 退出后注入隐藏 Held-Out 测试集**独立验收。

#### A. 同模型正面交锋（`gpt-6.2-sol`，`medium`，每款 15 次独立运行）

| 任务（客观自动化验收标准） | **Mosen CLI** | **Claude Code `2.1.346`** | **Codex CLI `0.179.0`** | Mosen vs Claude（`p50`） | Mosen vs Codex（`p50`） |
|---|---|---|---|---:|---:|
| **T1：多文件代码理解** *（4 常量 + 零修改）* | **3/3 · `11.97 s`** | 3/3 · `19.44 s` | 3/3 · `15.96 s` | **`-38.4%`**（`1.62×`） | **`-25.0%`**（`1.33×`） |
| **T2：双 Bug 定位修复** *（8/8 单测 + 防篡改）* | **3/3 · `37.49 s`** | 3/3 · `40.28 s` | 3/3 · `38.66 s` | **`-6.9%`**（`1.07×`） | **`-3.0%`**（`1.03×`） |
| **T3：功能开发 + 隐藏测试** *（2 公开 + 5 隐藏）* | **3/3 · `44.70 s`** | 3/3 · `47.68 s` | 2/3 · `57.94 s` | **`-6.3%`**（`1.07×`） | **`-22.9%`** 且通过率更高 |
| **T4：64 KB 噪声日志排障** *（4 项事实 + 零修改）* | 3/3 · `9.88 s` | **3/3 · `9.42 s`** | 3/3 · `21.03 s` | `+4.9%` *（+0.46 s）* | **`-53.0%`**（`2.13×`） |
| **T5：跨文件重构 + 隐藏测试** *（旧测 + 4 隐藏）* | **3/3 · `66.66 s`** | 3/3 · `74.48 s` | 3/3 · `100.23 s` | **`-10.5%`**（`1.12×`） | **`-33.5%`**（`1.50×`） |
| **`Pass@1` 一次通过率（15 轮）** | **`15/15 (100.0%)`** | **`15/15 (100.0%)`** | `14/15 (93.3%)` | 持平 `100%` | **`+6.7 pp`** |
| **5 任务中位数几何均值** *（SPEC 规范）* | **`26.56 s`** | `30.45 s` | `37.63 s` | **`-12.8%`**（`1.15×`） | **`-29.4%`**（`1.42×`） |
| **5 任务中位数总耗时** | **`170.69 s`** | `191.30 s` | `233.84 s` | **`-10.8%`**（`1.12×`） | **`-27.0%`**（`1.37×`） |
| **全量均值 / `p95` 尾延迟（15 次）** | `39.96 s` / `90.16 s` | **`39.60 s` / `80.39 s`** | `49.10 s` / `104.36 s` | 均值 `+0.9%` *（Claude 尾延迟更稳）* | 均值 **`-18.6%`** |
| **同轮成对胜率（更快次数）** | — | Mosen 赢 **`10/15`** | Mosen 赢 **`10/15`** | 成对几何加速 `1.05×` | 成对几何加速 `1.36×` |

#### B. 原生模型参考赛道（不同底层模型，单独列榜不混排）

| 选手（原生模型） | `Pass@1` | T1 `p50` | T2 `p50` | T3 `p50` | T4 `p50` | T5 `p50` | 几何均值 `p50` | 总中位数 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Grok CLI `1.0.77`**（`grok-4.7`） | `15/15 (100.0%)` | `11.62 s` | `20.58 s` | `40.87 s` | `13.81 s` | `44.37 s` | `22.67 s` | `131.25 s` |

<details>
<summary><strong>赛道 3：Harness 内核微基准与诚实评测边界说明</strong></summary>

- **流式工具抢跑（确定性 3×200ms 读工具）**：耗时 **`-18.0%`**（`532ms → 436ms`，`overlapMs = 202ms`）；真实 DeepSeek 同轮读(500ms)+写长文档重叠消化 **`502ms`**；
- **畸形参数自动纠偏（真实 DeepSeek 成对 3 轮）**：耗时 **`-45.5%`**（`2,020ms / 3 轮 → 1,101ms / 2 轮`）；
- **瞬态 `ETIMEDOUT` 自愈（真实 DeepSeek 成对 5 轮）**：耗时 **`-9.8%`**、输入 Token **`-29.2%`**（离线确定性回环 **`-25.7%`**）；
- **4 轮 16KB 日志定位故障码（真实 DeepSeek 成对 2 轮）**：输入 Token 直降 **`-73.8%`**（`20,831 → 5,454`）且定位准确率 **`2/2 (100%)`**；
- **持续失败鬼打墙防护（真实 DeepSeek 成对 2 轮）**：耗时 **`-55.8%`**，无效调用减少 **`-69%`**。

**诚实边界说明**：同模型下 Mosen 赢得 4/5 题中位数与 `10/15` 成对对局，但第 3 轮两次上游抖动使 Claude Code 的 `p95`（`80.39 s` vs `90.16 s`）与均值（`39.60 s` vs `39.96 s`）略稳；裸 `--version` 冷启动原生二进制（~10 ms）快于 Node.js（101.2 ms），但 Mosen 领先全部非原生 CLI 2.3×–6.2×。

</details>

---

## 引擎架构

<p align="center">
  <img src="./docs/architecture.png" alt="Mosen Harness 六大洁净室引擎模块架构图" width="100%" />
</p>

---

## 快速上手

```bash
git clone https://github.com/basionwang-bot/mosen-harness.git
cd mosen-harness
pnpm install
pnpm build
pnpm test
pnpm bench

# 链接全局 mosen 命令并启动
ln -sf "$(pwd)/packages/cli/bin/mosen.mjs" ~/.local/bin/mosen
export DEEPSEEK_API_KEY="sk-..."   # 也支持 ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY
mosen
```

交互常用命令：`/` 实时命令面板 · `/model` 可搜索模型切换 · `/thinking` 推理深度 · `/theme <auto|dark|light>` 深浅主题 · `/metrics` 引擎加速统计 · `/permissions` 审批模式 · `/sessions` / `/resume` 会话恢复。

---

## Mosen 开源生态

Mosen Harness 是跨端持久化 AI 伙伴工作系统 [**Mosen**](https://github.com/basionwang-bot/mosen) 的开源 Agent 内核与命令行基座：

- **Mosen 主仓库（跨端工作台与核心开源框架）**：[github.com/basionwang-bot/mosen](https://github.com/basionwang-bot/mosen)
- **官网与全平台下载**：[basion.wang/mosen](https://basion.wang/mosen/)
- **贡献与安全**：[CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md)

## 开源协议与致谢

- 采用 **Apache-2.0** 协议开源（见 [LICENSE](./LICENSE)）。
- 底层多厂商流式协议与模型目录复用 [`@earendil-works/pi-ai`](https://github.com/earendil-works/pi)（MIT 协议）；`@mosen/harness` 核心引擎对 `@earendil-works/pi-agent-core` **零依赖**。

# dsh-plugin-transcript-search

> 🧩 **dsh 插件家族**（22 件）：总目录 **[dsh-plugin-family](https://github.com/121212165/dsh-plugin-family)** ｜ 明星插件：**[ide-hub](https://github.com/121212165/dsh-plugin-ide-hub)** 跨 IDE 统一管理 · **[task-forge](https://github.com/121212165/dsh-plugin-task-forge)** 跨窗口无损交接 · **[quota](https://github.com/121212165/dsh-plugin-quota)** 实时用量仪表


**EN** · Full-text search over the transcripts dsh-plugin-transcript writes: `/find <words>` and the `transcript_search` tool return ranked hits with excerpts, reading the month JSONL files directly. · 18 `node --test` green · the line-format contract is kept field-for-field with the writer · live-mounted on `@deepseek-ai/dsh@0.2.2-rc.1` (isolated profile).

DeepSeek Harness (dsh) 插件：在归档的会话转录里做跨会话全文搜索。数据源是 [dsh-plugin-transcript](https://github.com/121212165/dsh-plugin-transcript) 的按月 JSONL 边车（同一 schema、同一默认目录，两个插件按契约互通、不互相 import）——只装搜索也能用，但没数据；建议两个一起装。

同系列：[cost-ledger](https://github.com/121212165/dsh-plugin-cost-ledger) · [session-insights](https://github.com/121212165/dsh-plugin-session-insights) · [relay-quota](https://github.com/121212165/dsh-plugin-relay-quota)。

## 功能

- **`/find 关键词1 关键词2`**：多关键词 AND、大小写折叠（CJK 天然无大小写）、按会话分组、按命中数排序，每会话给最近几条命中摘录（摘录在命中位置附近截断，CJK 上下文不丢）。
- **`transcript_search` 模型工具**：agent 被问"之前那次对话说过什么"时自己查。
- **容错**：空查询、无命中、缺目录都是可读输出；损坏行与不可读文件会跳过并计数（`/find` 以 `⚠ N 条损坏行/不可读文件被跳过` 提示，只有损坏数据的归档也会保留该提示）。

## 配置

```yaml
- insert:
    - id: transcript-search
      name: dsh-plugin-transcript-search
      config:
        enabled: true
        # dataDir: ~/.dsh/transcripts   # 默认与 transcript 插件一致
        sessionLimit: 20
        snippetLimit: 3
        snippetWidth: 160
```

## 安装

三步，实测于 `@deepseek-ai/dsh@0.2.2-rc.1`（需 `pnpm` 在 PATH 上）：

```sh
# ① 装进 profile：dsh plugin 把参数原样转发给 pnpm，git 包会自动跑 prepare 构建 lib/
dsh plugin --profile web add github:121212165/dsh-plugin-transcript-search
```

② 检查 profile 的 `dsh.profile.bundles`：已包含本包时无需再插入 `cordis.patch.yml` 的 insert，否则会重复挂载。需要覆盖配置时按 `id: transcript-search` 写完整 config；仅未通过 bundle 挂载时才使用上面的 insert 示例。

③ 重启 dsh。配置层与 client 半都要重启才生效（客户端按 boot 时算出的内容 rev 下发，硬刷新浏览器没用）。

自检挂载：`dsh --profile web --dump-config | grep dsh-plugin-transcript-search`，应看到该条目。
## 验证状态

- 搜索/摘录/渲染为纯函数，18 个 node --test 测试全绿（11 原有 + 7 回归）。
- JSONL 契约与 transcript 插件逐字段一致（line.ts 同源复制，`turn` 可选字段校验为有限数字）。
- 已在隔离 profile 中对 `@deepseek-ai/dsh@0.2.2-rc.1` 真实 live mount 验证 `/find` 与 `transcript_search`（100 次基线 + 100 次玩法 A 真实模型调用；修复前/后对比见 round-3 审计报告）。

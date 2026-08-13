![ClaudeRecoverer 横幅](docs/assets/claude-recoverer-banner.svg)

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <strong>救援 Claude 账号导出，备份和迁移 Claude Desktop Cowork Projects 与会话。</strong>
</p>

<p align="center">
  <img alt="版本 0.2.2" src="https://img.shields.io/badge/version-0.2.2-6366f1">
  <img alt="Node.js 20 或更高版本" src="https://img.shields.io/badge/Node.js-%E2%89%A520-22c55e">
  <img alt="CLI 与 Agent Skill" src="https://img.shields.io/badge/interface-CLI%20%2B%20Agent%20Skill-06b6d4">
  <img alt="实验阶段" src="https://img.shields.io/badge/status-experimental-f59e0b">
</p>

ClaudeRecoverer 是一套实验性的非官方 Node.js CLI 和自包含 Agent Skill。它可以将 Claude 官方账号导出与用户授权会话中仍可访问的文件、Project 元数据合并，验证后生成可迁移的恢复 ZIP。另一套独立流程可以备份和导入本地 Claude Desktop Cowork 数据，不依赖账号绑定或云同步。

> [!IMPORTANT]
> ClaudeRecoverer 与 Anthropic 无关，也不是认证绕过工具。仅可用于你本人拥有或已获授权的账号、导出、浏览器会话和本地数据。恢复包中包含私人会话和文件，请妥善保管。

## 推荐使用方式

推荐使用 **Codex** 加载项目内置的 `claude-recoverer` Skill。Skill 遵循 OpenAI Skill 格式，引导 Agent 完成来源检查、本地凭据输入、恢复包构建、验证以及可选的 Cowork 导入。无需使用很强的模型：确定性工作主要由 CLI 完成，Agent 只负责选择并按顺序调用受支持的命令。

- 推荐：Codex + `claude-recoverer` Skill。
- 高级用户：在源码目录直接运行 CLI。
- 需要 Node.js 20 或更高版本。
- 账号救援需要 Claude 官方全账号导出 ZIP 或解压目录。
- Cowork 备份/导入需要本地 Claude Desktop Cowork 数据，但不需要 Claude 登录或 Cookie。

当前公开分发目标是自包含 Skill；CLI 暂未发布到 npm。

## 可以恢复什么

| 工作流 | 输入 | 输出 |
| --- | --- | --- |
| 账号救援 | 官方导出，可选用授权登录态在线补全 | 经过验证的账号恢复包 |
| 完整 Project 恢复 | Project 元数据、会话、文档和仍可访问的知识文件 | 包含 Description、Instructions、Memory、文件及关联会话的 Project |
| 输出文件恢复 | 会话 ID 与路径/文件名，或导出的文件 UUID | Claude 仍提供时下载原始二进制文件 |
| Cowork 备份 | 本地 Cowork 数据及选定的关联 Project 文件 | 可迁移 Cowork 备份 |
| Cowork 导入 | 账号恢复包或 Cowork 备份 | 本地 Cowork Projects 与选定的独立会话 |

恢复包可以包含 Prompt、回复、导出的 Thinking/Tool 事件、Uploads、Outputs、Project 从属关系与 Context、哈希、完整性报告和导入来源信息。恢复包绝不包含 Cookie 明文、浏览器数据库、OAuth 状态或可执行恢复代码。

## 认证方式与平台支持

在线补全目前有两种实用方式：

1. **Cookie Input——推荐、全平台通用。** CLI 会打开一个仅绑定 `127.0.0.1` 的本地页面。用户粘贴 Cookie 数据，并可选择自动检测到的 User-Agent。内容只存在于本地进程中；Agent 不读取，恢复包也不保存。
2. **自动浏览器 Profile——目前仅兼容 macOS。** macOS 上可以发现并验证 Chrome、Edge、Brave 和 Chromium Profile。Windows 与 Linux 目前请使用 Cookie Input。

```bash
claude-recoverer auth cookie-input --json
claude-recoverer auth discover --json
claude-recoverer auth user-agent discover --json
```

浏览器发现只列出能力。用户必须明确选择一个 Provider，ClaudeRecoverer 才能访问账号。

## 安全获取 Cookie 数据

### 方式 A：Cookie-Editor

![cookie_editor](docs/assets/cookie_editor.png)

推荐使用 [Cookie-Editor](https://cookie-editor.com/) 导出多种格式。官方下载入口：

- [Chrome / Chromium 浏览器](https://chrome.google.com/webstore/detail/cookie-editor/hlkenndednhfkekhgcdicdfddnkalmdm)
- [Firefox](https://addons.mozilla.org/addon/cookie-editor)
- [Microsoft Edge](https://microsoftedge.microsoft.com/addons/detail/cookieeditor/neaplmfkghagebokkhpjpoebhdledlfi)
- [Opera](https://addons.opera.com/en/extensions/details/cookie-editor-2/)
- [Safari](https://apps.apple.com/app/apple-store/id6446215341)
- [GitHub 源码与 Releases](https://github.com/Moustachauve/cookie-editor)

1. 在浏览器中登录 `https://claude.ai/`。
2. 在 Claude 标签页打开 Cookie-Editor。
3. 导出 Header String、JSON 或 Netscape 格式。
4. 只把结果粘贴到 ClaudeRecoverer 的本地 Cookie Input 页面。
5. 验证后关闭页面。救援结束后，如需使会话失效，可以退出 Claude 登录。

ClaudeRecoverer 会自动识别受支持的 Header String、Cookies Editor、Netscape 和限定域名 JSON 格式。



### 方式 B：浏览器开发者工具

1. 打开 `https://claude.ai/` 和浏览器开发者工具。
2. 进入 **Network（网络）**，刷新页面，选择 `new` 或 `/api/...` 等同源请求。
3. 在 **Request Headers（请求标头）** 中，只复制 `Cookie` Header 的值。
4. 将它粘贴到 ClaudeRecoverer 的本地 Cookie Input 页面。不要粘贴到聊天、命令参数、环境变量、Issue 或截图中。

如需记录操作过程，分享截图前必须裁剪或遮盖所有 Cookie 值、会话标识、签名 URL、邮箱地址和 Organization ID。

![在浏览器开发者工具中查找 Cookie 请求 Header](docs/assets/dev_cookie.png)

## 使用 Skill 救援账号

正常的 Agent 引导流程只需少量决策：

1. 将 Claude 官方账号导出 ZIP 交给 Agent。
2. 预检通过后，选择 Cookie Input 或一个检测到的 macOS 浏览器 Profile。
3. 只有多个 Organization 确实无法自动判断时，才选择匹配项。
4. 等待 Agent 构建、验证、打包，并对 ZIP 进行独立验证。

示例请求：

```text
请使用这个 Claude 官方导出构建完整账号恢复包，保存到当前目录。
报告所有不可用文件，暂时不要导入 Cowork。
```

CLI 流程示意：

```bash
claude-recoverer doctor \
  --workflow account \
  --export-zip /绝对路径/官方导出.zip \
  --json

claude-recoverer account prepare \
  --auth-provider cookie-file \
  --cookie-file /Cookie-Input-返回的绝对路径.json \
  --export-zip /绝对路径/官方导出.zip \
  --destination-parent /已存在的目标父目录 \
  --projects all \
  --conversations all \
  --membership-policy strict

claude-recoverer account validate --package /绝对路径/恢复包目录
claude-recoverer account pack \
  --bundle-dir /绝对路径/恢复包目录 \
  --zip-out /绝对路径/恢复包.zip
claude-recoverer account validate --package /绝对路径/恢复包.zip
```

选择范围和高级参数请查看 `claude-recoverer account --help`。不要提前创建或删除最终恢复包目录；请使用新目标或 `--destination-parent`。

## Cowork 备份与导入

本地 Cowork 备份不需要 Claude 账号、Organization ID、浏览器或 Cookie：

```bash
claude-recoverer cowork inventory
claude-recoverer cowork export \
  --zip-out /绝对路径/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-files safe
claude-recoverer cowork validate --package /绝对路径/cowork-backup.zip
```

`--project-files safe` 会排除常见依赖目录、版本控制内部文件、环境文件、疑似凭据、私钥、符号链接及超大文件。

导入必须单独授权。请先彻底退出 Claude Desktop，并为当前 Cowork 数据保留备份：

```bash
claude-recoverer account import \
  --package /绝对路径/account-recovery.zip \
  --projects all \
  --conversations confirmed-standalone \
  --project-root /绝对路径/Project文件夹
```

默认不要将 `export-only` 或 `unclassified` 会话作为独立会话导入。重复导入后应验证幂等性。

## 如何理解结果

- `ok: true`：恢复包结构和所引用文件的哈希验证通过。
- `complete: true`：所选恢复范围内的全部项目均可用。
- `activeComplete`：当前确认属于 Project 或独立会话的内容是否完整。
- `originalOutputsComplete`：每个历史输出是否都能独立证明为原始二进制文件。
- `recoveryOutputsComplete`：每个输出是否有可用的下载文件或明确标注的重建文件。
- `projectContextsComplete`：所选 Project 的 Description、Instructions、Memory、文档和知识文件是否完整。

这些字段的统计边界不同。恢复包可能很有价值、结构完全有效，但仍显示 `ok: true`、`complete: false`。

## 当前限制

- Claude 可能删除历史输出、使其过期，或以同路径的新版本替换旧版本。这些资源通常返回 HTTP `404`，本工具无法下载。
- 多个导出 UUID 可能指向同一会话和路径。ClaudeRecoverer 只保存一份物理文件，并标记 `shared-path` / `identity-ambiguous`，不会声称它们是相互独立的历史版本。
- 暂无从导出的 Python、JavaScript、Shell 或 Tool 执行记录自动重建过期文件的受支持流程；ClaudeRecoverer 绝不会自动执行这些记录。
- Cowork Transcript 目前按线性顺序编译，不保证还原原始会话分支拓扑。
- 为限制流量并减少对 Claude 的不必要重复访问，每次输出文件下载尝试目前最多使用 10 秒。若大文件在当前网络下无法在该窗口内完成，可能被记录为临时失败。请更换稳定网络后重试，并比较经过独立验证的恢复包。
- `complete` 因此不是衡量救援质量的万能指标。历史 404、Shared Path 和尚未支持的重建流程都可能使其为 `false`。更实用的完成信号是：多次构建得到稳定一致的成功任务数、相同哈希及相同的明确 404 集合。
- 实测表明，在低带宽网络下仅提高总请求预算并不能稳定改善全包成功率，因此目前仍保留保守限制。
- 自动浏览器 Profile 认证目前只兼容 macOS；Cookie Input 是全平台推荐方式。
- 导入目前只支持 Claude Desktop Cowork，不支持其他 Cowork 实现。

## 隐私与安全

- 导出、恢复包、Cowork 数据和 Cookie 材料都属于隐私数据。
- 不得将真实数据提交为 Fixture，也不得附到公开 Issue。
- Cookie 明文只能进入本地认证页面或用户控制的受限文件。
- 报告会去除签名 URL 和认证 Header。
- 导入前必须验证恢复包；修改 Cowork 前应退出 Claude Desktop 并备份。
- 只有用户明确批准替换准确目标时才使用 `--force`。

## Skill 与 CLI 维护

Skill 位于 [`skills/claude-recoverer/`](skills/claude-recoverer/)，并包含经过验证的自有 Runtime。

```bash
npm run check
npm test
npm run build:skill
npm run verify:skill
npm run release:skill
```

欢迎提交脱敏且可复现的问题报告、平台验证和导入适配器。请提供操作系统、Node.js 版本、工作流、脱敏后的命令结构、恢复包版本和准确的安全错误码。详见 [CONTRIBUTING.md](CONTRIBUTING.md)、[SECURITY.md](SECURITY.md) 和 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

ClaudeRecoverer 使用 [MIT License](LICENSE) 发布。

---

ClaudeRecoverer 只能保存官方导出、本地 Cowork 数据，以及用户授权会话仍可访问的资源。

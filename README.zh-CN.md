![ClaudeRecoverer 横幅](docs/assets/claude-recoverer-banner.svg)

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <strong>救援 Claude 账号数据，构建可迁移恢复包，备份并迁移 Claude Desktop Cowork 项目与会话。</strong>
</p>

<p align="center">
  <img alt="版本 0.2.1" src="https://img.shields.io/badge/version-0.2.1-6366f1">
  <img alt="Node.js 20 或更高版本" src="https://img.shields.io/badge/Node.js-%E2%89%A520-22c55e">
  <img alt="CLI 与 Agent Skill" src="https://img.shields.io/badge/interface-CLI%20%2B%20Agent%20Skill-06b6d4">
  <img alt="实验阶段" src="https://img.shields.io/badge/status-experimental-f59e0b">
  <img alt="已在 macOS 测试" src="https://img.shields.io/badge/tested-macOS-64748b">
</p>

ClaudeRecoverer 是一套跨平台 Node.js CLI 和自包含 Agent Skill。它能够从 Claude 官方账号导出数据构建恢复包，使用用户明确授权的本地登录态补全仍可访问的 Project 关系和原始输出文件，并将纯数据恢复包导入 Claude Desktop Cowork。

项目同时提供独立的 Cowork 可迁移备份流程，无需 Claude 账号或云同步，即可备份和迁移本地 Projects 及独立会话。

当前公开分发目标是自包含 Agent Skill。CLI 仍是面向高级用户和 Agent 的源码入口，暂不发布到 npm。

> [!IMPORTANT]
> ClaudeRecoverer 目前仍处于实验阶段，是与 Anthropic 无关的非官方项目。仅可用于你本人拥有或已获授权的账号、导出数据、浏览器会话和 Cowork 数据。导入前必须验证恢复包并备份目标数据。

## 为什么需要 ClaudeRecoverer

Claude Organization 被禁用后，账号可能无法创建或继续对话，但部分账户数据仍然可读。官方导出保存了大部分会话结构；已有登录态的浏览器则可能继续提供 Project 从属关系或原始生成文件。ClaudeRecoverer 将这些来源整理成经过验证、可选择导入、可跨设备迁移的恢复包，而不是依赖一组不可复用的临时脚本。

目前已知最有利的恢复条件是：

1. 用户拥有 Claude 官方全账号导出数据；
2. 已登录的浏览器仍可打开 Claude 页面、查看会话或 Projects、下载文件，但发起请求时会提示 `Your Organization has been disabled`。

只有官方导出数据时仍应优先保存并检查原始数据。版本 0.2.1 只有在用户明确接受
Project 归属和在线文件不完整后才允许离线归档。其他账号救援流程会先确认浏览器可用性、
Provider 发现授权和明确选择，再决定是否离线。只有登录态而没有导出时，目前仅支持具备
充分 ID 和路径信息的已知资源恢复。

## 可以恢复什么

| 工作流 | 数据来源 | 结果 |
| --- | --- | --- |
| 账号救援 | Claude 官方导出数据及可选的授权登录态 | 可迁移账号恢复包 |
| 完整 Project 恢复 | Project 元数据、会话、文档及仍可访问的知识文件 | 包含 Description、Instructions、Memory、文件和关联会话的 Cowork Project |
| 输出文件恢复 | 会话 ID 与输出路径、文件名或导出的文件 UUID | Claude 接口仍可访问时下载原始二进制文件 |
| Cowork 备份 | 本地 Claude Desktop Cowork 数据及关联 Project 目录 | 可选择内容的 Cowork 迁移包 |
| Cowork 导入 | 账号恢复包或 Cowork 迁移包 | 恢复本地 Projects 和独立会话 |

恢复包可以包含：

- Project 与会话的从属关系；
- Prompt、回复、导出的执行记录、Upload 和 Output；
- Project Description、Instructions、Memory、文档及知识文件；
- Cowork Transcript、原生 Space 元数据及选定的 Project 工作文件；
- 哈希、完整性状态、幂等信息及回滚数据。

如果原始输出文件已过期并返回 `404`，恢复包会将其记录为不可用。Schema 和验证器可以
表示由外部流程生成并带有明确 Provenance 的 `reconstructed` 文件，但本版本没有受支持的
自动重建命令，也不会执行导出的 JS、Python 或 Shell 生成记录。重建结果绝不会标记为原始二进制文件。

## 恢复模型

```mermaid
flowchart LR
    A["Claude 官方导出"] --> C["账号恢复包"]
    B["用户明确选择的 AuthProvider"] -. "可选在线补全" .-> C
    D["本地 Cowork 数据"] --> E["Cowork 迁移包"]
    C --> V["验证与检查"]
    E --> V
    V --> I["选择性导入 Cowork"]
    I --> Q["验证结果与幂等性"]
```

恢复包构建和 Cowork 导入是两次相互独立的操作与授权。ZIP 是纯数据包，不包含 Cookie、浏览器数据库、OAuth 状态、账号配置或恢复程序。

## 已知限制

- Claude 已删除的历史输出可能返回 HTTP `404`。恢复包仍可保持结构有效但数据不完整，
  且一个失败的下载任务可能对应多个缺失资源引用。
- Shared-path 引用不能全部证明为彼此独立的历史二进制版本。
- 本版本没有受支持的自动 reconstruction 命令。
- Cowork Transcript 采用线性恢复，不保证原始会话分支拓扑。
- `ok: true` 表示结构有效，不等于 `complete: true`。

## 运行要求

- Node.js 20 或更高版本；
- 进行账号救援时需要 Claude 官方账号导出数据；
- 进行本地备份或导入时需要 Claude Desktop Cowork；
- 在线补全时可选使用已授权浏览器/Profile、本地 CDP 或用户自行创建的 Cookie 文件。

需要操作浏览器或桌面应用时，Agent 引导式恢复流程会明显受益于 Computer Use 能力；确定性的 CLI 仍可直接在终端中运行。

## 快速开始

在源码目录中执行：

```bash
npm link
claude-recoverer --help
claude-recoverer doctor --workflow all
claude-recoverer self-test --mode sandbox --json
```

发现并验证认证 Provider，过程中不会暴露 Cookie 值：

```bash
claude-recoverer auth discover --json
claude-recoverer auth verify --provider <provider-id> --json
```

必须由用户明确选择一个 Provider。如果无法自动使用浏览器，可以向 `cookie-file` Provider 传入用户自行创建的 Cookie jar 或受限 Cookie JSON 文件的绝对路径。不要将 Cookie 值粘贴进对话、命令参数、环境变量、报告或恢复包 Manifest。

### 构建账号恢复包

先进行只读检查，再构建并验证恢复包：

```bash
claude-recoverer doctor \
  --workflow account \
  --export-dir /absolute/path/to/claude-export

claude-recoverer account prepare \
  --auth-provider <provider-id> \
  --organization-id <organization-uuid> \
  --export-dir /absolute/path/to/claude-export \
  --bundle-dir /absolute/path/to/recovery-package

claude-recoverer account validate \
  --package /absolute/path/to/recovery-package

claude-recoverer account pack \
  --bundle-dir /absolute/path/to/recovery-package \
  --zip-out /absolute/path/to/claude-recovery.zip
```

使用 `claude-recoverer account --help` 查看 Project/会话选择、缺失输出策略、并发数量和 Provider 选项。

### 备份本地 Cowork

该流程不需要 Claude 账号、浏览器、Organization ID 或 Cookie：

```bash
claude-recoverer cowork inventory

claude-recoverer cowork export \
  --zip-out /absolute/path/to/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-files safe

claude-recoverer cowork validate \
  --package /absolute/path/to/cowork-backup.zip
```

`--project-files safe` 会排除常见依赖目录、版本控制内部文件、环境文件、疑似凭据文件、私钥、符号链接和超过 50 MiB 的文件。

### 导入 Cowork

首先退出 Claude Desktop，保存可恢复备份并验证恢复包。导入必须获得单独授权：

```bash
claude-recoverer account import \
  --package /absolute/path/to/claude-recovery.zip \
  --projects all \
  --conversations confirmed-standalone \
  --project-root /absolute/path/to/project-folders
```

导入器可以推断现有原生 Cowork Spaces 最常使用的关联目录父路径；也可以通过 `--project-root` 指定其他位置。导入流程会保留冲突备份，并支持重复导入幂等性检查。

## Agent Skill

自包含 Skill 位于 [`skills/claude-recoverer/`](skills/claude-recoverer/)。`SKILL.md` 使用固定顺序完成首次问询，将任务路由到单一工作流，并使用带哈希校验的内置 Runtime，不会暗中依赖仓库或全局 CLI。

构建并验证可分发 Skill：

```bash
npm run build:skill
npm run verify:skill
npm run release:skill
```

`release:skill` 会生成 `dist/claude-recoverer-skill-v0.2.1.zip` 和对应的
`.sha256` 文件。该命令会重新构建并校验 Runtime、拒绝本机元数据，将完成的
ZIP 解压到隔离临时目录，并在成功报告前运行 Skill 自测。

账号救援首次问询依次确认：

1. Claude 官方全账号导出数据的本地路径；
2. 已登录浏览器能否继续查看账号数据或下载文件；
3. 是否允许发现本地认证 Provider，并要求用户明确选择；
4. 如果浏览器自动访问不可用，只接收用户创建的 Cookie 文件路径，不接收 Cookie 明文；
5. 恢复包保存位置和恢复范围，并为后续 Cowork 导入单独申请授权。

## 隐私与安全

- 认证仅面向 `claude.ai`，并通过用户明确选择的 `AuthProvider` 完成。
- Cookie 明文只存在于认证层内部，不进入对话、CLI 参数、环境变量、工作流计划、日志、报告或恢复包。
- 诊断信息会脱敏签名 URL 和认证 Header。
- 真实导出数据、恢复包、Cowork 数据和用户文档不得作为测试数据提交。
- 只有 `testdata/sanitized/` 下的合成数据适合进入源码仓库。
- 本地 Cowork 备份和导入不需要账号绑定或云同步。
- 导入前必须验证并备份目标数据；只有用户明确批准准确目标后才能使用 `--force`。

## 平台与集成状态

| 范围 | 状态 |
| --- | --- |
| macOS 发现与 Cowork 工作流 | 已实现并完成测试 |
| Windows 适配器 | 已实现，等待真实设备完整验证 |
| Linux 适配器 | 已实现，等待真实设备完整验证 |
| Claude 官方导出转恢复包 | 已实现 |
| Claude Desktop Cowork 备份与导入 | 已实现 |
| 网关版 Claude Cowork | 可作为目标数据格式，不建议作为执行救援的 Agent |
| OpenWork 等其他 Cowork 平台 | 尚未实现 |
| 跨软件结构化导入 | 尚未实现 |

## TODO — Help Wanted（欢迎协作）

- [ ] **测试完全无法进入管理界面的账号。** 开发时使用的救援账号仍可进入 Claude 会话管理界面，只是在新建或继续对话时返回 `Your Organization has been disabled`。尚未测试只能看到账号被托管提示、无法进入管理界面的账号。需要社区验证这种状态下是否仍能使用授权登录态和已知文件 URL 下载输出文件。
- [ ] **完成 Windows 与 Linux 端到端验证。** 跨平台适配器已经存在，但当前完整流程只在 macOS 上测试过。下一步将进行 Windows 测试，Linux 及更多文件系统、浏览器组合仍需验证。
- [ ] **支持其他 Cowork 实现。** 当前备份和导入只面向 Claude Desktop Cowork，尚不支持 OpenWork 等其他 Cowork 平台。
- [ ] **开发跨软件导入适配器。** 欢迎将恢复包中的 Projects、会话、Uploads、Outputs 和执行记录映射到其他 Cowork 平台。
- [ ] **降低对 Computer Use 的依赖。** 当前浏览器和桌面编排明显依赖 Computer Use。除非额外配置了第三方 Computer Use MCP，否则不要使用网关版 Claude Cowork 自身作为救援 Agent；其原生环境不提供该能力。

贡献平台适配器时必须保持恢复 ZIP 为纯数据格式，保留原始文件与重建文件的来源区别，不得将凭据写入恢复包或日志。

## 开发与验证

```bash
npm run check
npm test
npm run build:skill
npm run verify:skill
npm run release:skill
npm pack --dry-run
```

离线测试覆盖认证边界、签名 URL 脱敏、纯 Node ZIP、跨平台路径候选、隔离 Skill 可达性、输出文件恢复、Cowork 往返迁移、完整 Project Context 捕获与应用、重复导入幂等性、冲突回滚、痕迹清理及公开源码隐私检查。

仓库结构：

```text
bin/                         独立 CLI 入口
src/                         可复用模块化核心
libexec/                     恢复与迁移工作流
scripts/                     构建、校验与发布工具
skills/claude-recoverer/     自包含 Agent Skill 与 Runtime
test/                        单元测试与集成测试
testdata/sanitized/          可提交的合成测试数据
```

## 参与贡献

欢迎提交 Issue、可复现测试报告、脱敏 Fixture、平台验证结果和导入适配器。请勿向公开 Issue 上传真实账号导出、Cookie、恢复包、Cowork 数据库、私人文档或未脱敏的签名 URL。

问题报告请提供操作系统、Node.js 版本、工作流名称、脱敏后的命令结构、恢复包 Schema/版本和准确错误代码，并明确区分原始下载文件与重建文件。

贡献要求参见 [CONTRIBUTING.md](CONTRIBUTING.md)，私密漏洞报告方式参见
[SECURITY.md](SECURITY.md)，版本历史参见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

ClaudeRecoverer 使用 [MIT License](LICENSE) 发布。

---

ClaudeRecoverer 是数据恢复与迁移工具，不是认证绕过工具。它只能保存和迁移官方导出、本地 Cowork 数据或用户授权会话仍可访问的数据。

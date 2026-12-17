# Codex 技能发现与加载指南

**适用范围**　Codex CLI、Codex App Server 与自定义客户端\
**实测环境**　macOS · codex-cli 0.172.0 · 2026-12-16

**Codex 先发现可用技能，选中后才把完整的 `SKILL.md` 放进模型上下文。** 目录范围决定哪些文件能成为候选。若有多个同名候选，不能按“项目优先”“就近优先”或“第一条优先”推断会加载哪一份。

> **同名时怎么选？** 在本机 App Server 0.172.0 的测试中，仅发送 `$技能名` 时，名称唯一就预先注入正文，重名则没有预先注入任何一份。要确定加载哪一份，客户端应将选中技能的 `name` 和 `path` 放进 `type: "skill"` 输入项。把路径写进聊天文本，效果不同。

| 你想确认什么 | 应该看什么 | 章节 |
|---|---|---|
| 为什么有的目录能找到技能，有的不能 | 当前工作目录、根标记、技能来源 | 1–3 |
| 模型何时能看到技能正文 | 初始清单、调用策略、完整指令 | 4 |
| 两份同名技能选哪份，怎样指定路径 | 文本输入和结构化输入的区别 | 5 |
| 自己写客户端如何接入 | 从初始化到发起任务的完整请求 | 6 |
| 结果与预期不符怎样验证 | 排查表、两份脚本与原始数据 | 7–8 |

```text
工作目录与配置
    ↓
发现候选技能，记录名称、路径、来源和启用状态
    ├─ 客户端查询 skills/list → 显示清单，供用户选择
    └─ Codex 准备模型可见的初始技能信息
          ↓
        发起任务
          ├─ 服务端能明确定位技能 → 可在首次模型请求中放入正文
          └─ 未预先注入正文 → 模型仍可按任务需要查找并读取
          ↓
        按技能指令使用参考资料、模板或脚本 → 验证任务结果
```

这里的“注入”指服务端将技能正文加入发给模型的请求。客户端无需先调用 `skills/list` 才能开始普通对话。技能出现在列表、正文进入上下文、模型执行完步骤，是三个可以分别核对的事件。

## 1. 看懂项目目录的边界

默认情况下，Codex 从当前工作目录向上查找到最近的 `.git`，把该层作为项目根。项目技能的查找范围包含当前目录和根目录。**没有找到根标记时，本机测试只返回当前目录的项目技能。** 个人级、管理员级、系统级和插件技能另行发现。

### 一个完整例子

假设下面每个技能都包含有效的 `SKILL.md`，且没有被禁用。当前工作目录（CWD）是 `src/`。

```text
workspace/
├── .agents/skills/team-guide/SKILL.md
└── my-project/
    ├── .git/
    ├── .agents/skills/coding-standards/SKILL.md
    ├── frontend/
    │   ├── .agents/skills/react-patterns/SKILL.md
    │   └── src/                           ← CWD
    │       └── .agents/skills/component-test/SKILL.md
    └── backend/
        └── .agents/skills/java-patterns/SKILL.md
```

| 技能 | 所在目录 | 从 src 启动时 | 原因 |
|---|---|---|---|
| `component-test` | `src/` | 发现 | 当前目录 |
| `react-patterns` | `frontend/` | 发现 | 当前目录的父目录，仍在仓库内 |
| `coding-standards` | `my-project/` | 发现 | 仓库根目录也包含在范围内 |
| `team-guide` | `workspace/` | 未发现 | 位于仓库根的上一级 |
| `java-patterns` | `backend/` | 未发现 | 属于兄弟分支，不在祖先路径上 |

**为什么不再往上找一层？** 项目级技能的作用域以仓库为界。这样，放在 `workspace/` 的一个技能不会仅仅因为目录嵌套，就自动影响下面每个独立仓库。若把唯一的 `.git` 移到 `workspace/`，它就进入了范围。若两层都有 `.git`，本机测试中以更近的 `my-project/` 为界。

### 同一项目，改变启动位置

保持上面的目录树和 `.git` 位置不变，按发现规则可得到下表。它只列出示例中的项目技能。

| 工作目录（相对 my-project） | 可发现的技能 |
|---|---|
| `.` | `coding-standards` |
| `frontend/` | `coding-standards`、`react-patterns` |
| `frontend/src/` | `coding-standards`、`react-patterns`、`component-test` |
| `backend/` | `coding-standards`、`java-patterns` |

在仓库根启动时，Codex 不会为发现项目技能而遍历下属每个子项目的 `.agents/skills/`。如果希望从仓库根启动也能选到前端技能，可以将其放在仓库根的 `.agents/skills/`，或让客户端以相应的前端目录作为工作目录。

依据见 [官方技能目录说明](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills) 和 [项目根目录判定规则](https://learn.chatgpt.com/docs/config-file/config-advanced#project-root-detection)。

## 2. 项目根与目录范围实测

测试固定以 `workspace/my-project/frontend/src/` 为 CWD。在这四层各放一个不同名称的测试技能，在 `backend/` 放一个兄弟目录技能，并在 `frontend/` 和 `src/` 放两份同名技能。每组均启动独立的 App Server，调用 `skills/list` 并设置 `forceReload: true`。

**读表方法**　“发现”表示该层的测试技能以 `scope: "repo"` 且 `enabled: true` 返回。“未发现”表示没有这样的条目。这个测试观察接口结果，无法证明底层是否访问过某个目录。

### 默认根标记

| 场景 | workspace | my-project | frontend | src |
|---|---|---|---|---|
| 仅 my-project 有 .git | 未发现 | 发现 | 发现 | 发现 |
| 仅 workspace 有 .git | 发现 | 发现 | 发现 | 发现 |
| 各层均无 .git | 未发现 | 未发现 | 未发现 | 发现 |
| workspace 和 my-project 都有 .git | 未发现 | 发现 | 发现 | 发现 |

**无 Git 仓库时**，即便 `workspace/`、`my-project/` 和 `frontend/` 都有有效技能，本次也只返回了 `src/` 的项目技能。这个结论来自 0.172.0 的实测。

### 自定义根标记

全部七组均在 `frontend/` 放置了 `package.json`。默认配置下它没有改变边界。以下三组在临时的 `$CODEX_HOME/config.toml` 顶层显式设置了 `project_root_markers`。

| 配置与场景 | workspace | my-project | frontend | src |
|---|---|---|---|---|
| 仅 package.json，无 .git | 未发现 | 未发现 | 发现 | 发现 |
| .git 和 package.json，my-project 有 .git | 未发现 | 未发现 | 发现 | 发现 |
| 空列表，my-project 有 .git | 未发现 | 未发现 | 未发现 | 发现 |

第二组中的配置如下。尽管 `.git` 写在前面，离 CWD 更近的 `frontend/package.json` 仍成为边界。

```toml
project_root_markers = [".git", "package.json"]
```

将它设为 `[]` 会把当前目录作为项目根。此设置还会影响项目配置和 `AGENTS.md` 的查找范围。若只为了让团队共享一个技能，优先调整技能所在位置，避免无意中缩小其他项目指令的作用域。详见 [项目根配置](https://learn.chatgpt.com/docs/config-file/config-advanced#project-root-detection)。

### 同名技能与兄弟目录

七组均未返回 `backend/` 下的测试技能。当 `frontend/` 和 `src/` 都在范围内时，两个同名技能按各自路径同时返回。仅 `src/` 在范围内时，只返回一份。

这说明客户端按名称去重会丢失条目。选择器应展示路径和作用域，选择后保留具体路径。这七组实验只查清单。第五节另外验证了文本点名和按路径指定时，服务端会在第一个模型请求中注入哪一份正文。

## 3. 技能还会从哪里来

项目目录只是技能来源之一。下表按来源分类，排列顺序不代表覆盖优先级。

| 来源 | 典型位置 | 适用范围 |
|---|---|---|
| 项目 | 从 CWD 到项目根各层的 `.agents/skills/` | 仓库或其子目录 |
| 个人 | `~/.agents/skills/` | 当前用户跨项目复用 |
| 个人，本机已验证 | `~/.codex/skills/` | 本机 0.172.0 也以 user 作用域返回 |
| 管理员 | `/etc/codex/skills/` | 机器或容器中的共享技能 |
| 内置 | 随 Codex 分发，本机位于 `~/.codex/skills/.system/` | 如 `skill-creator`、`skill-installer` |
| 插件 | 已启用插件提供的技能目录 | 与插件一起分发，可带连接器 |

用户目录即使在仓库外也可单独生效。本机曾同时返回 `~/.agents/skills/tdd-workflow/SKILL.md` 和 `~/.codex/skills/tdd-workflow/SKILL.md`，两者均处于启用状态。不能据此推断任意仓库中的 `.codex/skills/` 都具有相同效果。团队共享技能建议使用官方列出的 `.agents/skills/`。

Codex 支持技能目录的符号链接。若要在若干独立仓库复用同一份技能，可以分别在仓库的技能目录中链接它，也可以通过插件分发。详见 [本地技能与插件分发](https://learn.chatgpt.com/docs/build-skills)。

## 4. 从发现技能到读取正文

| 阶段 | Codex 做什么 | 可以据此判断什么 |
|---|---|---|
| 发现 | 读取候选技能的元数据并记录位置、作用域、启用状态和错误 | `skills/list` 可以列出哪些条目 |
| 构建初始清单 | 根据配置和上下文预算向模型提供可选技能信息 | 模型能够从初始上下文识别哪些候选项 |
| 选择并加载 | 模型按需读取正文，或由服务端在能明确定位时注入 | 这一轮能获得具体工作流指令 |
| 使用附属资源 | 按正文要求阅读参考资料、使用模板或执行脚本 | 具体操作仍受权限、依赖和任务范围约束 |

发现阶段需要解析文件里的元数据。所谓“按需加载”描述的是**何时把完整正文放入模型上下文**。列出技能不意味着已经执行其中的脚本。

### 在 CLI 和 IDE 中调用

在 Codex CLI 或 IDE 扩展中，可以输入 `$` 查找技能，也可以使用 `/skills` 查看可选条目。只要任务可由模型自行判断，也可以直接描述目标，例如“为登录组件补交互测试”。隐式选择受技能名称、任务上下文和调用策略影响，不能保证每次都触发同一份技能。详见 [官方调用方式](https://learn.chatgpt.com/docs/build-skills#how-chatgpt-and-codex-use-skills)。

### 一份最小可用的技能

将以下文件保存为 `.agents/skills/component-test/SKILL.md`。开头的 YAML 中需要有 `name` 和 `description`。

```markdown
---
name: component-test
description: 为前端组件补充交互测试。仅调整文案时跳过。
---

1. 查找相邻组件的测试及项目已有的测试命令。
2. 覆盖一次用户交互、一个边界条件和可见结果。
3. 运行相关测试，报告失败用例及尚未验证的行为。
```

可以在同目录按需增加 `references/`、`scripts/`、`assets/` 和 `agents/openai.yaml`。如果只允许用户明确选择此技能，在 `agents/openai.yaml` 中设置以下策略。

```yaml
policy:
  allow_implicit_invocation: false
```

这会关闭隐式选择，仍可显式调用。若要彻底停用某份技能，可在用户配置 `~/.codex/config.toml` 中按绝对路径设置，修改配置后重启 Codex。

```toml
[[skills.config]]
path = "/absolute/path/to/component-test/SKILL.md"
enabled = false
```

按 `name` 禁用会影响所有同名技能。每条规则只选 `path` 或 `name` 之一，多条规则命中时最后一条生效。详见 [官方技能配置与调用策略](https://learn.chatgpt.com/docs/build-skills#enable-or-disable-local-codex-skills)。

### 为什么技能有描述，模型却可能看不到

[官方版本说明](https://learn.chatgpt.com/docs/build-skills#skill-descriptions-in-codex-cli)写明，CLI 0.175.0 默认把名称、位置和描述放入初始清单。自 0.176.0 起，默认只列名称和位置。描述仍是必填元数据，客户端选择器也可以使用它。新版 CLI 如需恢复初始清单中的描述，可设置以下选项并重启。

```toml
[features]
omit_skill_descriptions = false
```

按[当前文档的上下文预算规则](https://learn.chatgpt.com/docs/build-skills#context-budget-for-the-initial-skill-list)，初始清单默认最多占上下文窗口的 2%。窗口大小未知时，使用 8,000 字符。超限时先缩短描述，仍放不下再省略部分条目。可通过 `skills.max_context_tokens` 调整，最高 10,000 tokens。该上限只针对初始清单。

本机测试版本为 0.172.0。上述新版默认值与预算来自官方文档，本次没有对这些新版默认值做跨版本测量。尤其不能从 RPC 响应中有 `description` 字段，推断模型初始清单也包含描述。

### AGENTS.md 和 SKILL.md 如何配合

[AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md) 适合放仓库通用约定，如“修改组件时运行相关测试”。`SKILL.md` 适合记录可复用的具体步骤，如如何选择测试、准备数据和判定失败。可以在项目指令中说明何时使用某个技能，但仅写出技能名不会安装该技能。

## 5. 同名技能与指定路径调用

**同名技能可以并存，没有可依赖的默认覆盖顺序。** 在 0.172.0 实测中，服务端收到纯文本 `$技能名` 后，如果有多份同名技能，就跳过按名称预先注入。即使一份位于当前目录、另一份位于仓库根或个人目录，服务端也没有自动选前者。

- **多个不同名称都适用。** 自然语言任务可以由模型选择一个或组合多个技能。需要确定的工作顺序时，在任务中明确写出顺序，例如“先用 component-test 补测试，再用 code-review 审查改动”。是否执行以及执行顺序要结合实际记录判断。
- **同一个名字对应多份文件。** 在选择器里核对路径。自定义客户端应保留用户选择的那一条，向 `turn/start` 传入准确的 `name` 和 `path`。如果只能发送文本，写清完整文件路径和要求，或为不同版本改用不同名称。
- **多条启用规则匹配同一文件。** 对 `[[skills.config]]` 来说，最后一条匹配规则生效。这条优先级只管启停，不能用来推断正文冲突时谁覆盖谁。见 [官方启停规则](https://learn.chatgpt.com/docs/build-skills#enable-or-disable-local-codex-skills)。

### 指定路径调用到底指什么

假设你在项目中安装了 `review`，个人目录还有一份同名技能。两个文件都启用了。

```text
项目版    /work/my-project/.agents/skills/review/SKILL.md
个人版    /Users/me/.agents/skills/review/SKILL.md
```

**普通用户**可以在选择器中根据来源或路径选中项目版。如果界面没有显示路径，或只能通过文本交互，可以写“请读取并使用 `/work/my-project/.agents/skills/review/SKILL.md` 审查改动”。这会把读取要求交给模型，仍需核对它实际使用了哪份文件。

**App Server 客户端**可以把用户选择与文本一起发送。对比下面两段 `turn/start.params.input`。两次看到的输入文字完全相同，第二次多了一个独立的 `skill` 项。

**A　只发送文本，文件未指定**

```json
[
  {"type": "text", "text": "$review 请审查这次改动"}
]
```

**B　同时发送项目版的精确路径**

```json
[
  {"type": "text", "text": "$review 请审查这次改动"},
  {
    "type": "skill",
    "name": "review",
    "path": "/work/my-project/.agents/skills/review/SKILL.md"
  }
]
```

若用户选择个人版，使用清单里个人版对应的 `path` 即可。这里的路径应指向服务端可见的 **`SKILL.md` 文件本身**。客户端应保存被选中条目的路径，避免根据名称重新取列表第一条。完整的请求封装见第六节。

### 长期停用一份同名技能

若只想在本次调用选择项目版，使用上面的 B 即可。如果希望以后都不再使用某一份个人版，可以在 `~/.codex/config.toml` 用绝对路径禁用它。示例路径需替换为自己清单中的实际路径。

```toml
[[skills.config]]
path = "/Users/me/.agents/skills/review/SKILL.md"
enabled = false
```

这个用户级设置会影响该个人技能在其他项目中的可用性。只想处理一次歧义时，无需修改持久配置。

### 实测首个请求中的技能正文

在临时项目中分别将名为 `scope-probe` 的技能放到仓库根、当前目录 `src/`、个人目录 `~/.agents/skills/` 和 `~/.codex/skills/`。每份正文放入不同的识别字符串。用临时配置把 App Server 连接到本机回环地址的模拟模型端点，每次开启新线程。下表只检查发往该端点的首个请求是否包含这些正文标记。

| 已启用的同名技能位置 | 客户端输入 | 首个请求中出现的正文 |
|---|---|---|
| 仅仓库根 | 纯文本 `$scope-probe` | 仓库根版本 |
| 仓库根、src | 纯文本 `$scope-probe` | 两份都没有 |
| src、个人目录 .agents | 纯文本 `$scope-probe` | 两份都没有 |
| 个人目录 .agents、.codex | 纯文本 `$scope-probe` | 两份都没有 |
| 四处都有 | 纯文本 `$scope-probe` | 四份都没有 |
| 四处都有 | 普通问候，无技能名 | 四份都没有 |
| 四处都有 | 只在文本中请求读取 src 的完整文件路径 | 四份都没有 |
| 四处都有 | 文本点名，并以 skill 项指定仓库根路径 | 只有仓库根版本 |
| 四处都有 | 文本点名，并以 skill 项指定 src 路径 | 只有 src 版本 |
| 四处都有 | 文本点名，并以 skill 项指定个人 .agents 路径 | 只有个人 .agents 版本 |
| 四处都有 | 文本点名，并以 skill 项指定个人 .codex 路径 | 只有个人 .codex 版本 |
| 四处都有 | 两个 skill 项依次指定仓库根、src | 两份都出现 |
| 四处都有 | 两个 skill 项依次指定 src、仓库根 | 两份都出现 |

同一组四份技能的测试中，`skills/list` 返回的同名条目依次来自仓库根、src、个人 .agents、个人 .codex。纯文本点名时没有自动注入排在第一位的仓库根版本。显式指定两个路径时，两份正文都进入请求，这也不能证明其中一份会覆盖另一份。

**验证边界。** 模拟端点没有运行真实模型，所以“没有正文”只表示服务端没有在首个请求中预先注入该正文。真实模型后续仍可能自行查找文件、读取技能或请求澄清。官方建议用 [结构化 skill 输入](https://learn.chatgpt.com/docs/app-server#skills) 精确选择。纯文本的唯一名称自动注入是本机观测，不作为跨版本保证。第八节提供复现这 13 组实验的脚本和结果。

## 6. App Server 客户端接入

如果客户端只提供自然语言对话，可以直接发起任务。要做技能选择器、排查目录问题或精确指定同名技能，再使用 `skills/list`。以下示例沿用第一节目录树，假设 `workspace/` 位于 `/work/` 下，接入时换成服务端实际可见的绝对路径。

### 建立连接并获取清单

启动 `codex app-server`，默认使用标准输入输出。每条 JSON 消息独占一行。每个连接只初始化一次，收到 `initialize` 成功响应后再发送 `initialized` 通知，然后调用其他接口。客户端按 `id` 匹配响应，并单独处理异步通知。

```jsonl
{"id":1,"method":"initialize","params":{"clientInfo":{"name":"skills-client","version":"1.0"}}}
{"method":"initialized","params":{}}
{"id":2,"method":"skills/list","params":{"cwds":["/work/workspace/my-project/frontend/src"],"forceReload":true}}
```

服务端按工作目录分组返回。以下是**裁剪后的示例**，只保留一个技能和排查所需字段。

```json
{
  "id": 2,
  "result": {
    "data": [{
      "cwd": "/work/workspace/my-project/frontend/src",
      "skills": [{
        "name": "component-test",
        "description": "为前端组件补充交互测试。仅调整文案时跳过。",
        "scope": "repo",
        "enabled": true,
        "path": "/work/workspace/my-project/frontend/src/.agents/skills/component-test/SKILL.md"
      }],
      "errors": []
    }]
  }
}
```

先查看对应分组的 `errors`，再用 `enabled`、`scope`、`name` 和 `path` 确认目标。一次查询多个目录时，按返回的 `cwd` 关联结果。查询某个目录只是在列清单，创建线程仍需设置正确的工作目录。

### 创建线程，选择调用方式

```json
{
  "id": 3,
  "method": "thread/start",
  "params": {"cwd": "/work/workspace/my-project/frontend/src"}
}
```

从成功响应的 `result.thread.id` 取出线程 ID。下表列出三种可选的 `turn/start` 输入方式，任选一种即可。

| 用户意图 | input 的内容 | 如何获得完整正文 |
|---|---|---|
| 自然语言交给模型判断 | 文本“请给登录组件补交互测试” | 模型按任务和可用信息决定是否使用技能 |
| 在文本中点名 | 文本“$component-test 请给登录组件补交互测试” | 0.172.0 实测唯一名称可预先注入，重名时模型可能需要自行定位 |
| 从选择器选定具体技能 | 带名称的文本，再加 `type: "skill"`、名称和路径 | 服务端可按具体路径注入完整指令，适合处理同名技能 |

下面是第三种方式的完整请求。将 `THREAD_ID` 替换为刚收到的 ID，并直接复用清单中的 `name` 和 `path`，避免客户端自行拼接路径。

```json
{
  "id": 4,
  "method": "turn/start",
  "params": {
    "threadId": "THREAD_ID",
    "input": [
      {"type": "text", "text": "$component-test 请给登录组件补交互测试"},
      {
        "type": "skill",
        "name": "component-test",
        "path": "/work/workspace/my-project/frontend/src/.agents/skills/component-test/SKILL.md"
      }
    ]
  }
}
```

结构化输入解决了“要用哪一份技能”的问题。是否完成了技能要求的操作，还要检查本轮工具记录、测试输出和交付物。服务端直接注入时，可能看不到模型另行执行读取文件的命令。

协议依据见 [App Server 初始化流程](https://learn.chatgpt.com/docs/app-server#initialization) 和 [显式调用技能](https://learn.chatgpt.com/docs/app-server#skills)。只有 `turn/start` 会在这组示例中发起模型任务。第八节的实验 B 用本机模拟端点接收请求，不需要真实模型执行。

### 缓存、变更和版本差异

| 接口或字段 | 用途 | 客户端处理建议 |
|---|---|---|
| `skills/list` | 按 `cwds` 返回技能，可复用缓存 | 切换工作目录时更新选择器。需要从磁盘重读时用 `forceReload: true` |
| `skills/changed` | 通知受监控的本地技能文件发生变化 | 收到通知后重新请求当前目录清单 |
| `skills/config/write` | 修改技能启用状态 | 用户明确选择后再写入。只处理某一份时按绝对路径指定 |
| `skills/extraRoots/set` | 替换该进程额外的技能根目录 | `extraRoots` 接收绝对路径数组。该设置不持久化 |
| `perCwdExtraUserRoots` | 为特定 CWD 提供额外的用户技能目录 | 当前在线文档有此字段，本机 0.172.0 生成的 `SkillsListParams` 未列出 |

本机 0.172.0 生成的协议已有 `skills/extraRoots/set`。它与单次 `skills/list` 请求里的 `perCwdExtraUserRoots` 作用范围不同。为多个项目共用同一进程时，不宜用进程级设置代替每目录配置。

可在终端用实际运行服务端的同一个 `codex` 可执行文件导出 [App Server 协议](https://learn.chatgpt.com/docs/app-server)，对照 `SkillsListParams.json` 和 `TurnStartParams.json`。以下命令在临时目录中生成文件。

```bash
codex --version
schema_dir="$(mktemp -d)"
codex app-server generate-json-schema --out "$schema_dir"
find "$schema_dir" -name 'Skills*Params.json' -o -name 'TurnStartParams.json'
```

## 7. 常见问题排查

| 现象 | 先检查什么 | 下一步 |
|---|---|---|
| 父目录有技能，清单中没有 | 核对实际 CWD、最近的根标记以及 `project_root_markers` | 对照第二节。没有根标记时尤其要检查技能是否就在 CWD |
| 从仓库根进入看不到前端技能 | `frontend/` 是否为 CWD 的子目录 | 分别查询仓库根和前端目录，按需要调整技能放置位置 |
| 技能文件存在却没有条目 | 查看分组的 `errors`，检查 `SKILL.md` 文件名和头部字段 | 先修复解析错误，再强制刷新清单 |
| 有条目，普通提问却没有触发 | 检查 `enabled`、隐式调用策略、技能名称和清单预算 | 显式选择一次，区分发现问题和自动选择问题 |
| 同名技能出现两次 | 比较 `scope` 和完整 `path` | 保留两条记录，用结构化输入选定路径 |
| 文件改了，选择器未更新 | 查看是否收到 `skills/changed`，是否仍使用旧 CWD 的缓存 | 用相同的 `cwds` 发起强制刷新。改了配置时重启后复查 |
| CLI 和自定义客户端结果不同 | 比较二进制版本、运行用户、`HOME`、`CODEX_HOME` 和工作目录 | 对同一目录导出清单，先比较路径集合，再比较初始上下文 |

## 8. 复现实验与证据范围

### 实验 A　目录发现与同名并存

下载 [验证脚本](verify_skills.py) 和 [本机原始输出](results.txt)。在装有 Python 3、Git 和 Codex CLI 的环境中，进入脚本所在目录后运行以下命令。

```bash
python3 verify_skills.py
```

脚本使用 Python 标准库，为每个场景设置临时 `HOME` 和 `CODEX_HOME`，创建临时 Git 仓库和测试技能。它只发送初始化消息和 `skills/list`，不调用 `turn/start`，结束后自动清理测试目录。七组结果与基准一致时退出码为 0，有差异或发生错误时返回非零退出码。

| 输出字段 | 含义 |
|---|---|
| `inner`、`outer`、`none`、`nested` | 顺序对应第二节默认根标记的四行 |
| `custom`、`nearer`、`empty` | 顺序对应第二节自定义根标记的三行 |
| `workspace` 至 `src` | `yes` 表示返回该层启用的测试技能，`no` 表示没有返回 |
| `duplicates` | 同名测试技能返回的不同路径数量 |
| `sibling` | 是否返回兄弟目录技能。七组均为 `False` |

本次运行结果如下，列顺序与脚本一致。

```text
codex-cli 0.172.0
case     workspace  my-project  frontend  src  duplicates  sibling
inner    no         yes         yes       yes  2           False
outer    yes        yes         yes       yes  2           False
none     no         no          no        yes  1           False
nested   no         yes         yes       yes  2           False
custom   no         no          yes       yes  2           False
nearer   no         no          yes       yes  2           False
empty    no         no          no        yes  1           False
```

这七组结果验证了目录边界、兄弟目录排除和同名条目并存。第一节切换 CWD 的示例是对规则的应用。

### 实验 B　同名选择与正文注入

下载 [正文注入验证脚本](verify_injection.py) 和 [13 组原始输出](injection-results.txt)。与实验 A 一样，脚本仅依赖 Python 标准库、Git 和 Codex CLI，并使用独立的临时用户目录。

```bash
python3 verify_injection.py
```

脚本在本机 `127.0.0.1` 随机端口启动模拟模型端点，再为每个场景创建临时线程。每份技能的正文有独立标记，脚本检查首个模型请求的 `input` 和可选的 `instructions` 字段中出现了哪些标记。它只输出标记对应的位置，不保存请求正文。运行环境需要允许监听本机回环端口。

| 输出字段 | 读法 |
|---|---|
| `locations` | `root` 表示仓库根，`src` 表示当前目录，`user` 表示个人 .agents，`legacy` 表示个人 .codex |
| `input` | `name` 表示文本点名，`plain` 表示普通问候，`text-path` 表示文本中出现路径，其余为结构化指定的路径 |
| `expected` / `observed` | 0.172.0 基准和本次观察到的正文标记集合。`-` 表示没有对应正文。输出按固定顺序排列，不能据此判断正文先后顺序 |
| `result` | `PASS` 表示与基准一致，`DIFF` 表示存在差异。出现差异时脚本以非零状态退出 |

**结果如何解读。** 本机 13 组均与基准一致。若升级后结果不同，先核对 `codex --version`、清单和协议字段。新的结果可能反映版本行为变化。这个实验只验证模型开始推理前能收到哪些正文，不评估后续工具调用、模型遵循程度或执行顺序。

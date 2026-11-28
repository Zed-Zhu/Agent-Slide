# AgentSlide

> **PPT 是给人一页一页手工排版用的，Agent 时代缺的是一个人和 Agent 能一起读、一起改、拿起来就能讲的演示载体。**

AgentSlide 是这样一个 Mac 应用：Agent 写好的 HTML / Markdown / 视频 / 代码，拖进来就能讲；你在页面上划线、评论，Agent 通过 MCP 读到批注，直接改页面、回复你，并生成新版本。

![划一句话，Agent 就去改](docs/images/hero.png)

## 我们要解决的核心问题

| # | 痛点 | 现在的凑合做法 | 代价 |
|---|---|---|---|
| 1 | Agent 产出的 HTML / MD 没有体面的演示方式 | 浏览器开着讲，或者截图贴进 PPT | 没有分页、没有尺寸控制，截图后内容无法再改 |
| 2 | 反馈到不了 Agent | 截图 + 文字描述「第 3 页第二段改一下」 | 描述不准，Agent 改错地方，来回好几轮 |
| 3 | 改一轮要人当搬运工 | 复制 Agent 的结果，手动替换回去 | 人的时间耗在搬运上，不在判断上 |
| 4 | 换尺寸、换风格要重做 | 重新让 AI 生成一遍，再重新调 | 前面的修改全部丢失 |

## 对比

| | 传统 PPT | 在线 AI 幻灯片工具 | 浏览器直接打开 HTML | **AgentSlide** |
|---|---|---|---|---|
| 直接演示 Agent 产出的 HTML / MD / 代码 | ❌ 要转换 | ⚠️ 要导入并重新生成 | ✅ | ✅ |
| 按画布尺寸自动分页 | 手动 | ✅ | ❌ | ✅ |
| 批注能被 Agent 读到并直接修改 | ❌ | ❌ 只能在它自己的界面里对话 | ❌ | ✅ 通过 MCP |
| 用自己的 Agent（Claude Code / Codex / 其它） | ❌ | ❌ 绑定平台模型 | — | ✅ |
| 版本与回退 | 文件名堆版本 | 部分支持 | ❌ | ✅ 每次改动一个版本 |
| 数据留在本地，源文件不被改动 | ✅ | ❌ 上传到云端 | ✅ | ✅ |
| 代码现场运行、视频框选评论 | ❌ | ❌ | 部分 | ✅ |

**差异化在于：** 别人在做「AI 帮你生成一份 PPT」，AgentSlide 做的是「人和 Agent 共用的演示载体」。前者是在旧容器里加功能，后者是换容器。

完整的立项思考（为什么是现在、PEA 六要素、取舍）见 [docs/WHY.md](docs/WHY.md)。

## 它能做什么

| 能力 | 说明 |
|---|---|
| 直接演示四类内容 | HTML（含 JS / SVG / 动画）、Markdown（表格、代码高亮、mermaid）、视频、代码（演示时可点「运行」：Python / JS / TS / Shell / Swift / Go / Ruby），另支持图片 |
| 自动分页、改尺寸 | Markdown 用 `---` 分页，放不下自动续页；HTML 多个 `<section>` 逐个翻，长网页按屏高切页。画布有 16:9 / 4:3 / 9:16 / A4 等预设或自定义，改尺寸后自动重排 |
| 布局与风格 | 9 种内置布局 + 可视化自定义布局（CSS Grid）；Markdown 可用 `<!-- layout: two-col -->` 逐页指定布局。风格 = 明暗 × 8 套色卡 × 5 种字体 |
| 划线与评论 | 选中文字划线、框选区域（视频会记下时间点）、在评论区直接写整页评论；回复、解决、实时保存 |
| MCP | Agent 能读到每条批注的原文、位置和源文件，直接改页面、回复评论、按画布尺寸画新页面、截图自检、导出 PDF |
| ✦ 一键适配 | 按设定的尺寸和风格、按章节分页，把一份文档重排成**一个完整文件**的新文稿（v1）。Markdown 仍输出 Markdown，其它输出 HTML。Prompt 可以直接修改 |
| ✦ 让 Agent 处理评论 | 生成新版本（如 `报告-v2.html`），Agent 逐条修改并回复、解决评论；随时切回旧版本 |
| 演示 | 全屏放映、黑屏；演讲者视图默认关闭（线上会议共享屏幕不会露出），需要时再开 |
| 导出 PDF | 每屏一页、与画布同尺寸；可附带批注和评论汇总 |
| 页面管理 | 缩略图多选删除单屏或整页，评论位置自动跟随，⌘Z 撤销 |

![一键适配：换尺寸、换风格，不用重做](docs/images/adapt.png)

## 安装

从 [Releases](../../releases) 下载 `AgentSlide-*-arm64.dmg`，拖进「应用程序」。目前只提供 Apple 芯片版本。

应用没有经过 Apple 公证，第一次打开如果提示「已损坏」或「无法验证开发者」，在终端执行：

```bash
xattr -cr /Applications/AgentSlide.app
```

首次打开会询问能否访问「文稿」文件夹（文稿库在 `~/Documents/AgentSlide`），请允许。

也可以从源码运行，见下方「开发」。

## 接入你的 Agent

### 方式一：在应用里连接（推荐）

首页点 **「连接 Agent…」**。应用会检测本机已安装的 Agent（目前支持 Claude Code、Codex，以及自定义命令），然后：

1. 用该 Agent 自己的命令写入 MCP 配置（`claude mcp add` / `codex mcp add`）；
2. **在你的环境里真实跑一次**：无界面启动 Agent，调用 AgentSlide 的工具。跑不通会自动换一个模型重试，并显示失败原因（未登录、网络、模型不可用……）。

跑通的 Agent 会用于「一键适配」和「让 Agent 处理评论」。如果你是通过包装命令启动 Agent 的（例如公司内部的启动器），在「启动命令」里填完整命令即可，例如 `my-launcher claude`。

### 方式二：手动配置 MCP

```json
{
  "mcpServers": {
    "agentslide": {
      "command": "/Applications/AgentSlide.app/Contents/MacOS/AgentSlide",
      "args": ["/Applications/AgentSlide.app/Contents/Resources/app/mcp/server.js"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

用应用自带的运行时启动，不需要另装 Node。应用里「帮助 → 复制 MCP 配置」可以拿到与你安装位置一致的配置。

### MCP 工具

| 类别 | 工具 |
|---|---|
| 读取 | `list_decks` `get_app_state`（用户正在看哪一页）`get_deck` `read_slide` `get_canvas`（画布尺寸与绘制规范）`list_comments` |
| 编辑 | `create_deck` `update_deck` `add_slide` `update_slide` `patch_slide`（按片段替换）`delete_slide` `move_slide` `save_layout` |
| 批注 | `reply_comment` `resolve_comment` `add_comment` |
| 应用联动 | `screenshot_slide`（按画布尺寸截图自检）`export_pdf` `open_in_app` |
| 任务说明 | `get_adapt_brief` `get_revise_brief`，以及 MCP prompts `adapt_deck` `revise_from_comments` |

典型回路：`list_comments` → `patch_slide` / `update_slide` → `reply_comment(resolve=true)` → `screenshot_slide`。

## 数据与安全

- **原文件只读。** 打开的文件或文件夹会复制进 `~/Documents/AgentSlide/<文稿>/`，之后的编辑、删除、Agent 修改、版本都只改库里的副本。页面引用的同目录资源（脚本、图片）找不到时，从原目录只读加载。
- **全部在本地。** 文稿是普通文件：`deck.json`（结构与版本）、`slides/`（内容）、`comments.json`（批注）。应用本身不连任何服务器；只有你主动启动的 Agent 会访问它自己的模型服务。
- **应用设置**（选用的 Agent、启动命令、演讲者视图）存在 `~/Library/Application Support/AgentSlide/settings.json`，不会写进文稿。
- 自动任务里的 Agent 只被允许使用 AgentSlide 的工具和只读工具（Claude Code 禁用 Bash / Edit / Write；Codex 在只读沙箱中运行）。
- 代码页的「运行」会在本机执行代码，只运行你信任的内容。

## 开发

```bash
npm install          # 会自动把前端库拷到 vendor/
npm start            # 开发运行
npm run dist         # 打包 dist/mac-arm64/AgentSlide.app
codesign --force --deep -s - dist/mac-arm64/AgentSlide.app   # 本地 ad-hoc 签名
```

环境变量：`AGENTSLIDE_ROOT=/tmp/x` 指定文稿库目录（测试用）；`AGENTSLIDE_TEST_HIDDEN=1` 隐藏窗口运行（自动化测试用）。

| 路径 | 职责 |
|---|---|
| `main.js` | 窗口、IPC、文件监听、代码运行、演示、截图 / PDF、自动任务 |
| `lib/store.js` | 文稿、版本、评论的读写（应用与 MCP 共用） |
| `lib/server.js` | 本地内容服务；幻灯片 iframe 与应用界面不同源 |
| `lib/agents.js` | 检测 Agent、写 MCP 配置、无界面运行、解析输出、连接测试 |
| `lib/prompts.js` · `lib/styles.js` | 适配 / 改写的任务说明；色卡与字体 |
| `static/runtime.js` | 注入每一页：分页、批注、删屏、运行按钮 |
| `app/` | 界面 |
| `mcp/server.js` | MCP 服务（stdio） |

## License

[MIT](LICENSE)

---
name: qiguang-canvas
description: Use when the user wants an AI Agent to inspect, create, connect, auto-layout, or generate images/videos/audio/text on the local desktop「栖光画境」Infinite Canvas app via its built-in MCP or local HTTP interface.
---

# 栖光画境桌面版通用画布技能（MCP）

「栖光画境」桌面软件运行期间会在本机回环地址开启通用 MCP 接口（默认 `http://127.0.0.1:17371/mcp`，帮助文档 `http://127.0.0.1:17371/mcp/help`）。任何桌面 Agent 都可以直接连上来在画布上创作、连线和自动排版。

## 一、标准工作流（推荐顺序）

1. **先了解当前画布与选区**：
   - 用户说“看看这个画布 / 基于当前画布继续做” -> 先调用 `canvas_get_state`。
   - 用户说“把我刚才选中的图片 / 这几张卡片……” -> 先调用 `canvas_get_selection` 获取当前选中节点及其上下游连接关系。
   - 用户想新建或切换项目 -> 调用 `canvas_list_projects`、`canvas_create_project` 或 `canvas_open_project`。
2. **检查可用本地模型**：
   - 调用生成类工具前，先调用 `list_models` 读取软件中已启用的本地渠道及模型 ID（格式为 `渠道ID::模型名`）。
   - 如果返回 `ready: false`（尚未填写 API Key 或 Base URL），请明确提醒用户在「栖光画境 → 右上角设置 → 模型与渠道」填写，不要编造不存在的模型。
3. **导入电脑本地参考素材**：
   - 用户提供本地图片、视频或音频文件路径时，调用 `canvas_import_local_media` 传入 `filePath`，获取真实节点 ID 后再传给 `referenceNodeIds`。
4. **编排多节点工作流与自动排版**：
   - 创建多卡片分镜、连线或创作流水线时，优先一次调用 `canvas_create_workflow`（用 `fromKeys` 和 `edges` 描述依赖），软件内置「同级竖向排一列、下游向右推进、自动避让不重叠」排版引擎，无需手工逐个计算坐标。
   - 发现画布已有节点杂乱或用户要求“整理画布排版”时，调用 `canvas_auto_layout` 一键按连线拓扑分列对齐。
5. **发起生成与读取成品**：
   - 调用 `canvas_generate_image` / `canvas_generate_video` / `canvas_generate_audio` / `canvas_generate_text`（或通用 `canvas_generate`）。
   - 若希望等待异步出图/视频轮询结束，可传 `waitForCompletion: true`；或先提交后再用 `generation_get_status` 轮询节点状态。
   - 任务完成后，调用 `canvas_get_node_media` 将节点成品原件保存到本地文件夹并获取 `localFilePath`（图片还可直接带回图片内容供你查看和向用户展示）。

## 二、视频生成与「视频编辑」模式规范（重要）

调用 `canvas_generate_video` 或在 `canvas_create_workflow` 中创建视频节点前，**务必先查看 `list_models` 返回的 `videoCapabilities` 字段**：
- `videoCapabilities.modes`：当前模型可用模式（`frames` 首尾帧、`reference` 全能参考、`video_edit` 视频编辑）。
- `videoCapabilities.supportsVideoEdit`：为 `true` 时才可传 `videoMode: "video_edit"`，且必须通过 `referenceNodeIds` 传入至少一个视频节点。
- `videoCapabilities.resolutions` / `videoEditResolutions`：当前模型及编辑模式下实际支持的清晰度（例如 `480`、`720`、`1080`、`4k` 或 `adaptive`）。
- `videoCapabilities.supportsAdaptiveRatio`：为 `true` 时才可传 `aspectRatio: "adaptive"`；若 `videoEditLocksAdaptiveRatio` 为 `true`，使用 `video_edit` 模式时会自动锁定自适应比例。

**内置视频模型支持情况速查：**
- **支持「视频编辑 (`video_edit`)」**：`seedance2.5-A`（编辑仅 480p/720p，比例自适应）、`seedance2.5-flash-A`（编辑 480p/720p，不支持自适应比例）、`seedance2.0-A`（编辑仅 480p/720p，比例自适应）。
- **不支持「视频编辑」**：`seedance2.0-fast-A`、`seedance2.0-mini-A`、`happywan`、`happywan-nv`、`happywan-fixed-nv`（这些模型仅支持 `frames` / `reference`，且均不支持自适应比例；`happywan` 系列最高 1080p）。

## 三、排版与操作注意事项

- 不要重复创建相同节点；修改已有卡片文字/提示词请用 `canvas_update_nodes`。
- 建立参考生图或图生视频时，确保上游素材节点和生成节点之间存在连线（`referenceNodeIds` 或 `fromKeys` 会自动帮你连线并写入引用标记）。
- 所有生成请求均直接在用户本地「栖光画境」通过用户自己的渠道配置执行，不涉及任何云端登录或积分。

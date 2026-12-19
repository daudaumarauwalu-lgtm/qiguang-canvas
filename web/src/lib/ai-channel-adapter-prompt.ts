export const AI_CHANNEL_ADAPTER_PROMPT_TEMPLATE = `请帮我把下面提供的「第三方 AI 中转站接口文档」，自动转换成「栖光画境」无限画布桌面软件可直接导入的 JSON 配置单。

========================
一、必须严格遵守的规则
========================
1. 渠道 ID（channels[].id）请生成唯一的英文小写短横线标识（例如 "third-party-demo"），**严禁使用 "qiguang-official"**，也**严禁设置 "builtIn": true**。
2. 所有密钥必须留空：渠道里的 "apiKey" 必须写 ""；如果模板请求头里需要认证令牌，只能写 "Authorization": "Bearer {{apiKey}}" 或留空 ""，绝对不要编造或硬编码真实密钥。
3. **绝对不要输出 "script" 字段**：只输出纯 JSON 渠道、模型配置与 template 转换规则。
4. 尽量覆盖文档中提到的图片、视频、音频、对话模型，把中转站接口请求体与画布变量完美转换对齐：
   - 如果接口完全兼容 OpenAI 标准（/v1/chat/completions、/v1/images/generations、/v1/audio/speech 等），直接把协议设为 "openai" 即可，不需要写多余 template。
   - 如果接口使用 Google Gemini 原生格式，把协议设为 "gemini"。
   - 如果接口使用 Midjourney-proxy 异步协议（/mj/submit/imagine），把协议设为 "midjourney"。
   - 如果接口请求路径、请求体字段、或异步提交+轮询返回结构与标准 OpenAI 不同（特别是视频生成、非标生图等），把模型的 "protocol" 设为 "custom"，并编写完整的 "template" 进行字段转换。
5. 默认勾选规则：如果文档里只有少量核心模型（10 个以内），可以把模型 "selected" 设为 true；如果模型很多，请设为 false，方便用户在设置页手动勾选。
6. 输出格式与文件生成要求：
   - 如果你（Agent / AI 工具）具备生成或保存文件的能力，请直接为用户**生成一个 \`.json\` 文件**（例如 \`<中转站名称>-栖光画布配置单.json\`），方便用户在软件里点「导入配置单 (JSON)」直接导入；**同时**在回复正文里也用**单个** \`\`\`json ... \`\`\` 代码块输出完整、合法的 JSON 配置单（不要写注释，不要留尾随逗号），方便用户直接「粘贴文本导入」。
   - 如果你发现用户提供的文档链接打不开或需要登录权限，请直接提醒用户：**先在浏览器里登录该文档网址**后重试，或者把文档正文直接复制粘贴给你。
   - 如果文档中有某些接口/模型依赖本模板引擎暂不支持的能力（例如：必须使用 multipart/form-data 上传二进制文件、需要传入参考视频/参考音频文件、需要自定义请求签名、或必须把比例拆分成独立数字字段 width/height），**不要硬编不存在的语法**，请在 JSON 代码块之后用简洁的中文单独列出哪些模型或参数无法自动适配及原因。

========================
二、栖光画境配置单结构规范
========================
最外层格式：
{
  "schemaVersion": 1,
  "name": "中转站名称配置单",
  "channels": [
    {
      "id": "third-party-demo",
      "name": "中转站显示名称",
      "baseUrl": "https://你的中转站域名",
      "apiKey": "",
      "apiFormat": "openai",
      "timeoutMs": 120000,
      "headers": {},
      "models": [ ... ]
    }
  ]
}

每个模型（models[]）字段说明：
- "name": 发给中转站接口的真实模型调用名（必填，如 "gpt-image-1"、"kling-v2"）
- "displayName": 界面展示名（可选）
- "capability": 必须是 "image" | "video" | "audio" | "text" 之一
- "protocol": 必须是 "openai" | "gemini" | "midjourney" | "custom" 之一
- "selected": true 或 false
- "description": 简短中文说明（可选）
- "videoCapabilities": 仅当 capability 为 "video" 且需要自定义视频能力时填写（可选），结构如下：
  {
    "modes": ["frames", "reference", "video_edit"], // 允许的模式；只有支持视频编辑的模型才包含 "video_edit"
    "supportsVideoEdit": true,                      // 是否显示「视频编辑」模式
    "resolutions": ["480", "720", "1080", "4k"],    // 常规支持的分辨率档位
    "videoEditResolutions": ["480", "720"],         // 视频编辑模式允许的分辨率档位
    "supportsAdaptiveRatio": true,                  // 比例选择器是否显示「自适应」
    "videoEditLocksAdaptiveRatio": true,            // 进入视频编辑模式时是否锁定比例为「adaptive」
    "videoEditLocksAdaptiveResolution": false,      // 进入视频编辑模式时是否锁定分辨率为「adaptive」
    "supportsAudio": true                           // 是否显示音频（有声/无声）开关
  }
- "template": 仅当 protocol 为 "custom" 时填写，结构如下：
  {
    "mode": "sync" | "async",
    "submit": {
      "method": "POST" | "GET",
      "url": "/v1/xxx",
      "headers": { "Authorization": "Bearer {{apiKey}}" },
      "body": { ... },
      "omitEmptyFields": ["可选字段名"]
    },
    "extract": {
      "resultUrlsPath": ["data[].url", "url"],
      "base64Path": ["data[].b64_json"],
      "textPath": ["choices[0].message.content"],
      "taskIdPath": ["data.task_id", "task_id", "id"],
      "errorPath": ["error.message", "message", "msg"]
    },
    "poll": {
      "method": "GET" | "POST",
      "url": "/v1/tasks/{{taskId}}",
      "headers": { "Authorization": "Bearer {{apiKey}}" },
      "body": {},
      "intervalMs": 3000,
      "timeoutMs": 600000,
      "statusPath": ["data.status", "status"],
      "successValues": ["succeeded", "succeed", "completed", "success", "done", "finished"],
      "failedValues": ["failed", "fail", "error", "cancelled", "canceled", "rejected"],
      "resultUrlPath": ["data.task_result.videos[0].url", "data.video_url", "video_url", "output.url"],
      "errorPath": ["data.fail_reason", "fail_reason", "error.message", "message"]
    }
  }

========================
三、画布内置变量与取值路径说明
========================
1. 请求体与 URL 中可直接使用的占位符：
   - "{{prompt}}": 用户输入的提示词（字符串）
   - "{{model}}": 当前模型的 name（字符串）
   - "{{apiKey}}": 用户在画布填写的 API Key（字符串）
   - "{{baseUrl}}": 渠道配置的 baseUrl（字符串）
   - "{{size}}": 像素尺寸，如 "1024x1024"、"1280x720"（字符串）
   - "{{ratio}}" / "{{aspectRatio}}": 画面比例，如 "16:9"、"1:1" 或 "adaptive"（自适应，字符串）
   - "{{quality}}": 画质档位，如 "auto"、"low"、"medium"、"high"（字符串）
   - "{{count}}": 生图张数（当字段值写为完整的 "{{count}}" 时，会自动保持为数字类型）
   - "{{seconds}}": 视频时长秒数（当字段值写为完整的 "{{seconds}}" 时，会自动保持为数字类型）
   - "{{resolution}}": 视频分辨率字符串，如 "720p"（若视频编辑锁定自适应则为 "adaptive"）
   - "{{videoMode}}": 视频生成模式，"frames"（首尾帧）| "reference"（全能参考）| "video_edit"（视频编辑）
   - "{{generateAudio}}": 是否生成视频音频（当字段值写为完整的 "{{generateAudio}}" 时，保持布尔类型 true/false；适用于 Seedance / 即梦 / 通用 OpenAI 视频 / 海螺等）
   - "{{audio}}" / "{{enableAudio}}" / "{{withAudio}}": 同上布尔开关别名（适用于万相 Wan / Vidu 等使用 audio / enable_audio / with_audio 字段的接口）
   - "{{sound}}" / "{{soundOnOff}}": 字符串枚举 "on" 或 "off"（适用于可灵 Kling 等使用 sound: "on"/"off" 的接口）
   - "{{watermark}}": 是否带水印（当字段值写为完整的 "{{watermark}}" 时，保持布尔类型）
   - "{{images}}": 参考图数组，元素为 data URL 或公网 URL（写为完整的 "{{images}}" 时保持数组类型）
   - "{{firstImage}}": 第一张参考图（无参考图时为空字符串 ""）
   - "{{secondImage}}": 第二张参考图（无第二张参考图时为空字符串 ""）
   - "{{firstImageBase64}}": 第一张参考图的纯 Base64 字符串（不含 data: 前缀；无图时为空字符串 ""）
   - "{{messages}}": 对话消息数组（写为完整的 "{{messages}}" 时保持数组类型）
   - "{{systemPrompt}}": 系统提示词（字符串）
   - "{{taskId}}": 仅异步轮询阶段（poll）可用，自动填入 submit 阶段提取到的任务编号
2. 空值自动剔除：把非必填字段名放进 submit.omitEmptyFields 数组里（例如 ["image_url", "first_frame_image"]），当对应占位符解析结果为空字符串、null 或空数组 [] 时，软件会自动删掉该字段，避免中转站报错。
3. 返回值路径写法：支持点号与数组下标，如 "data.task_result.videos[0].url"、"data[].url"；可写字符串或按优先级排序的字符串数组。

========================
四、完整示例（仅供参考格式）
========================
\`\`\`json
{
  "schemaVersion": 1,
  "name": "示例第三方中转站",
  "channels": [
    {
      "id": "third-party-demo",
      "name": "示例第三方中转站",
      "baseUrl": "https://api.example.com",
      "apiKey": "",
      "apiFormat": "openai",
      "timeoutMs": 120000,
      "models": [
        {
          "name": "gpt-image-1",
          "displayName": "GPT 生图",
          "capability": "image",
          "protocol": "openai",
          "selected": true
        },
        {
          "name": "demo-video-v1",
          "displayName": "示例异步视频模型",
          "capability": "video",
          "protocol": "custom",
          "selected": true,
          "template": {
            "mode": "async",
            "submit": {
              "method": "POST",
              "url": "/v1/videos/generations",
              "body": {
                "model": "{{model}}",
                "prompt": "{{prompt}}",
                "duration": "{{seconds}}",
                "aspect_ratio": "{{ratio}}",
                "generate_audio": "{{generateAudio}}",
                "image_url": "{{firstImage}}"
              },
              "omitEmptyFields": ["image_url"]
            },
            "extract": {
              "taskIdPath": ["data.task_id", "task_id", "id"],
              "errorPath": ["error.message", "message", "msg"]
            },
            "poll": {
              "method": "GET",
              "url": "/v1/tasks/{{taskId}}",
              "intervalMs": 3000,
              "timeoutMs": 600000,
              "statusPath": ["data.status", "status"],
              "successValues": ["succeeded", "completed", "success"],
              "failedValues": ["failed", "error"],
              "resultUrlPath": ["data.video_url", "video_url", "output.url"],
              "errorPath": ["fail_reason", "error.message", "message"]
            }
          }
        }
      ]
    }
  ]
}
\`\`\`

========================
五、请读取以下文档并开始生成配置单
========================
【请填写你的第三方中转站文档链接】（注意：如果文档需要登录才能看，请先在浏览器里登录该文档网址）：
【如果 AI 仍打不开链接，也可直接把文档文字粘贴在这里】：
`;

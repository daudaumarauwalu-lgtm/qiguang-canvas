export type QiguangAgentPlatform = "windows" | "macos";

// Keep detailed setup on the service's public guide, shared across clients.
export function buildQiguangMcpHandoff(origin: string) {
    return [
        "请替我接入栖光画境远程 MCP，并检查是否可以查询模型。",
        `MCP 地址：${origin}/mcp`,
        `请先读取公开接入说明：${origin}/mcp/help，再根据当前客户端能力检查已有连接、完成配置并发起授权。`,
        "能自动完成的步骤请直接完成；需要我登录或确认授权时打开对应页面。没有配置能力时说明具体限制和必要操作，不要把 MCP 地址当作操作页面，也不要自动改用栖光 CLI。",
        "最后调用 list_models 验证，未查询成功不要宣称已连接。本次只接入和查询，不创建生成任务、不扣积分，不输出凭据。",
    ].join("\n");
}

export function buildQiguangInstallCommands(origin: string) {
    const safeOrigin = origin.replace(/\/$/, "");
    return {
        windows: `irm '${safeOrigin}/api/cli/install.ps1' | iex`,
        macos: `curl -fsSL '${safeOrigin}/api/cli/install.sh' | sh`,
    };
}

export function buildQiguangAgentHandoff(platform: QiguangAgentPlatform, installCommand: string) {
    const platformName = platform === "windows" ? "Windows" : "macOS";
    const absoluteCommand = platform === "windows" ? "$env:LOCALAPPDATA\\QiguangCli\\bin\\qiguang.cmd" : "$HOME/.local/bin/qiguang";
    return [
        `请替我完成栖光画境 CLI 的首次接入。当前是 ${platformName} 电脑；你可以操作当前电脑的终端，请连续执行到确认可用，不要只完成安装就停止。`,
        "",
        "1. 运行下面的安装命令：",
        installCommand,
        "",
        `2. 安装完成后，优先使用安装器最后输出的绝对命令路径；如果没有看到，就使用 ${absoluteCommand}。`,
        "3. 用该命令依次运行 doctor --json 和 auth status --json。",
        "4. 如果尚未授权，创建一个本次专用的临时文件路径，在长时间运行的终端进程中执行 auth login --device --manual --auth-url-file <临时文件路径>，并保持该进程等待授权。",
        "5. 启动登录后立即同时观察临时授权文件和登录进程。临时文件一出现就私下读取其中的链接，并用用户可见的外部系统浏览器打开；不要使用只有 Agent 自己能看到的隐藏浏览器。此时只让我在网页确认，不要让我复制或运行任何终端命令。",
        "6. 网页确认后继续等待 CLI 完成；只有在授权页已经打开且登录进程得到最终结果后，才删除临时授权文件，再重新运行 doctor --json 和 auth status --json。只有当 doctor 返回 ready: true 且 auth status 返回 authorized: true，再运行 models list --type image --json 实际验证模型查询成功，才能告诉我“栖光画境 CLI 已可以调用”。空列表要说明当前没有可用图片模型；查询失败不能宣称已就绪。",
        "7. 如果失败，不要反复重新安装、重复发起授权或新建生成任务。保留当前安装，根据 JSON 检查结果定位，并只告诉我当前唯一需要处理的问题。未经我明确要求，不要调用付费生成模型，不要创建生成任务，也不要打印令牌、设备密钥、浏览器 Cookie 或带临时参数的授权链接。",
    ].join("\n");
}

import type { AgentExecutionMode } from "@/types/desktop";

const MUTATING_TOOLS = new Set([
    "canvas_create_project",
    "canvas_open_project",
    "canvas_import_local_media",
    "canvas_create_text_nodes",
    "canvas_create_workflow",
    "canvas_connect_nodes",
    "canvas_disconnect_nodes",
    "canvas_update_nodes",
    "canvas_delete_nodes",
    "canvas_auto_layout",
    "canvas_generate",
    "canvas_generate_image",
    "canvas_generate_video",
    "canvas_generate_audio",
    "canvas_generate_text",
    "canvas_get_node_media",
    "canvas_apply_ops",
]);

const GENERATION_TOOLS = new Set([
    "canvas_generate",
    "canvas_generate_image",
    "canvas_generate_video",
    "canvas_generate_audio",
    "canvas_generate_text",
]);

export function isToolRequiringConfirmationSummary(
    name: string,
    args: Record<string, unknown>,
    mode: AgentExecutionMode,
): { required: boolean; message: string } {
    if (mode === "auto") return { required: false, message: "" };
    if (mode === "confirm_generation") {
        const isGen =
            GENERATION_TOOLS.has(name) ||
            (name === "canvas_create_workflow" && Array.isArray(args?.nodes) && args.nodes.some((n) => Boolean((n as { autoRun?: boolean })?.autoRun))) ||
            (name === "canvas_apply_ops" && Array.isArray(args?.ops) && args.ops.some((op) => (op as { type?: string })?.type === "run_generation"));
        if (!isGen) return { required: false, message: "" };
        return {
            required: true,
            message: `外部 AI Agent 请求调用本地模型执行生成（工具：${name}），是否允许本次生成？`,
        };
    }
    if (mode === "confirm_all_writes" && MUTATING_TOOLS.has(name)) {
        return {
            required: true,
            message: `外部 AI Agent 请求修改当前画布内容（工具：${name}），是否允许执行？`,
        };
    }
    return { required: false, message: "" };
}

import type { CanvasAgentOp, CanvasBuiltinNodeType, CanvasNodeDefinition } from "./types";

const imageNode: CanvasBuiltinNodeType = "image";
// @ts-expect-error Generation Config is no longer a built-in node type.
const removedConfigNode: CanvasBuiltinNodeType = "config";
const generationOp: CanvasAgentOp = { type: "run_generation", nodeId: "node-1", mode: "image" };
const panoramaPanel: CanvasNodeDefinition["useBuiltinPanel"] = { mode: "image", writeBackToSelf: true };

void imageNode;
void removedConfigNode;
void generationOp;
void panoramaPanel;

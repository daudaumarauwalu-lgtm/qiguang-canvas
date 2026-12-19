import { recordDurableOutput, type DurableGenerationOutput } from "@/services/generation-history-producers";
import { nanoid } from "nanoid";

/** Record a generated/imported canvas media output into local generation history. */
export function recordCanvasMediaOutput(output: DurableGenerationOutput): { id: string } {
    const id = output.id || nanoid();
    void recordDurableOutput({ ...output, id });
    return { id };
}

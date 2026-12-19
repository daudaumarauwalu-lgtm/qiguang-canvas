import { Cpu } from "lucide-react";

import { cn } from "@/lib/utils";

export type ModelIconSpec = {
    src: string;
    invertInDark: boolean;
};

type ResolveIconInput = {
    modelName?: string;
    ownerBy?: string;
    vendorIcon?: string;
};

function matchBrandToken(rawToken: string): ModelIconSpec | null {
    const token = rawToken.trim().toLowerCase();
    if (!token) return null;

    if (token.includes("midjourney") || /(?:^|[-_/\s@])mj(?:[-_/\s@]|$)/.test(token) || token.includes("niji")) {
        return { src: "/icons/midjourney.svg", invertInDark: true };
    }
    if (token.includes("bytedance") || token.includes("即梦") || token.includes("seedance") || token.includes("seed-audio") || token.includes("jimeng")) {
        return { src: "/icons/bytedance.svg", invertInDark: true };
    }
    if (token.includes("doubao") || token.includes("豆包") || token.includes("seedream")) {
        return { src: "/icons/doubao.svg", invertInDark: true };
    }
    if (token.includes("qwen") || token.includes("万相") || token.includes("通义") || token.includes("happywan") || token.includes("wanx")) {
        return { src: "/icons/qwen.svg", invertInDark: true };
    }
    if (token.includes("google") || token.includes("gemini") || token.includes("imagen") || token.includes("veo")) {
        return { src: "/icons/google.svg", invertInDark: false };
    }
    if (token.includes("openai") || token.includes("gpt") || token.includes("sora") || token.includes("dall-e") || token.includes("dalle")) {
        return { src: "/icons/openai.svg", invertInDark: true };
    }
    if (token.includes("claude") || token.includes("anthropic")) {
        return { src: "/icons/claude.svg", invertInDark: false };
    }
    if (token.includes("deepseek")) {
        return { src: "/icons/deepseek.svg", invertInDark: false };
    }
    if (token.includes("glm") || token.includes("zhipu") || token.includes("智谱")) {
        return { src: "/icons/glm.svg", invertInDark: false };
    }
    if (token.includes("grok") || token.includes("xai")) {
        return { src: "/icons/grok.svg", invertInDark: true };
    }
    if (token.includes("kling") || token.includes("可灵")) {
        return { src: "/icons/kling.svg", invertInDark: true };
    }
    if (token.includes("vidu")) {
        return { src: "/icons/vidu.svg", invertInDark: true };
    }
    if (token.includes("suno")) {
        return { src: "/icons/suno.svg", invertInDark: true };
    }
    if (token.includes("flux")) {
        return { src: "/icons/flux.svg", invertInDark: true };
    }

    return null;
}

export function resolveModelIconSpec({ modelName = "", ownerBy = "", vendorIcon = "" }: ResolveIconInput): ModelIconSpec | null {
    return matchBrandToken(vendorIcon) || matchBrandToken(ownerBy) || matchBrandToken(modelName);
}

export function ModelBrandIcon({
    modelName,
    ownerBy,
    vendorIcon,
    className,
}: ResolveIconInput & { className?: string }) {
    const spec = resolveModelIconSpec({ modelName, ownerBy, vendorIcon });
    if (!spec) {
        return <Cpu className={cn("size-4 shrink-0 opacity-70", className)} />;
    }
    return (
        <img
            src={spec.src}
            alt=""
            className={cn("size-4 shrink-0 object-contain", spec.invertInDark && "dark:invert", className)}
        />
    );
}

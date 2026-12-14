// Match the existing backend's client avatar contract. The server compresses again to 128px.
const AVATAR_SIDE = 192;
const AVATAR_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export async function compressAccountAvatar(file: File): Promise<string> {
    if (!AVATAR_TYPES.has(file.type)) throw new Error("请选择 JPG、PNG、GIF 或 WebP 图片");
    const objectUrl = URL.createObjectURL(file);
    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const element = new Image();
            element.onload = () => resolve(element);
            element.onerror = () => reject(new Error("图片无法读取，请重新选择"));
            element.src = objectUrl;
        });
        const sourceSide = Math.min(image.naturalWidth, image.naturalHeight);
        if (!sourceSide) throw new Error("图片无法读取，请重新选择");
        const canvas = document.createElement("canvas");
        canvas.width = AVATAR_SIDE;
        canvas.height = AVATAR_SIDE;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("当前浏览器无法处理头像，请刷新重试");
        context.drawImage(image, (image.naturalWidth - sourceSide) / 2, (image.naturalHeight - sourceSide) / 2, sourceSide, sourceSide, 0, 0, AVATAR_SIDE, AVATAR_SIDE);
        return canvas.toDataURL("image/webp", 0.74);
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

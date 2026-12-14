export type Qualifications = {
    businessLicense: { imageUrl: string };
    icp: { text: string; url: string };
    publicSecurity: { text: string; url: string };
};

export async function readQualifications(signal: AbortSignal): Promise<Qualifications> {
    const response = await fetch("/api/qualifications", { signal, cache: "no-store" });
    if (!response.ok) throw new Error("资质信息读取失败，请重试");
    const { settings } = await response.json();
    const result = {} as Qualifications;
    const imageUrl = settings?.businessLicense?.imageUrl ?? "";
    if (typeof imageUrl !== "string" || (imageUrl && !/^\/generated\/business-license-\d+-[0-9a-f-]{36}\.png$/.test(imageUrl))) throw new Error("营业执照图片地址无效");
    result.businessLicense = { imageUrl };
    for (const key of ["icp", "publicSecurity"] as const) {
        const entry = settings?.[key];
        if (!entry || typeof entry.text !== "string" || typeof entry.url !== "string") throw new Error("资质信息格式不正确，请稍后重试");
        if (Boolean(entry.text) !== Boolean(entry.url)) throw new Error("资质信息不完整，请稍后重试");
        if (entry.url) {
            const url = new URL(entry.url);
            if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("资质查询网址无效");
        }
        result[key] = { text: entry.text, url: entry.url };
    }
    return result;
}

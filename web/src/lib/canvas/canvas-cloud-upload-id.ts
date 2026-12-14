/** Upload aliases retain their original identity across retries and old clients.
 * The wire limit includes the seven-character `upload:` prefix. */
export function isCanvasCloudUploadId(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._~-]{0,120}$/u.test(value);
}

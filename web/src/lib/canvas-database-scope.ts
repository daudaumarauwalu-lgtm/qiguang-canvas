// A recovery tab behaves like a second device. Only a confirmed session may open its database.
const tabKey = "infinite-canvas:cloud-workspace-owner";
const preferredKey = "infinite-canvas:cloud-workspace-preferred-owner";
let owner: string | undefined;

export function canvasDatabaseName() {
    return owner ? "infinite-canvas-cloud-" + encodeURIComponent(owner) : "infinite-canvas";
}

export function cloudWorkspaceOwner() { return owner; }

export function requestedCloudWorkspace() {
    try { return window.sessionStorage.getItem(tabKey) || window.localStorage.getItem(preferredKey); } catch { return null; }
}

const usedKey = (userId: string) => tabKey + ":" + userId;

export function hasCloudWorkspace(userId: string) {
    try { return window.localStorage.getItem(usedKey(userId)) === "1"; } catch { return false; }
}

export function rememberCloudWorkspace(userId: string) {
    window.localStorage.setItem(usedKey(userId), "1");
    window.localStorage.setItem(preferredKey, userId);
    window.sessionStorage.setItem(tabKey, userId);
    window.location.assign("/canvas");
}

export function leaveCloudWorkspace() {
    window.sessionStorage.removeItem(tabKey);
    window.localStorage.removeItem(preferredKey);
    window.location.replace("/canvas");
}

export function selectCloudWorkspace(requested: string, authenticated: string) {
    if (requested !== authenticated) throw new Error("云端工作区账号已变化");
    owner = authenticated;
}

import { App } from "antd";
import copy from "copy-to-clipboard";
import { useTranslation } from "react-i18next";

export function useCopyText() {
    const { message } = App.useApp();
    const { t } = useTranslation();

    return async (value: string, successText = t("common.copied")) => {
        let copied = false;
        try { copied = await copy(value); } catch { /* Clipboard access can be rejected by the browser. */ }
        if (copied) message.success(successText);
        else message.warning("复制失败，请选择文字后手动复制");
        return copied;
    };
}

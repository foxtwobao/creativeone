import { App } from "antd";
import copy from "copy-to-clipboard";
import { useTranslation } from "react-i18next";

export function useCopyText() {
    const { message } = App.useApp();
    const { t } = useTranslation();

    return (value: string, successText = t("common.copied")) => {
        void copy(value).then(ok => ok ? message.success(successText) : message.error("复制失败，请检查剪贴板权限"))
            .catch(() => message.error("复制失败，请检查剪贴板权限"));
    };
}

// Document-level layers shared by desktop and mobile. Node-internal badges use
// their own local order; editors must leave the transformed canvas context.
export const APP_LAYERS = {
    decorationBelow: 10,
    canvas: 20,
    decorationAbove: 30,
    connections: 40,
    navigation: 45,
    chrome: 100,
    sidebar: 120,
    editor: 200,
    selection: 210,
    focusedEditor: 220,
    history: 300,
    contextMenu: 400,
    popup: 600,
    modal: 1000,
    modalPopup: 1200,
    effects: 2000,
} as const;

export function appPopupLayer(anchor?: Element | null) {
    return anchor?.closest('[role="dialog"], .ant-modal') ? APP_LAYERS.modalPopup : APP_LAYERS.popup;
}

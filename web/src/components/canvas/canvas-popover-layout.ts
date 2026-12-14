import { appPopupLayer } from "@/lib/app-layers";

type Placement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight" | undefined;

export function canvasPopoverLayout(buttonRect: DOMRect, placement: Placement, preferredWidth = 356, anchor?: Element | null, contentHeight?: number) {
    const visual = window.visualViewport;
    const viewportLeft = visual?.offsetLeft || 0;
    const viewportTop = visual?.offsetTop || 0;
    const viewportWidth = visual?.width || window.innerWidth;
    const viewportHeight = visual?.height || window.innerHeight;
    const margin = 12;
    const gap = 8;
    const width = Math.min(preferredWidth, Math.max(0, viewportWidth - margin * 2));
    const alignRight = placement?.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const requestedLeft = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const left = Math.max(viewportLeft + margin, Math.min(viewportLeft + viewportWidth - margin - width, requestedLeft));
    const above = buttonRect.top - viewportTop - gap - margin;
    const below = viewportTop + viewportHeight - buttonRect.bottom - gap - margin;
    const requestedTop = placement?.startsWith("top");
    const fitsPreferred = requestedTop ? above : below;
    const opensAbove = contentHeight !== undefined
        ? (fitsPreferred >= contentHeight ? Boolean(requestedTop) : above >= below)
        : requestedTop ? above >= 160 || above >= below : below < 160 && above > below;
    const maxHeight = Math.max(0, opensAbove ? above : below);

    return opensAbove
        // `bottom` is relative to the layout viewport. The visual viewport can
        // shrink above the software keyboard, so its bottom edge must not be
        // used as the CSS containing block here.
        ? { position: "fixed" as const, zIndex: appPopupLayer(anchor), width, left, bottom: window.innerHeight - buttonRect.top + gap, maxHeight }
        : { position: "fixed" as const, zIndex: appPopupLayer(anchor), width, left, top: buttonRect.bottom + gap, maxHeight };
}

export const canvasReferencePreviewPopoverStyles = {
    container: { padding: 0, lineHeight: 0, background: "transparent" },
};

// Shared by the uploaded-reference bar and inline prompt tokens. Keep the preview itself free of a frame.
export function CanvasReferenceImagePreview({ url, alt }: { url: string; alt: string }) {
    return <img src={url} alt={alt} className="block max-h-52 w-72 object-contain" />;
}

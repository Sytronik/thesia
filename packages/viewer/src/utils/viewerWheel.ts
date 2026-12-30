type ViewerWheelAction =
  { kind: "timeZoom" | "heightZoom"; factor: number } | { kind: "timePan"; pixels: number };

export function getViewerWheelAction(
  event: Pick<WheelEvent, "altKey" | "ctrlKey" | "shiftKey" | "deltaX" | "deltaY">,
  isApple: boolean,
): ViewerWheelAction | undefined {
  const { altKey, ctrlKey, shiftKey, deltaX, deltaY } = event;
  if (isApple && ctrlKey) {
    return shiftKey
      ? { kind: "heightZoom", factor: 1 - (6 * deltaY) / 1000 }
      : { kind: "timeZoom", factor: 1 - (12 * deltaY) / 1000 };
  }

  const horizontalDelta = Math.abs(deltaX) > Math.abs(deltaY);
  // macOS already maps Shift+wheel to deltaX. Preserve the reported trackpad axis too.
  const horizontal = isApple ? horizontalDelta : horizontalDelta !== shiftKey;
  const delta = horizontalDelta ? deltaX : deltaY;
  if (isApple ? altKey : ctrlKey) {
    return {
      kind: horizontal ? "timeZoom" : "heightZoom",
      factor: 1 + (isApple ? delta : -delta) / 1000,
    };
  }
  if (horizontal) return { kind: "timePan", pixels: delta / 2 };
}

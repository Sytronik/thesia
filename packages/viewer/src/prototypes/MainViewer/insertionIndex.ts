export function getInsertionIdx(
  trackIds: number[],
  clientY: number,
  bounds: (id: number) => Pick<DOMRect, "y" | "height"> | null | undefined,
) {
  const trackIdx = trackIds.findIndex((id) => {
    const rect = bounds(id);
    if (!rect || clientY >= rect.y + rect.height / 2) return false;
    return true;
  });
  return trackIdx === -1 ? trackIds.length : trackIdx;
}

export function insertionIndex(
  trackIds: number[],
  clientY: number,
  bounds: (id: number) => Pick<DOMRect, "y" | "height"> | null | undefined,
) {
  const index = trackIds.findIndex((id) => {
    const rect = bounds(id);
    if (!rect || clientY >= rect.y + rect.height / 2) return false;
    return true;
  });
  return index === -1 ? trackIds.length : index;
}

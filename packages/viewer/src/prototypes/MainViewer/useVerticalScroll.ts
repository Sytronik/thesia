import { useLayoutEffect, useEffect, useRef, type RefObject } from "react";
import useEvent from "react-use-event-hook";

export function useVerticalScroll(
  splitViewElem: RefObject<SplitViewHandleElement | null>,
  setHeight: (height: number) => void,
) {
  const pendingScrollTopRef = useRef<number | null>(null);
  const pendingHeightRef = useRef<number | null>(null);
  const logicalScrollTopRef = useRef<number | null>(null);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const scrollCorrectionRequestRef = useRef<number | null>(null);
  const scrollCorrectionFrameRef = useRef(0);
  const updateHeightAndScrollTop = useEvent(
    (baseHeight: number, newHeight: number, newScrollTop: number) => {
      if (newHeight === baseHeight) return;
      if (scrollCorrectionRequestRef.current !== null) {
        cancelAnimationFrame(scrollCorrectionRequestRef.current);
        scrollCorrectionRequestRef.current = null;
      }
      logicalScrollTopRef.current = newScrollTop;
      programmaticScrollTargetRef.current = newScrollTop;
      pendingHeightRef.current = newHeight;
      pendingScrollTopRef.current = newScrollTop;
      setHeight(newHeight);
    },
  );
  const getPendingNativeScrollTop = useEvent(() => {
    if (pendingScrollTopRef.current !== null) return pendingScrollTopRef.current;
    if (logicalScrollTopRef.current !== null) return logicalScrollTopRef.current;
    return splitViewElem.current?.scrollTop() ?? 0;
  });
  const applyVerticalZoomScrollTop = useEvent((targetScrollTop: number) => {
    logicalScrollTopRef.current = targetScrollTop;
    programmaticScrollTargetRef.current = targetScrollTop;
    splitViewElem.current?.scrollTo({ top: targetScrollTop });
    return splitViewElem.current?.scrollTop() ?? 0;
  });
  const recordScroll = useEvent((actualScrollTop: number) => {
    const programmaticTarget = programmaticScrollTargetRef.current;
    if (programmaticTarget !== null && Math.abs(programmaticTarget - actualScrollTop) <= 1) {
      logicalScrollTopRef.current = programmaticTarget;
      return;
    }
    programmaticScrollTargetRef.current = null;
    logicalScrollTopRef.current = actualScrollTop;
  });
  return {
    pendingHeightRef,
    pendingScrollTopRef,
    scrollCorrectionRequestRef,
    scrollCorrectionFrameRef,
    getPendingNativeScrollTop,
    updateHeightAndScrollTop,
    applyVerticalZoomScrollTop,
    recordScroll,
  };
}

export function useScrollCorrection(
  height: number,
  {
    pendingScrollTopRef,
    pendingHeightRef,
    scrollCorrectionRequestRef,
    scrollCorrectionFrameRef,
    applyVerticalZoomScrollTop,
  }: ReturnType<typeof useVerticalScroll>,
) {
  const scheduleVerticalZoomScrollCorrection = useEvent((targetScrollTop: number) => {
    if (scrollCorrectionRequestRef.current !== null) {
      cancelAnimationFrame(scrollCorrectionRequestRef.current);
    }
    scrollCorrectionFrameRef.current = 0;
    const correct = () => {
      scrollCorrectionRequestRef.current = null;
      const actualScrollTop = applyVerticalZoomScrollTop(targetScrollTop);
      if (Math.abs(targetScrollTop - actualScrollTop) <= 0.5) return;
      scrollCorrectionFrameRef.current += 1;
      if (scrollCorrectionFrameRef.current >= 3) return;
      scrollCorrectionRequestRef.current = requestAnimationFrame(correct);
    };
    scrollCorrectionRequestRef.current = requestAnimationFrame(correct);
  });
  useLayoutEffect(() => {
    const nextScrollTop = pendingScrollTopRef.current;
    if (nextScrollTop === null) return;
    pendingScrollTopRef.current = null;
    pendingHeightRef.current = null;
    applyVerticalZoomScrollTop(nextScrollTop);
    scheduleVerticalZoomScrollCorrection(nextScrollTop);
  }, [
    applyVerticalZoomScrollTop,
    height,
    scheduleVerticalZoomScrollCorrection,
    pendingHeightRef,
    pendingScrollTopRef,
  ]);
  useEffect(
    () => () => {
      if (scrollCorrectionRequestRef.current !== null) {
        cancelAnimationFrame(scrollCorrectionRequestRef.current);
      }
    },
    [scrollCorrectionRequestRef],
  );
}

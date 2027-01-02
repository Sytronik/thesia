import { channelKey } from "../../modules/renderMetadata";
import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { Identifier, XYCoord } from "dnd-core";
import { DragSourceMonitor, useDrag, useDrop } from "react-dnd";
import styles from "./TrackInfo.module.scss";
import { CHANNEL, VERTICAL_AXIS_PADDING } from "@thesia/viewer/prototypes/constants/tracks";
import DndItemTypes from "../constants/DndItemTypes";
import TrackSummary from "./TrackSummary";

type TrackInfoProps = {
  id: number;
  fetchData: (id: number) => Promise<TrackSummaryData>;
  showTrackContextMenu?: () => void;
  trackIdx: number;
  trackChannels: TrackChannels;
  selectedTrackIds: number[];
  channelHeight: number;
  imgHeight: number;
  isSelected: boolean;
  commonNormalize: NormalizeTarget;
  commonGuardClipping: GuardClippingMode;
  selectTrack: (e: React.MouseEvent | null, id: number) => number[];
  hideImage: (id: number) => void;
  hideTracks: (dragId: number, ids: number[]) => number;
  onDnd: (dragIdx: number, hoverIdx: number) => void;
  showHiddenTracks: (hoverIdx: number) => void;
  showHiddenImage: () => void;
};

interface DragItem {
  trackIdx: number;
  id: string;
  type: string;
}

const TrackInfo = forwardRef((props: TrackInfoProps, ref) => {
  const {
    id,
    fetchData,
    showTrackContextMenu,
    trackIdx,
    trackChannels,
    selectedTrackIds,
    channelHeight,
    imgHeight,
    isSelected,
    commonNormalize,
    commonGuardClipping,
    selectTrack,
    hideTracks,
    hideImage,
    onDnd,
    showHiddenTracks,
    showHiddenImage,
  } = props;
  const trackInfoElem = useRef<HTMLDivElement>(null);

  const imperativeHandleRef = useRef<TrackInfoElement>({
    getBoundingClientRect: () => trackInfoElem.current?.getBoundingClientRect() ?? null,
    scrollIntoView: (alignToTop: boolean) =>
      trackInfoElem.current?.scrollIntoView({
        behavior: "smooth",
        block: alignToTop ? "start" : "end",
        inline: "nearest",
      }),
  });
  useImperativeHandle(ref, () => imperativeHandleRef.current, []);

  const style = useMemo(
    () => ({
      margin: `${VERTICAL_AXIS_PADDING}px 0`,
      height: channelHeight * Math.max(1, trackChannels.length) - 2 * VERTICAL_AXIS_PADDING,
    }),
    [channelHeight, trackChannels],
  );
  const channels = useMemo(
    () =>
      trackChannels.map((source, chIdx) => {
        const label = CHANNEL[trackChannels.length]?.[chIdx];
        return (
          <div key={channelKey(source)} className={styles.ch} style={{ height: imgHeight }}>
            <span className={label ? undefined : styles.channelNumber}>{label ?? chIdx + 1}</span>
          </div>
        );
      }),
    [trackChannels, imgHeight],
  );
  const trackSummaryChild = useMemo(
    () => (
      <TrackSummary
        trackId={id}
        fetchData={fetchData}
        className={styles.TrackSummary}
        numChannels={trackChannels.length}
        commonNormalize={commonNormalize}
        commonGuardClipping={commonGuardClipping}
      />
    ),
    [commonGuardClipping, commonNormalize, id, trackChannels, fetchData],
  );

  const [{ handlerId }, drop] = useDrop<DragItem, void, { handlerId: Identifier | null }>(
    {
      accept: DndItemTypes.TRACK,
      collect(monitor) {
        return {
          handlerId: monitor.getHandlerId(),
        };
      },
      hover(item: DragItem, monitor) {
        if (!trackInfoElem.current) return;

        const dragIdx = item.trackIdx;
        const hoverIdx = trackIdx;

        // Don't replace items with themselves
        if (dragIdx === hoverIdx) return;

        // Determine rectangle on screen
        const hoverBoundingRect = trackInfoElem.current?.getBoundingClientRect();

        // Get vertical middle
        const hoverMiddleY = (hoverBoundingRect.bottom - hoverBoundingRect.top) / 2;

        // Determine mouse position
        const clientOffset = monitor.getClientOffset();

        // Get pixels to the top
        const hoverClientY = (clientOffset as XYCoord).y - hoverBoundingRect.top;

        // Only perform the move when the mouse has crossed half of the items height
        // When dragging downwards, only move when the cursor is below 50%
        // When dragging upwards, only move when the cursor is above 50%

        // Dragging downwards
        if (dragIdx < hoverIdx && hoverClientY < hoverMiddleY) return;

        // Dragging upwards
        if (dragIdx > hoverIdx && hoverClientY > hoverMiddleY) return;

        // Time to actually perform the action
        onDnd(dragIdx, hoverIdx);

        // Note: we're mutating the monitor item here!
        // Generally it's better to avoid mutations,
        // but it's good here for the sake of performance
        // to avoid expensive index searches.
        item.trackIdx = hoverIdx;
      },
    },
    [trackIdx, onDnd],
  );

  const hasDragged = useRef<boolean>(false);
  const dragPayloadRef = useRef({ selectedTrackIds, trackSummaryChild, style, channels });
  useLayoutEffect(() => {
    dragPayloadRef.current = { selectedTrackIds, trackSummaryChild, style, channels };
  }, [channels, selectedTrackIds, style, trackSummaryChild]);
  const [{ isDragging }, drag] = useDrag(
    {
      type: DndItemTypes.TRACK,
      item: () => {
        hasDragged.current = true;
        const dragPayload = dragPayloadRef.current;
        let _selectedTrackIds = dragPayload.selectedTrackIds;
        if (!_selectedTrackIds.includes(id)) _selectedTrackIds = selectTrack(null, id);
        const hiddenIds = _selectedTrackIds.filter((selectedId) => id !== selectedId);
        hideImage(id);
        return {
          id,
          trackIdx: hideTracks(id, hiddenIds),
          trackSummaryChild: dragPayload.trackSummaryChild,
          style: dragPayload.style,
          channels: dragPayload.channels,
          width: trackInfoElem.current?.clientWidth ?? 0,
          numDragging: _selectedTrackIds.length,
        };
      },
      end: (item) => {
        showHiddenTracks(item.trackIdx);
        showHiddenImage();
      },
      collect: (monitor: DragSourceMonitor) => ({
        isDragging: monitor.isDragging(),
      }),
    },
    [hideImage, hideTracks, id, selectTrack, showHiddenImage, showHiddenTracks],
  );

  useEffect(() => {
    drag(drop(trackInfoElem));
  }, [drag, drop]);

  return (
    <div
      ref={trackInfoElem}
      role="presentation"
      className={`${styles.TrackInfo} ${isSelected ? styles.selected : ""}`}
      onMouseDown={(e) => {
        hasDragged.current = false;
        if (e.button === 2 && !selectedTrackIds.includes(id)) selectTrack(e, id);
      }}
      onMouseUp={(e) => {
        if (e.button === 0 && !hasDragged.current) selectTrack(e, id);
        hasDragged.current = false;
      }}
      onContextMenu={(e) => {
        if (!showTrackContextMenu) return;
        e.preventDefault();
        showTrackContextMenu();
      }}
      style={{ opacity: isDragging ? 0 : 1, ...style }}
      data-vscode-context={
        showTrackContextMenu
          ? undefined
          : '{"preventDefaultContextMenuItems":true,"webviewSection":"track"}'
      }
      data-track-id={id}
      data-handler-id={handlerId}
    >
      {trackSummaryChild}
      <div className={styles.channels}>{channels}</div>
    </div>
  );
});
TrackInfo.displayName = "TrackInfo";

export default React.memo(TrackInfo);

import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom";
import { Tooltip } from "react-tooltip";
import useEvent from "react-use-event-hook";
import { debounce } from "throttle-debounce";
import styles from "./TrackSummary.module.scss";
import { CHANNEL } from "@thesia/viewer/prototypes/constants/tracks";
import BackendAPI, { WasmAPI } from "src/api";

const fetchData = async (trackId: number) => {
  const formatInfo = await BackendAPI.getFormatInfo(trackId);
  const globalLUFS = WasmAPI.formatNumberLabel(await BackendAPI.getGlobalLUFS(trackId), 2);
  return {
    fileName: await BackendAPI.getFileName(trackId),
    time: new Date((await BackendAPI.getLengthSec(trackId)) * 1000).toISOString().substring(11, 23),
    formatName: formatInfo.name,
    bitDepth: formatInfo.bitDepth,
    bitrate: formatInfo.bitrate,
    sampleRate: `${formatInfo.sampleRate / 1000} kHz`,
    globalLUFS: `${globalLUFS} LUFS`,
    guardClipStats: await BackendAPI.getGuardClipStats(trackId),
  };
};

type TrackSummaryProps = {
  trackId: number;
  chCount: number;
  className: string;
  commonNormalize: NormalizeTarget;
  commonGuardClipping: GuardClippingMode;
};

type TooltipPosition = {
  left: number;
  top: number;
};

function TrackSummary(props: TrackSummaryProps) {
  const { trackId, chCount, className, commonNormalize, commonGuardClipping } = props;
  const [tooltipPosition, setTooltipPosition] = useState<TooltipPosition | null>(null);
  const pathNameElem = useRef<HTMLSpanElement>(null);
  const pathElem = useRef<HTMLSpanElement>(null);
  const nameElem = useRef<HTMLSpanElement>(null);

  const showTooltip = useEvent(() => {
    const rect = pathNameElem.current?.getBoundingClientRect();
    if (!rect) return;
    setTooltipPosition({ left: rect.left - 3, top: rect.top - 3 });
  });

  const debouncedShowTooltip = useMemo(() => debounce(500, showTooltip), [showTooltip]);

  useEffect(() => () => debouncedShowTooltip.cancel(), [debouncedShowTooltip]);

  const [data, setData] = useState<TrackSummaryData>({
    fileName: "",
    time: "",
    formatName: "",
    bitDepth: "",
    bitrate: "",
    sampleRate: "",
    globalLUFS: "",
    guardClipStats: [],
  });

  useEffect(() => {
    let ignore = false;
    fetchData(trackId).then((nextData) => {
      if (!ignore) setData(nextData);
    });
    return () => {
      ignore = true;
    };
  }, [trackId, commonNormalize, commonGuardClipping]);

  const pathPieces = data.fileName.split("/");
  const name = pathPieces.pop();

  const onMouseMove = () => {
    if (!nameElem.current) return;
    if (
      nameElem.current.clientWidth < nameElem.current.scrollWidth ||
      (pathElem.current && pathElem.current.clientWidth < pathElem.current.scrollWidth)
    ) {
      debouncedShowTooltip();
    }
  };

  const closeTooltip = () => {
    debouncedShowTooltip.cancel({ upcomingOnly: true });
    setTooltipPosition(null);
  };

  const createTooltip = (position: TooltipPosition) =>
    ReactDOM.createPortal(
      <span id={name} className={styles.pathNameTooltip} style={position}>
        {pathPieces.length > 0 ? `${pathPieces.join("/")}/${name}` : name}
      </span>,
      document.getElementById("App") as Element,
    );

  const createGuardClipStatsTooltip = () => {
    const guardClipStatsLines = data.guardClipStats.map(([channel, stat]) =>
      channel >= 0 ? `${CHANNEL[chCount][channel]}: ${stat}` : stat,
    );
    return (
      <>
        <span className={styles.showGuardClipStatsIcon} data-tooltip-id="guardclipstat-tooltip">
          <svg
            fill="#FFFFFF"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 128 128"
            width="1em"
            height="1em"
          >
            <path d="M 64 6 C 32 6 6 32 6 64 C 6 96 32 122 64 122 C 96 122 122 96 122 64 C 122 32 96 6 64 6 z M 64 12 C 92.7 12 116 35.3 116 64 C 116 92.7 92.7 116 64 116 C 35.3 116 12 92.7 12 64 C 12 35.3 35.3 12 64 12 z M 64 30 A 9 9 0 0 0 64 48 A 9 9 0 0 0 64 30 z M 64 59 C 59 59 55 63 55 68 L 55 92 C 55 97 59 101 64 101 C 69 101 73 97 73 92 L 73 68 C 73 63 69 59 64 59 z" />
          </svg>
        </span>
        <Tooltip
          id="guardclipstat-tooltip"
          className={styles.guardClipStatsTooltip}
          place="bottom"
          positionStrategy="fixed"
        >
          {guardClipStatsLines.map((line, index) => (
            <React.Fragment key={`${index}-${line}`}>
              {index > 0 ? <br /> : null}
              {line}
            </React.Fragment>
          ))}
        </Tooltip>
      </>
    );
  };

  return (
    <div className={className}>
      <span
        className={styles.pathName}
        onMouseMove={onMouseMove}
        onMouseLeave={closeTooltip}
        onWheel={closeTooltip}
        ref={pathNameElem}
        role="presentation"
      >
        {tooltipPosition ? createTooltip(tooltipPosition) : null}
        {pathPieces.length ? (
          <span className={styles.path} ref={pathElem}>
            {pathPieces.join("/")}
          </span>
        ) : null}
        <span
          className={pathPieces.length ? `${styles.name} ${styles.withPath}` : styles.name}
          ref={nameElem}
        >
          {name}
        </span>
      </span>
      <span className={styles.time}>{data.time}</span>
      <span className={styles.sampleFormatRate}>
        <span>{`${data.formatName} | `}</span>
        {data.bitDepth ? <span>{`${data.bitDepth} | `}</span> : ""}
        {data.bitrate ? <span>{`${data.bitrate} | `}</span> : ""}
        <span>{data.sampleRate}</span>
      </span>
      <span className={styles.loudness}>
        <span style={{ paddingRight: "0.5em" }}>{data.globalLUFS}</span>
        {data.guardClipStats.length > 0 && createGuardClipStatsTooltip()}
      </span>
    </div>
  );
}

export default React.memo(TrackSummary);

type SpecSetting = import("../api/host").SpecSetting;
type GuardClippingMode = import("../api/host").GuardClippingMode;
type NormalizeTarget = import("../api/host").NormalizeTarget;
type Markers = import("../api/wasm-wrapper").Markers;
type TrackChannels = import("../api/host").TrackChannel[];
type ChannelsByTrack = Map<number, TrackChannels>;

type MouseOrKeyboardEvent = MouseEvent | KeyboardEvent | React.MouseEvent | React.KeyboardEvent;

type OptionalLensParams = { startSec?: number; pxPerSec?: number };

// Track Summary
type TrackSummaryData = {
  fileName: string;
  time: string;
  formatName: string;
  bitDepth: string;
  bitrate: string;
  sampleRate: string;
  globalLUFS: string;
  guardClipStats: [number, string][];
};

type SplitViewHandleElement = {
  getBoundingClientRect: () => DOMRect | null;
  scrollTo: (option: ScrollToOptions) => void;
  scrollTop: () => number;
};

type LocatorHandleElement = {
  isOnLocator: (clientX: number) => boolean;
};

type FloatRangeInputElement = {
  setValue: (value: number) => void;
};

type FloatingUserInputElement = {
  setValue: (value: string) => void;
  isEditing: () => boolean;
};

type TrackInfoElement = {
  getBoundingClientRect: () => DOMRect | null;
  scrollIntoView: (alignToTop: boolean) => void;
};

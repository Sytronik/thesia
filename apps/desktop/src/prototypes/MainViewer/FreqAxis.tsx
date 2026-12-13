import FreqAxis, { type FreqAxisProps } from "@thesia/viewer/prototypes/MainViewer/FreqAxis";
import { listenMenuEditFreqLowerLimit, listenMenuEditFreqUpperLimit } from "src/api";

export default function DesktopFreqAxis(props: FreqAxisProps) {
  return (
    <FreqAxis
      {...props}
      listenEditLower={listenMenuEditFreqLowerLimit}
      listenEditUpper={listenMenuEditFreqUpperLimit}
    />
  );
}

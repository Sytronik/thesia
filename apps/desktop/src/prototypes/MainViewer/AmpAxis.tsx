import AmpAxis, { type AmpAxisProps } from "@thesia/viewer/prototypes/MainViewer/AmpAxis";
import { listenMenuEditAmpRange } from "../../api";

export default function DesktopAmpAxis(props: AmpAxisProps) {
  return <AmpAxis {...props} listenEdit={listenMenuEditAmpRange} />;
}

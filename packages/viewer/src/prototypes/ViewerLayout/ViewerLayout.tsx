import { useState, type ReactNode } from "react";
import TopBar, { type TopBarProps } from "./TopBar";
import styles from "./ViewerLayout.module.scss";

type ViewerLayoutProps = Omit<TopBarProps, "controlsVisible" | "onToggleControls"> & {
  controls: ReactNode;
  children: ReactNode;
};

export default function ViewerLayout({ controls, children, ...topBar }: ViewerLayoutProps) {
  const [controlsVisible, setControlsVisible] = useState(true);

  return (
    <>
      <TopBar
        {...topBar}
        controlsVisible={controlsVisible}
        onToggleControls={() => setControlsVisible((visible) => !visible)}
      />
      <div className="flex-container-row flex-item-auto viewer-layout">
        <div id="control-panel" className={styles.controlPanel} inert={!controlsVisible}>
          {controls}
        </div>
        {children}
      </div>
    </>
  );
}

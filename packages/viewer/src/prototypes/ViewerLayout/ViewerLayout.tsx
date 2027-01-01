import type { ReactNode } from "react";
import TopBar, { type TopBarProps } from "./TopBar";
import styles from "./ViewerLayout.module.scss";

type ViewerLayoutProps = TopBarProps & {
  controls: ReactNode;
  children: ReactNode;
};

export default function ViewerLayout({ controls, children, ...topBar }: ViewerLayoutProps) {
  return (
    <>
      <TopBar {...topBar} />
      <div className="flex-container-row flex-item-auto viewer-layout">
        <div id="control-panel" className={styles.controlPanel} inert={!topBar.controlsVisible}>
          {controls}
        </div>
        {children}
      </div>
    </>
  );
}

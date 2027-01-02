import React, { useMemo, useRef, useCallback, useLayoutEffect, useContext } from "react";
import { chunk } from "@thesia/viewer/utils/arrayUtils";
import { COLORBAR_CANVAS_WIDTH } from "@thesia/viewer/prototypes/constants/tracks";
import { DevicePixelRatioContext } from "@thesia/viewer/contexts";
import styles from "./ColorBarCanvas.module.scss";
import { COLORMAP_RGBA8 } from "@thesia/viewer/prototypes/constants/colors";

type ColorBarCanvasProps = {
  width: number;
  height: number;
};

const COLORBAR_CENTER = COLORBAR_CANVAS_WIDTH / 2;

function ColorBarCanvas(props: ColorBarCanvasProps) {
  const { width, height } = props;
  const devicePixelRatio = useContext(DevicePixelRatioContext);
  const canvasElem = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  const colorBarGradientBuf = useMemo(() => chunk([...COLORMAP_RGBA8], 4).reverse(), []);

  const draw = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;

    const colorGradient = ctx.createLinearGradient(COLORBAR_CENTER, 0, COLORBAR_CENTER, height);

    colorBarGradientBuf.forEach((color, colorIdx) => {
      const [r, g, b, a] = color;
      colorGradient.addColorStop(
        (1 / (colorBarGradientBuf.length - 1)) * colorIdx,
        `rgba(${r}, ${g}, ${b}, ${a})`,
      );
    });

    ctx.fillStyle = colorGradient;
    ctx.fillRect(0, 0, COLORBAR_CANVAS_WIDTH, height);
  }, [colorBarGradientBuf, height]);

  useLayoutEffect(() => {
    if (!canvasElem.current) return;
    canvasElem.current.width = width * devicePixelRatio;
    canvasElem.current.height = height * devicePixelRatio;

    ctxRef.current = canvasElem.current.getContext("2d", { alpha: false, desynchronized: true });
    ctxRef.current?.scale(devicePixelRatio, devicePixelRatio);
    draw();
  }, [draw, width, height, devicePixelRatio]);

  return <canvas className={styles.ColorBarCanvas} ref={canvasElem} style={{ width, height }} />;
}

export default React.memo(ColorBarCanvas);

import React, { useEffect, useMemo, useRef, useState } from "react";
import useEvent from "react-use-event-hook";
import { debounce, throttle } from "throttle-debounce";
import {
  SpecSetting,
  GuardClippingMode,
  NormalizeTarget,
  FreqScale,
  NormalizeOnType,
  NormalizeOnTypeValues,
} from "@thesia/viewer/api/host";
import FloatRangeInput from "@thesia/viewer/modules/FloatRangeInput";
import FloatingUserInput from "@thesia/viewer/modules/FloatingUserInput";
import styles from "./Control.module.scss";
import {
  COMMON_NORMALIZE_DB_DETENTS,
  DB_RANGE_DETENTS,
  DB_RANGE_MIN_MAX,
  MIN_COMMON_NORMALIZE_dB,
  MIN_WIN_MILLISEC,
  T_OVERLAP_VALUES,
} from "@thesia/viewer/prototypes/constants/tracks";

type ControlProps = {
  specSetting: SpecSetting;
  setSpecSetting: (specSetting: Partial<SpecSetting>) => Promise<void>;
  dBRange: number;
  setdBRange: (dBRange: number) => void;
  commonGuardClipping: GuardClippingMode;
  setCommonGuardClipping: (commonGuardClipping: GuardClippingMode) => Promise<void>;
  commonNormalize: NormalizeTarget;
  setCommonNormalize: (commonNormalize: NormalizeTarget) => Promise<void>;
  isLoading: boolean;
};

// TODO: this should be changed if FreqScale has more than 2 values.
const freqScaleToChecked = (freqScale: FreqScale) => freqScale === "Linear";
const checkedToFreqScale = (checked: boolean) => (checked ? "Linear" : "Mel");

function Control(props: ControlProps) {
  const {
    specSetting,
    setSpecSetting,
    dBRange,
    setdBRange,
    commonGuardClipping,
    setCommonGuardClipping,
    commonNormalize,
    setCommonNormalize,
    isLoading,
  } = props;

  // use temp value during isLoading=true to instant update UI
  const [tempCommonNormalize, setTempCommonNormalize] = useState<NormalizeTarget>(commonNormalize);

  const commonNormalizeOrTemp = isLoading ? tempCommonNormalize : commonNormalize;

  const isCommonNormalizeOn = commonNormalizeOrTemp.type !== "Off";
  const commonNormalizePeakdBRef = useRef<number>(
    commonNormalize.type === "PeakdB" ? commonNormalize.target : 0.0,
  );
  const commonNormalizedBRef = useRef<number>(
    commonNormalize.type === "LUFS" ? commonNormalize.target : -18.0,
  );

  const winMillisecElem = useRef<FloatingUserInputElement>(null);
  const commonNormalizedBInputElem = useRef<FloatRangeInputElement>(null);

  const onFreqScaleBtnClick = async (e: React.MouseEvent) => {
    await setSpecSetting({
      freqScale: checkedToFreqScale((e.target as HTMLInputElement).checked),
    });
  };

  const throttledSetdBRange = useMemo(() => throttle(1000 / 70, setdBRange), [setdBRange]);

  const onWinMillisecEndEditing = useEvent((v: string | null) => {
    if (v === null) {
      winMillisecElem.current?.setValue(specSetting.winMillisec.toFixed(1));
      return;
    }
    const winMillisec = Number.parseFloat(v);
    if (!Number.isFinite(winMillisec)) {
      winMillisecElem.current?.setValue(specSetting.winMillisec.toFixed(1));
      return;
    }
    if (winMillisec < 1) {
      winMillisecElem.current?.setValue(MIN_WIN_MILLISEC.toFixed(1));
      setSpecSetting({ winMillisec: MIN_WIN_MILLISEC });
      return;
    }
    setSpecSetting({ winMillisec });
  });

  useEffect(() => {
    winMillisecElem.current?.setValue(specSetting.winMillisec.toFixed(1));
  }, [specSetting]);

  const onTOverlapChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const tOverlap = Number.parseFloat(e.target.value);
    if (e.target.value !== "" && tOverlap > 0) setSpecSetting({ tOverlap });
  };

  const setCommonNormalizeType = useEvent(async (type: string) => {
    switch (type) {
      case "Off":
        setTempCommonNormalize({ type: "Off" });
        await setCommonNormalize({ type: "Off" });
        break;
      case "PeakdB":
        setTempCommonNormalize({ type: "PeakdB", target: commonNormalizePeakdBRef.current });
        await setCommonNormalize({ type: "PeakdB", target: commonNormalizePeakdBRef.current });
        commonNormalizedBInputElem.current?.setValue(commonNormalizePeakdBRef.current);
        break;
      default:
        setTempCommonNormalize({
          type: type as NormalizeOnType,
          target: commonNormalizedBRef.current,
        });
        await setCommonNormalize({
          type: type as NormalizeOnType,
          target: commonNormalizedBRef.current,
        });
        commonNormalizedBInputElem.current?.setValue(commonNormalizedBRef.current);
        break;
    }
  });

  const debouncedSetCommonNormalizeType = useMemo(
    () => debounce(250, setCommonNormalizeType),
    [setCommonNormalizeType],
  );

  const onCommonNormalizeTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    debouncedSetCommonNormalizeType(e.target.selectedOptions[0].value);
  };

  const debouncedChangeCommonNormalizedB = useMemo(
    () =>
      debounce(250, (dB: number) => {
        if (!isCommonNormalizeOn) return;
        setTempCommonNormalize({ type: commonNormalizeOrTemp.type, target: dB });
        setCommonNormalize({ type: commonNormalizeOrTemp.type, target: dB });
      }),
    [commonNormalizeOrTemp, isCommonNormalizeOn, setCommonNormalize],
  );

  const onCommonNormalizedBInputChange = useEvent((value: number) => {
    if (!isCommonNormalizeOn) return;
    if (commonNormalizeOrTemp.type === "PeakdB") commonNormalizePeakdBRef.current = value;
    else commonNormalizedBRef.current = value;
    debouncedChangeCommonNormalizedB(value);
  });

  const debouncedSetCommonGuardClipping = useMemo(
    () => debounce(250, setCommonGuardClipping),
    [setCommonGuardClipping],
  );

  const onCommonGuardClippingModeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    debouncedSetCommonGuardClipping(e.target.selectedOptions[0].value as GuardClippingMode);
  };

  return (
    <div className={styles.Control}>
      <div className={`overflow-y-auto ${styles.scrollBox}`}>
        <div className={styles.sectionContainer}>
          <div className={styles.itemContainer}>
            <label htmlFor="dBRange">Dynamic Range</label>
            <FloatRangeInput
              id="dBRange"
              unit="dB"
              min={DB_RANGE_MIN_MAX[0]}
              max={DB_RANGE_MIN_MAX[1]}
              step={1}
              precision={0}
              detents={DB_RANGE_DETENTS}
              initialValue={dBRange}
              doubleClickValue={DB_RANGE_DETENTS[DB_RANGE_DETENTS.length - 2]}
              onChangeValue={throttledSetdBRange}
            />
          </div>
        </div>
        <div className={styles.sectionContainer}>
          <div className={styles.itemContainer}>
            <label htmlFor="winMillisec">Window Size</label>
            <FloatingUserInput
              ref={winMillisecElem}
              value={specSetting.winMillisec.toFixed(1)}
              onEndEditing={onWinMillisecEndEditing}
              hidden={false}
              className={styles.winMillisecInput}
              focusOnShow={false}
            />
            ms
          </div>
          <div className={styles.itemContainer}>
            <label htmlFor="tOverlap">Time Overlap</label>
            <select
              className={styles.overlap}
              name="tOverlap"
              id="tOverlap"
              value={specSetting.tOverlap}
              onChange={onTOverlapChange}
            >
              {T_OVERLAP_VALUES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            x
          </div>
        </div>
        <div className={styles.sectionContainer}>
          <label className={styles.itemContainer} htmlFor="freqScale">
            <label htmlFor="freqScale" style={{ pointerEvents: "none" }}>
              Frequency Scale
            </label>
            <input
              type="checkbox"
              role="switch"
              className={styles.changeFreqScaleBtn}
              onClick={onFreqScaleBtnClick}
              checked={freqScaleToChecked(specSetting.freqScale)}
              id="freqScale"
            />
            <div className={styles.freqScaleSwitchBox}>
              <span className={styles.freqScaleToggle} />
              <label
                className={`${styles.freqScaleLabelBox} ${styles.freqScaleLinear}`}
                htmlFor="freqScale"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12">
                  <path
                    id="logo"
                    d="M11.625,0H.375A.376.376,0,0,0,0,.375v11.25A.376.376,0,0,0,.375,12h11.25A.376.376,0,0,0,12,11.625V.375A.376.376,0,0,0,11.625,0Zm-.187.563L.563,11.438V.563Z"
                  />
                </svg>
                <span>Linear</span>
              </label>
              <label
                className={`${styles.freqScaleLabelBox} ${styles.freqScaleMel}`}
                htmlFor="freqScale"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12">
                  <path
                    id="logo"
                    d="M11.525.1H.275A.376.376,0,0,0-.1.475v11.25a.376.376,0,0,0,.375.375h11.25a.376.376,0,0,0,.375-.375V.475A.376.376,0,0,0,11.525.1ZM.463,10.75V.662H11.338V3.438C5.263,4.694,1.644,7.281.463,10.75Z"
                    transform="translate(0.1 -0.1)"
                  />
                </svg>
                <span>Mel</span>
              </label>
            </div>
          </label>
        </div>
        <div className={styles.sectionContainer}>
          <div className={styles.itemContainer}>
            <label htmlFor="commonNormalize">Common Normalization</label>
            <select
              name="commonNormalize"
              id="commonNormalize"
              onChange={onCommonNormalizeTypeChange}
              defaultValue={commonNormalizeOrTemp.type}
            >
              <option value="Off">Off</option>
              {NormalizeOnTypeValues.map((type) => (
                <option key={type} value={type}>
                  {type.replace("dB", "")}
                </option>
              ))}
            </select>
            <FloatRangeInput
              ref={commonNormalizedBInputElem}
              id="commonNormalizedBInput"
              unit="dB"
              min={MIN_COMMON_NORMALIZE_dB}
              max={0}
              step={0.01}
              precision={2}
              detents={COMMON_NORMALIZE_DB_DETENTS}
              initialValue={
                commonNormalizeOrTemp.type === "Off"
                  ? MIN_COMMON_NORMALIZE_dB
                  : commonNormalizeOrTemp.target
              }
              disabled={!isCommonNormalizeOn}
              onChangeValue={onCommonNormalizedBInputChange}
            />
          </div>
          <div className={styles.itemContainer}>
            <label htmlFor="commonGuardClipping">Common Clipping Guard</label>
            <select
              name="commonGuardClipping"
              id="commonGuardClipping"
              onChange={onCommonGuardClippingModeChange}
              defaultValue={commonGuardClipping}
            >
              <option value="ReduceGlobalLevel">Reducing Global Level</option>
              <option value="Limiter">Applying Limiter</option>
              <option value="Clip">Off (Hard Clipping)</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}

export default React.memo(Control);

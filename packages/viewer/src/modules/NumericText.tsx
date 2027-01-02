import styles from "./NumericText.module.scss";

// Only for formatted measurements. Keep signs, timestamps and exponents together.
const numberPattern = /([+−-]?(?:∞|\d+(?::\d+)*(?:\.\d+)?(?:[eE][+-]?\d+)?))/;

export default function NumericText({ children }: { children: string }) {
  return children.split(numberPattern).map((part, idx) =>
    idx % 2 ? (
      <span key={idx} className={styles.value}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}

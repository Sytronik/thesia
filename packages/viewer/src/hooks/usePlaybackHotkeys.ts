import { useHotkeys } from "react-hotkeys-hook";

export default function usePlaybackHotkeys(togglePlay: () => void, rewindToFront: () => void) {
  useHotkeys(
    "space",
    (event) => {
      if (!event.repeat) togglePlay();
    },
    { preventDefault: true },
  );
  useHotkeys("enter", rewindToFront, {
    // ignoreEventWhen runs before preventDefault so Enter can activate the button.
    ignoreEventWhen: (event) => event.target instanceof HTMLButtonElement,
    preventDefault: true,
  });
}

// An effect can unmount before the native listener is registered.
export function cleanupListener(registration: Promise<() => void>) {
  return () => {
    registration.then((unlisten) => unlisten());
  };
}

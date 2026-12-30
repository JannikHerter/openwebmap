import { useSyncExternalStore } from "react";

const minute = () => Math.floor(Date.now() / 60_000) * 60_000;
const stopped = () => () => {};

function onMinute(change: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function check() {
    clearTimeout(timer);
    if (document.hidden) return;
    timer = setTimeout(check, 60_000 - (Date.now() % 60_000));
    change();
  }
  check();
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("pageshow", check);
  };
}

/** Leave now on the displayed route. The clock never enters the routing request. */
export function useRouteClock(running: boolean) {
  return useSyncExternalStore(running ? onMinute : stopped, minute);
}

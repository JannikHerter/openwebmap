import type { Dispatch } from "react";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Action } from "../state.tsx";

/** Each tap owns its fix, even when the same shortcut is opened twice. */
export function locateStart(dispatch: Dispatch<Action>): symbol {
  const request = Symbol();
  void myLocationPlace().then(
    (place) => dispatch({ type: "fillStart", request, place }),
    () => dispatch({ type: "fillStart", request }), // no position: leave Start editable
  );
  return request;
}

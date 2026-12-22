import { createContext, type ReactNode, useContext } from "react";
import { type DistanceUnits, kilometres, miles } from "./format.ts";
import { useStored } from "./storage.ts";

const DistanceContext = createContext(kilometres);
const SetUnits = createContext<(units: DistanceUnits) => void>(() => {});

/** One storage subscription for the whole app, including lists with many distances. */
export function DistanceSettings({ children }: { children: ReactNode }) {
  const [stored, setUnits] = useStored<DistanceUnits>("distanceUnits", "kilometres");
  return (
    <SetUnits.Provider value={setUnits}>
      <DistanceContext.Provider value={stored === "miles" ? miles : kilometres}>
        {children}
      </DistanceContext.Provider>
    </SetUnits.Provider>
  );
}

export const useDistances = () => useContext(DistanceContext);
export const useSetDistanceUnits = () => useContext(SetUnits);

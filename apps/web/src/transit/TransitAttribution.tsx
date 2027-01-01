import type { Credit } from "@openwebmap/shared/transit-attribution";
import { Fragment } from "react";
import { language, t } from "../lib/i18n.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import { transitCredits } from "./sources.ts";

function Credits({ credits }: { credits: Credit[] }) {
  return credits.map((c, i) => (
    <Fragment key={`${c.name} ${c.licence}`}>
      {i > 0 ? " · " : ""}
      {c.url ? (
        <a href={c.url} target="_blank" rel="noopener noreferrer">
          {c.name}
        </a>
      ) : (
        c.name
      )}
      {c.licence ? (
        <>
          {" "}
          (<LicensedText text={c.licence} />)
        </>
      ) : null}
    </Fragment>
  ));
}

const MOTIS = {
  name: "MOTIS",
  licence: "MIT",
  url: "https://github.com/motis-project/motis",
};

/** Whose timetables and shared vehicles these are, as the server says (CC BY requires it). */
export function TransitAttribution({
  sharing = [],
  timetable = true,
}: {
  sharing?: Credit[];
  timetable?: boolean;
}) {
  const credits = transitCredits();
  return (
    <p className="transit-attribution muted">
      {timetable ? (
        <>
          {t("timetableData")} <Credits credits={credits.timetables} />
          {credits.timetables.length ? " · " : null}
          {credits.page ? (
            <>
              <a href={`${credits.page}?lang=${language}`} target="_blank" rel="noopener">
                {t("timetablePublishers")}
              </a>
              {" · "}
            </>
          ) : null}
          <Credits credits={[MOTIS]} />
          {credits.realtime.length ? (
            <>
              <br />
              {t("realtimeData")} <Credits credits={credits.realtime} />
            </>
          ) : null}
        </>
      ) : null}
      {sharing.length ? (
        <>
          {timetable ? <br /> : null}
          {t("sharingData")} <Credits credits={sharing} />
        </>
      ) : null}
    </p>
  );
}

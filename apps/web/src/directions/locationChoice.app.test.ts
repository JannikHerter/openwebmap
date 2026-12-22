// @vitest-environment happy-dom
import { expect, test } from "vitest";
import {
  type AppOptions,
  act,
  box,
  button,
  click,
  fill,
  fix,
  focused,
  openApp,
  option,
} from "../test/app.tsx";

/** Hold the browser's GPS replies until after the next user action. */
function holdLocation() {
  const replies: ((allowed: boolean) => void)[] = [];
  navigator.geolocation.getCurrentPosition = (success, error) => {
    replies.push((allowed) => {
      if (allowed) success(fix([13.405, 52.52]));
      else error?.({ code: 1 } as GeolocationPositionError);
    });
  };
  navigator.geolocation.watchPosition = (success, error) => {
    navigator.geolocation.getCurrentPosition(success, error);
    return replies.length;
  };
  return (result: "allow" | "deny") =>
    act(async () => {
      const reply = replies.shift();
      if (!reply) throw new Error("No pending location request");
      reply(result === "allow");
    });
}

async function chooseStart(path = "/?view=directions", options: AppOptions = {}) {
  const app = await openApp(path, options);
  const reply = holdLocation();
  await click(box("Start"));
  await click(await option("Your location"));
  return { ...app, reply };
}

const TO_BERLIN = "/?dir=;13.405,52.52&names=|Berlin";

test("a late fix cannot reopen Directions after Back", async () => {
  const { reply, $ } = await chooseStart();
  await click(button("Back"));
  expect($(".home-panel")).not.toBeNull();
  await reply("allow");
  expect($(".home-panel")).not.toBeNull();
});

test("a late denial cannot take focus back from the next stop", async () => {
  const { reply, $ } = await chooseStart("/?view=directions", {
    stored: { recent: [{ id: "berlin", name: "Berlin", lngLat: [13.405, 52.52] }] },
  });
  await click(box("Start"));
  await click(await option("Berlin"));
  await focused(() => box("Destination"));
  await reply("deny");
  await focused(() => box("Destination"));
  expect($(".place-input-error")).toBeNull();
});

test("a late fix cannot replace a waypoint moved into the field", async () => {
  const { reply } = await chooseStart(TO_BERLIN);
  await click(button("Swap start and destination"));
  expect(box("Start").value).toBe("Berlin");
  await reply("allow");
  expect(box("Start").value).toBe("Berlin");
});

test("only the latest location choice can fill the field or show an error", async () => {
  const { reply, $ } = await chooseStart(TO_BERLIN);
  await click(box("Start"));
  await click(await option("Your location"));
  await reply("allow");
  expect(box("Start").value).toBe("");
  await reply("deny");
  expect($(".place-input-error")).not.toBeNull();
  await focused(() => box("Start"));
  await click(button("Swap start and destination"));
  expect(box("Start").value).toBe("Berlin");
  expect($(".place-input-error")).toBeNull();
});

test("a new search supersedes a pending near me search while typing", async () => {
  const { $ } = await openApp("/");
  const reply = holdLocation();
  const search = box("Search places and addresses");
  await fill(search, "pizza near me");
  await click(await option(/Pizza.*Nearby/));
  await fill(search, "Ber");
  await reply("allow");
  expect($(".home-panel")).not.toBeNull();
  expect(search.value).toBe("Ber");
});

import { createA22Source } from "./a22.ts";
import { createSalzburgSource, createZurichSource } from "./alpine-works.ts";
import { createAttikiOdosSource } from "./attiki-odos.ts";
import { createAutobahnSource } from "./autobahn.ts";
import { createBarcelonaFlowSource } from "./barcelona-flow.ts";
import { createBerlinSource } from "./berlin.ts";
import { createBisonFuteSource } from "./bison-fute.ts";
import { createBisonFuteFlowSource } from "./bison-fute-flow.ts";
import { createBrandenburgSource } from "./brandenburg.ts";
import { createBwIncidentsSource } from "./bw-incidents.ts";
import { createBwRoadworksSource } from "./bw-roadworks.ts";
import { createCharenteMaritimeSource, createZagrebSource } from "./cifs.ts";
import { createCitaSource } from "./cita.ts";
import { createCitaFlowSource } from "./cita-flow.ts";
import {
  createBolognaSource,
  createDortmundSource,
  createParisSource,
  createSouthTyrolSource,
} from "./city-works.ts";
import { createCopenhagenSource, createPchSource } from "./datex-notices.ts";
import { createDgtSource } from "./dgt.ts";
import { createDigitrafficSource } from "./digitraffic.ts";
import { createDigitrafficTmsSource } from "./digitraffic-tms.ts";
import { createEismoinfoSource } from "./eismoinfo.ts";
import { createEismoinfoFlowSource } from "./eismoinfo-flow.ts";
import {
  createBordeauxFlowSource,
  createRennesFlowSource,
  createStrasbourgFlowSource,
} from "./french-cities-flow.ts";
import { createGipodSource } from "./gipod.ts";
import { createHamburgSource } from "./hamburg.ts";
import { createHamburgFlowSource } from "./hamburg-flow.ts";
import { createMadridFlowSource } from "./madrid-flow.ts";
import { createMivSource } from "./miv.ts";
import { createNdwSpeedSource, createNdwTravelTimeSource } from "./ndw.ts";
import { createNdwBridgesSource } from "./ndw-bridges.ts";
import { createNdwClosuresSource } from "./ndw-closures.ts";
import { createSaxonySource } from "./saxony.ts";
import { createSchleswigHolsteinSource } from "./schleswig-holstein.ts";
import { createSctSource } from "./sct.ts";
import { createMadridWorksSource, createWalesSource } from "./timed-works.ts";
import type { TrafficSource } from "./types.ts";
import { createVegagerdinSource } from "./vegagerdin.ts";
import { createVegvesenSource } from "./vegvesen.ts";
import { createVegvesenFlowSource } from "./vegvesen-flow.ts";
import { createVerkeerscentrumSource } from "./verkeerscentrum.ts";

/** Every source there is, whichever run (`enabled.ts`). A new one goes in here. */
export const createSources = (): TrafficSource[] => [
  createAttikiOdosSource(),
  createVegvesenFlowSource(),
  createAutobahnSource(),
  createNdwSpeedSource(),
  createNdwTravelTimeSource(),
  createNdwClosuresSource(),
  createNdwBridgesSource(),
  createCitaSource(),
  createVerkeerscentrumSource(),
  createGipodSource(),
  createBwRoadworksSource(),
  createBwIncidentsSource(),
  createBerlinSource(),
  createHamburgSource(),
  createHamburgFlowSource(),
  createMivSource(),
  createCitaFlowSource(),
  createDgtSource(),
  createBisonFuteSource(),
  createBisonFuteFlowSource(),
  createBordeauxFlowSource(),
  createRennesFlowSource(),
  createStrasbourgFlowSource(),
  createCharenteMaritimeSource(),
  createZagrebSource(),
  createDigitrafficSource(),
  createDigitrafficTmsSource(),
  createEismoinfoSource(),
  createEismoinfoFlowSource(),
  createVegagerdinSource(),
  createA22Source(),
  createBarcelonaFlowSource(),
  createMadridFlowSource(),
  createSctSource(),
  createSaxonySource(),
  createBrandenburgSource(),
  createSchleswigHolsteinSource(),
  createBolognaSource(),
  createCopenhagenSource(),
  createDortmundSource(),
  createMadridWorksSource(),
  createParisSource(),
  createPchSource(),
  createSalzburgSource(),
  createSouthTyrolSource(),
  createVegvesenSource(),
  createWalesSource(),
  createZurichSource(),
];

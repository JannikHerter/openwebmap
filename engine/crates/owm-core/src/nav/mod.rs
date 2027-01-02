//! Driving along a route: where the car is on it, which stops are behind it, what is to be said, when it
//! has left the route or arrived, and whether another way is worth taking.
//!
//! The host opens a [`drive::Drive`] per trip and asks it with each position. It keeps what needs
//! the network, a timer, a language or a voice: the core says "the turn 7 now" and "ask for a new
//! route", the host how that sounds and where the route comes from.
//!
//! The rules come from the web app's nav/progress.ts, traffic.ts and Navigation.tsx, and the
//! Android app's core/nav (Progress.kt, TrafficAhead.kt, NavigationSession.kt).

mod doubt;
pub mod drive;
mod other;
mod reports;
mod route;

/// Within this of a stop counts as having reached it.
const STOP_REACHED_M: f64 = 40.0;
/// Further from the route than this is off it, and a position vaguer than this says nothing about it.
const OFF_ROUTE_M: f64 = 50.0;

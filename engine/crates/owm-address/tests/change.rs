//! Random edits of invented countries: whose answer differs afterwards has to be where the change can be felt.

use owm_address::Evidence;
use owm_address::answer::Rules;
use owm_address::change::{changed, felt};
use owm_address::geo::{Bounds, Spot, units};
use owm_address::thing::{Id, Shape, Tags, Thing};

const ZERO: Spot = Spot { x: 2_219_000_000, y: 1_456_000_000 };

/// Always the same numbers.
struct Dice(u64);

impl Dice {
    fn below(&mut self, n: u32) -> u32 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) % u64::from(n)) as u32
    }

    fn one<'a>(&mut self, of: &[&'a str]) -> &'a str {
        of[self.below(of.len() as u32) as usize]
    }

    /// A spot in a square of so many metres.
    fn spot(&mut self, metres: u32) -> Spot {
        let far = |d: u32| units(ZERO, f64::from(d)) as u32;
        Spot { x: ZERO.x + far(self.below(metres)), y: ZERO.y + far(self.below(metres)) }
    }
}

fn thing(id: Id, tags: &str, shape: Shape) -> Thing {
    Thing { id, tags: Tags::new(tags.split(", ").filter_map(|t| t.split_once('='))), shape }
}

/// A round outline with a corner every few hundred metres.
fn blob(dice: &mut Dice, centre: Spot, metres: u32) -> Shape {
    let radius = units(ZERO, f64::from(metres));
    let corners = (metres / 60).clamp(8, 90);
    let mut ring: Vec<Spot> = (0..corners)
        .map(|n| {
            let angle = std::f64::consts::TAU * f64::from(n) / f64::from(corners);
            let r = radius * (0.7 + 0.3 * f64::from(dice.below(100)) / 100.0);
            let to = |from: u32, by: f64| (f64::from(from) + r * by) as u32;
            Spot { x: to(centre.x, angle.cos()), y: to(centre.y, angle.sin()) }
        })
        .collect();
    ring.push(ring[0]);
    Shape::Area(vec![ring])
}

/// Municipalities and their parts, in each other and across each other, settlements with the same few names, streets and houses.
fn country(dice: &mut Dice, wide: u32) -> Vec<Thing> {
    let names = ["Au", "Berg", "Au am Berg", "Feld", "Neu Au", "Hof"];
    let places = ["city", "town", "village", "village", "hamlet", "suburb", "quarter", "neighbourhood"];
    let mut all = Vec::new();
    for n in 0..16 {
        let (level, metres) = [(6, wide / 2), (8, wide / 5), (8, wide / 5), (10, wide / 12)][n as usize % 4];
        let place = if dice.below(4) == 0 { format!("place={}, ", dice.one(&places)) } else { String::new() };
        let what = format!("{place}boundary=administrative, admin_level={level}, name={}", dice.one(&names));
        let centre = dice.spot(wide);
        all.push(thing(Id::Relation(n), &what, blob(dice, centre, metres)));
    }
    for n in 0..30 {
        let what = format!("place={}, name={}", dice.one(&places), dice.one(&names));
        let at = dice.spot(wide);
        let shape = if n % 3 == 0 { blob(dice, at, wide / 25) } else { Shape::Point(at) };
        all.push(thing(Id::Way(n), &what, shape));
    }
    for n in 0..400 {
        let mut what = format!("addr:housenumber={n}");
        for (key, values, of) in
            [("street", &["Ring", "Markt"][..], 2), ("city", &names[..], 3), ("suburb", &names[..], 4)]
        {
            if dice.below(of) == 0 {
                what += &format!(", addr:{key}={}", dice.one(values));
            }
        }
        what += ["", ", addr:postcode=54321", ", addr:postcode=54322"][dice.below(3) as usize];
        let at = dice.spot(wide);
        let shape = if n % 20 == 0 { blob(dice, at, 900) } else { Shape::Point(at) };
        all.push(thing(Id::Node(n), &what, shape));
    }
    all.extend(
        (1000..1600).map(|n| thing(Id::Node(n), "shop=bakery, name=Brot", Shape::Point(dice.spot(wide)))),
    );
    all
}

/// Some neighbouring corners go elsewhere.
fn edit(dice: &mut Dice, shape: &mut Shape, metres: u32) {
    let Shape::Area(rings) = shape else { return };
    let ring = &mut rings[0];
    let (from, count) = (1 + dice.below(ring.len() as u32 - 2) as usize, 1 + dice.below(4) as usize);
    let end = ring.len() - 1;
    let far = units(ZERO, f64::from(metres)) as u32;
    for corner in &mut ring[from..end.min(from + count)] {
        corner.x = corner.x + dice.below(2 * far) - far;
        corner.y = corner.y + dice.below(2 * far) - far;
    }
}

/// Every answer before and after an edit of the things with the numbers `own`: how many differ. Panics if one does where the change
/// isn't felt. The second number is how many are asked again, the third how many it would be by [`Thing::reach`].
fn compare(before: &[Thing], after: &[Thing], own: &[usize], there: &[Thing]) -> [usize; 3] {
    let answers = |things: &[Thing]| {
        let e = Evidence::new(things, &[]);
        things.iter().map(|t| e.ask(&Rules::default(), t, "de")).collect::<Vec<_>>()
    };
    let mut boxes: Vec<Bounds> = Vec::new();
    for n in own {
        let (old, new) = (Some(&before[*n]), Some(&after[*n]));
        let strip = changed(old, new);
        let is_there = |t: &&Thing| t.bounds().is_some_and(|b| strip.iter().any(|s| s.meets(b)));
        boxes.extend(felt(old, new, there.iter().filter(is_there)));
    }
    let reach: Vec<Bounds> =
        own.iter().flat_map(|n| [&before[*n], &after[*n]]).filter_map(Thing::reach).collect();
    let mut counts = [0; 3];
    for (n, (was, is)) in answers(before).iter().zip(answers(after)).enumerate() {
        let meets = |b: &Bounds| own.contains(&n) || after[n].looks_at().is_some_and(|l| l.meets(*b));
        let asked = boxes.iter().any(meets);
        assert!(asked || own.contains(&n) || *was == is, "{own:?} {}\n{was:?}\n{is:?}", after[n].id);
        let count = [*was != is, asked, reach.iter().any(meets)];
        counts.iter_mut().zip(count).for_each(|(sum, yes)| *sum += usize::from(yes));
    }
    counts
}

#[test]
fn who_answers_differently_is_where_the_change_is_felt() {
    let mut sum = [0; 3];
    for world in 0..6 {
        let mut dice = Dice(world);
        let wide = [6_000, 25_000, 60_000][world as usize % 3];
        let mut things = country(&mut dice, wide);
        for round in 0..15 {
            // two at a time: which is worked in first must not matter
            let (mut edited, mut own) = (things.clone(), Vec::new());
            while own.len() < 2 {
                let n = dice.below(46) as usize;
                if matches!(edited[n].shape, Shape::Area(_)) {
                    edit(&mut dice, &mut edited[n].shape, [30, 300, wide / 20][round % 3]);
                    own.push(n);
                }
            }
            let counts = compare(&things, &edited, &own, if round % 2 == 0 { &things } else { &edited });
            sum.iter_mut().zip(counts).for_each(|(sum, n)| *sum += n);
            things = edited;
        }
    }
    let [different, asked, by_reach] = sum;
    // it had something to find, and the boxes are smaller than the borders
    assert!(different > 200 && asked * 3 < by_reach * 2, "{different} {asked} {by_reach}");
}

/// Metres east and north of a corner of the map.
fn at(east: u32, north: u32) -> Spot {
    let far = |d: u32| units(ZERO, f64::from(d)) as u32;
    Spot { x: ZERO.x + far(east), y: ZERO.y - far(north) }
}

fn outline(corners: &[(u32, u32)]) -> Shape {
    Shape::Area(vec![corners.iter().chain(&corners[..1]).map(|c| at(c.0, c.1)).collect()])
}

/// A municipality that gets another outline: how many answers differ, the shop's among them.
fn moved(from: &[(u32, u32)], to: &[(u32, u32)], others: &[Thing]) -> usize {
    let border =
        |corners| thing(Id::Relation(1), "boundary=administrative, admin_level=8, name=Au", outline(corners));
    let world = |corners| [&[border(corners)], others].concat();
    let [before, after] = [world(from), world(to)];
    compare(&before, &after, &[0], &before)[0]
}

fn point(id: i64, spot: (u32, u32), what: &str) -> Thing {
    thing(Id::Node(id), what, Shape::Point(at(spot.0, spot.1)))
}

#[test]
fn a_house_that_changes_sides_is_felt_by_its_neighbours() {
    let square = [(0, 0), (9_000, 0), (9_000, 9_000), (0, 9_000)];
    let bulge =
        [(0, 0), (9_000, 0), (9_000, 4_000), (9_020, 4_010), (9_000, 4_020), (9_000, 9_000), (0, 9_000)];
    let others = [
        point(1, (9_010, 4_010), "addr:housenumber=1, addr:street=Ring, addr:postcode=54321"),
        point(2, (8_600, 4_010), "shop=bakery, name=Brot"),
    ];
    assert!(moved(&square, &bulge, &others) >= 2);
}

#[test]
fn what_is_far_from_the_old_and_the_new_line_but_between_them_is_felt() {
    let [west, east] = [
        [(0, 0), (9_000, 0), (9_000, 60_000), (0, 60_000)],
        [(0, 0), (60_000, 0), (60_000, 60_000), (0, 60_000)],
    ];
    assert!(moved(&west, &east, &[point(2, (34_000, 50_000), "shop=bakery, name=Brot")]) >= 1);
}

#[test]
fn a_border_whose_middle_moves_away_from_its_village_is_felt_there() {
    // the village is 7 km from the middle, then 9
    let to = |east| [(0, 0), (east, 0), (east, 8_000), (0, 8_000)];
    assert!(moved(&to(16_000), &to(20_000), &[point(1, (1_000, 4_000), "place=village, name=Au")]) >= 2);
}

#[test]
fn a_village_that_changes_sides_is_felt_in_the_whole_municipality() {
    let square = [(0, 0), (9_000, 0), (9_000, 9_000), (0, 9_000)];
    let dent =
        [(0, 0), (9_000, 0), (9_000, 4_000), (8_950, 4_010), (9_000, 4_020), (9_000, 9_000), (0, 9_000)];
    let others = [
        point(1, (8_980, 4_010), "place=village, name=Dorf"),
        point(2, (4_000, 7_000), "shop=bakery, name=Brot"),
    ];
    assert!(moved(&square, &dent, &others) >= 2);
}

#[test]
fn the_outline_of_a_building_or_a_forest_is_felt_by_nobody() {
    for tags in ["building=yes", "landuse=forest, name=Au"] {
        let to = |east| thing(Id::Way(1), tags, outline(&[(0, 0), (5_000, 0), (east, 5_000), (0, 5_000)]));
        let (old, new) = (to(5_000), to(5_050));
        assert!(changed(Some(&old), Some(&new)).is_empty() && felt(Some(&old), Some(&new), []).is_empty());
    }
}

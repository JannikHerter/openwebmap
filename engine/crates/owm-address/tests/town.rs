//! The rules, each on a small invented town.

use owm_address::answer::{Answer, Kind, Rules};
use owm_address::country::Role;
use owm_address::geo::{Spot, units};
use owm_address::postcodes::Postcodes;
use owm_address::thing::{Group, Id, Shape, Tags, Thing};
use owm_address::{Evidence, Named};

/// Metres east and north of the town's middle, which is near Luxembourg.
fn at(east: f64, north: f64) -> Spot {
    let zero = Spot { x: 2_219_000_000, y: 1_456_000_000 };
    let away =
        |from: u32, metres: f64| (f64::from(from) + metres.signum() * units(zero, metres.abs())) as u32;
    Spot { x: away(zero.x, east), y: away(zero.y, -north) }
}

fn tags(tags: &str) -> Tags {
    Tags::new(tags.split(", ").filter_map(|t| t.split_once('=')))
}

fn point(id: i64, (east, north): (f64, f64), what: &str) -> Thing {
    Thing { id: Id::Node(id), tags: tags(what), shape: Shape::Point(at(east, north)) }
}

/// A road from west to east.
fn road(id: i64, (west, east): (f64, f64), north: f64, what: &str) -> Thing {
    let line = vec![at(west, north), at(east, north)];
    Thing { id: Id::Way(id), tags: tags(what), shape: Shape::Lines(vec![line]) }
}

/// A rectangle from its south-western to its north-eastern corner.
fn area(id: Id, (w, s): (f64, f64), (e, n): (f64, f64), what: &str) -> Thing {
    let ring = [(w, s), (e, s), (e, n), (w, n), (w, s)].iter().map(|p| at(p.0, p.1)).collect();
    Thing { id, tags: tags(what), shape: Shape::Area(vec![ring]) }
}

/// The answer in a country; the order of the data doesn't change it.
fn ask(country: &str, things: &[Thing], groups: &[Group], asked: &Thing) -> Answer {
    let rules = Rules::default();
    let answer = Evidence::new(things, groups).ask(&rules, asked, country);
    assert_eq!(answer, Evidence::new(things.iter().rev(), groups).ask(&rules, asked, country));
    answer.expect("an answer")
}

fn street(answer: &Answer) -> Option<&str> {
    answer.street.as_ref().map(|s| &*s.0.name)
}

fn postcode(answer: &Answer) -> Option<&str> {
    answer.postcode.as_ref().map(|p| &*p.0)
}

fn shop(east: f64, north: f64) -> Thing {
    point(9, (east, north), "shop=bakery, name=Brot")
}

#[test]
fn a_shop_is_on_the_street_of_the_houses_beside_it() {
    let town = [
        road(1, (-200.0, 200.0), 0.0, "highway=residential, name=Lindenweg"),
        road(2, (-200.0, 200.0), 45.0, "highway=residential, name=Am Hang"),
        point(1, (0.0, 15.0), "addr:housenumber=4, addr:street=Lindenweg, addr:postcode=54321"),
    ];
    let answer = ask("de", &town, &[], &shop(10.0, 24.0));
    assert_eq!((street(&answer), postcode(&answer)), (Some("Lindenweg"), Some("54321")));
    assert_eq!(answer.street.unwrap().0.road, Some(Id::Way(1)));
}

#[test]
fn a_street_has_each_number_once() {
    // nobody names the lane that this house is at; the high street's houses are as near, and it has a number 5 already
    let street = |five: &str| {
        let things = [
            road(1, (0.0, 300.0), 0.0, "highway=residential, name=High Street"),
            road(2, (0.0, 300.0), 50.0, "highway=residential, name=Back Lane"),
            point(1, (100.0, 15.0), "addr:housenumber=9, addr:street=High Street"),
            point(2, (160.0, 15.0), &format!("addr:housenumber={five}, addr:street=High Street")),
        ];
        let house = point(9, (100.0, 27.0), "addr:housenumber=5A");
        street(&ask("de", &things, &[], &house)).map(str::to_string)
    };
    for (other, name) in
        [("7", "High Street"), ("5a", "Back Lane"), ("5 a;7", "Back Lane"), ("3,5A", "Back Lane")]
    {
        assert_eq!(street(other).as_deref(), Some(name), "{other}");
    }
    // the bonus for the next number doesn't depend on which of several is written first
    for beside in ["9;20", "20;9"] {
        let things = [
            road(1, (0.0, 300.0), 0.0, "highway=residential, name=High Street"),
            road(2, (0.0, 300.0), 50.0, "highway=residential, name=Back Lane"),
            point(1, (100.0, 15.0), &format!("addr:housenumber={beside}, addr:street=High Street")),
        ];
        for own in ["5", "5;30", "30;5"] {
            let house = point(9, (100.0, 27.0), &format!("addr:housenumber={own}"));
            assert_eq!(
                self::street(&ask("de", &things, &[], &house)),
                Some("High Street"),
                "{own} beside {beside}"
            );
        }
    }
    // a shop in the same house has its address: that is no other house
    let things = [
        road(1, (0.0, 300.0), 0.0, "highway=residential, name=High Street"),
        road(2, (0.0, 300.0), 50.0, "highway=residential, name=Back Lane"),
        point(1, (110.0, 27.0), "shop=bakery, addr:housenumber=5, addr:street=High Street"),
    ];
    let house = point(9, (100.0, 27.0), "addr:housenumber=5");
    assert_eq!(self::street(&ask("de", &things, &[], &house)), Some("High Street"));
}

#[test]
fn the_entrances_of_a_long_house_are_the_same_house() {
    for wall in [-10.0, 10.0] {
        let things = [
            road(1, (-300.0, 300.0), -15.0, "highway=residential, name=High Street"),
            road(2, (-300.0, 300.0), 50.0, "highway=residential, name=Back Lane"),
            point(1, (30.0, wall), "entrance=yes, addr:housenumber=5, addr:street=High Street"),
        ];
        let house = area(Id::Way(9), (-50.0, -10.0), (50.0, 10.0), "building=yes, addr:housenumber=5");
        assert_eq!(street(&ask("de", &things, &[], &house)), Some("High Street"));
    }
}

#[test]
fn a_czech_house_has_a_number_of_its_street() {
    // 123/5 and 88/5 can't be on one street, 123/5 and 123/7 can: the 123 is the village's
    let street = |other: &str| {
        let (village, own) = other.split_once('/').unwrap();
        let tags = format!(
            "addr:housenumber={other}, addr:conscriptionnumber={village}, addr:streetnumber={own}, addr:street=Hlavní"
        );
        let things = [
            road(1, (0.0, 300.0), 0.0, "highway=residential, name=Hlavní"),
            road(2, (0.0, 300.0), 50.0, "highway=residential, name=Zadní"),
            point(1, (100.0, 15.0), "addr:housenumber=9, addr:street=Hlavní"),
            point(2, (160.0, 15.0), &tags),
        ];
        let house = "addr:housenumber=123/5, addr:conscriptionnumber=123, addr:streetnumber=5";
        street(&ask("cz", &things, &[], &point(9, (100.0, 27.0), house))).map(str::to_string)
    };
    assert_eq!(street("88/5").as_deref(), Some("Zadní"));
    assert_eq!(street("123/7").as_deref(), Some("Hlavní"));
}

#[test]
fn a_czech_house_on_a_street_has_an_address_in_its_village_too() {
    let near = [
        road(1, (0.0, 300.0), 0.0, "highway=residential, name=Hlavní"),
        point(1, (100.0, 15.0), "addr:conscriptionnumber=9, addr:street=Hlavní, addr:place=Dvorce"),
    ];
    let other = |country: &str, tags: &str| {
        let in_place = ask(country, &near, &[], &point(9, (130.0, 15.0), tags)).in_place?;
        let Named::Text(place) = in_place.place else { panic!("{:?}", in_place.place) };
        Some(format!("{place} {} ({})", in_place.numbers.join(";"), in_place.why))
    };
    let both = "addr:housenumber=123/5, addr:conscriptionnumber=123, addr:streetnumber=5, addr:street=Hlavní";
    let named = format!("{both}, addr:place=Lhota");
    assert_eq!(other("cz", &named).as_deref(), Some("Lhota 123 (own place)"));
    assert_eq!(other("sk", &named).as_deref(), Some("Lhota 123 (own place)"));
    // its neighbour says which village it is
    assert_eq!(other("cz", both).as_deref(), Some("Dvorce 123 (part)"));
    assert_eq!(
        other("cz", "addr:housenumber=123/5, addr:street=Hlavní").as_deref(),
        Some("Dvorce 123 (part)")
    );
    // if nobody says which part it is: the number is there once in a Slovak municipality, but in a Czech one maybe twice
    let nobody = |country: &str| {
        let border = area(
            Id::Relation(1),
            (-900.0, -900.0),
            (900.0, 900.0),
            "boundary=administrative, admin_level=8, name=Obec",
        );
        ask(country, &[border], &[], &point(9, (130.0, 15.0), both)).in_place
    };
    assert_eq!(nobody("sk").map(|p| (p.place, p.why)), Some((Named::Object(Id::Relation(1)), "town")));
    assert_eq!(nobody("cz"), None);
    // nobody says whose number that is, or it is one of another count
    assert_eq!(other("cz", "addr:housenumber=5, addr:street=Hlavní"), None);
    assert_eq!(other("cz", "addr:housenumber=ev.5, addr:provisionalnumber=5, addr:street=Hlavní"), None);
    // that is its only address already
    assert_eq!(other("cz", "addr:housenumber=123, addr:conscriptionnumber=123, addr:place=Dvorce"), None);
    let twice = "addr:housenumber=123, addr:conscriptionnumber=123, addr:street=Dvorce, addr:place=Dvorce";
    assert_eq!(other("cz", twice), None);
    // in Hungary it is the land register's number, elsewhere "123/5" is a flat or half a house
    assert_eq!(other("hu", &named), None);
    assert_eq!(other("at", &named), None);
}

#[test]
fn a_back_road_whose_houses_name_another_street_loses() {
    let mut town = vec![
        road(1, (-200.0, 200.0), 0.0, "highway=residential, name=Hauptstraße"),
        road(2, (-200.0, 200.0), 60.0, "highway=service, name=Hintergasse"),
    ];
    let shop = shop(0.0, 50.0);
    assert_eq!(street(&ask("de", &town, &[], &shop)), Some("Hintergasse"));
    // the houses stand along it, and say Hauptstraße
    for n in 0..4 {
        let place = (-45.0 + 30.0 * n as f64, 40.0);
        town.push(point(n, place, &format!("addr:housenumber={}, addr:street=Hauptstraße", 2 * n + 2)));
    }
    assert_eq!(street(&ask("de", &town, &[], &shop)), Some("Hauptstraße"));
}

#[test]
fn a_road_has_the_name_of_the_side() {
    let what = "highway=residential, name=Rue Haute - Rue Basse, name:left=Rue Haute, name:right=Rue Basse";
    let town = [
        road(1, (-200.0, 200.0), 0.0, what),
        point(1, (0.0, 9.0), "addr:housenumber=4, addr:street=Rue Haute, addr:postcode=1000"),
        point(2, (80.0, -9.0), "addr:housenumber=5, addr:street=Rue Basse, addr:postcode=1180"),
    ];
    let side = |north: f64| {
        let answer = ask("be", &town, &[], &shop(0.0, north));
        assert_eq!(answer.street.as_ref().unwrap().0.road, Some(Id::Way(1)));
        (street(&answer).unwrap().to_string(), postcode(&answer).unwrap().to_string())
    };
    assert_eq!(side(7.0), ("Rue Haute".into(), "1000".into()));
    assert_eq!(side(-7.0), ("Rue Basse".into(), "1180".into()));
    // the next house with this side's name is much farther than the one across the road
    let far = [
        town[0].clone(),
        point(1, (-55.0, 9.0), "addr:housenumber=4, addr:street=Rue Haute"),
        point(2, (0.0, -2.0), "addr:housenumber=5, addr:street=Rue Basse"),
    ];
    assert_eq!(street(&ask("be", &far, &[], &shop(0.0, 2.0))), Some("Rue Haute"));
    // also where nobody on this side says it
    assert_eq!(street(&ask("be", &town[..2], &[], &shop(0.0, -7.0))), Some("Rue Basse"));
}

#[test]
fn what_it_says_itself_comes_first() {
    let town = [
        road(1, (-200.0, 200.0), 0.0, "highway=residential, name=Sankt-Ulrichs-Weg"),
        point(1, (0.0, 10.0), "addr:housenumber=4, addr:street=Ring, addr:postcode=6020, addr:city=Hall"),
    ];
    let own = "amenity=cafe, addr:street=St.Ulrichs-Weg, addr:postcode=A-6060, addr:city=Thaur, addr:housenumber=1;3";
    let answer = ask("at", &town, &[], &point(9, (0.0, 12.0), own));
    assert_eq!((street(&answer), postcode(&answer)), (Some("St.Ulrichs-Weg"), Some("6060")));
    assert_eq!(answer.numbers, ["1", "3"]);
    assert_eq!(answer.town, Some((Named::Text("Thaur".into()), "own")));
    // the road is spelled another way
    assert_eq!(answer.street.unwrap().0.road, Some(Id::Way(1)));
}

#[test]
fn a_streets_relation_speaks_for_its_houses_and_they_for_their_neighbours() {
    let town = [point(1, (0.0, 0.0), "addr:housenumber=4")];
    let members = vec![(Id::Node(1), "house".into())];
    let what = tags("type=associatedStreet, name=Rue Basse");
    let groups = [Group { id: Id::Relation(1), tags: what, members }];
    assert_eq!(street(&ask("fr", &town, &groups, &town[0])), Some("Rue Basse"));
    assert_eq!(street(&ask("fr", &town, &groups, &shop(12.0, 0.0))), Some("Rue Basse"));
}

#[test]
fn a_shop_has_the_number_of_its_house_and_a_school_around_the_house_has_not() {
    let house = "building=yes, addr:housenumber=7, addr:street=Ring";
    let town = [area(Id::Way(1), (0.0, 0.0), (20.0, 20.0), house)];
    let numbers = |asked: &Thing| ask("de", &town, &[], asked).numbers;
    assert_eq!(numbers(&shop(4.0, 4.0)), ["7"]);
    assert!(numbers(&shop(40.0, 4.0)).is_empty());
    let school = area(Id::Way(2), (-50.0, -50.0), (70.0, 70.0), "amenity=school, name=Schule");
    assert!(numbers(&school).is_empty());
}

/// Two municipalities side by side with a street on their border, each with a village.
fn border_street() -> Vec<Thing> {
    let border = "boundary=administrative, admin_level=8, name=";
    let mut all = vec![
        area(Id::Relation(1), (-3000.0, 0.0), (3000.0, 3000.0), &format!("{border}Nordgemeinde")),
        area(Id::Relation(2), (-3000.0, -3000.0), (3000.0, 0.0), &format!("{border}Südgemeinde")),
        point(100, (0.0, 1500.0), "place=village, name=Norddorf"),
        point(200, (0.0, -1500.0), "place=village, name=Süddorf"),
        road(3, (-400.0, 400.0), 0.0, "highway=residential, name=Grenzweg"),
    ];
    for n in 0..5 {
        let east = 20.0 * n as f64;
        let (north, south) =
            ("addr:postcode=1111, addr:city=Norddorf", "addr:postcode=2222, addr:city=Süddorf");
        let house = "addr:street=Grenzweg, addr:housenumber=";
        // (the nearest house of a shop at 0, 8 is the one across the street)
        all.push(point(10 + n, (east + 40.0, 9.0), &format!("{house}{}, {north}", 2 * n + 1)));
        all.push(point(20 + n, (east, -9.0), &format!("{house}{}, {south}", 2 * n + 2)));
    }
    all
}

#[test]
fn across_a_border_is_another_town() {
    let answer = ask("lu", &border_street(), &[], &shop(0.0, 8.0));
    assert_eq!((street(&answer), postcode(&answer)), (Some("Grenzweg"), Some("1111")));
    assert_eq!(answer.town.unwrap().0, Named::Object(Id::Node(100)));
}

#[test]
fn the_village_or_the_municipality_is_the_town() {
    let (town, shop) = (border_street(), shop(0.0, 8.0));
    let (border, village) = (Named::Object(Id::Relation(1)), Named::Object(Id::Node(100)));
    let in_luxembourg = ask("lu", &town, &[], &shop);
    assert_eq!(in_luxembourg.town.unwrap().0, village);
    assert!(in_luxembourg.parts.contains(&(Role::Municipality, border.clone())));
    // (and in Croatia, where the municipality is called "Grad Samobor", and where only documents were read)
    for country in ["hr", "md", "rs"] {
        assert_eq!(ask(country, &town, &[], &shop).town.unwrap().0, village, "{country}");
    }
    let in_austria = ask("at", &town, &[], &shop);
    assert_eq!(in_austria.town.unwrap().0, border);
    assert!(in_austria.parts.contains(&(Role::Suburb, village)));
}

#[test]
fn a_name_that_a_border_does_not_show_stays_as_written() {
    let border =
        "boundary=administrative, admin_level=10, name=Katastralgemeinde Kamegg, official_name=Kamegg";
    let town = [area(Id::Relation(1), (-500.0, -500.0), (500.0, 500.0), border)];
    let answer = ask("at", &town, &[], &point(9, (0.0, 0.0), "shop=bakery, addr:city=Kamegg"));
    assert_eq!(answer.town.unwrap().0, Named::Text("Kamegg".into()));
}

#[test]
fn only_what_stands_on_a_street_has_one() {
    let town = border_street();
    let village = ask("at", &town, &[], &town[2]);
    assert_eq!((village.kind, street(&village)), (Kind::District, None));
    let forest = area(Id::Way(50), (0.0, 5.0), (300.0, 300.0), "landuse=forest, name=Buchholz");
    let forest = ask("at", &town, &[], &forest);
    assert_eq!((forest.kind, street(&forest)), (Kind::Other, None));
    let border = ask("at", &town, &[], &town[0]);
    assert_eq!((border.kind, postcode(&border)), (Kind::City, None));
}

#[test]
fn a_house_without_a_street_asks_its_own_hamlet_first() {
    let hof = |id, east: f64, number: u32, code: &str| {
        let what = format!("addr:housenumber={number}, addr:place=Hof, addr:postcode={code}");
        point(id, (east, 0.0), &what)
    };
    let mut town = vec![hof(1, 60.0, 1, "3830")];
    for n in 2..7 {
        let place = (10.0 * n as f64, 15.0);
        town.push(point(n, place, &format!("addr:housenumber={n}, addr:street=Ring, addr:postcode=3812")));
    }
    let asked = point(9, (30.0, 0.0), "addr:housenumber=2, addr:place=Hof");
    assert_eq!(postcode(&ask("at", &town, &[], &asked)), Some("3830"));
}

#[test]
fn a_house_without_a_street_speaks_for_its_hamlet_only() {
    let mut town = border_street();
    let hamlet = "addr:place=Weiler, addr:housenumber=3, addr:postcode=1111";
    town.push(point(30, (0.0, 60.0), hamlet));
    let weiler = (Role::Suburb, Named::Text("Weiler".into()));
    // the shop's neighbours on Grenzweg name no part, the one in the hamlet behind them does
    let on_the_street = ask("at", &town, &[], &shop(0.0, 8.0));
    assert_eq!((street(&on_the_street), on_the_street.parts.contains(&weiler)), (Some("Grenzweg"), false));
    let in_the_hamlet = ask("at", &town, &[], &shop(0.0, 62.0));
    assert_eq!((street(&in_the_hamlet), in_the_hamlet.parts.contains(&weiler)), (Some("Weiler"), true));
}

/// A city that is a county or a state, with a village just outside.
fn city(level: u8, place: &str, east: f64) -> Vec<Thing> {
    let border = format!("boundary=administrative, admin_level={level}, name=Trier");
    vec![
        area(Id::Relation(1), (-1000.0, -1000.0), (east, 1000.0), &border),
        point(1, (0.0, 0.0), &format!("place={place}, name=Trier")),
        point(2, (east + 300.0, 0.0), "place=village, name=Nachbar"),
        point(3, (east + 10.0, 0.0), "addr:housenumber=1, addr:street=Weg, addr:postcode=22222"),
        point(4, (east - 90.0, 0.0), "addr:housenumber=1, addr:street=Weg, addr:postcode=11111"),
    ]
}

#[test]
fn a_city_that_is_a_county_or_a_state_is_a_municipality() {
    let trier = Named::Object(Id::Node(1));
    for (level, place) in [(6, "city"), (6, "town"), (4, "city")] {
        let answer = ask("de", &city(level, place, 2000.0), &[], &shop(1990.0, 0.0));
        assert_eq!((postcode(&answer), &answer.town.as_ref().unwrap().0), (Some("11111"), &trier));
    }
    // (Berlin is 45 km wide)
    let answer = ask("de", &city(4, "city", 30_000.0), &[], &shop(29_990.0, 0.0));
    assert_eq!(postcode(&answer), Some("11111"));
    assert_eq!(answer.town.unwrap().0, Named::Object(Id::Relation(1)));
}

#[test]
fn a_long_river_is_in_no_town_but_in_a_city_state() {
    let river = |metres: f64, more: &str| {
        let line = vec![at(-metres / 2.0, 10.0), at(metres / 2.0, 10.0)];
        let tags = tags(&format!("waterway=river, name=Ache{more}"));
        Thing { id: Id::Way(60), tags, shape: Shape::Lines(vec![line]) }
    };
    let is_in = |level, river: &Thing| {
        let answer = ask("de", &city(level, "city", 150.0), &[], river);
        assert_eq!(answer.kind, Kind::Other);
        (answer.town.is_some(), answer.postcode.is_some())
    };
    assert_eq!(is_in(8, &river(8_000.0, "")), (true, true));
    assert_eq!(is_in(8, &river(12_000.0, "")), (false, false));
    assert_eq!(is_in(8, &river(12_000.0, ", addr:city=Trier")), (true, false));
    assert_eq!(is_in(4, &river(12_000.0, "")), (true, false));

    // nor in a municipality around the town
    let municipality = |river| {
        let answer = ask("be", &city(8, "village", 150.0), &[], &river);
        answer.parts.iter().any(|(role, _)| *role == Role::Municipality)
    };
    assert_eq!((municipality(river(8_000.0, "")), municipality(river(12_000.0, ""))), (true, false));

    // a part of the city that is longer than its border here says; the line between two cities; an island
    let long = |what| area(Id::Relation(7), (-6_000.0, -50.0), (6_000.0, 50.0), what);
    assert_eq!(is_in(8, &long("boundary=administrative, admin_level=12, name=Au")), (true, true));
    let mut line = river(12_000.0, "");
    line.tags = tags("boundary=administrative, admin_level=8, name=Trier - Konz");
    assert_eq!(is_in(8, &line), (false, false));
    assert_eq!(is_in(8, &long("place=island, name=Werth")), (false, false));

    // (one line of a postcode's border isn't in one either)
    line.tags = tags("boundary=postal_code, name=54290 - 54292");
    assert_eq!(is_in(8, &line), (false, false));
    let postal = long("boundary=postal_code, ref=54290");
    let answer = ask("de", std::slice::from_ref(&postal), &[], &postal);
    assert_eq!(postcode(&answer), Some("54290"));
}

/// Denmark's and Slovenia's addresses have the town of the post office, which is no municipality and not the village.
#[test]
fn where_the_post_names_the_town_the_village_is_a_part() {
    let map = || {
        let house = |code: &str, town: &str| {
            format!("addr:housenumber=1, addr:street=Vej, addr:postcode={code}, addr:city={town}")
        };
        vec![
            area(
                Id::Relation(1),
                (-5_000.0, -5_000.0),
                (5_000.0, 5_000.0),
                "boundary=administrative, admin_level=7, name=Kommune",
            ),
            point(1, (0.0, 200.0), "place=village, name=Landsby"),
            point(2, (4_000.0, 0.0), "place=village, name=Postby"),
            point(3, (0.0, 0.0), &house("8000", "Aarhus C")),
            point(4, (30.0, 0.0), &house("9000", "Postby")),
            point(5, (60.0, 0.0), &house("9000", "Postby")),
        ]
    };
    let village = |answer: &Answer| answer.parts.iter().any(|p| p.1 == Named::Object(Id::Node(1)));
    let town = |asked: &Thing| {
        let answer = ask("dk", &map(), &[], asked);
        assert!(village(&answer));
        answer.town.unwrap().0
    };
    // a town that is on no map, one that is, and that of the houses with the shop's own postcode
    let coded = |code: &str| point(9, (5.0, 5.0), &format!("shop=bakery, name=Brot, addr:postcode={code}"));
    assert_eq!(town(&coded("8000")), Named::Text("Aarhus C".into()));
    assert_eq!(town(&coded("9000")), Named::Object(Id::Node(2)));
    assert_eq!(town(&map()[4]), Named::Object(Id::Node(2)));
    // `addr:village` beside `addr:city` is the part
    let far = |more: &str| point(9, (3_900.0, 0.0), &format!("addr:housenumber=3, addr:city=Postby{more}"));
    assert!(!village(&ask("dk", &map(), &[], &far(""))));
    assert!(village(&ask("dk", &map(), &[], &far(", addr:village=Landsby"))));
}

#[test]
fn a_town_keeps_its_written_name() {
    let town = point(1, (300.0, 0.0), "place=town, name=Købing Falster, alt_name=Købing F");
    let house = point(9, (0.0, 0.0), "addr:housenumber=1, addr:street=Vej, addr:city=Købing F");
    let answer = |country: &str, more: &[Thing]| {
        let things = [&[town.clone(), house.clone()], more].concat();
        let answer = ask(country, &things, &[], &house);
        (answer.town.unwrap().0, answer.town_place)
    };
    let (written, mapped) = (Named::Text("Købing F".into()), Id::Node(1));
    for country in ["dk", "lu"] {
        assert_eq!(answer(country, &[]), (written.clone(), Some(mapped)));
    }
    // where the town is the municipality, it is the one on the map
    assert_eq!(answer("de", &[]), (Named::Object(mapped), None));
    // not a farm in another municipality that shows the name
    let farm = point(2, (4_000.0, 0.0), "place=farm, name=Købing F");
    let border = "boundary=administrative, admin_level=7, name=Kommune";
    let municipality = area(Id::Relation(3), (-1_000.0, -1_000.0), (1_000.0, 1_000.0), border);
    assert_eq!(answer("dk", &[farm, municipality]), (written, Some(mapped)));
}

/// Germany's smallest borders are the register's villages, also where no settlement has their name.
#[test]
fn a_border_of_level_11_is_a_part_of_the_town() {
    let border = |level: u8, name: &str| {
        let what = format!("boundary=administrative, admin_level={level}, name={name}");
        area(Id::Relation(level.into()), (-900.0, -900.0), (900.0, 900.0), &what)
    };
    let house = point(9, (0.0, 0.0), "addr:housenumber=1, addr:street=Weg");
    let things = [border(8, "Stadt"), border(10, "Süd"), border(11, "Oberdorf"), house.clone()];
    let parts = ask("de", &things, &[], &house).parts;
    assert!(parts.contains(&(Role::Neighbourhood, Named::Object(Id::Relation(11)))));
}

#[test]
fn the_posts_town_is_that_of_the_same_postcode_however_it_is_written() {
    let village = point(1, (300.0, 0.0), "place=village, name=Landsby");
    let town = |country: &str, code: &str, written: &str, far: &[Thing]| {
        let house = format!("addr:housenumber=1, addr:street=Vej, addr:postcode={written}, addr:city=Post C");
        let mut things = vec![village.clone(), point(2, (20.0, 0.0), &house)];
        things.extend_from_slice(far);
        let shop = point(9, (0.0, 0.0), &format!("shop=bakery, addr:postcode={code}"));
        ask(country, &things, &[], &shop).town.unwrap().0
    };
    let post = Named::Text("Post C".into());
    for (country, code, written) in [
        ("dk", "8000", "DK-8000"),
        ("ch", "8400", "CH-8400"),
        ("li", "9493", "FL-9493"),
        ("si", "3305", "SI-3305"),
        // (where nearly every house has its own, one of the same post office counts)
        ("gb", "OX14 4PG", "OX14 2AB"),
        ("ie", "T37 F8HK", "T37 A123"),
        ("pt", "2725-079", "2725-001"),
    ] {
        assert_eq!(town(country, code, written, &[]), post, "{country}");
    }
    assert_eq!(town("gb", "OX14 4PG", "OX1 2AB", &[]), Named::Object(village.id));
    // a house with another postcode says nothing, whether somebody far away has this one or not
    let far = point(3, (400_000.0, 0.0), "addr:housenumber=1, addr:postcode=8000, addr:city=Aarhus");
    assert_eq!(town("dk", "8000", "9000", &[]), Named::Object(village.id));
    assert_eq!(town("dk", "8000", "9000", &[far]), Named::Object(village.id));
    // one that names no postcode does, after those with the same one, however near it is
    assert_eq!(town("dk", "8000", "", &[]), post);
    let same = point(3, (60.0, 0.0), "addr:housenumber=5, addr:postcode=8000, addr:city=Aarhus C");
    assert_eq!(town("dk", "8000", "", &[same]), Named::Text("Aarhus C".into()));
}

#[test]
fn the_post_does_not_stop_at_a_municipality() {
    let area = |id, w: f64, e: f64, what: &str| area(Id::Relation(id), (w, -3000.0), (e, 3000.0), what);
    let town = [
        area(1, -3000.0, 0.0, "boundary=administrative, admin_level=8, name=Westen"),
        area(2, 0.0, 3000.0, "boundary=administrative, admin_level=8, name=Osten"),
        point(1, (8.0, 0.0), "addr:housenumber=2, addr:street=Weg, addr:postcode=9495, addr:city=Triesen"),
        point(2, (-60.0, 0.0), "addr:housenumber=9, addr:street=Weg, addr:postcode=9490, addr:city=Vaduz"),
    ];
    let shop = |what: &str| point(9, (-8.0, 0.0), &format!("shop=bakery, name=Brot, addr:street=Weg{what}"));
    let shown = |things: &[Thing], what: &str| {
        let town = ask("ch", things, &[], &shop(what)).town.map(|t| t.0);
        town.map(|t| if let Named::Text(t) = t { t } else { "an object".into() })
    };
    assert_eq!(shown(&town, ", addr:postcode=9495").as_deref(), Some("Triesen"));
    // without a postcode a house in the same municipality is the better witness
    assert_eq!(shown(&town, "").as_deref(), Some("Vaduz"));
    // abroad the same digits are another postcode
    let country = area(3, -9000.0, 0.0, "boundary=administrative, admin_level=2, name=Schweiz, ISO3166-1=CH");
    assert_ne!(shown(&[&town[..], &[country]].concat(), ", addr:postcode=9495").as_deref(), Some("Triesen"));
    // also if only a province says where that is
    let what = "boundary=administrative, admin_level=4, name=St. Gallen, ISO3166-2=CH-SG";
    let province = area(3, -9000.0, 0.0, what);
    let with_province = [&town[..], std::slice::from_ref(&province)].concat();
    assert_ne!(shown(&with_province, ", addr:postcode=9495").as_deref(), Some("Triesen"));
    // where no municipality has a border, a house abroad is no witness either, with a postcode or without
    let country = area(3, -9000.0, 0.0, "boundary=administrative, admin_level=2, name=Schweiz, ISO3166-1=CH");
    let silent = point(1, (8.0, 0.0), "addr:housenumber=2, addr:street=Weg, addr:city=Triesen");
    for abroad in [town[2].clone(), silent] {
        let answer =
            |more: &[Thing]| ask("ch", &[std::slice::from_ref(&abroad), more].concat(), &[], &shop(""));
        assert_eq!(answer(&[]).town.unwrap().0, Named::Text("Triesen".into()));
        for land in [&country, &province] {
            let answer = answer(std::slice::from_ref(land));
            assert_eq!((&answer.postcode, &answer.town), (&None, &None));
        }
    }
}

#[test]
fn a_province_says_its_country() {
    // in Luxembourg the village is the town, in Austria the municipality
    let village = Named::Object(Id::Node(100));
    let town = |border: &str| {
        let border = area(
            Id::Relation(3),
            (-9000.0, -9000.0),
            (9000.0, 9000.0),
            &format!("boundary=administrative, {border}"),
        );
        ask("at", &[&border_street()[..], &[border]].concat(), &[], &shop(0.0, 8.0)).town.unwrap().0
    };
    assert_ne!(town("admin_level=4, name=Mitte"), village);
    assert_eq!(town("admin_level=4, name=Mitte, ISO3166-2=LU-ME"), village);
    // the country's own border comes first
    assert_ne!(town("admin_level=2, name=Land, ISO3166-1=AT, ISO3166-2=LU-ME"), village);
}

#[test]
fn a_village_alone_is_not_the_posts_town() {
    let house = "addr:housenumber=7, addr:postcode=3305";
    let things = [
        point(1, (300.0, 0.0), "place=village, name=Vas"),
        point(2, (20.0, 0.0), &format!("{house}, addr:village=Vas")),
        point(3, (90.0, 0.0), &format!("{house}, addr:city=Vransko, addr:village=Vas")),
    ];
    for asked in [things[1].clone(), point(9, (0.0, 0.0), "shop=bakery, addr:postcode=3305")] {
        let answer = ask("si", &things, &[], &asked);
        assert_eq!(answer.town.unwrap().0, Named::Text("Vransko".into()));
        assert!(answer.parts.iter().any(|p| p.1 == Named::Object(Id::Node(1))));
    }
}

#[test]
fn a_shop_far_from_the_middle_of_a_large_building_is_in_it() {
    let mall = "building=retail, addr:housenumber=7, addr:street=Ring";
    let town = [
        area(Id::Way(1), (0.0, 0.0), (500.0, 60.0), mall),
        road(2, (400.0, 600.0), 65.0, "highway=service, name=Hinten"),
    ];
    let answer = ask("de", &town, &[], &shop(480.0, 50.0));
    assert_eq!((street(&answer), &answer.numbers[..]), (Some("Ring"), &["7".to_string()][..]));
}

#[test]
fn a_pond_or_a_postcode_in_a_yard_has_no_house_number() {
    let house = "building=yes, addr:housenumber=7, addr:street=Ring";
    let town = [area(Id::Way(1), (0.0, 0.0), (40.0, 40.0), house)];
    let pond = area(Id::Way(2), (10.0, 10.0), (20.0, 20.0), "natural=water, name=Teich");
    for asked in [pond, point(9, (20.0, 20.0), "place=postcode, postal_code=12345")] {
        let answer = ask("de", &town, &[], &asked);
        assert_eq!((answer.kind, street(&answer), answer.numbers.len()), (Kind::Other, None, 0));
    }
}

#[test]
fn what_others_can_feel_of_an_object_is_near_it() {
    // an outline that crosses itself, with two halves of nearly the same size
    let ring = [(0.0, 0.0), (20.0, 20.0), (20.0, 0.0), (0.0, 20.2), (0.0, 0.0)];
    let bow = Shape::Area(vec![ring.iter().map(|p| at(p.0, p.1)).collect()]);
    let bow = Thing { id: Id::Way(1), tags: tags("building=yes, addr:housenumber=1"), shape: bow };
    assert!(bow.bounds().unwrap().has(owm_address::evidence::middle(&bow.shape).unwrap()));
    // the evidence of an object is of the same use as the object
    let village = point(1, (0.0, 0.0), "place=village, name:be-tarask=Dorf");
    assert_eq!(village.evidence(), None);
    assert!(Evidence::new([&village], &[]).settlements.is_empty());
}

#[test]
fn the_town_is_what_shows_the_written_name() {
    let border = |name: &str| {
        area(
            Id::Relation(1),
            (-5000.0, -5000.0),
            (5000.0, 5000.0),
            &format!("boundary=administrative, admin_level=8, name={name}"),
        )
    };
    let town = |name: &str, place: &str| {
        let shop = point(9, (0.0, 0.0), &format!("shop=bakery, addr:city={name}"));
        ask("at", &[border(name), point(1, (100.0, 0.0), place)], &[], &shop).town.unwrap().0
    };
    let (its_border, its_place) = (Named::Object(Id::Relation(1)), Named::Object(Id::Node(1)));
    assert_eq!(town("Zell am See", "place=town, name=Zell am See"), its_place);
    assert_eq!(
        town(
            "St. Wolfgang im Salzkammergut",
            "place=village, name=St. Wolfgang, official_name=St. Wolfgang im Salzkammergut"
        ),
        its_border
    );
    // the settlement has the municipality's name without what is added to it
    assert_eq!(town("Rennweg", "place=village, name=Rennweg"), Named::Object(Id::Node(1)));
    let shop = point(9, (0.0, 0.0), "shop=bakery, addr:city=Rennweg");
    let long = point(9, (0.0, 0.0), "shop=bakery, addr:city=Rennweg am Katschberg");
    let village = point(1, (900.0, 0.0), "place=village, name=Rennweg");
    let hamlet = point(2, (50.0, 0.0), "place=hamlet, name=Gries");
    let things = [border("Rennweg am Katschberg"), village, hamlet];
    let answer = ask("at", &things, &[], &shop);
    assert_eq!(answer.parts, ask("at", &things, &[], &long).parts);
    assert_eq!((answer.town.unwrap().0, answer.parts.len()), (its_border.clone(), 3));
    assert_eq!(ask("be", &things, &[], &shop).town.unwrap().0, its_place);
    // the settlement stays, also beside a nearer one
    let village =
        |id: i64, east: f64, name: &str| point(id, (east, 0.0), &format!("place=village, name={name}"));
    let things = [border("Rennweg am Katschberg"), village(1, 900.0, "Rennweg"), village(2, 50.0, "Gries")];
    assert!(ask("at", &things, &[], &shop).parts.contains(&(Role::Suburb, its_place.clone())));
    // and where nothing on the map is called Rennweg
    let only_border = [border("Rennweg am Katschberg")];
    assert_eq!(ask("at", &only_border, &[], &shop).town.unwrap().0, its_border);
    // the post's districts
    let shop = point(9, (0.0, 0.0), "shop=bakery, addr:city=Praha 4 - Háje");
    assert_eq!(ask("cz", &[border("Praha")], &[], &shop).town.unwrap().0, its_border);
    // but not another village beside the one that the municipality has its name from
    let shop = point(9, (0.0, 0.0), "shop=bakery, addr:city=Davos Wiesen");
    let village = point(1, (100.0, 0.0), "place=village, name=Davos Wiesen");
    let things = [border("Davos"), village, point(2, (3000.0, 0.0), "place=town, name=Davos")];
    assert_eq!(ask("ch", &things, &[], &shop).town.unwrap().0, its_place);
    // (" - " stands between two languages too)
    assert_eq!(town("Zlín", "place=suburb, name=Zlín - centrum"), its_border);
    // the state has the name of the city next door: the city is meant
    let state = area(
        Id::Relation(4),
        (-9000.0, -9000.0),
        (9000.0, 9000.0),
        "boundary=administrative, admin_level=4, name=Salzburg",
    );
    let city = point(1, (7000.0, 0.0), "place=city, name=Salzburg");
    let shop = point(9, (0.0, 0.0), "shop=bakery, addr:city=Salzburg");
    let answer = ask("at", &[state, border("Bergheim"), city], &[], &shop);
    assert_eq!(answer.town.unwrap().0, its_place);
}

/// A municipality with a village of its own name far away, and a place in the next one that has an old name in common.
fn namesakes() -> Vec<Thing> {
    let border = "boundary=administrative, admin_level=8, name=";
    vec![
        area(Id::Relation(1), (-5000.0, -500.0), (1000.0, 500.0), &format!("{border}Thaya")),
        area(Id::Relation(2), (1000.0, -500.0), (5000.0, 500.0), &format!("{border}Nachbar")),
        point(1, (-4500.0, 0.0), "place=village, name=Thaya"),
        point(2, (1500.0, 0.0), "place=hamlet, name=Oberndorf, old_name=Thaya"),
        point(3, (1600.0, 0.0), "place=hamlet, name=Neuhof"),
    ]
}

#[test]
fn a_namesake_across_the_border_is_another_place() {
    let town = namesakes();
    let answer = ask("at", &town, &[], &shop(0.0, 0.0));
    assert_eq!(answer.town.unwrap().0, Named::Object(Id::Node(1)));
    // also if it is written, and the municipality has no village of its name
    let written = point(9, (0.0, 0.0), "shop=bakery, addr:city=Thaya");
    let answer = ask("at", &[&town[..2], &town[3..]].concat(), &[], &written);
    assert_eq!(answer.town.unwrap().0, Named::Object(Id::Relation(1)));
    let own = point(9, (0.0, 0.0), "shop=bakery, addr:suburb=Neuhof");
    let parts = ask("at", &town, &[], &own).parts;
    assert!(parts.contains(&(Role::Suburb, Named::Text("Neuhof".into()))), "{parts:?}");
}

#[test]
fn a_section_is_the_town_of_an_address_only_if_it_is_a_place() {
    let border = "boundary=administrative, name=";
    let ask_in = |place: &str| {
        let town = [
            area(
                Id::Relation(1),
                (-5000.0, -5000.0),
                (5000.0, 5000.0),
                &format!("{border}Stadt, admin_level=8"),
            ),
            area(Id::Relation(2), (-900.0, -900.0), (900.0, 900.0), &format!("{border}Ort, admin_level=9")),
            point(1, (0.0, 0.0), place),
        ];
        let town = ask("de", &town, &[], &point(9, (0.0, 0.0), "shop=bakery, addr:city=Ort")).town;
        town.unwrap().0
    };
    assert_eq!(ask_in("place=hamlet, name=Ort"), Named::Object(Id::Node(1)));
    assert_eq!(ask_in("place=suburb, name=Ort"), Named::Object(Id::Relation(1)));
}

#[test]
fn where_the_village_is_the_town_a_citys_district_is_not() {
    let border = |id, half: f64, what: &str| {
        let what = format!("boundary=administrative, {what}");
        area(Id::Relation(id), (-half, -half), (half, half), &what)
    };
    let town_in = |country: &str, level: u8, place: &str| {
        let things = [
            border(1, 5000.0, &format!("admin_level={level}, name=Stadt")),
            border(2, 900.0, "admin_level=9, name=Ort"),
            point(1, (0.0, 0.0), &format!("place={place}, name=Ort")),
        ];
        ask(country, &things, &[], &point(9, (10.0, 0.0), "shop=bakery")).town.unwrap().0
    };
    let town_of = |place: &str| town_in("ee", 7, place);
    assert_eq!(town_of("village"), Named::Object(Id::Node(1)));
    assert_eq!(town_of("suburb"), Named::Object(Id::Relation(1)));
    // but in Belgium it is: "2610 Wilrijk"
    assert_eq!(town_in("be", 8, "suburb"), Named::Object(Id::Node(1)));
}

#[test]
fn a_road_with_one_word_more_is_the_written_one_if_no_other_is() {
    let house = point(9, (0.0, 8.0), "addr:housenumber=1, addr:street=Rizzijeva");
    let ulica = road(1, (-90.0, 90.0), 0.0, "highway=residential, name=Rizzijeva ulica");
    let link = |more: &[Thing]| {
        let things = [&[house.clone(), ulica.clone()], more].concat();
        let street = ask("hr", &things, &[], &house).street.unwrap().0;
        assert_eq!(street.name, "Rizzijeva");
        street.road
    };
    assert_eq!(link(&[]), Some(Id::Way(1)));
    // (another piece of it)
    assert_eq!(
        link(&[road(2, (90.0, 150.0), 0.0, "highway=residential, name=Rizzijeva ulica")]),
        Some(Id::Way(1))
    );
    assert_eq!(link(&[road(2, (-90.0, 90.0), 60.0, "highway=residential, name=Mala Rizzijeva")]), None);
    // (150 m away, but called as written)
    let same = road(2, (-90.0, 90.0), 150.0, "highway=residential, name=Rizzijeva");
    assert_eq!(link(&[same]), Some(Id::Way(2)));
}

#[test]
fn bratislava_and_kosice_have_a_level_of_their_own() {
    let border = |id, half: f64, what: &str| {
        let what = format!("boundary=administrative, {what}");
        area(Id::Relation(id), (-half, -half), (half, half), &what)
    };
    let things = [
        border(1, 9000.0, "admin_level=5, name=Mesto"),
        border(2, 5000.0, "admin_level=6, name=okres Mesto II"),
        border(3, 900.0, "admin_level=9, name=Mesto-Barca"),
        point(1, (0.0, 0.0), "place=suburb, name=Barca"),
    ];
    let answer = ask("sk", &things, &[], &point(9, (10.0, 0.0), "shop=bakery"));
    assert_eq!(answer.town.unwrap().0, Named::Object(Id::Relation(1)));
    let district = ask("sk", &things, &[], &things[1]);
    assert_eq!(district.kind, Kind::County);
}

#[test]
fn beside_a_hamlet_the_village_is_named_too_but_not_beside_a_suburb() {
    let has_village = |section: &str, own: &str| {
        let border = "boundary=administrative, admin_level";
        let town = [
            area(Id::Relation(1), (-5000.0, -5000.0), (5000.0, 5000.0), &format!("{border}=8, name=Stadt")),
            area(
                Id::Relation(2),
                (-3000.0, -3000.0),
                (3000.0, 3000.0),
                &format!("{border}=9, name={section}"),
            ),
            point(1, (100.0, 0.0), "place=hamlet, name=Weiler"),
            point(2, (0.0, 100.0), "place=suburb, name=Vorstadt"),
            point(3, (2000.0, 0.0), "place=village, name=Dorf"),
        ];
        let shop = point(9, (0.0, 0.0), &format!("shop=bakery, addr:city=Stadt{own}"));
        ask("at", &town, &[], &shop).parts.iter().any(|p| p.1 == Named::Object(Id::Node(3)))
    };
    assert!(has_village("Nord", ", addr:suburb=Weiler"));
    assert!(has_village("Nord", ", addr:suburb=Not on the map"));
    assert!(!has_village("Nord", ", addr:suburb=Vorstadt"));
    // the hamlet that the section is called after
    assert!(has_village("Weiler", ""));
}

#[test]
fn a_section_with_several_villages_does_not_say_which_one_it_is() {
    let border = "boundary=administrative, admin_level";
    let town = [
        area(Id::Relation(1), (-5000.0, -5000.0), (5000.0, 5000.0), &format!("{border}=8, name=Stadt")),
        area(Id::Relation(2), (-3000.0, -3000.0), (3000.0, 3000.0), &format!("{border}=9, name=Dorf")),
        point(1, (2000.0, 0.0), "place=village, name=Dorf"),
        point(2, (100.0, 0.0), "place=village, name=Nachbardorf"),
        point(3, (50.0, 0.0), "place=hamlet, name=Weiler"),
        point(4, (10.0, 0.0), "place=farm, name=Hof"),
    ];
    for own in ["", ", addr:suburb=Dorf"] {
        let shop = point(9, (0.0, 0.0), &format!("shop=bakery, addr:city=Stadt{own}"));
        let parts = ask("de", &town, &[], &shop).parts;
        let has = |id| parts.iter().any(|p| p.1 == Named::Object(Id::Node(id)));
        // the nearest village, and the hamlet that is nearer still; nobody lives in a farm because it is near
        assert!(has(2) && has(3) && !has(4), "{own}: {parts:?}");
    }
    // the hamlet is nearer, but in the next section
    let shop = point(9, (-3010.0, 0.0), "shop=bakery, addr:city=Stadt");
    let beside = [
        &town[..],
        &[
            area(
                Id::Relation(3),
                (-5000.0, -3000.0),
                (-3000.0, 3000.0),
                &format!("{border}=9, name=Neudorf"),
            ),
            point(5, (-2990.0, 0.0), "place=hamlet, name=Grenzweiler"),
            point(6, (-4000.0, 0.0), "place=hamlet, name=Neuweiler"),
        ],
    ]
    .concat();
    let parts = ask("de", &beside, &[], &shop).parts;
    let has = |id| parts.iter().any(|p| p.1 == Named::Object(Id::Node(id)));
    assert!(has(6) && !has(5), "{parts:?}");
    let shop = point(9, (1900.0, 0.0), "shop=bakery, addr:city=Stadt");
    assert!(ask("de", &town, &[], &shop).parts.iter().all(|p| p.1 != Named::Object(Id::Node(2))));
    // but one that is called after a suburb is that suburb
    let mut city = town.clone();
    city[2] = point(1, (2000.0, 0.0), "place=suburb, name=Dorf");
    for own in ["", ", addr:suburb=Dorf"] {
        let shop = point(9, (0.0, 0.0), &format!("shop=bakery, addr:city=Stadt{own}"));
        let parts = ask("de", &city, &[], &shop).parts;
        assert!(parts.iter().all(|p| p.1 != Named::Object(Id::Node(2))), "{own}: {parts:?}");
    }
}

#[test]
fn a_part_of_the_name_can_be_mapped_apart() {
    let border = "boundary=administrative, admin_level=8, name=Blankenburg, name:suffix=(Harz)";
    let border = area(Id::Relation(1), (-5000.0, -5000.0), (5000.0, 5000.0), border);
    assert_eq!(border.tags.full_name().as_deref(), Some("Blankenburg (Harz)"));
    assert_eq!(tags("name=Berlin").full_name(), None);
    assert_eq!(tags("name=Blankenburg (Harz), name:suffix=(Harz)").full_name(), None);
    // (a village elsewhere has the whole name)
    let far = point(1, (9000.0, 0.0), "place=village, name=Blankenburg (Harz)");
    let shop = point(9, (0.0, 0.0), "shop=bakery, addr:city=Blankenburg (Harz)");
    let town = ask("de", &[border.clone(), far], &[], &shop).town.map(|t| t.0);
    assert_eq!(town, Some(Named::Object(border.id)));
    // the point with either name is the same place
    for name in ["Blankenburg", "Blankenburg (Harz)"] {
        let point = point(2, (100.0, 0.0), &format!("place=town, name={name}"));
        let things = [border.clone(), point.clone()];
        assert_eq!(ask("de", &things, &[], &border).seat, Some(point.id), "{name}");
        assert_eq!(ask("de", &things, &[], &point).same_as, Some(border.id), "{name}");
    }
    // a title before it is no other town
    let shop = point(9, (0.0, 0.0), "shop=bakery, addr:city=Hansestadt Blankenburg");
    let town = ask("de", std::slice::from_ref(&border), &[], &shop).town.map(|t| t.0);
    assert_eq!(town, Some(Named::Object(border.id)));
    // whoever answers for the neighbours has to ask again when it changes
    let mut plain = border.clone();
    plain.tags = Tags::new(border.tags.iter().filter(|(k, _)| *k != "name:suffix"));
    assert_ne!(border.evidence(), plain.evidence());
}

#[test]
fn a_border_and_the_settlement_it_is_named_after_are_one_place() {
    let border = |id: i64, half: f64, level: u8, name: &str| {
        let what = format!("boundary=administrative, admin_level={level}, name={name}");
        area(Id::Relation(id), (-half, -half), (half, half), &what)
    };
    let town = [
        border(1, 6000.0, 8, "Rombach"),
        border(2, 2000.0, 9, "Rombach"),
        border(3, 1000.0, 10, "Arsdorf"),
        point(1, (1500.0, 0.0), "place=town, name=Rombach"),
        point(2, (100.0, 0.0), "place=village, name=Arsdorf"),
        // namesakes: a smaller one, and one outside
        point(3, (200.0, 0.0), "place=hamlet, name=Arsdorf"),
        point(4, (6500.0, 0.0), "place=city, name=Rombach"),
    ];
    let twins = |country: &str, n: usize| {
        let answer = ask(country, &town, &[], &town[n]);
        (answer.same_as, answer.seat, answer.kind)
    };
    let (relation, node) = (|n| Some(Id::Relation(n)), |n| Some(Id::Node(n)));
    assert_eq!(twins("at", 0), (None, node(1), Kind::City));
    assert_eq!(twins("at", 1), (relation(1), node(1), Kind::City));
    assert_eq!(twins("at", 2), (None, node(2), Kind::District));
    assert_eq!(twins("at", 3).0, relation(1));
    assert_eq!(twins("at", 4).0, relation(3));
    assert_eq!([twins("at", 5).0, twins("at", 6).0], [None, None]);
    // a place lies only in larger ones
    let parts = |n: usize| ask("at", &town, &[], &town[n]).parts;
    assert!(parts(0).iter().chain(&parts(3)).all(|p| p.0 <= Role::Municipality));
    assert!(parts(1).iter().all(|p| p.0 <= Role::Section));
    let farm = point(9, (0.0, 0.0), "place=farm, name=Hof, addr:place=Weiler");
    let hamlet = point(1, (50.0, 0.0), "place=hamlet, name=Weiler");
    let answer = ask("at", &[hamlet, farm.clone()], &[], &farm);
    assert!(answer.parts.contains(&(Role::Suburb, Named::Object(Id::Node(1)))));
    assert!(!parts(4).iter().any(|p| p.1 == Named::Object(Id::Node(3))));
    assert!(parts(5).iter().any(|p| p.1 == Named::Object(Id::Relation(3))));
    // a level that nobody writes in an address is the border of a village too
    assert_eq!((twins("lu", 2), twins("lu", 4).0), ((None, node(2), Kind::District), relation(3)));

    // Vienna's 4th district is called as Vienna is in Polish
    let vienna = [border(1, 6000.0, 4, "Wien, name:pl=Wiedeń"), border(2, 900.0, 9, "Wieden")];
    let points = ["place=city, name=Wien, name:pl=Wiedeń", "place=suburb, name=Wieden"];
    let vienna = [&vienna[..], &[point(1, (0.0, 0.0), points[0]), point(2, (9.0, 0.0), points[1])]].concat();
    let row = |n: usize| ask("at", &vienna, &[], &vienna[n]).same_as;
    assert_eq!([row(0), row(1), row(2), row(3)], [None, None, relation(1), relation(2)]);

    // a section whose town is far from the middle of the larger border keeps its row
    let large = area(
        Id::Relation(1),
        (-12_000.0, -8000.0),
        (12_000.0, 8000.0),
        "boundary=administrative, admin_level=8, name=Ort",
    );
    let section = area(
        Id::Relation(2),
        (7000.0, -2000.0),
        (11_000.0, 2000.0),
        "boundary=administrative, admin_level=9, name=Ort",
    );
    let town = [large, section, point(1, (9000.0, 0.0), "place=town, name=Ort")];
    let answer = ask("at", &town, &[], &town[1]);
    assert_eq!((answer.same_as, answer.seat), (None, node(1)));

    let line = Thing { shape: Shape::Lines(vec![vec![at(0.0, 0.0), at(50.0, 0.0)]]), ..town[0].clone() };
    assert_eq!(ask("at", &[], &[], &line).kind, Kind::Other);
}

#[test]
fn two_villages_of_one_name_are_two_places() {
    // the municipality Berg with the village Berg, and in it a hamlet Berg with a border of its own
    let municipality = "boundary=administrative, admin_level=8, name=Berg";
    let map = [
        area(Id::Relation(1), (-5000.0, -5000.0), (5000.0, 5000.0), municipality),
        area(
            Id::Relation(2),
            (2000.0, 2000.0),
            (4000.0, 4000.0),
            "boundary=administrative, admin_level=9, name=Berg",
        ),
        point(1, (0.0, 0.0), "place=village, name=Berg"),
        point(2, (3000.0, 3000.0), "place=hamlet, name=Berg"),
    ];
    let [large, small, village, hamlet] = [0, 1, 2, 3].map(|n| ask("de", &map, &[], &map[n]));
    assert_eq!((large.same_as, large.seat), (None, Some(map[2].id)));
    assert_eq!((small.same_as, small.seat), (None, Some(map[3].id)));
    assert_eq!((village.same_as, hamlet.same_as), (Some(map[0].id), Some(map[1].id)));
    // without the village the hamlet is what both are named after
    let small = ask("de", &[map[0].clone(), map[1].clone(), map[3].clone()], &[], &map[1]);
    assert_eq!(small.same_as, Some(map[0].id));
}

#[test]
fn a_city_that_is_a_state_is_one_place_and_a_county_of_its_name_is_another() {
    let city = |level: u8, below: &[Thing]| {
        let what = format!("boundary=administrative, admin_level={level}, name=Berlin");
        let state = area(Id::Relation(1), (-9000.0, -9000.0), (9000.0, 9000.0), &what);
        let node = point(1, (3000.0, 0.0), "place=city, name=Berlin");
        let things = [below, &[state.clone(), node.clone()]].concat();
        (ask("de", &things, &[], &state).kind, ask("de", &things, &[], &node).same_as)
    };
    assert_eq!(city(4, &[]), (Kind::City, Some(Id::Relation(1))));
    let what = "boundary=administrative, admin_level=8, name=Berlin";
    let municipality = area(Id::Relation(2), (-4000.0, -4000.0), (4000.0, 4000.0), what);
    assert_eq!(city(6, &[municipality]), (Kind::County, Some(Id::Relation(2))));
}

/// The postcodes that things state, with the town of each.
fn postcodes(things: &[Thing]) -> Vec<(String, Option<Named>)> {
    let evidence = Evidence::new(things, &[]);
    let ask = |t: &Thing| evidence.ask(&Rules::default(), t, "de");
    let mut all = Postcodes::default();
    things.iter().for_each(|t| all.add(t, &ask(t).unwrap()));
    let name = |id| things.iter().find(|t| t.id == id)?.tags.get("name");
    all.iter(name).map(|(_, a)| (a.postcode.unwrap().0, a.town.map(|t| t.0))).collect()
}

#[test]
fn a_postcodes_town_is_one_town_near_its_point_and_far_from_it() {
    let municipality = |id, west, east, name: &str| {
        let what = format!("boundary=administrative, admin_level=8, name={name}");
        area(Id::Relation(id), (west, -20_000.0), (east, 20_000.0), &what)
    };
    let house = |id, east, city: &str| {
        let what = format!("addr:housenumber={id}, addr:street=Weg, addr:postcode=12345, addr:city={city}");
        point(id, (east, 0.0), &what)
    };
    let mut things = vec![
        // (the town is 10 km from the middle)
        municipality(1, -40_000.0, 20_000.0, "Weitstadt"),
        municipality(2, 20_000.0, 30_000.0, "Nabo"),
        point(100, (0.0, 0.0), "place=town, name=Weitstadt"),
        point(101, (25_000.0, 0.0), "place=town, name=Nabo"),
    ];
    things.extend((1..=4).map(|n| house(n, 14_000.0 + n as f64, "Weitstadt")));
    things.extend((5..=8).map(|n| house(n, 17_000.0 + n as f64, "Weitstadt")));
    things.extend((9..=13).map(|n| house(n, 21_000.0 + n as f64, "Nabo")));
    // the town as its point and as its border, 4 each, against 5
    let town = |n: usize| ask("de", &things, &[], &things[n]).town.unwrap().0;
    assert_ne!(town(4), town(8));
    assert_eq!(postcodes(&things), [("12345".to_string(), Some(town(4)))]);
}

#[test]
fn a_large_area_of_a_postcode_has_a_town() {
    let municipality = "boundary=administrative, admin_level=8, name=Stadt";
    for wide in [4_000.0, 6_000.0] {
        let things = [
            area(Id::Relation(1), (-9_000.0, -9_000.0), (9_000.0, 9_000.0), municipality),
            area(Id::Relation(2), (-wide, -900.0), (wide, 900.0), "boundary=postal_code, postal_code=12345"),
        ];
        let stadt = Some(Named::Object(Id::Relation(1)));
        assert_eq!(postcodes(&things), [("12345".to_string(), stadt)]);
    }
}

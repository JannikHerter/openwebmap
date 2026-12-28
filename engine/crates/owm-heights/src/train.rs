//! Tables from samples of the data. With floating point, but only operations that every processor rounds alike:
//! the same samples give the same tables everywhere.

use crate::plane::{self, Edged, Frame, INPUTS, Raw, SETS, SMALL, Source};
use crate::rans::{Counter, FIXED, Model, train_models};
use crate::tables::{Rule, Tables, Weights};

/// Side of the blocks that name a set of weights.
const BLOCK: usize = plane::BLOCK;

fn blocks(r: &Raw) -> impl Iterator<Item = (usize, usize)> + use<> {
    let (width, height) = (r.frame.width, r.frame.height);
    (0..height).step_by(BLOCK).flat_map(move |y| (0..width).step_by(BLOCK).map(move |x| (x, y)))
}

/// `rounds`: how often weights and the blocks' choices are fitted to each other. Without samples the tables
/// work too, but know nothing.
pub fn train(samples: &[Raw], rules: [Rule; 4], rounds: usize) -> Tables {
    let mut tables = Tables {
        rules,
        weights: [[0; INPUTS]; SETS],
        models: vec![
            Model { starts: std::array::from_fn(|i| i as i16 * 2048), rate: FIXED };
            plane::CONTEXTS
        ],
    };
    let mut choices = by_roughness(samples);
    // from the last rounds on the weights see what a decoder sees
    let mut seen: Vec<Vec<i32>> = samples.iter().map(|r| r.heights.clone()).collect();
    for round in 0..rounds {
        tables.weights = fit(samples, &seen, &choices, (round > 0).then_some(&tables));
        choices = samples.iter().zip(&seen).map(|(r, seen)| plane::choose(seen, r, &tables)).collect();
        if round + 3 == rounds {
            let see =
                |(r, sets): (&Raw, &Vec<u8>)| count(&tables, r, sets, &mut Counter::new(plane::CONTEXTS));
            seen = samples.iter().zip(&choices).map(see).collect();
        }
    }
    let mut counter = Counter::new(plane::CONTEXTS);
    for r in samples {
        count(&tables, r, &plane::choose(&r.heights, r, &tables), &mut counter);
        counter.end();
    }
    tables.models = train_models(&counter);
    tables
}

/// Counts a plane's values. Returns its heights as a decoder will see them.
fn count(tables: &Tables, r: &Raw, sets: &[u8], counter: &mut Counter) -> Vec<i32> {
    let source = Source { heights: &r.heights, sets, classes: &r.classes };
    plane::code(counter, tables, r.frame, source).0.heights
}

/// The first choice: as many blocks in each set, from smooth to rough.
fn by_roughness(samples: &[Raw]) -> Vec<Vec<u8>> {
    let mut order = Vec::new();
    for (n, r) in samples.iter().enumerate() {
        let (width, height) = (r.frame.width, r.frame.height);
        let at = |x: usize, y: usize| i64::from(r.heights[y * width + x]);
        for (b, (x0, y0)) in blocks(r).enumerate() {
            let mut sum = 0;
            for y in (y0 + 1..(y0 + BLOCK).min(height)).step_by(2) {
                for x in (x0 + 1..(x0 + BLOCK).min(width)).step_by(2) {
                    sum += (at(x, y) - at(x - 1, y) - at(x, y - 1) + at(x - 1, y - 1)).abs();
                }
            }
            order.push((sum, n, b));
        }
    }
    order.sort_unstable();
    let mut out: Vec<Vec<u8>> = samples.iter().map(|r| vec![0; blocks(r).count()]).collect();
    let smooth = order.partition_point(|o| o.0 == 0);
    let rough = (order.len() - smooth).max(1);
    for (i, &(_, n, b)) in order.iter().enumerate() {
        out[n][b] = (i.saturating_sub(smooth) * SETS / rough) as u8;
    }
    out
}

type Equations = [[f64; INPUTS + 1]; INPUTS];

/// Least squares, for each set over the blocks that chose it.
fn fit(samples: &[Raw], seen: &[Vec<i32>], choices: &[Vec<u8>], before: Option<&Tables>) -> [Weights; SETS] {
    let mut sums: Vec<Equations> = vec![[[0.0; INPUTS + 1]; INPUTS]; SETS];
    for ((r, seen), choices) in samples.iter().zip(seen).zip(choices) {
        let Frame { width, height, left, top } = r.frame;
        let edged = Edged::new(seen, width);
        let class_columns = r.frame.blocks().0;
        for ((x0, y0), &set) in blocks(r).zip(choices) {
            let (mut rows, mut error) = (Vec::new(), 0.0);
            for y in y0..(y0 + BLOCK).min(height) {
                for x in (x0 + y * 2 % 3..(x0 + BLOCK).min(width)).step_by(3) {
                    let (west, inputs) = edged.look(x, y);
                    let inputs = inputs.map(f64::from);
                    let goal = f64::from(r.heights[y * width + x] - west);
                    let guess = before.map_or(0.0, |t| {
                        inputs
                            .iter()
                            .zip(t.weights[usize::from(set)])
                            .map(|(i, w)| i * f64::from(w) / 8192.0)
                            .sum()
                    });
                    error += (goal - guess) * (goal - guess);
                    rows.push((inputs, goal));
                }
            }
            // blocks that are guessed well count more: bits go with the logarithm of the error
            let class = r.classes[(top + y0) / SMALL * class_columns + (left + x0) / SMALL];
            let step = f64::from(before.map_or(crate::METRE, |t| t.rules[usize::from(class)].step()));
            let weight = 1.0 / (error / rows.len().max(1) as f64 + 0.1 * step * step);
            let sums = &mut sums[usize::from(set)];
            for (inputs, goal) in rows {
                for i in 0..INPUTS {
                    let v = weight * inputs[i];
                    for j in i..INPUTS {
                        sums[i][j] += v * inputs[j];
                    }
                    sums[i][INPUTS] += v * goal;
                }
            }
        }
    }
    std::array::from_fn(|k| solve(&mut sums[k]))
}

fn solve(a: &mut Equations) -> Weights {
    let trace = (0..INPUTS).map(|i| a[i][i]).sum::<f64>() / INPUTS as f64;
    for i in 0..INPUTS {
        for j in 0..i {
            a[i][j] = a[j][i];
        }
        // (keeps weights at 0 that change nothing)
        a[i][i] += trace * 1e-6 + 1e-9;
    }
    for i in 0..INPUTS {
        let first = a[i][i];
        a[i].iter_mut().for_each(|v| *v /= first);
        let row = a[i];
        for (k, other) in a.iter_mut().enumerate() {
            let factor = other[i];
            if k != i && factor != 0.0 {
                other.iter_mut().zip(row).for_each(|(o, r)| *o -= factor * r);
            }
        }
    }
    std::array::from_fn(|i| (a[i][INPUTS] * 8192.0).round().clamp(-32768.0, 32767.0) as i16)
}

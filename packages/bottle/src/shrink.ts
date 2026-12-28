import type { Item, Plan } from "./world/plan.ts";
import { type DayOptions, type DayResult, day } from "./world/world.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

/**
 * Makes a bad day as small as possible while the same rule still fails: a later morning, an
 * earlier evening, then fewer things that happen. What is left is what matters.
 */
export async function shrink(
  bad: DayResult,
  rule: string,
  options: DayOptions,
  tell: (line: string) => void = () => {},
): Promise<{ plan: Plan; result: DayResult; tries: number }> {
  let best = bad;
  let tries = 0;
  const still = async (plan: Plan): Promise<boolean> => {
    tries++;
    const result = await day(plan.seed, { ...options, plan });
    if (!result.violations.some((v) => v.rule === rule)) return false;
    best = result;
    tell(
      `${plan.items.length} items, ${plan.hours.toFixed(1)} h, ${(result.ms / 1000).toFixed(1)} s`,
    );
    return true;
  };
  const when = () => best.violations.find((v) => v.rule === rule)?.at as number;

  const evening = (plan: Plan, spare = 2 * MIN): Plan => ({
    ...plan,
    hours: Math.min(plan.hours, (when() - plan.start + spare) / HOUR),
  });
  for (const hours of [1, 2, 4, 8]) {
    const { plan } = best;
    const start = Math.floor((when() - hours * HOUR) / MIN) * MIN;
    if (start <= plan.start) break;
    const items = plan.items.filter((i) => !("at" in i) || i.at > start + MIN);
    // another start moves the looks at the services, which are 7 minutes apart
    const short = await still(evening({ ...plan, start, items }, 9 * MIN));
    if (short) break;
  }
  if (evening(best.plan).hours < best.plan.hours) await still(evening(best.plan));

  // halves, quarters …, single items
  for (
    let size = Math.ceil(best.plan.items.length / 2);
    size >= 1;
    size = size === 1 ? 0 : Math.ceil(size / 2)
  ) {
    for (let from = 0; from < best.plan.items.length; ) {
      const { plan } = best;
      const items = plan.items.filter((_, i) => i < from || i >= from + size);
      if (!(await still({ ...plan, items }))) from += size;
    }
  }
  // the troubles of who is left
  for (let i = 0; i < best.plan.items.length; i++) {
    const item = best.plan.items[i] as Item;
    if (!("troubles" in item) || !item.troubles.length) continue;
    const items = best.plan.items.with(i, { ...item, troubles: [] });
    await still({ ...best.plan, items });
  }
  return { plan: best.plan, result: best, tries };
}

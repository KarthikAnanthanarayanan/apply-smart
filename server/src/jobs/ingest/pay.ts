// What a job pays, read from its ad by rules: the first amount the ad states as the job's pay, as a range, an "up to" or
// a "from", per year, hour or day. An amount counts only when the words around it make it pay (a unit after it, a pay
// word before it, or "+ super") and nothing beside it makes it something else (an allowance, a referral bonus, salary
// packaging, revenue, a deal's size, another currency), and only within believable limits. Anything unclear is no pay:
// a missing figure is better than a wrong one.

export const PAY_UNITS = ["year", "hour", "day"] as const;
export type PayUnit = (typeof PAY_UNITS)[number];

export interface Pay {
  min?: number;
  max?: number;
  unit: PayUnit;
}

// Believable pay for one job in Australian dollars, by unit.
const LIMITS: Record<PayUnit, [number, number]> = { year: [30_000, 600_000], hour: [15, 250], day: [150, 3_000] };
// The widest believable range: a top more than this many times the bottom is two different things.
const MAX_SPREAD = 3;

const NUMBER = String.raw`(\d{1,3}(?:, ?\d{3})+|\d+)(?:\.(\d{1,4}))?(?:\s?([kK]))?(?![\d,]*\s?(?:m\b|mil|million|b\b|bn\b|billion|%|staff|people|employees|users|customers|clients|students|beds|sites|stores|countries))`;
const CURRENCY = String.raw`(?:AUD\s?\$?|AU\$|A\$|\$)\s?`;
const AMOUNT = new RegExp(String.raw`${CURRENCY}${NUMBER}`, "gi");
// What may join two amounts into a range: "$78,000 - $85,000", "$36–$42", "$80K/yr - $130K/yr", "AUD 180,000 to 190,000".
const RANGE_JOIN = new RegExp(
  String.raw`^\s?(?:p\.?a\.?|/\s?(?:yr|year|hr|hour|h)|hr|ph)?,?\s*(?:-|–|—|−|to|and|up to)\s*(?:${CURRENCY})?${NUMBER}`,
  "i",
);

const UNIT_AFTER: [RegExp, PayUnit][] = [
  [
    /^\+?\s*(?:\+\s*super\w*\s*)?(?:per|an|a|\/|p\/?|each)\s*(?:hour|hr|h)\b|^\+?\s*p\.?\/?h(?:r|our)?\.?(?![a-z])|^\+?\s*hourly\b|^\+?\s*(?:ph|hr)\b/i,
    "hour",
  ],
  [/^\s*(?:per|a|\/|p\/?)\s*(?:day|d)\b|^\s*p\.?d\.?(?![a-z])|^\s*daily\b|^\s*day rate\b/i, "day"],
  [
    /^\s*(?:\+\s*super\w*\s*)?(?:p\.?\s?a\.?(?![a-z])|per annum|per year|per yr|a year|\/\s?(?:yr|year|annum)\b|annually\b|annual\b|pro[- ]?rata)/i,
    "year",
  ],
];
const WEEK_OR_MONTH_AFTER =
  /^\s*(?:per|a|\/|p\/?|each)\s*(?:week|wk|w|month|mth|fortnight|night|shift|session|visit|transaction|deal|referral|person|head)\b|^\s*p\.?\/?w\.?(?![a-z])|^\s*(?:weekly|monthly|fortnightly)\b/i;
const UNIT_BEFORE: [RegExp, PayUnit][] = [
  [/\b(hourly|per hour|hour(ly)? rate|rate per hour|ph rate)\b[^$]{0,20}$/i, "hour"],
  [/\b(day rate|daily rate|per day)\b[^$]{0,20}$/i, "day"],
  [/\b(annual|annum|per year|yearly|salary|package|base|OTE|remuneration|compensation|TRP|TFR|FTE)\b[^$]{0,40}$/i, "year"],
];

// A pay word just before the amount, or a sign of pay just after it.
const PAY_BEFORE =
  /\b(salary|salaries|remuneration|pay|paying|pays|paid|wage|wages|rate|rates|compensation|package|base|OTE|earn|earning|earnings|TRP|TFR|income|hourly|annual|range|level \w+|band \w+|grade \w+|classification|APS ?\d|EL ?\d|HEW ?\d|SES ?\d|VPS ?\d|from|starting|starts|up to|between|circa|approx(imately)?|around|attractive|competitive|negotiable|DOE)\b[^$\n]{0,40}$/i;
const PAY_AFTER =
  /^\s*\)?\s*(?:-\s*\$?[\d,.]+k?\s*)?(?:\(?\s*(?:\+|plus|incl\w*|inc\.?|including|excl\w*|\w+\s+)?\s*(?:super\w*|\d+(?:\.\d+)?% super|base\b|package\b|salary\b|total (?:remuneration|package)|remuneration|OTE\b|TRP\b|TFR\b|p\.?a\.?\b|per annum|\+ ?bonus|neg\w*|DOE))/i;

// Something else, named beside the amount.
const OTHER_BEFORE =
  /\b(allowance|allowances|packaging\s+(of|up to|options|benefits?)|salary packaging|sacrific\w*|tax[- ]?free|meal|meals|entertainment|referral|refer|sign[- ]?on|signing|relocation|bonus|bonuses|incentive|commission|retention|voucher|rebate|discount|reimburse\w*|gift|prize|budget|revenue|turnover|sales of|ARR|ACV|TCV|GWP|AUM|assets|funding|raised|targets?|quota|pipeline|valued|worth|portfolio|projects?\b|contracts?\b|deals?|lending|loans?|transactions?|fees?|price|cost|spend|savings|donat\w*|grant|scholarship|HECS|HELP debt|debt|stipend|award of|prize|fund|investment|capital|market cap|US|USD|United States|NZ|NZD|CAD|SGD|GBP|EUR|HKD|INR|America|Canada|Singapore|Zealand|UK)\b[^$\n]{0,30}$/i;
const OTHER_AFTER =
  /^\s*(?:[-–]\s*\$?[\d,.]+k?\s*)?(?:(?:annual|yearly|total|monthly|marketing|project|capital|operating)\s+)?(?:USD|US\b|NZD|CAD|SGD|GBP|EUR|in (?:annual )?(?:revenue|sales|funding|assets|savings)|of (?:revenue|sales|funding|assets|savings)|revenue|turnover|budget|worth of|projects?\b|contract value|ACV|ARR|AUM|GWP|tax[- ]?free|for (?:every|each|the first)|towards?|reimburs\w*|rebate|discount|off\b|gift|prize|meals?\b|entertainment|to spend|credit|sign[- ]?on)/i;
// A bonus, allowance or the like named after the amount, unless it's added to it ("$95k + bonus", "incl. bonus").
const OTHER_NAMED_AFTER =
  /^(?:(?!\+|\bplus\b|\bincl|\binc\b|\bexcl|\band\b)[^\n]){0,30}?\b(bonus(es)?|incentives?|allowances?|referrals?|vouchers?|commissions?|packaging|sacrifice|rebates?|discounts?|subsid\w*|reimburse\w*|vaccinations?|gift cards?)\b/i;

// A line that names another currency anywhere is about pay somewhere else ("... $62,000 to $141,000 (annualized USD)").
const FOREIGN = /\b(USD|US\$|NZD|NZ\$|CAD|SGD|S\$|GBP|EUR|HKD|INR|JPY|annuali[sz]ed USD|United States|U\.S\.)|[£€¥₹]/;

export function readPay(text: string): Pay | null {
  for (const line of text.split("\n")) {
    if (!/\$|\bAUD\b/.test(line) || FOREIGN.test(line)) continue;
    const pay = readLine(line);
    if (pay) return pay;
  }
  return null;
}

// The line's pay: its first, widened by any alternatives it lists beside it in the same unit ("Level B $129k–$153k or
// Level C $158k–$182k", "OT/SW ($107k–$123k); RPN ($121k–$131k)").
function readLine(line: string): Pay | null {
  const found = linePays(line);
  if (found.length === 0) return null;
  let { pay, end } = found[0]!;
  for (const next of found.slice(1)) {
    const gap = line.slice(end, next.start);
    if (next.pay.unit !== pay.unit || !ALTERNATIVE.test(gap) || gap.length > 80) break;
    if (pay.min === undefined || pay.max === undefined || next.pay.min === undefined || next.pay.max === undefined) break;
    pay = { min: Math.min(pay.min, next.pay.min), max: Math.max(pay.max, next.pay.max), unit: pay.unit };
    end = next.end;
  }
  return pay;
}

const ALTERNATIVE = /\bor\b|\s\/\s|;|\b(level|grade|band|classification)\b/i;

// Every amount in a line that reads as pay, with where it starts and ends.
function linePays(line: string): { pay: Pay; start: number; end: number }[] {
  const found: { pay: Pay; start: number; end: number }[] = [];
  AMOUNT.lastIndex = 0;
  for (let match; (match = AMOUNT.exec(line)); ) {
    const before = line.slice(Math.max(0, match.index - 60), match.index);
    let first = amount(match[1]!, match[2], match[3]);
    let end = match.index + match[0].length;
    let second: number | null = null;
    const join = RANGE_JOIN.exec(line.slice(end));
    if (join) {
      second = amount(join[1]!, join[2], join[3]);
      // "$78-85k", "$85-95,000": the bottom is in thousands too.
      if (first < 1_000 && second >= 1_000 && first * 1_000 <= second) first *= 1_000;
      end += join[0].length;
      AMOUNT.lastIndex = end;
    }
    const after = line.slice(end, end + 60);
    const clause = before.split(/[.;|•]\s|\)\s/).pop()!;
    if (OTHER_BEFORE.test(clause) || OTHER_AFTER.test(after) || OTHER_NAMED_AFTER.test(after) || WEEK_OR_MONTH_AFTER.test(after)) continue;
    const unit = unitOf(before, after, Math.max(first, second ?? 0));
    if (!unit) continue;
    if (!PAY_BEFORE.test(before) && !PAY_AFTER.test(after) && !UNIT_AFTER.some(([pattern]) => pattern.test(after))) continue;
    const pay = bounded(first, second, unit, before, after);
    if (pay) found.push({ pay, start: match.index, end });
  }
  return found;
}

function amount(whole: string, cents: string | undefined, thousands: string | undefined): number {
  const value = Number(whole.replace(/, ?/g, "")) + (cents ? Math.round(Number(`0.${cents}`) * 100) / 100 : 0);
  return thousands ? value * 1_000 : value;
}

// The unit the words say, or the one an amount's size makes plain: thousands a year, under $150 an hour.
function unitOf(before: string, after: string, top: number): PayUnit | null {
  for (const [pattern, unit] of UNIT_AFTER) if (pattern.test(after)) return unit;
  if (top >= 1_000 && top < 20_000) return null; // a week's, a month's or a bonus's size: never a year's or an hour's
  for (const [pattern, unit] of UNIT_BEFORE) if (pattern.test(before)) return unit === "year" && top < 1_000 ? "hour" : unit;
  if (top >= LIMITS.year[0]) return "year";
  if (top <= 150) return "hour";
  return null;
}

function bounded(first: number, second: number | null, unit: PayUnit, before: string, after: string): Pay | null {
  const [low, high] = LIMITS[unit];
  const within = (value: number) => value >= low && value <= high;
  if (second !== null) {
    if (!within(first) || !within(second) || second < first || second > first * MAX_SPREAD) return null;
    return first === second ? { min: first, max: first, unit } : { min: first, max: second, unit };
  }
  if (!within(first)) return null;
  if (/\bup to\s*$/i.test(before.slice(-12))) return { max: first, unit };
  if (
    /\b(from|starting (at|from)|starts at|min(imum)?( of)?)( (approximately|approx\.?|around|about))?\s*$/i.test(before.slice(-40)) ||
    /\bminimum (salary|pay|rate|wage|base)\b[^$]{0,40}$/i.test(before) ||
    /^\+(?!\s*super)/i.test(after)
  )
    return { min: first, unit };
  return { min: first, max: first, unit };
}

// How a card shows pay: "$78k–$85k", "$95k", "Up to $120k", "From $90k", "$40/hr", "$36–$42/hr", "$650/day".
export function payLabel(pay: Pay | null | undefined): string | null {
  if (!pay || (pay.min === undefined && pay.max === undefined)) return null;
  const suffix = pay.unit === "hour" ? "/hr" : pay.unit === "day" ? "/day" : "";
  const money = (value: number) => (pay.unit === "year" ? `$${Math.round(value / 1_000)}k` : `$${dollars(value)}`);
  if (pay.min === undefined) return `Up to ${money(pay.max!)}${suffix}`;
  if (pay.max === undefined) return `From ${money(pay.min)}${suffix}`;
  const [low, high] = [money(pay.min), money(pay.max)];
  return low === high ? `${low}${suffix}` : `${low}–${high}${suffix}`;
}

// Whole dollars without cents, otherwise two decimals: $40, $32.50.
function dollars(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

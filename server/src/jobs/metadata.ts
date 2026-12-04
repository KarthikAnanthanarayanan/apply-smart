import { DAY_MS } from "../shared/time.js";
import type { JobBoard } from "./boards/shared/http.js";

// A job's work mode, job type and posting date, from its board's own fields (raw_data). Every fetcher and the backfill
// call jobMetadata, so a stored job and a backfilled one agree. Unknown stays null: nothing is guessed, and the UI
// hides a tag without a value.

const WORK_MODES = ["on_site", "hybrid", "remote"] as const;
const EMPLOYMENT_TYPES = ["internship", "graduate", "full_time", "part_time", "contract", "casual"] as const;
export type WorkMode = (typeof WORK_MODES)[number];
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export interface JobMetadata {
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string | null; // when the employer published the ad, not when we fetched it
}

interface MetadataContext {
  title: string;
  now?: number;
  // Workday's list says "Posted 3 Days Ago" and the fetcher drops it from raw_data, so the fetcher passes it here.
  postedOnText?: string | null;
  // The stored job's last_updated, for the backfill: a Workday job's is its "Posted N Days Ago" date, to the day.
  lastUpdated?: string | null;
}

interface BoardFields {
  workMode: WorkMode | null;
  employment: EmploymentType | null;
  posted: string | null;
  locationText: string | null;
}

// Workday dates more than this old came from "Posted 30+ Days Ago", which is a bound, not a date.
const WORKDAY_EXACT_DAYS = 30;
const EARLIEST_POSTING = Date.parse("2000-01-01T00:00:00Z");

export function jobMetadata(board: JobBoard, raw: unknown, context: MetadataContext): JobMetadata {
  const now = context.now ?? Date.now();
  const fields = boardFields(board, isRecord(raw) ? raw : {}, context, now);
  return {
    workMode: fields.workMode ?? workModeFromLocation(fields.locationText),
    employmentType: employmentFromTitle(context.title) ?? fields.employment,
    postedAt: validPostedAt(fields.posted, now),
  };
}

// What a fetcher puts on its job: the metadata.
export function withMetadata(board: JobBoard, raw: unknown, title: string, postedOnText?: string | null): { metadata: JobMetadata } {
  return { metadata: jobMetadata(board, raw, postedOnText === undefined ? { title } : { title, postedOnText }) };
}

function boardFields(board: JobBoard, raw: Record<string, unknown>, context: MetadataContext, now: number): BoardFields {
  switch (board) {
    case "ashby":
      return {
        workMode: workModeFromText(raw.workplaceType),
        employment: employmentFromText(raw.employmentType),
        posted: dateText(raw.publishedAt),
        locationText: text(raw.location),
      };
    case "bamboohr":
      return {
        // BambooHR's location types: 0 in the office, 1 remote, 2 hybrid.
        workMode: ({ "0": "on_site", "1": "remote", "2": "hybrid" } as const)[String(raw.locationType)] ?? null,
        employment: employmentFromText(raw.employmentStatusLabel ?? raw.employmentType),
        posted: null, // the list gives no dates
        locationText: null,
      };
    case "breezy": {
      const places = records(raw.locations).length > 0 ? records(raw.locations) : records(raw.location);
      return {
        workMode: places.length > 0 && places.every((place) => place.is_remote === true) ? "remote" : null,
        employment: employmentFromText(isRecord(raw.type) ? raw.type.name : raw.type),
        posted: dateText(raw.published_date),
        locationText: places.map((place) => text(place.name)).join("; ") || null,
      };
    }
    case "greenhouse": {
      // Custom fields each company names itself: "Employment Type", "Time Type", "Workplace Type", "Location Type".
      const meta = records(raw.metadata);
      const field = (pattern: RegExp) => meta.filter((entry) => pattern.test(String(entry.name ?? ""))).map((entry) => entry.value);
      return {
        workMode: single(field(/^(workplace|location|work|remote) type$/i).map(workModeFromText)),
        employment: single(
          field(/^(employment|time|employee|job|contract|employment contract) type$|^type of contract$/i).map(employmentFromText),
        ),
        posted: dateText(raw.first_published),
        locationText: isRecord(raw.location) ? text(raw.location.name) : null,
      };
    }
    case "jobadder": {
      // details: category, sometimes a sub-category, then the location, then the work type ("Casual").
      const details = strings(raw.details);
      return {
        workMode: null,
        employment: details.length >= 2 ? employmentFromText(details.at(-1)) : null,
        posted: dateText(raw.date),
        locationText: details.length >= 2 ? details.at(-2)! : null,
      };
    }
    case "lever": {
      const categories = isRecord(raw.categories) ? raw.categories : {};
      return {
        workMode: workModeFromText(raw.workplaceType),
        employment: employmentFromText(categories.commitment),
        posted: dateText(raw.createdAt), // Lever's only date: when the posting was created
        locationText: text(categories.location),
      };
    }
    case "personio": {
      // employmentType: permanent, intern, trainee, freelance or temporary; schedule: full-time or part-time.
      const kind = employmentFromText(raw.employmentType);
      return {
        workMode: null,
        employment: kind ?? (/^permanent$/i.test(text(raw.employmentType) ?? "") ? employmentFromText(raw.schedule) : null),
        posted: dateText(raw.createdAt),
        locationText: [...strings(raw.office), text(raw.office)].filter(Boolean).join("; ") || null,
      };
    }
    case "tiktok":
      // recruit_type: "Intern", "Graduate", "Regular"; job_subject: "PhD Intern - 2027 Start". No posting date.
      return {
        workMode: null,
        employment: employmentFromText(raw.recruit_type) ?? employmentFromText(raw.job_subject),
        posted: null,
        locationText: text(raw.location),
      };
    case "oracle":
      // JobSchedule ("Full time") comes with the ad, not the listing; WorkplaceType is "Hybrid", "On-site" or blank.
      return {
        workMode: workModeFromText(raw.workplace_type),
        employment: employmentFromText(raw.job_schedule),
        posted: dateText(raw.posted_date),
        locationText: text(raw.location),
      };
    case "pageup":
      // The listing gives a job's place, level or salary and closing time: no job type or posting date.
      return { workMode: null, employment: null, posted: null, locationText: text(raw.location) };
    case "pinpoint":
      return {
        workMode: workModeFromText(raw.workplace_type),
        employment: employmentFromText(raw.employment_type),
        posted: null, // Pinpoint gives no posting date
        locationText: null,
      };
    case "prosple": {
      // Prosple's opportunity types ("Graduate Job", "Internship") and work mode (ON_SITE, HYBRID, REMOTE); its role is
      // dated when applications opened, else (not open yet) when Prosple added it.
      const opened = dateText(raw.applications_open);
      return {
        workMode: workModeFromText(raw.work_mode),
        employment: employmentFromText(strings(raw.opportunity_types).join(" ")),
        posted: opened && Date.parse(opened) <= now ? opened : dateText(raw.created),
        locationText: strings(raw.locations).join("; ") || null,
      };
    }
    case "recruitee": {
      const modes = (["remote", "hybrid", "on_site"] as const).filter((mode) => raw[mode] === true);
      return {
        workMode: modes.length === 1 ? modes[0]! : null,
        employment: employmentFromText(raw.employment_type_code),
        posted: dateText(raw.published_at),
        locationText: text(raw.location),
      };
    }
    case "rippling": {
      const modes = [...new Set(records(raw.locations).map((place) => workModeFromText(place.workplaceType)))];
      return {
        workMode: modes.length === 1 ? (modes[0] ?? null) : null,
        employment: null, // the list gives no job type
        posted: null, // nor a date
        locationText: null, // each location has its own workplaceType, so its name says nothing more
      };
    }
    case "smartrecruiters": {
      // SmartRecruiters marks a location remote or hybrid; neither is its on-site.
      const location = isRecord(raw.location) ? raw.location : {};
      const known = typeof location.remote === "boolean" && typeof location.hybrid === "boolean";
      const workMode = location.remote === true ? "remote" : location.hybrid === true ? "hybrid" : known ? "on_site" : null;
      return {
        workMode: location.remote === true && location.hybrid === true ? null : workMode,
        employment: employmentFromText(isRecord(raw.typeOfEmployment) ? raw.typeOfEmployment.label : null),
        posted: dateText(raw.releasedDate),
        locationText: text(location.fullLocation),
      };
    }
    case "teamtailor": {
      const posting = isRecord(raw._jobposting) ? raw._jobposting : {};
      return {
        workMode: posting.jobLocationType === "TELECOMMUTE" ? "remote" : null,
        employment: employmentFromText(posting.employmentType),
        posted: dateText(raw.date_published) ?? dateText(posting.datePosted),
        locationText: null,
      };
    }
    case "workable":
      return {
        // telecommuting false doesn't say on-site: a hybrid job has it false too.
        workMode: raw.telecommuting === true ? "remote" : null,
        employment: employmentFromText(raw.employment_type),
        posted: dateText(raw.published_on) ?? dateText(raw.created_at),
        locationText: [text(raw.city), ...records(raw.locations).map((place) => text(place.city))].filter(Boolean).join("; ") || null,
      };
    case "workday":
      return {
        workMode: workModeFromText(raw.remoteType),
        employment: employmentFromText(raw.timeType),
        posted: context.postedOnText !== undefined ? postedDaysAgo(context.postedOnText, now) : workdayStoredDate(context.lastUpdated, now),
        locationText: text(raw.locationsText),
      };
  }
}

// "Posted 3 Days Ago" as that day (midnight UTC, as the fetcher dates it). "Posted 30+ Days Ago" is only a bound: null.
export function postedDaysAgo(postedOn: string | null | undefined, now: number): string | null {
  if (!postedOn || /\d\s*\+/.test(postedOn)) return null;
  let days: number | null = null;
  if (/\btoday\b/i.test(postedOn)) days = 0;
  else if (/\byesterday\b/i.test(postedOn)) days = 1;
  else {
    const count = /(\d+)\s+days?\s+ago/i.exec(postedOn)?.[1];
    if (count) days = Number(count);
  }
  return days === null ? null : new Date(Math.floor((now - days * DAY_MS) / DAY_MS) * DAY_MS).toISOString();
}

// A stored Workday job's last_updated is its posting day when the list said "Posted N Days Ago": midnight UTC, and
// within 30 days (older ones may be "30+"). Anything else was dated when it was first stored.
function workdayStoredDate(lastUpdated: string | null | undefined, now: number): string | null {
  if (!lastUpdated) return null;
  const at = Date.parse(lastUpdated);
  if (Number.isNaN(at) || at % DAY_MS !== 0 || now - at >= WORKDAY_EXACT_DAYS * DAY_MS) return null;
  return new Date(at).toISOString();
}

// A board's own words or codes for a job type: "Full-time", "FULL_TIME", "FullTime", "fulltime_permanent",
// "Contract or Temp", "Casual". Null when they name none, or two that disagree ("Permanent Part-Time / Casual").
export function employmentFromText(value: unknown): EmploymentType | null {
  const words = spaced(value);
  if (!words) return null;
  const found = new Set<EmploymentType>();
  if (/\bintern(ship)?s?\b/.test(words)) found.add("internship");
  if (/\bgraduate\b|\bgrad\b/.test(words)) found.add("graduate");
  if (/\bcasual\b/.test(words)) found.add("casual");
  if (/\bpart ?time\b|\bparttime\b/.test(words)) found.add("part_time");
  if (/\bcontract(or|s)?\b|\btemp(orary)?\b|\bfixed ?term\b|\bfreelance\b|\bmax(imum)? term\b|\bshort term\b/.test(words))
    found.add("contract");
  if (/\bfull ?time\b|\bfulltime\b|\bft\b/.test(words)) found.add("full_time");
  // A full-time contract or internship is a contract or internship.
  if (found.size === 2 && found.has("full_time")) found.delete("full_time");
  return found.size === 1 ? [...found][0]! : null;
}

// A board's own words or codes for where a job is worked: "OnSite", "ON_SITE", "onsite", "Hybrid", "TELECOMMUTE".
export function workModeFromText(value: unknown): WorkMode | null {
  const words = spaced(value);
  if (!words) return null;
  const found = new Set<WorkMode>();
  if (/\bon ?site\b|\bin office\b|\boffice based\b/.test(words)) found.add("on_site");
  if (/\bhybrid\b/.test(words)) found.add("hybrid");
  if (/\bremote\b|\btelecommute\b|\bwork from home\b|\bwfh\b/.test(words)) found.add("remote");
  return found.size === 1 ? [...found][0]! : null;
}

// Location text names a mode only when it says hybrid or remote ("Remote - Australia", "Hybrid - Sydney").
function workModeFromLocation(location: string | null): WorkMode | null {
  const mode = workModeFromText(location);
  return mode === "on_site" ? null : mode;
}

// A title says intern or graduate even when the board's type says full-time: "2028 Technology Graduate Program".
export function employmentFromTitle(title: string): EmploymentType | null {
  const words = spaced(title) ?? "";
  if (/\bintern(ship)?s?\b/.test(words)) return "internship";
  if (/\bgraduate\b|\bgrads?\b/.test(words)) return "graduate";
  return null;
}

function validPostedAt(value: string | null, now: number): string | null {
  if (!value) return null;
  const at = Date.parse(value);
  if (Number.isNaN(at) || at < EARLIEST_POSTING || at > now + DAY_MS) return null;
  return new Date(at).toISOString();
}

// An ISO date, a date-time, epoch milliseconds, or Recruitee's "2026-06-16 12:52:57 UTC", as ISO text.
function dateText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  const raw = text(value);
  if (!raw) return null;
  const iso = raw.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(:\d{2})?) UTC$/, "$1T$2Z");
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

// Lower-case words: "FullTime" -> "full time", "fulltime_permanent" -> "fulltime permanent", "On-Site" -> "on site".
function spaced(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  return raw
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-/|,;:()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// The one value the entries agree on, ignoring those that name none.
function single<T>(values: (T | null)[]): T | null {
  const known = [...new Set(values.filter((value): value is T => value !== null))];
  return known.length === 1 ? known[0]! : null;
}

function text(value: unknown): string | null {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join("; ") || null;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : [])) : [];
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

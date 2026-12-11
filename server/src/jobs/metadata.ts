import { DAY_MS } from "../shared/time.js";
import { isRecord, records, type JobBoard } from "./boards/shared/http.js";
import { jobDescription } from "./ingest/jobDescription.js";

// A job's work mode, job type and posting date, from its board's own fields (raw_data), else what its ad says outright.
// Every fetcher calls withMetadata, and ingest reads an ad fetched after its list with adMetadata. Unknown stays null:
// nothing is guessed, and the UI hides a tag without a value.

type WorkMode = "on_site" | "hybrid" | "remote";
type EmploymentType = "internship" | "graduate" | "full_time" | "part_time" | "contract" | "casual";

export interface JobMetadata {
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string | null; // when the employer published the ad, not when we fetched it
}

const EARLIEST_POSTING = Date.parse("2000-01-01T00:00:00Z");

// What a fetcher puts on its job: the metadata. Workday's list says "Posted 3 Days Ago" and the fetcher drops it from
// raw_data, so the fetcher passes it as postedOnText.
export function withMetadata(board: JobBoard, raw: unknown, title: string, postedOnText?: string | null): { metadata: JobMetadata } {
  // The board's own fields.
  const record = isRecord(raw) ? raw : {};
  let fields: { workMode: WorkMode | null; employment: EmploymentType | null; posted: string | null; locationText: string | null };
  switch (board) {
    case "ashby":
      fields = {
        workMode: workModeFromText(record.workplaceType),
        employment: employmentFromText(record.employmentType),
        posted: dateText(record.publishedAt),
        locationText: text(record.location),
      };
      break;
    case "bamboohr":
      fields = {
        // BambooHR's location types: 0 in the office, 1 remote, 2 hybrid.
        workMode: ({ "0": "on_site", "1": "remote", "2": "hybrid" } as const)[String(record.locationType)] ?? null,
        employment: employmentFromText(record.employmentStatusLabel ?? record.employmentType),
        posted: null, // the list gives no dates
        locationText: null,
      };
      break;
    case "greenhouse": {
      // Custom fields each company names itself: "Employment Type", "Time Type", "Workplace Type", "Location Type".
      const meta = records(record.metadata).map((entry) => [String(entry.name ?? ""), entry.value] as const);
      fields = {
        workMode: single(
          meta.filter(([name]) => /^(workplace|location|work|remote) type$/i.test(name)).map(([, value]) => workModeFromText(value)),
        ),
        employment: single(
          meta
            .filter(([name]) => /^(employment|time|employee|job|contract|employment contract) type$|^type of contract$/i.test(name))
            .map(([, value]) => employmentFromText(value)),
        ),
        posted: dateText(record.first_published),
        locationText: isRecord(record.location) ? text(record.location.name) : null,
      };
      break;
    }
    case "jobadder": {
      // details: category, sometimes a sub-category, then the location, then the work type ("Casual").
      const details = strings(record.details);
      fields = {
        workMode: null,
        employment: details.length >= 2 ? employmentFromText(details.at(-1)) : null,
        posted: dateText(record.date),
        locationText: details.length >= 2 ? details.at(-2)! : null,
      };
      break;
    }
    case "lever": {
      const categories = isRecord(record.categories) ? record.categories : {};
      fields = {
        workMode: workModeFromText(record.workplaceType),
        employment: employmentFromText(categories.commitment),
        posted: dateText(record.createdAt), // Lever's only date: when the posting was created
        locationText: text(categories.location),
      };
      break;
    }
    case "oracle":
      // JobSchedule ("Full time") comes with the ad, not the listing; WorkplaceType is "Hybrid", "On-site" or blank.
      fields = {
        workMode: workModeFromText(record.workplace_type),
        employment: employmentFromText(record.job_schedule),
        posted: dateText(record.posted_date),
        locationText: text(record.location),
      };
      break;
    case "pageup":
      // The listing gives a job's place, level or salary and closing time: no job type or posting date.
      fields = { workMode: null, employment: null, posted: null, locationText: text(record.location) };
      break;
    case "prosple": {
      // Prosple's opportunity types ("Graduate Job", "Internship") and work mode (ON_SITE, HYBRID, REMOTE); its role is
      // dated when applications opened, else (not open yet) when Prosple added it.
      const opened = dateText(record.applications_open);
      fields = {
        workMode: workModeFromText(record.work_mode),
        employment: employmentFromText(strings(record.opportunity_types).join(" ")),
        posted: opened && Date.parse(opened) <= Date.now() ? opened : dateText(record.created),
        locationText: strings(record.locations).join("; ") || null,
      };
      break;
    }
    case "rippling": {
      const modes = [...new Set(records(record.locations).map((place) => workModeFromText(place.workplaceType)))];
      fields = {
        workMode: modes.length === 1 ? (modes[0] ?? null) : null,
        employment: null, // the list gives no job type
        posted: null, // nor a date
        locationText: null, // each location has its own workplaceType, so its name says nothing more
      };
      break;
    }
    case "smartrecruiters": {
      // SmartRecruiters marks a location remote or hybrid; neither is its on-site.
      const location = isRecord(record.location) ? record.location : {};
      const known = typeof location.remote === "boolean" && typeof location.hybrid === "boolean";
      const workMode = location.remote === true ? "remote" : location.hybrid === true ? "hybrid" : known ? "on_site" : null;
      fields = {
        workMode: location.remote === true && location.hybrid === true ? null : workMode,
        employment: employmentFromText(isRecord(record.typeOfEmployment) ? record.typeOfEmployment.label : null),
        posted: dateText(record.releasedDate),
        locationText: text(location.fullLocation),
      };
      break;
    }
    case "teamtailor": {
      const posting = isRecord(record._jobposting) ? record._jobposting : {};
      fields = {
        workMode: posting.jobLocationType === "TELECOMMUTE" ? "remote" : null,
        employment: employmentFromText(posting.employmentType),
        posted: dateText(record.date_published) ?? dateText(posting.datePosted),
        locationText: null,
      };
      break;
    }
    case "workable":
      fields = {
        // telecommuting false doesn't say on-site: a hybrid job has it false too.
        workMode: record.telecommuting === true ? "remote" : null,
        employment: employmentFromText(record.employment_type),
        posted: dateText(record.published_on) ?? dateText(record.created_at),
        locationText: [text(record.city), ...records(record.locations).map((place) => text(place.city))].filter(Boolean).join("; ") || null,
      };
      break;
    case "workday":
      fields = {
        workMode: workModeFromText(record.remoteType),
        employment: employmentFromText(record.timeType),
        posted: postedDaysAgo(postedOnText),
        locationText: text(record.locationsText),
      };
      break;
  }

  // Location text names a mode only when it says hybrid or remote ("Remote - Australia", "Hybrid - Sydney").
  const locationMode = workModeFromText(fields.locationText);
  const workMode = fields.workMode ?? (locationMode === "on_site" ? null : locationMode);
  // A title says intern or graduate even when the board's type says full-time: "2028 Technology Graduate Program".
  const titleWords = spaced(title) ?? "";
  const titleType = /\bintern(ship)?s?\b/.test(titleWords) ? "internship" : /\bgraduate\b|\bgrads?\b/.test(titleWords) ? "graduate" : null;
  const employmentType = titleType ?? fields.employment;
  // The ad is read only when the board's fields and title leave something empty.
  const ad = workMode && employmentType ? "" : (spaced(jobDescription(raw)) ?? "");
  const posted = fields.posted ? Date.parse(fields.posted) : NaN;
  return {
    metadata: {
      workMode: workMode ?? workModeFromAd(ad),
      employmentType: employmentType ?? employmentFromAd(ad),
      postedAt: Number.isNaN(posted) || posted < EARLIEST_POSTING || posted > Date.now() + DAY_MS ? null : new Date(posted).toISOString(),
    },
  };
}

// What a job's ad says outright of its work mode and job type.
export function adMetadata(raw: unknown): Pick<JobMetadata, "workMode" | "employmentType"> {
  const words = spaced(jobDescription(raw)) ?? "";
  return { workMode: workModeFromAd(words), employmentType: employmentFromAd(words) };
}

// "Posted 3 Days Ago" as that day (midnight UTC, as the fetcher dates it). "Posted 30+ Days Ago" is only a bound: null.
export function postedDaysAgo(postedOn: string | null | undefined): string | null {
  if (!postedOn || /\d\s*\+/.test(postedOn)) return null;
  let days: number | null = null;
  if (/\btoday\b/i.test(postedOn)) days = 0;
  else if (/\byesterday\b/i.test(postedOn)) days = 1;
  else {
    const count = /(\d+)\s+days?\s+ago/i.exec(postedOn)?.[1];
    if (count) days = Number(count);
  }
  return days === null ? null : new Date(Math.floor((Date.now() - days * DAY_MS) / DAY_MS) * DAY_MS).toISOString();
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

// An ad's own words for its job type: "a permanent full-time position", "a 12 month fixed-term contract", "on a casual
// basis". An ad naming two ("full time or part time roles") names none.
const AD_EMPLOYMENT = /\b(full time|part time|casual|fixed term|temporary)( permanent)? (position|role|opportunity|contract|basis)s?\b/g;
const AD_EITHER = /\b(full time|part time|casual) (or|and) (full time|part time|casual)\b/;

function employmentFromAd(words: string): EmploymentType | null {
  if (AD_EITHER.test(words)) return null;
  return single([...words.matchAll(AD_EMPLOYMENT)].map((match) => employmentFromText(match[0])));
}

// An ad's own words for where its job is worked: "our hybrid working model", "this role is fully remote". An ad offering
// both ("fully remote or hybrid") says neither; "remote area" and other places called remote aren't a work mode.
const AD_HYBRID = /\bhybrid (work|working|role|position|arrangement|model|environment)\b/;
const AD_REMOTE = /\b(fully|100%) remote\b|(?<!\bnot (a |an )?)\bremote (role|position)\b/;

function workModeFromAd(words: string): WorkMode | null {
  const hybrid = AD_HYBRID.test(words);
  const remote = AD_REMOTE.test(words);
  if (hybrid === remote) return null;
  return hybrid ? "hybrid" : "remote";
}

// An ISO date, a date-time or epoch milliseconds, as ISO text.
function dateText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  const raw = text(value);
  if (!raw) return null;
  const at = Date.parse(raw);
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

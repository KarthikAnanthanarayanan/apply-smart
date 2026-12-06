import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobFacts, readJobFacts, titleSeniority } from "../jobFacts.js";

// Ads written the way each industry's boards write them, as Lever (plain text) or Greenhouse (HTML) send them.
const plain = (text: string) => ({ descriptionPlain: text });
const html = (text: string) => ({ content: text });

const TECH_GRADUATE = plain(`About the role
Join our 2027 graduate program and rotate through three engineering teams.
What you'll do
- Build and test services in TypeScript and Go
- Work with a senior engineer on code reviews
What we're looking for
- You must have graduated in 2025 or 2026 with a degree in Computer Science or a related field
- Applicants must be Australian citizens or permanent residents
- Experience with Python or Java (desirable)
We are an equal opportunity employer and consider all applicants without regard to race, national origin or citizenship status.`);

const TECH_INTERNSHIP = plain(`Our internship is open to undergraduate students in their penultimate year of study.
What you'll do
- Ship a feature end to end with your team
Requirements
- Currently enrolled in a Bachelor of Computer Science or Software Engineering
- A driver's licence is a bonus`);

const NURSING = plain(`About the role
As a Registered Nurse on our medical ward you'll deliver patient-centred care.
Key responsibilities
- Assess, plan and evaluate care for your patients
- Maintain a valid driver's licence for community visits
About you
- Current AHPRA registration as a Registered Nurse (Division 1)
- 2+ years of post-registration experience in acute care
- A current Working with Children Check, or willingness to obtain one prior to commencement
- National Police Check (we will arrange this for you)`);

const GRADUATE_NURSING = plain(`Our Transition to Practice program is for newly registered nurses.
Eligibility
- To be eligible you must have graduated within the last two years
- Be registered with the Nursing and Midwifery Board of Australia, or eligible for registration before commencement`);

const ACCOUNTING_GRADUATE = plain(`Graduate Accountant
About the role
Prepare financial statements and tax returns for small business clients.
About you
- In your final year, or have recently completed a degree in Accounting or Commerce
- An intention to undertake CA or CPA studies
- Strong Excel skills`);

const ACCOUNTING_SENIOR = html(`<h3>The role</h3><p>Lead month-end close for our APAC entities.</p>
<h3>Requirements</h3><ul>
<li>CA or CPA qualified</li>
<li>At least 6 years of experience in a similar role</li>
<li>Experience tracking CPA, CTR and ROAS for paid campaigns is a plus</li></ul>`);

const GOVERNMENT = plain(`APS 5 Policy Officer
The role
You'll draft briefs for the Minister and coordinate across teams.
Eligibility
- To be eligible for employment with the department, applicants must be an Australian citizen.
- The successful applicant must be able to obtain and maintain a Baseline security clearance.
Desirable
- A Bachelor degree in public policy
- Experience with Cabinet processes is mandatory for this role`);

const HOSPITALITY = plain(`Requirements
- A current Responsible Service of Alcohol (RSA) certificate
- Australian Citizenship, Permanent Residency or full Australian working rights
- No experience required, full training provided`);

const LEGAL = plain(`What you'll need
- Admitted as a solicitor in NSW, holding a current practising certificate
- 3+ years' post-admission experience in commercial litigation`);

describe("jobFacts", () => {
  it("reads a tech graduate program's window, and no citizenship or residency, which no longer counts", () => {
    assert.deepEqual(jobFacts("Graduate Software Engineer", TECH_GRADUATE), {
      level: "entry",
      stage: "graduate",
      graduation: { from: 2025, to: 2026 },
    });
  });

  it("reads an internship's penultimate year", () => {
    assert.deepEqual(jobFacts("Software Engineering Intern", TECH_INTERNSHIP), {
      level: "entry",
      stage: "internship",
      graduation: { penultimate: true },
    });
  });

  it("reads a nurse's level from the post-registration years asked", () => {
    assert.deepEqual(jobFacts("Registered Nurse - Medical Ward", NURSING), { level: "mid" });
  });

  it("reads a graduate nursing window", () => {
    assert.deepEqual(jobFacts("Transition to Practice Registered Nurse", GRADUATE_NURSING), {
      level: "entry",
      stage: "graduate",
      graduation: { recentYears: 2 },
    });
  });

  it("gives an accounting graduate a final-year-or-recent window", () => {
    assert.deepEqual(jobFacts("Graduate Accountant", ACCOUNTING_GRADUATE), {
      level: "entry",
      stage: "graduate",
      graduation: { finalYear: true, recentYears: 2 },
    });
  });

  it("reads a senior accountant's level from the years asked", () => {
    assert.deepEqual(jobFacts("Financial Controller", ACCOUNTING_SENIOR), { level: "senior" });
  });

  it("reads a government role's APS level, and a must under a desirable heading", () => {
    assert.deepEqual(jobFacts("APS 5 Policy Officer", GOVERNMENT), { level: "mid" });
  });

  it("reads no experience required as entry level", () => {
    assert.deepEqual(jobFacts("Bartender", HOSPITALITY), { level: "entry" });
  });

  it("reads post-admission years as experience", () => {
    assert.deepEqual(jobFacts("Lawyer", LEGAL), { level: "mid" });
  });

  it("reads nothing from a job without a description", () => {
    assert.deepEqual(jobFacts("Software Engineer", { key_skills: ["React"] }), {});
  });
});

describe("jobFacts stage from the job type", () => {
  it("gives a job its type's stage when its title names none, at entry level", () => {
    assert.deepEqual(jobFacts("Software Engineer", {}, "internship"), { level: "entry", stage: "internship" });
    assert.deepEqual(jobFacts("Cadet Surveyor", {}, "cadetship"), { level: "entry", stage: "internship" });
    assert.deepEqual(jobFacts("Analyst", {}, "graduate"), { level: "entry", stage: "graduate" });
    assert.deepEqual(jobFacts("Analyst", {}, "full_time"), {});
  });
});

const LEVEL_FACTS = {
  intern: { level: "entry", stage: "internship" },
  graduate: { level: "entry", stage: "graduate" },
  entry: { level: "entry" },
  mid: { level: "mid" },
  senior: { level: "senior" },
  lead: { level: "senior", leads: "lead" },
  exec: { level: "senior", leads: "exec" },
} as const;

describe("jobFacts seniority from title words", () => {
  const years = (n: number) => plain(`Requirements\n- You must have at least ${n} years of experience in a similar role`);
  const noExperience = plain(`About you\n- No experience necessary, full training provided`);

  for (const [title, ad, level, why] of [
    ["Marketing Manager", {}, "mid", "a manager with no level word is at least one level above entry"],
    ["Marketing Manager", years(6), "senior", "the years the ad asks for raise it"],
    ["Marketing Manager", years(1), "entry", "the ad states a lower level"],
    ["Assistant Store Manager", {}, "mid", "an assistant manager with no years asked is junior to mid"],
    ["Assistant Store Manager", noExperience, "entry", "the ad states a lower level"],
    ["Senior Software Engineer", years(3), "mid", "the ad states a lower level"],
    ["Senior Software Engineer", years(8), "senior", "the title's level"],
    ["Leading Hand Electrician", {}, "senior", "the title's level"],
    ["Team Leader", years(6), "lead", "years asked go no higher than senior, so they don't lower a lead"],
    ["Head of Engineering", years(5), "exec", "nor an executive"],
    ["Warehouse Supervisor", noExperience, "entry", "the ad states a lower level"],
    ["Graduate Recruitment Manager", {}, "mid", "a manager, not a graduate job"],
    ["Junior Developer", years(5), "entry", "an entry title stays entry"],
    ["Apprentice Electrician", {}, "entry", "the title's level"],
    [
      "Drainage Engineer",
      plain("This position would likely suit an engineer with 3 - 7 years’ post-graduate experience."),
      "mid",
      "years it would suit",
    ],
    [
      "Civil Design Engineer",
      plain("Qualifications\n- Ideally, you will have a minimum of 5+ years’ experience as a civil engineer"),
      "senior",
      "years only wished for still pitch it",
    ],
    [
      "IT Operations Analyst",
      plain("What we're looking for\n- 2+ years in an IT Support, Helpdesk or IT Operations role"),
      "mid",
      "years in a role",
    ],
    [
      "Mechanical Engineer",
      plain("Requirements\n- Minimum one year of experience with building management systems"),
      "entry",
      "one year asked",
    ],
    [
      "Civil Engineer",
      plain("With our 15 years of experience in the region, we're seeking a civil engineer to join us."),
      null,
      "the employer's own years",
    ],
    ["Site Engineer", plain("Requirements\n- Working towards 3 years of experience on civil sites"), null, "years they're still gaining"],
  ] as const) {
    it(`reads "${title}" as ${level ?? "no level"}: ${why}`, () =>
      assert.deepEqual(jobFacts(title, ad), level ? { ...LEVEL_FACTS[level] } : {}));
  }
});

describe("titleSeniority", () => {
  for (const [title, level] of [
    ["Senior Data Engineer", "senior"],
    ["Leading Hand Carpenter", "senior"],
    ["Staff Software Engineer", "senior"],
    ["Principal Consultant", "lead"],
    ["Nurse Unit Manager", "lead"],
    ["Head of Engineering", "exec"],
    ["Art Director", "lead"],
    ["2027 Graduate Program - Engineering", "graduate"],
    ["Summer Vacation Program", "intern"],
    ["Junior Accountant", "entry"],
    ["Apprentice Electrician", "entry"],
    ["APS 3 Service Officer", "entry"],
    ["EL1 Assistant Director", "lead"],
    ["Executive Assistant", null],
    ["Assistant Store Manager", null],
    ["Graduate Recruitment Manager", null],
    ["Lead Generation Specialist", null],
    ["Software Engineer", null],
    ["Software Engineer - Mid Level", "mid"],
    ["Intermediate Accountant", "mid"],
    ["Experienced Waitstaff & Bartenders", "mid"],
    ["Network Engineer II", "mid"],
    ["Teacher in Charge, Biology", "lead"],
  ] as const) {
    it(`reads "${title}" as ${level ?? "no level"}`, () => assert.equal(titleSeniority(title), level));
  }
});

// Real Australian job titles: internships and graduate programs, and look-alikes that are neither.
describe("titleSeniority: student stages in real titles", () => {
  for (const [title, level] of [
    ["Software Engineering Intern", "intern"],
    ["Software Developer Internship | Application Development", "intern"],
    ["Summer 2027 Internship - Hydrocarbons", "intern"],
    ["Vacation Program - Canberra", "intern"],
    ["2026/27 Summer Vacationer Program - Engineering", "intern"],
    ["Summer Clerk 2027 - Corporate", "intern"],
    ["Winter Clerkship Program 2027", "intern"],
    ["Winter Clerk - Banking & Finance", "intern"],
    ["Civil Cadet", "intern"],
    ["Cadetship | Civil Construction", "intern"],
    ["Student Placement", "intern"],
    ["Student Placement Program", "intern"],
    ["Industry Placement - Data Analytics", "intern"],
    ["Work Integrated Learning Student - Software", "intern"],
    ["WIL Student - Environmental Science", "intern"],
    ["2027 DXC Technology Graduate Program Australia", "graduate"],
    ["Graduate Program - Commercial Graduate", "graduate"],
    ["2027 Graduate Intake - Software Engineering", "graduate"],
    ["Grad Program 2027 - Technology", "graduate"],
    ["Fieldwork Placement Coordinator - Community Services", null],
    ["Advisor Employability and Work Integrated Learning (WIL)", null],
    ["Placement Support Consultant", null],
    ["Interim Placement Opportunities", null],
    ["Territory Manager - Joint Replacement", null],
    ["Patient Services Clerk", null],
    ["Graduate Program Coordinator", null],
    ["Senior Placement Coordinator", "senior"],
  ] as const) {
    it(`reads "${title}" as ${level ?? "no level"}`, () => assert.equal(titleSeniority(title), level));
  }
});

describe("readJobFacts", () => {
  it("keeps what it knows and drops what it doesn't, credentials and a citizenship saved before they stopped counting included", () => {
    assert.deepEqual(
      readJobFacts({
        level: "senior",
        leads: "boss",
        credentials: ["ahpra"],
        graduation: { from: "soon" },
        citizenship: "citizen",
      }),
      { level: "senior" },
    );
  });

  it("reads a job saved before levels as the level, stage and leads its seniority gives", () => {
    assert.deepEqual(readJobFacts({ seniority: "intern" }), { level: "entry", stage: "internship" });
    assert.deepEqual(readJobFacts({ seniority: "exec" }), { level: "senior", leads: "exec" });
  });

  it("reads missing or broken facts as none", () => {
    assert.deepEqual(readJobFacts(null), {});
    assert.deepEqual(readJobFacts("facts"), {});
  });
});

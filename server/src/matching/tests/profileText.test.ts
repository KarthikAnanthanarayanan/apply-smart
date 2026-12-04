import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { profileDetails, profileHash, profileText } from "../profileText.js";

const PROFILE = {
  wanted_roles: ["Software Engineer"],
  level: "entry" as const,
  education: ["Bachelor of Computer Science, UNSW (expected 2027)"],
  experience: [
    { title: "Software Engineering Intern", company: "Atlassian", start: "Nov 2025", end: "Feb 2026", highlights: ["Built a Jira plugin"] },
  ],
  projects: [{ name: "UniEats", description: "A food ordering app for campus cafes, email me at jo@example.com", tools: ["Next.js"] }],
  last_scoring_ok: null,
};
const RESUME = {
  summary: "Jo Citizen, a computer science student.",
  level: "entry" as const,
  years_experience: 0,
  suggested_roles: ["Software Engineer"],
  skills: ["TypeScript", "React"],
  experience: [],
  education: [],
  projects: [],
};

describe("profileText", () => {
  it("names the level, education, skills, roles held and where, and projects", () => {
    assert.equal(
      profileText(profileDetails(PROFILE, RESUME)),
      [
        "Level: entry",
        "Education: Bachelor of Computer Science, UNSW (expected 2027)",
        "Skills: TypeScript, React",
        "Experience: Software Engineering Intern at Atlassian",
        "Projects: UniEats: A food ordering app for campus cafes, email me at (Next.js)",
      ].join("\n"),
    );
  });

  it("leaves out the summary, role highlights and contact details", () => {
    const text = profileText(
      profileDetails({ ...PROFILE, education: ["Bachelor of IT, UTS (2019 - 2022), 0412 345 678, https://jo.dev"] }, RESUME),
    );
    assert.doesNotMatch(text, /Jo Citizen|Jira plugin|0412|jo\.dev|@/);
    assert.match(text, /2019 - 2022/);
  });

  it("uses the resume's details for a profile saved before it had its own", () => {
    const text = profileText(
      profileDetails({ ...PROFILE, education: null, experience: null, projects: null }, { ...RESUME, education: ["Diploma of IT"] }),
    );
    assert.match(text, /Education: Diploma of IT/);
  });
});

describe("profileHash", () => {
  it("is the same for the same text only", () => {
    assert.equal(profileHash("Level: entry"), profileHash("Level: entry"));
    assert.notEqual(profileHash("Level: entry"), profileHash("Level: mid"));
  });
});

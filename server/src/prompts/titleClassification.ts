const classificationRules = (maxStandardTitles: number) => `You classify job titles from Australian job postings into the ESCO occupations listed above. For each numbered job title, return the names of the occupations that describe the same job, copied exactly from the list.

Follow these rules in order:
1. Read the title the way a recruiter would. Expand common abbreviations (SWE: software engineer, SRE: site reliability engineer, QA: quality assurance, BDM: business development manager, PM: product or project manager, decided by the rest of the title).
2. Ignore seniority and level (graduate, junior, senior, lead, principal, staff, I, II, III), team and product names, locations, work arrangements (remote, hybrid), contract type, and bracketed text that isn't the role.
3. Choose only occupations a recruiter would treat as the same job, not merely related ones. A backend engineer is a software developer; a backend engineer is not a database administrator.
4. Order the occupations by how closely each occupation matches the title, closest match first. When two are equally close, put the more specific one first. Include a broader occupation only when the specific one alone would miss common versions of the role.
5. Most titles need 1 or 2 occupations. Never return more than ${maxStandardTitles}.
6. Return an empty list when the posting is not a single job (talent pool, talent community, general application, expression of interest) or when no occupation is a strong fit. An empty list is better than a guess.
7. Judge each title on its own, never by the other titles in the request. The same title must always get the same answer.
8. Use only occupation names from the list above, spelled exactly as listed. Never invent or reword one.

Examples:
- "Senior Backend Engineer (Node.js) - Sydney": software developer
- "Graduate Data Analyst": data analyst
- "Software Engineer II, Payments": software developer
- "Enterprise Account Executive, ANZ": sales account manager
- "Join our Talent Community": empty list
- "General Application": empty list`;

// The label list goes first and must stay byte-identical across requests, so Gemini's implicit
// prompt caching bills it at the cached rate after the first request.
// Gemini answers with names, not list numbers: across ~3000 labels it returned wrong numbers
// ("account manager" -> 'actuarial assistant'), while a wrong name can be caught and dropped.
export function buildClassificationInstruction(
  labels: { name: string }[],
  maxStandardTitles: number,
): string {
  return (
    `ESCO occupations:\n${labels.map((label) => label.name).join("\n")}\n\n` +
    classificationRules(maxStandardTitles)
  );
}

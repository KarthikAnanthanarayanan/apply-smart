import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyNames, domainFromAds, guessedDomains, nameMatch, pageNamesCompany, registrableDomain } from "../companySite.js";

describe("registrableDomain", () => {
  it("keeps the part of a host its owner registered", () => {
    assert.equal(registrableDomain("careers.hitachi.com"), "hitachi.com");
    assert.equal(registrableDomain("www.westpac.com.au"), "westpac.com.au");
    assert.equal(registrableDomain("uq.edu.au"), "uq.edu.au");
    assert.equal(registrableDomain("com.au"), null);
    assert.equal(registrableDomain("bad_host.com"), null);
  });
});

describe("companyNames", () => {
  it("drops legal words, a leading 'the' and a trailing 'Australia'", () => {
    assert.deepEqual(companyNames("The Nielsen Company", "nielsen"), {
      full: "thenielsencompany",
      short: "nielsen",
      acronym: "",
      board: "nielsen",
    });
    assert.equal(companyNames("Hymix Australia Pty Ltd", "x").short, "hymix");
  });

  it("makes an acronym without link words, and reads the board's own name", () => {
    assert.equal(companyNames("Ernst & Young", "ey").acronym, "ey");
    assert.equal(companyNames("The University of Queensland", "uq.wd3/uqcareers").acronym, "uq");
    assert.equal(companyNames("Estia Health", "estiahealth.wd105/Estia_Health_Careers").board, "estiahealth");
  });
});

describe("domainFromAds", () => {
  const westpac = companyNames("Westpac", "ebuu.fa.ap1/CX");

  it("takes the host named after the company, not the job board's or a mail filter's", () => {
    const hosts = ["aus01.safelinks.protection.outlook.com", "ebuu.fa.ap1.oraclecloud.com", "www.westpac.com.au"];
    assert.equal(domainFromAds(hosts, westpac), "westpac.com.au");
  });

  it("prefers a name match over an acronym, and the shortest of equals", () => {
    const uq = companyNames("The University of Queensland", "uq.wd3/uqcareers");
    assert.equal(nameMatch("uq.edu.au", uq), 1);
    assert.equal(domainFromAds(["uq.edu.au", "uq.wd3.myworkdayjobs.com"], uq), "uq.edu.au");
    const iluka = companyNames("Iluka", "iluka.wd3/ilukacareers");
    assert.equal(domainFromAds(["www.iluka.com", "ilukaresources.com.au"], iluka), "iluka.com");
  });

  it("finds nothing when no host names the company", () => {
    assert.equal(domainFromAds(["www.linkedin.com", "jobs.ashbyhq.com"], companyNames("Xero", "xero")), null);
  });
});

describe("guessedDomains", () => {
  it("guesses the name as Australian and global domains", () => {
    assert.deepEqual(guessedDomains("Estia Health", companyNames("Estia Health", "estiahealth")), [
      "estiahealth.com.au",
      "estiahealth.com",
    ]);
    assert.deepEqual(guessedDomains("Visit.org", companyNames("Visit.org", "visit")), ["visit.org", "visitorg.com.au", "visitorg.com"]);
  });

  it("never guesses a short name, nor a name of under six letters once the ads' site answered", () => {
    assert.deepEqual(guessedDomains("RSM", companyNames("RSM", "rsmaus.wd105/RSMCareers")), []);
    assert.deepEqual(guessedDomains("ICON", companyNames("ICON", "icon.wd3/x"), true), []);
    assert.deepEqual(guessedDomains("Airbnb", companyNames("Airbnb", "airbnb"), true), ["airbnb.com.au", "airbnb.com"]);
  });

  it("doesn't guess from a job board's tenant name", () => {
    assert.ok(!guessedDomains("Westpac", companyNames("Westpac", "ebuu.fa.ap1/CX")).some((domain) => domain.startsWith("ebuu")));
  });
});

describe("pageNamesCompany", () => {
  const estia = companyNames("Estia Health", "estiahealth");

  it("takes a page whose title or site name starts a part with the company's name", () => {
    assert.ok(pageNamesCompany(["Residential Aged Care - Homes and Services | Estia Health"], "estiahealth.com.au", estia));
    assert.ok(pageNamesCompany(["Estia Health"], "estiahealth.com.au", estia));
    assert.ok(pageNamesCompany(["Iluka resources"], "iluka.com", companyNames("Iluka", "iluka")));
    assert.ok(
      pageNamesCompany(["The Enterprise AI Platform for HR, Finance, and IT | Workday"], "workday.com", companyNames("Workday", "workday")),
    );
  });

  it("refuses a page of another company that merely contains the name", () => {
    const icon = companyNames("ICON", "icon.wd3/x");
    assert.ok(!pageNamesCompany(["BA ICON — the CRM built for buyers agents in Australia & NZ", "BA ICON"], "icon.com.au", icon));
    assert.ok(!pageNamesCompany(["Healthy living with Estia Healthcare"], "estiahealth.com.au", estia));
  });

  it("refuses a parked domain's page", () => {
    assert.ok(!pageNamesCompany(["estiahealth.com.au is for sale | Estia Health"], "estiahealth.com.au", estia));
  });
});

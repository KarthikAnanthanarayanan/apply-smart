import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { htmlToText, jobDescription } from "../jobDescription.js";

describe("jobDescription", () => {
  it("prefers the plain text description", () => {
    assert.equal(jobDescription({ descriptionPlain: "Build APIs.", descriptionHtml: "<p>ignored</p>" }), "Build APIs.");
  });

  it("decodes Greenhouse's escaped HTML before removing tags", () => {
    assert.equal(
      jobDescription({ content: "&lt;p&gt;Ship &amp;amp; scale&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Node.js&lt;/li&gt;&lt;/ul&gt;" }),
      "Ship & scale\n- Node.js",
    );
  });

  it("adds Lever's requirement lists", () => {
    assert.equal(
      jobDescription({
        descriptionPlain: "About the role.",
        lists: [{ text: "Requirements", content: "<li>5 years TypeScript</li><li>AWS</li>" }],
      }),
      "About the role.\nRequirements\n- 5 years TypeScript\n- AWS",
    );
  });

  it("adds Lever's closing section after the lists", () => {
    assert.equal(
      jobDescription({
        descriptionPlain: "About the role.",
        lists: [{ text: "Requirements", content: "<li>AWS</li>" }],
        additionalPlain: "Must hold Australian working rights.",
      }),
      "About the role.\nRequirements\n- AWS\nMust hold Australian working rights.",
    );
  });

  it("is empty when the board's listing has no description", () => {
    assert.equal(jobDescription({ title: "Engineer", externalPath: "/job/1" }), "");
    assert.equal(jobDescription(null), "");
  });

  it("cuts long descriptions at a word", () => {
    const text = jobDescription({ descriptionPlain: "word ".repeat(100) }, 52);
    assert.ok(text.length <= 53);
    assert.ok(text.endsWith("word…"));
  });
  it("gives a GitHub list's role kept as listed its key skills and stated salary, and nothing more", () => {
    const raw = {
      source: "list_role",
      title: "Data Intern",
      key_skills: ["SQL", "Excel"],
      salary: "$30/hr",
      link: "https://lists.example.com/jobs/1",
    };
    assert.equal(jobDescription(raw), "Key skills: SQL, Excel\nSalary: $30/hr");
    assert.equal(jobDescription({ source: "list_role", key_skills: [], salary: null }), "");
  });
});

describe("htmlToText", () => {
  it("drops scripts and styles and keeps line breaks", () => {
    assert.equal(htmlToText("<style>p{}</style><p>One</p><p>Two<br>Three&nbsp;&#8211; four</p>"), "One\nTwo\nThree – four");
  });

  it("decodes typographic entities, even when Greenhouse escaped them twice", () => {
    assert.equal(
      jobDescription({
        content: "&lt;p&gt;$133,488 &amp;mdash; $183,546 AUD. Display&amp;rsquo;s &amp;ldquo;care&amp;rdquo;&amp;hellip;&lt;/p&gt;",
      }),
      "$133,488 \u2014 $183,546 AUD. Display\u2019s \u201ccare\u201d\u2026",
    );
  });
});

describe("htmlToText on hostile HTML", () => {
  it("strips a long run of unclosed tags quickly", () => {
    for (const html of [
      "<".repeat(100_000),
      "<li".repeat(33_000),
      "<br".repeat(33_000),
      "<script>".repeat(100_000),
      "<style x>".repeat(100_000),
    ]) {
      const started = performance.now();
      htmlToText(html);
      assert.ok(performance.now() - started < 500, `took ${performance.now() - started}ms for ${html.slice(0, 6)}...`);
    }
  });

  it("drops whole scripts and styles, and keeps the text around an unclosed one", () => {
    assert.equal(htmlToText("A<script>x()</script>B<STYLE>p{}</style>C"), "A B C");
    assert.equal(htmlToText("<script>x</script>A<script>B"), "A B");
  });

  it("still strips tags and keeps entity names that aren't entities", () => {
    assert.equal(htmlToText('<p class="x">Hi <b>there</b></p><ul><li>One</li></ul>'), "Hi there\n- One");
    assert.equal(htmlToText("&constructor; &__proto__; &amp;"), "&constructor; &__proto__; &");
  });
});

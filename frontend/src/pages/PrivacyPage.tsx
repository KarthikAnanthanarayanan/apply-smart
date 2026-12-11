import type { MouseEvent } from "react";
import { stillMotion } from "../lib/motion";
import type { View } from "../lib/router";

// The privacy policy. Matches flag no requirements, Google's AI also turns the roles a user wants into embeddings, some
// Apply links open a listing rather than the employer's own site, and a resume chosen before signing in waits in the
// browser. [legal name and ABN] and [privacy email] are placeholders, highlighted until they're filled in.
const PRIVACY_POLICY = `<article class="doc" aria-labelledby="pol-h">
  <header class="doc-head"><h1 id="pol-h" class="title">Privacy Policy</h1><p class="doc-meta">Last updated 5 December 2026</p>
  <p class="doc-lede">Your resume says a lot about you. This policy explains, in plain English, what ApplyAhead collects, why, who helps us run the service, and the control you have over all of it.</p></header>
  <nav class="doc-toc" aria-label="On this page"><button type="button" class="toc-link" data-scroll="p-collect">What we collect</button><button type="button" class="toc-link" data-scroll="p-use">How we use it</button><button type="button" class="toc-link" data-scroll="p-ai">How our AI makes decisions</button><button type="button" class="toc-link" data-scroll="p-share">Who we share it with</button><button type="button" class="toc-link" data-scroll="p-keep">Storage and security</button><button type="button" class="toc-link" data-scroll="p-rights">Your choices</button><button type="button" class="toc-link" data-scroll="p-contact">Contact and complaints</button></nav>
  <section class="pol-sec" aria-labelledby="p-who"><h2 id="p-who">Who we are</h2><p>ApplyAhead matches people in Australia to job openings published on employers’ own careers sites, and scores how well each role fits them. ApplyAhead is operated by <strong class="fill">[legal name and ABN]</strong> (“we”, “us”). We handle personal information in line with the Australian Privacy Principles in the <em>Privacy Act 1988</em> (Cth).</p></section>
  <section class="pol-sec" aria-labelledby="p-collect"><h2 id="p-collect">What we collect</h2><ul>
    <li><strong>Your resume</strong>, if you upload one (PDF or Word).</li>
    <li><strong>Your profile</strong>: your name, email, the roles you want, your level, education, experience and projects. We fill this in from your resume, and you can change any of it.</li>
    <li><strong>Your sign-in details</strong>: when you sign in with Google or Microsoft, we receive your name, email address and profile picture from them, only to set up and secure your account. We never see your password.</li>
    <li><strong>Your activity</strong>: the jobs you open with Apply, so we can show them under Applied. Which jobs you see and apply to is also used to improve matching.</li>
    <li><strong>Technical details</strong>: basic information your browser sends, such as device type and IP address, kept in our service logs to keep the service secure and working.</li></ul>
    <p>We don’t ask for sensitive information such as health, ethnicity, religion, or citizenship or visa status, and we don’t use it in matching. If your resume contains any, consider removing it before you upload.</p></section>
  <section class="pol-sec" aria-labelledby="p-use"><h2 id="p-use">How we use it</h2><ul>
    <li>To build your profile from your resume.</li>
    <li>To score jobs against your profile.</li>
    <li>To keep track of the jobs you’ve applied to.</li>
    <li>To keep ApplyAhead secure, fix problems and improve how matching works, using combined information that doesn’t identify you wherever we can.</li>
    <li>To email you about your matches, only if you’ve asked us to. Every email has an unsubscribe link.</li></ul>
    <p>We never sell your personal information, and we don’t show you ads.</p></section>
  <section class="pol-sec" aria-labelledby="p-ai"><h2 id="p-ai">How our AI makes decisions</h2><p>ApplyAhead uses AI to make decisions about which jobs to show you. Because these decisions can affect your job search, here is exactly how it works.</p>
    <ul><li><strong>What it decides:</strong> a match score out of 100 for each job, which jobs appear under <em>Yours</em> and which under <em>More roles</em>, and the order they appear in.</li>
    <li><strong>What it uses:</strong> the roles you want, your level, education, experience, projects and skills, compared with what each job ad asks for.</li>
    <li><strong>What it doesn’t do:</strong> decide whether you get a job, or share your score with employers. Employers never see your profile through ApplyAhead.</li>
    <li><strong>Your control:</strong> you can see every job under <em>More roles</em>, edit your profile at any time to rescore, and ask us to explain or review how a job was scored.</li></ul></section>
  <section class="pol-sec" aria-labelledby="p-share"><h2 id="p-share">Who we share it with</h2><p>We share personal information only with service providers who help us run ApplyAhead, and only what they need:</p>
    <ul><li><strong>Supabase</strong> hosts our database, sign-in and file storage, in Sydney, Australia.</li>
    <li><strong>Google and Microsoft</strong> handle sign-in when you choose them, under their own privacy policies.</li>
    <li><strong>Google</strong> provides the AI (the Gemini API) that reads your resume to fill in your profile, and that turns the roles you want into embeddings for matching. We use Google’s paid service terms, under which Google doesn’t use your resume or profile to train or improve its products. Google may process this information outside Australia, including in the United States.</li></ul>
    <p>When you click Apply, you go to the employer’s own website or, for some roles, the job’s listing on another site. Anything you submit there is handled under that site’s privacy policy, not ours. We may also disclose information where the law requires it.</p></section>
  <section class="pol-sec" aria-labelledby="p-keep"><h2 id="p-keep">Storage and security</h2><ul>
    <li>Your data is stored in Australia and encrypted in transit and at rest.</li>
    <li>Only the people who run ApplyAhead can access it, and only to operate and support the service.</li>
    <li>We keep your information while your account is open. When you ask us to delete your account, we delete your resume, profile and job history within 30 days, and from backups within 60 days.</li>
    <li>If a data breach is likely to cause you serious harm, we’ll tell you and the Office of the Australian Information Commissioner (OAIC).</li></ul></section>
  <section class="pol-sec" aria-labelledby="p-rights"><h2 id="p-rights">Your choices</h2><ul>
    <li><strong>See and correct your information</strong> on your profile at any time.</li>
    <li><strong>Delete everything</strong> by emailing <strong class="fill">[privacy email]</strong> from the address you signed up with.</li>
    <li><strong>Get a copy</strong> of your information, or ask us to explain a score, by contacting us.</li>
    <li><strong>Cookies and storage:</strong> we only use what’s needed for ApplyAhead to work, such as keeping you signed in and remembering your settings on your device. If you choose a resume before signing in, your browser holds it until you’re back from Google or Microsoft, then it’s uploaded and removed. We don’t use advertising or tracking cookies.</li>
    <li><strong>Age:</strong> ApplyAhead is for people aged 18 and over.</li></ul></section>
  <section class="pol-sec" aria-labelledby="p-contact"><h2 id="p-contact">Contact and complaints</h2><p>For questions, requests or complaints, email <strong class="fill">[privacy email]</strong>. We’ll respond within 30 days. If you’re not satisfied with our response, you can complain to the Office of the Australian Information Commissioner at <a href="https://www.oaic.gov.au" target="_blank" rel="noopener">oaic.gov.au</a>.</p>
    <p>We’ll update this policy if anything changes and show the new date at the top. If a change affects how we use your information, we’ll tell you before it takes effect.</p></section>
  <p class="doc-back"><a href="#jobs" data-nav="jobs">Back to jobs</a></p>
  </article>`;

// The policy is static markup; its contents links scroll to their section and Back to jobs goes home.
export function PrivacyPage({ go }: { go: (view: View) => void }) {
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-scroll], [data-nav]");
    if (!target) return;
    if (target.dataset.nav) {
      event.preventDefault();
      go("jobs");
      return;
    }
    const section = document.getElementById(target.dataset.scroll ?? "");
    if (!section) return;
    section.scrollIntoView({ behavior: stillMotion() ? "auto" : "smooth", block: "start" });
    section.setAttribute("tabindex", "-1");
    section.focus({ preventScroll: true });
  };
  return <div onClick={onClick} dangerouslySetInnerHTML={{ __html: PRIVACY_POLICY }} />;
}

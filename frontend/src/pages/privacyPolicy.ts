// The privacy policy. [legal name and ABN] and [privacy email] are placeholders, highlighted until they're filled in.
export const PRIVACY_POLICY = `<article class="doc" aria-labelledby="pol-h">
  <header class="doc-head"><h1 id="pol-h" class="title">Privacy Policy</h1><p class="doc-meta">Last updated 4 December 2026</p>
  <p class="doc-lede">Your resume says a lot about you. This policy explains, in plain English, what Apply Smart collects, why, who helps us run the service, and the control you have over all of it.</p></header>
  <nav class="doc-toc" aria-label="On this page"><button type="button" class="toc-link" data-scroll="p-collect">What we collect</button><button type="button" class="toc-link" data-scroll="p-use">How we use it</button><button type="button" class="toc-link" data-scroll="p-ai">How we make automated decisions</button><button type="button" class="toc-link" data-scroll="p-share">Who we share it with</button><button type="button" class="toc-link" data-scroll="p-keep">Storage and security</button><button type="button" class="toc-link" data-scroll="p-rights">Your choices</button><button type="button" class="toc-link" data-scroll="p-contact">Contact and complaints</button></nav>
  <section class="pol-sec" aria-labelledby="p-who"><h2 id="p-who">Who we are</h2><p>Apply Smart matches people in Australia to job openings published on employers’ own careers sites, and scores how well each role fits them. Apply Smart is operated by <strong class="fill">[legal name and ABN]</strong> (“we”, “us”). We handle personal information in line with the Australian Privacy Principles in the <em>Privacy Act 1988</em> (Cth).</p></section>
  <section class="pol-sec" aria-labelledby="p-collect"><h2 id="p-collect">What we collect</h2><ul>
    <li><strong>Your account</strong>: you sign in with Google or Microsoft, which give us your name, email address and profile picture. We use them only for your account.</li>
    <li><strong>Your resume</strong>, if you upload one (PDF or Word).</li>
    <li><strong>Your profile</strong>: the roles you want, your level, education, experience and projects. We fill this in from your resume, and you can change any of it.</li>
    <li><strong>Your activity</strong>: the jobs you Apply to, so we can show them under Applied.</li>
    <li><strong>Technical details</strong>: basic information your browser sends, such as device type and IP address, kept in our service logs to keep the service secure and working.</li></ul>
    <p>We don’t ask for sensitive information such as health, ethnicity, religion, or citizenship or visa status, and we don’t use it in matching. If your resume contains any, consider removing it before you upload.</p></section>
  <section class="pol-sec" aria-labelledby="p-use"><h2 id="p-use">How we use it</h2><ul>
    <li>To build your profile from your resume.</li>
    <li>To score jobs against your profile and flag requirements you may not meet.</li>
    <li>To keep track of the jobs you’ve clicked.</li>
    <li>To keep Apply Smart secure, fix problems and improve how matching works, using combined information that doesn’t identify you wherever we can.</li>
    <li>To email you about your matches, only if you’ve asked us to. Every email has an unsubscribe link.</li></ul>
    <p>We never sell your personal information, and we don’t show you ads.</p></section>
  <section class="pol-sec" aria-labelledby="p-ai"><h2 id="p-ai">How we make automated decisions</h2><p>Apply Smart decides automatically which jobs to show you first. Because these decisions can affect your job search, here is exactly how it works.</p>
    <ul><li><strong>What it decides:</strong> which jobs are matched to you and appear under <em>Yours</em>, a match score out of 100 for each of them, the order they appear in, and any requirements you may not meet. Every other open job appears under <em>More roles</em>, newest first.</li>
    <li><strong>How it decides:</strong> an AI model turns the roles you want, and each job’s title, into embeddings: lists of numbers that capture what the words mean. The jobs whose titles are closest in meaning to your roles are matched to you. Each one is then scored by a fixed formula, the same for everyone, that compares your profile with what the job asks for. No AI model reads your resume or profile to score a job.</li>
    <li><strong>What it uses:</strong> the roles you want, your level, education, experience, projects and skills, compared with what each job ad asks for.</li>
    <li><strong>What it doesn’t do:</strong> decide whether you get a job, or share your score with employers. Employers never see your profile through Apply Smart.</li>
    <li><strong>Your control:</strong> you can see every open job under <em>Yours</em> and <em>More roles</em>, edit your profile at any time to rescore, and ask us to explain or review how a job was scored.</li></ul></section>
  <section class="pol-sec" aria-labelledby="p-share"><h2 id="p-share">Who we share it with</h2><p>We share personal information only with service providers who help us run Apply Smart, and only what they need:</p>
    <ul><li><strong>Supabase</strong> hosts our database, sign-in and file storage, in Sydney, Australia.</li>
    <li><strong>Google and Microsoft</strong> sign you in, whichever you choose. We don’t send them anything about you; they confirm who you are and give us the account details above.</li>
    <li><strong>Google</strong> provides the AI (the Gemini API) that reads your resume to fill in your profile. It’s the only AI service that receives your resume. Google’s AI also turns the roles you want into embeddings for matching. We use Google’s paid service terms, under which Google doesn’t use your resume or profile to train or improve its products. Google may process this information outside Australia, including in the United States.</li></ul>
    <p>When you click Apply, you go to the employer’s website or, for some roles, the listing on a third-party job site. Anything you submit there is handled under that site’s privacy policy, not ours. We may also disclose information where the law requires it.</p></section>
  <section class="pol-sec" aria-labelledby="p-keep"><h2 id="p-keep">Storage and security</h2><ul>
    <li>Your data is stored in Australia and encrypted in transit and at rest.</li>
    <li>Only the people who run Apply Smart can access it, and only to operate and support the service.</li>
    <li>We keep your information while your account is open. When you ask us to delete your account, we delete your resume, profile and job history within 30 days, and from backups within 60 days.</li>
    <li>If a data breach is likely to cause you serious harm, we’ll tell you and the Office of the Australian Information Commissioner (OAIC).</li></ul></section>
  <section class="pol-sec" aria-labelledby="p-rights"><h2 id="p-rights">Your choices</h2><ul>
    <li><strong>See and correct your information</strong> on your profile at any time.</li>
    <li><strong>Delete everything</strong> by emailing <strong class="fill">[privacy email]</strong> from the address you signed up with.</li>
    <li><strong>Get a copy</strong> of your information, or ask us to explain a score, by contacting us.</li>
    <li><strong>Cookies and storage:</strong> we only use what’s needed for Apply Smart to work, such as keeping you signed in and remembering your settings on your device. If you choose a resume before signing in, your browser holds it until you’re back from Google or Microsoft, then it’s uploaded and removed. We don’t use advertising or tracking cookies.</li>
    <li><strong>Age:</strong> Apply Smart is for people aged 18 and over.</li></ul></section>
  <section class="pol-sec" aria-labelledby="p-contact"><h2 id="p-contact">Contact and complaints</h2><p>For questions, requests or complaints, email <strong class="fill">[privacy email]</strong>. We’ll respond within 30 days. If you’re not satisfied with our response, you can complain to the Office of the Australian Information Commissioner at <a href="https://www.oaic.gov.au" target="_blank" rel="noopener">oaic.gov.au</a>.</p>
    <p>We’ll update this policy if anything changes and show the new date at the top. If a change affects how we use your information, we’ll tell you before it takes effect.</p></section>
  <p class="doc-back"><a href="#jobs" data-nav="jobs">Back to jobs</a></p>
  </article>`;

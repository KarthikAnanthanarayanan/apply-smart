// The hero art for Jobs, How it works and the profile pages, copied from docs/design/apply-smart-prototype.html. It's
// static markup: Hero shows the art for the page and plays its intro by toggling the "play" class.
export const HERO_ART = `
    <div class="art art-main" aria-hidden="true">
      <svg viewBox="0 0 1000 380" preserveAspectRatio="xMidYMax meet">
        <!-- soft floor so the cards sit on something -->
        <ellipse cx="500" cy="372" rx="330" ry="14" style="fill:var(--navy)" opacity=".06"/>
        <!-- intro: postings from across the web get pulled in and condensed -->
        <g class="intro" aria-hidden="true">
        <g class="src" style="--sx:-798px;--sy:-288px;--mx:-380px;--my:-120px;animation-delay:0ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Workday</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:-882px;--sy:96px;--mx:-420px;--my:40px;animation-delay:55ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Greenhouse</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:-630px;--sy:120px;--mx:-300px;--my:110px;animation-delay:110ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Lever</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:693px;--sy:-336px;--mx:330px;--my:-140px;animation-delay:165ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Ashby</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:861px;--sy:72px;--mx:410px;--my:30px;animation-delay:220ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Workable</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:672px;--sy:120px;--mx:320px;--my:110px;animation-delay:275ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Teamtailor</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:-273px;--sy:-384px;--mx:-130px;--my:-160px;animation-delay:330ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">BambooHR</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
        <g class="src" style="--sx:315px;--sy:-396px;--mx:150px;--my:-165px;animation-delay:385ms"><g transform="translate(436 148)">
          <rect width="128" height="84" rx="10" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <rect x="1" y="1" width="126" height="18" rx="9" style="fill:var(--tint)"/>
          <circle cx="12" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="21" cy="10" r="2.5" style="fill:var(--line)"/><circle cx="30" cy="10" r="2.5" style="fill:var(--line)"/>
          <text x="14" y="40" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12px;fill:var(--ink)">Rippling</text>
          <rect x="14" y="50" width="96" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/><rect x="14" y="63" width="70" height="7" rx="3.5" style="fill:var(--slate)" opacity=".3"/>
        </g></g>
          <circle class="pulse" cx="500" cy="190" r="40" fill="none" style="stroke:var(--brand)" stroke-width="3"/>
        </g>
        <!-- back-left card: a middling match -->
        <g class="hc hc-l"><g transform="translate(250 92) rotate(-7)">
          <rect width="300" height="230" rx="20" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <circle cx="52" cy="54" r="24" fill="none" style="stroke:var(--line)" stroke-width="7"/>
          <circle cx="52" cy="54" r="24" fill="none" style="stroke:var(--slate)" stroke-width="7" stroke-linecap="round" stroke-dasharray="150.8" stroke-dashoffset="45" transform="rotate(-90 52 54)"/>
          <rect x="94" y="38" width="150" height="12" rx="6" style="fill:var(--ink)" opacity=".75"/><rect x="94" y="60" width="96" height="9" rx="4.5" style="fill:var(--slate)" opacity=".45"/>
          <rect x="24" y="104" width="252" height="100" rx="12" style="fill:var(--tint)"/>
        </g></g>
        <!-- back-right card: a strong match -->
        <g class="hc hc-r"><g transform="translate(470 70) rotate(7)">
          <rect width="300" height="230" rx="20" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <circle cx="52" cy="54" r="24" fill="none" style="stroke:var(--line)" stroke-width="7"/>
          <circle cx="52" cy="54" r="24" fill="none" style="stroke:var(--brand)" stroke-width="7" stroke-linecap="round" stroke-dasharray="150.8" stroke-dashoffset="20" transform="rotate(-90 52 54)"/>
          <rect x="94" y="38" width="160" height="12" rx="6" style="fill:var(--ink)" opacity=".75"/><rect x="94" y="60" width="104" height="9" rx="4.5" style="fill:var(--slate)" opacity=".45"/>
          <rect x="24" y="104" width="252" height="100" rx="12" style="fill:var(--tint)"/>
        </g></g>
        <!-- front card: your top match -->
        <g class="hc hc-f"><g transform="translate(320 40)">
          <rect width="360" height="300" rx="22" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <circle cx="62" cy="64" r="30" fill="none" style="stroke:var(--line)" stroke-width="8"/>
          <circle class="hring" cx="62" cy="64" r="30" fill="none" style="stroke:var(--brand)" stroke-width="8" stroke-linecap="round" stroke-dasharray="188.5" stroke-dashoffset="11.3" transform="rotate(-90 62 64)"/>
          <text x="62" y="71" text-anchor="middle" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:20px;fill:var(--ink)">94</text>
          <rect x="112" y="44" width="170" height="14" rx="7" style="fill:var(--ink)"/>
          <rect x="112" y="70" width="112" height="10" rx="5" style="fill:var(--slate)" opacity=".5"/>
          <rect x="286" y="40" width="54" height="26" rx="8" style="fill:var(--brand)"/>
          <text x="313" y="58" text-anchor="middle" style="font-family:Inter,system-ui,sans-serif;font-weight:600;font-size:12px;fill:var(--surface)">Apply</text>
          <rect x="24" y="118" width="312" height="88" rx="12" style="fill:var(--tint)"/>
          <circle cx="44" cy="140" r="4" style="fill:var(--brand)"/><rect x="56" y="135" width="92" height="9" rx="4.5" style="fill:var(--brand)" opacity=".75"/>
          <rect x="40" y="158" width="270" height="9" rx="4.5" style="fill:var(--ink)" opacity=".35"/><rect x="40" y="176" width="210" height="9" rx="4.5" style="fill:var(--ink)" opacity=".35"/>
          <rect x="24" y="220" width="312" height="56" rx="12" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
          <circle cx="44" cy="240" r="4" style="fill:var(--amber)"/><rect x="56" y="235" width="104" height="9" rx="4.5" style="fill:var(--slate)" opacity=".6"/>
          <rect x="40" y="254" width="190" height="9" rx="4.5" style="fill:var(--ink)" opacity=".25"/>
        </g></g>
        <!-- the payoff -->
        <g class="hbadge"><g transform="translate(624 18)">
          <rect width="148" height="40" rx="20" style="fill:var(--navy)"/>
          <circle cx="22" cy="20" r="11" style="fill:var(--surface)"/>
          <path d="M16.5 20.5l3.6 3.6 7-7.4" fill="none" style="stroke:var(--navy)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
          <text x="44" y="25.5" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:15px;fill:var(--surface)">Interview!</text>
        </g></g>
      </svg>
    </div>
      <svg class="ridge art-profile" aria-hidden="true" viewBox="0 0 1440 200" preserveAspectRatio="none">
      <path d="M0 200V104L160 70L300 112L460 78L620 118L820 118L980 72L1140 108L1300 66L1440 98V200Z" style="fill:var(--navy)" fill-opacity=".10"/>
      <path d="M0 200V142L220 112L420 150L640 128L820 150L1040 124L1240 148L1440 130V200Z" style="fill:var(--navy)" fill-opacity=".16"/>
    </svg>
    <div class="art art-profile" aria-hidden="true">
      <svg viewBox="0 0 1000 420" preserveAspectRatio="xMidYMax meet">
        <path d="M60 420L250 222L330 252L500 52L640 212L720 182L940 420Z" style="fill:var(--navy)"/>
        <path d="M500 52L640 212L720 182L940 420L660 420Z" style="fill:var(--surface)" fill-opacity=".08"/>
        <path id="ptrail" d="M300 338C380 330 430 318 400 300S330 270 390 252S520 236 470 214S400 190 450 170S540 150 505 128S470 108 500 96" fill="none" style="stroke:var(--surface)" stroke-width="2" stroke-dasharray="2 7" stroke-linecap="round" opacity=".85"/>
        <g id="pclimber" transform="translate(300 338) scale(1.7 1.7)"><g class="bob" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <rect x="-8" y="-16" width="9" height="11" rx="3" style="fill:var(--navy)"/><circle cx="1" cy="-17.5" r="4.6" style="fill:var(--navy)"/>
          <path d="M0 -14L-1 -6M-1 -6L-4 0.5M-1 -6L3 -2L4 -1.5M0 -12L4 -15M0 -12L-3 -9M4 -15L7 -6" stroke-width="5.5" style="stroke:var(--navy)"/>
          <rect x="-6" y="-14" width="5" height="7" rx="1.5" style="fill:var(--brand)"/><circle cx="1" cy="-17.5" r="2.6" style="fill:var(--surface)"/>
          <path d="M0 -14L-1 -6M-1 -6L-4 0.5M-1 -6L3 -2L4 -1.5M0 -12L4 -15M0 -12L-3 -9" stroke-width="2" style="stroke:var(--surface)"/>
          <path d="M4 -15L7 -6" stroke-width="1.4" style="stroke:var(--surface)"/>
        </g></g>
        <path d="M500 52V18" stroke-width="2" stroke-linecap="round" style="stroke:var(--navy)"/>
        <path class="flag" d="M500 18h24l-6 7 6 7H500z" style="fill:var(--brand)"/>
        <g class="rocket">
          <path d="M712 316C760 268 800 226 842 182" fill="none" stroke-width="1.2" stroke-linecap="round" stroke-dasharray="1 7" opacity=".5" style="stroke:var(--navy)"/>
          <g transform="translate(856 166) rotate(45)">
            <path d="M0 -22C7.5 -13.5 8.5 -2 7 10H-7C-8.5 -2 -7.5 -13.5 0 -22Z" stroke-width="2" stroke-linejoin="round" style="fill:var(--surface); stroke:var(--navy)"/>
            <circle cx="0" cy="-7" r="3.2" style="fill:var(--brand)"/><path d="M-7 3L-12.5 12L-7 9.5Z" style="fill:var(--navy)"/><path d="M7 3L12.5 12L7 9.5Z" style="fill:var(--navy)"/><path d="M-3.5 11Q0 20 3.5 11Z" style="fill:var(--brand)"/>
          </g>
        </g>
      </svg>
    </div>
    <div class="art art-how" aria-hidden="true">
      <svg viewBox="0 0 1000 380" preserveAspectRatio="xMidYMax meet">
        <g class="hw-in" style="--dx:395px;--dy:116px;animation-delay:0ms"><g transform="translate(70 52)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:300px;--dy:128px;animation-delay:45ms"><g transform="translate(165 40)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:370px;--dy:50px;animation-delay:90ms"><g transform="translate(95 118)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:275px;--dy:60px;animation-delay:135ms"><g transform="translate(190 108)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:405px;--dy:-16px;animation-delay:180ms"><g transform="translate(60 184)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:305px;--dy:-8px;animation-delay:225ms"><g transform="translate(160 176)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:365px;--dy:-82px;animation-delay:270ms"><g transform="translate(100 250)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:270px;--dy:-76px;animation-delay:315ms"><g transform="translate(195 244)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:395px;--dy:-144px;animation-delay:360ms"><g transform="translate(70 312)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g><g class="hw-in" style="--dx:295px;--dy:-138px;animation-delay:405ms"><g transform="translate(170 306)"><rect width="70" height="44" rx="8" style="fill:var(--surface);stroke:var(--line)" stroke-width="1.5"/><rect x="9" y="11" width="44" height="6" rx="3" style="fill:var(--ink)" opacity=".55"/><rect x="9" y="24" width="30" height="5" rx="2.5" style="fill:var(--slate)" opacity=".3"/></g></g>
        <g class="hw-pipe">
          <path d="M282 190H430" fill="none" style="stroke:var(--line)" stroke-width="2" stroke-dasharray="3 7" stroke-linecap="round"/>
          <path d="M570 190H690" fill="none" style="stroke:var(--line)" stroke-width="2" stroke-dasharray="3 7" stroke-linecap="round"/>
          <path d="M682 183l9 7-9 7" fill="none" style="stroke:var(--line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g class="hw-core">
          <circle class="hw-orbit" cx="500" cy="190" r="64" fill="none" style="stroke:var(--brand)" stroke-width="1.5" stroke-dasharray="2 8" opacity=".5"/>
          <circle class="hw-pulse" cx="500" cy="190" r="48" fill="none" style="stroke:var(--brand)" stroke-width="3"/>
          <circle cx="500" cy="190" r="48" style="fill:var(--navy)"/>
          <g class="hw-spark" transform="translate(500 190)"><path d="M0 -20l4.4 13 13 4.4-13 4.4L0 15l-4.4-13.2-13-4.4 13-4.4z" style="fill:var(--surface)"/><path d="M15 9l1.6 4.4 4.4 1.6-4.4 1.6L15 21l-1.6-4.4-4.4-1.6 4.4-1.6z" style="fill:var(--surface)" opacity=".8"/></g>
        </g>
        <g class="hw-out" style="--ox:0px;--oy:86px;animation-delay:1750ms"><g transform="translate(405 72)">
      <rect width="190" height="64" rx="14" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
      <circle cx="34" cy="32" r="18" fill="none" style="stroke:var(--line)" stroke-width="5"/>
      <circle class="hw-ring" cx="34" cy="32" r="18" fill="none" style="stroke:var(--brand);--off:6.8;animation-delay:1950ms" stroke-width="5" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="6.8" transform="rotate(-90 34 32)"/>
      <text x="34" y="37" text-anchor="middle" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:13px;fill:var(--ink)">94</text>
      <rect x="64" y="20" width="100" height="8" rx="4" style="fill:var(--ink)" opacity=".7"/><rect x="64" y="36" width="64" height="7" rx="3.5" style="fill:var(--slate)" opacity=".35"/>
      <g class="hw-badge" style="animation-delay:4250ms"><g transform="translate(140 -15)">
        <rect width="120" height="30" rx="15" style="fill:var(--navy)"/>
        <circle cx="16" cy="15" r="8.5" style="fill:var(--surface)"/>
        <path d="M12 15.3l2.7 2.7 5.2-5.6" fill="none" style="stroke:var(--navy)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="31" y="19.5" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12.5px;fill:var(--surface)">Interview!</text>
      </g></g>
    </g></g><g class="hw-out" style="--ox:0px;--oy:-2px;animation-delay:1920ms"><g transform="translate(405 160)">
      <rect width="190" height="64" rx="14" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
      <circle cx="34" cy="32" r="18" fill="none" style="stroke:var(--line)" stroke-width="5"/>
      <circle class="hw-ring" cx="34" cy="32" r="18" fill="none" style="stroke:var(--brand);--off:13.6;animation-delay:2120ms" stroke-width="5" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="13.6" transform="rotate(-90 34 32)"/>
      <text x="34" y="37" text-anchor="middle" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:13px;fill:var(--ink)">88</text>
      <rect x="64" y="20" width="100" height="8" rx="4" style="fill:var(--ink)" opacity=".7"/><rect x="64" y="36" width="64" height="7" rx="3.5" style="fill:var(--slate)" opacity=".35"/>
      <g class="hw-badge" style="animation-delay:4550ms"><g transform="translate(140 -15)">
        <rect width="120" height="30" rx="15" style="fill:var(--navy)"/>
        <circle cx="16" cy="15" r="8.5" style="fill:var(--surface)"/>
        <path d="M12 15.3l2.7 2.7 5.2-5.6" fill="none" style="stroke:var(--navy)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="31" y="19.5" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12.5px;fill:var(--surface)">Interview!</text>
      </g></g>
    </g></g><g class="hw-out" style="--ox:0px;--oy:-90px;animation-delay:2090ms"><g transform="translate(405 248)">
      <rect width="190" height="64" rx="14" style="fill:var(--surface);stroke:var(--line)" stroke-width="2"/>
      <circle cx="34" cy="32" r="18" fill="none" style="stroke:var(--line)" stroke-width="5"/>
      <circle class="hw-ring" cx="34" cy="32" r="18" fill="none" style="stroke:var(--slate);--off:31.7;animation-delay:2290ms" stroke-width="5" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="31.7" transform="rotate(-90 34 32)"/>
      <text x="34" y="37" text-anchor="middle" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:13px;fill:var(--ink)">72</text>
      <rect x="64" y="20" width="100" height="8" rx="4" style="fill:var(--ink)" opacity=".7"/><rect x="64" y="36" width="64" height="7" rx="3.5" style="fill:var(--slate)" opacity=".35"/>
      <g class="hw-badge" style="animation-delay:4850ms"><g transform="translate(140 -15)">
        <rect width="120" height="30" rx="15" style="fill:var(--navy)"/>
        <circle cx="16" cy="15" r="8.5" style="fill:var(--surface)"/>
        <path d="M12 15.3l2.7 2.7 5.2-5.6" fill="none" style="stroke:var(--navy)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="31" y="19.5" style="font-family:Inter,system-ui,sans-serif;font-weight:700;font-size:12.5px;fill:var(--surface)">Interview!</text>
      </g></g>
    </g></g>
      </svg>
    </div>
`;

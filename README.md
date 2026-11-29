<img alt="architecture" src="docs/architecture.svg" />

## Which jobs are kept

- **In Australia.** Locations are parsed from the board's structured address and free text: look-alikes such as
  "Melbourne, FL", "Perth, Scotland", "Perth, Perthshire" or "Bellevue, WA" are rejected, multi-location jobs are
  kept when one of their locations is Australian, and ambiguous text ("Remote", "APAC") is rejected. A Workday site
  is searched under its Australian location facet; a site whose location facets have no Australia gives no jobs.
- **Recent.** Jobs whose board date (last updated, else posted) is more than 20 days old are dropped. A board that
  gives no date (BambooHR) is dated from when the job was first saved, so it ages out like any other.
- **Once.** Re-posts of the same job are collapsed: the same title at the same place within a company, or the same
  Greenhouse job or Workday requisition posted on several of an organisation's boards (a Workday requisition id is
  the end of the posting's path, without the "-1" a later copy adds).

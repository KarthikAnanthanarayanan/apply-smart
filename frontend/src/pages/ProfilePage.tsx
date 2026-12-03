import type { ChangeEvent } from "react";
import type { ResumeProfile } from "../api/resume";
import { AccountCard } from "../features/profile/AccountCard";
import type { Draft } from "../features/profile/draft";
import { EducationCard } from "../features/profile/EducationCard";
import { ExperienceCard } from "../features/profile/ExperienceCard";
import { PreferencesCard } from "../features/profile/PreferencesCard";
import { ProfileHeading } from "../features/profile/ProfileHeading";
import { ProjectsCard } from "../features/profile/ProjectsCard";
import { ResumeCard } from "../features/profile/ResumeCard";
import { ReviewNote } from "../features/profile/ReviewNote";
import { SaveRow } from "../features/profile/SaveRow";

interface Props {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  resume: ResumeProfile | null;
  resumeName: string | null;
  justRead: boolean;
  displayName: string;
  initials: string;
  email: string;
  reviewing: boolean;
  dirty: boolean;
  formError: string;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  discard: () => void;
  save: () => void;
  confirmingDelete: boolean;
  askDelete: () => void;
  cancelDelete: () => void;
  doDelete: () => void;
  deleting: boolean;
  signOut: () => void;
}

export function ProfilePage(props: Props) {
  const { resume } = props;
  return (
    <div
      style={{
        position: "relative",
        zIndex: 2,
        maxWidth: 860,
        margin: "0 auto",
        padding: "0 var(--gutter) 140px",
        display: "flex",
        flexDirection: "column",
        gap: 18,
      }}
    >
      <ProfileHeading displayName={props.displayName} initials={props.initials} />
      {props.reviewing && <ReviewNote />}
      <ResumeCard hasResume={!!resume} fileName={props.resumeName} justRead={props.justRead} onFile={props.onFile} />
      <PreferencesCard draft={props.draft} setDraft={props.setDraft} error={props.formError} />
      {resume && resume.education.length > 0 && <EducationCard education={resume.education} />}
      {resume && <ExperienceCard experience={resume.experience} />}
      {resume && <ProjectsCard projects={resume.projects} />}
      {!props.reviewing && <SaveRow dirty={props.dirty} discard={props.discard} save={props.save} />}
      <AccountCard
        email={props.email}
        confirmingDelete={props.confirmingDelete}
        deleting={props.deleting}
        askDelete={props.askDelete}
        cancelDelete={props.cancelDelete}
        doDelete={props.doDelete}
        signOut={props.signOut}
      />
    </div>
  );
}

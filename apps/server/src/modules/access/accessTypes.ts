export interface MemberAccess {
  peonIds: string[];
  projects: { peonId: string; projectKey: string; projectId?: string | null }[];
  // Peons this member administers: every project and session there, but not
  // the Peon's own settings. Absent on a write means "leave them as they are",
  // so a client that predates the grant cannot clear it by saving.
  administratorPeonIds?: string[];
}

export interface AccessQuery {
  text: string;
  values: string[];
}

export interface ProjectMemberAccess {
  userId: string;
  access: boolean;
  administrator: boolean;
  peonAdministrator: boolean;
}

# Project administration

Workspace owners retain unrestricted access to every Peon and project. A
regular workspace member may create a project on a workspace Peon; the creator
is automatically recorded as that project's administrator and gains the Peon
access required to open it.

A project administrator has access to that project and its sessions, and may
add or remove regular workspace members from that project's member list. The
grant also supplies the Peon access required to open the project. It does not
make the administrator a workspace owner, reveal other projects, or permit
workspace-wide member/Peon administration.

The administrator role is a separate durable grant keyed by Peon and canonical
`projectId`, rather than a workspace role or mutable project key. It is removed
when its workspace member is removed or the project is deleted. Project owners
are not editable: they are always unrestricted.

In the web UI, project administrators see the **Members** tab; workspace owners
also see the project **Settings** tab. The project member list labels a creator
as a project administrator and prevents removing their own administrative
access through the ordinary participant toggle.

## Peon administrators

Between a member and the owner sits the **Peon administrator**: a workspace
member who administers one Peon. The owner grants it per Peon in the member's
access editor (**Peon administrator** under that Peon). It is stored in
`workspace_peon_administrators`, keyed by workspace, user and Peon, and is
removed with the member or when the Peon is removed from the workspace.

On that Peon the grant means every project and session, including projects
created later and sessions outside any project, with project-administrator
authority over all of them: members, quick links, project settings (key,
name, folder), deletion, the folder picker, session sharing and sign-offs
(including those outside any project). Creating a project still records the
creator as its project administrator, so the project stays theirs if the
Peon-wide grant is later withdrawn.

It deliberately stops at infrastructure. These stay owner-only: Peon settings
(the soul / base prompt, models, the sign-off and task switches, file
transfer), the Peon's address, Peon and agent CLI updates, provider logins,
Armory, enrolment and removal, workspace members and invitations, and granting
Peon administration. Configuration events on the workspace socket stay the
owner's too.

The member-access API carries the grant as `administratorPeonIds`. A `PUT`
that omits the field leaves existing grants as they are, so a client that
predates the role cannot clear it by saving. Peon views (`GET` of one Peon and
the workspace Peon list) report `administrator: true` to the caller who holds
the grant; the web uses it to show the project **Settings** tab.

This is not the planned workspace-wide `admin` role (Heroboard epic
"Workspace admins beside a single owner"), which would carry owner-level
authority including infrastructure.

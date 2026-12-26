"""Install the domain erasers the account erasure job runs for each organization."""

from uniffy.domains.agents.erasure import register_agents_erasure
from uniffy.domains.chat.erasure import register_chat_erasure
from uniffy.domains.comments.erasure import register_comments_erasure
from uniffy.domains.files.erasure import register_files_erasure
from uniffy.domains.notes.erasure import register_notes_erasure
from uniffy.domains.projects.erasure import register_projects_erasure
from uniffy.domains.scheduling.calendar.erasure import register_calendar_erasure
from uniffy.domains.scheduling.rooms.erasure import register_rooms_erasure


def register_account_erasers() -> None:
    """Registration order is run order.

    Chat settles who owns a channel before files hands over the attachments that follow it.
    Each eraser removes every comment on content it destroys; comments runs last so that what
    the person wrote under content already gone by an earlier route counts as orphaned.
    """
    register_calendar_erasure()
    register_rooms_erasure()
    register_projects_erasure()
    register_agents_erasure()
    register_notes_erasure()
    register_chat_erasure()
    register_files_erasure()
    register_comments_erasure()

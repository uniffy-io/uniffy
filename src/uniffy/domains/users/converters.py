from uniffy_proto.users.v1.users_pb import (
    AccountDeletionOrganization,
    AccountDeletionOrganizationOutcome,
    GetAccountDeletionPreviewResponse,
    UserProfile,
)

from uniffy.core.converters import datetime_to_timestamp
from uniffy.core.models.login.user import User
from uniffy.domains.users.avatars import get_avatar_url
from uniffy.domains.users.deletion.operations import DeletionPreview
from uniffy.domains.users.deletion.preview import OrganizationOutcome

_OUTCOME_TO_PROTO = {
    OrganizationOutcome.LEFT: AccountDeletionOrganizationOutcome.LEFT,
    OrganizationOutcome.DELETED: AccountDeletionOrganizationOutcome.DELETED,
    OrganizationOutcome.TRANSFER_REQUIRED: AccountDeletionOrganizationOutcome.TRANSFER_REQUIRED,
    OrganizationOutcome.DIRECTORY_MANAGED: AccountDeletionOrganizationOutcome.DIRECTORY_MANAGED,
}


def deletion_preview_to_proto(preview: DeletionPreview) -> GetAccountDeletionPreviewResponse:
    return GetAccountDeletionPreviewResponse(
        organizations=[
            AccountDeletionOrganization(
                organization_id=str(item.organization_id),
                name=item.name,
                slug=item.slug,
                role=item.role.value,
                outcome=_OUTCOME_TO_PROTO[item.outcome],
                other_active_member_count=item.other_active_member_count,
            )
            for item in preview.organizations
        ],
        grace_days=preview.grace_days,
        scheduled_for=datetime_to_timestamp(preview.scheduled_for),
        second_factor_required=preview.second_factor_required,
        password_set=preview.password_set,
        last_system_admin=preview.last_system_admin,
    )


def user_to_profile(user: User) -> UserProfile:
    return UserProfile(
        id=str(user.id),
        email=user.email,
        full_name=user.full_name or "",
        username=user.username,
        avatar_url=get_avatar_url(user.id, user.avatar_key),
        accent_color=user.accent_color or "",
        font_family=user.font_family or "",
        pronouns=user.pronouns or "",
        is_active=user.is_active,
        is_system_admin=user.is_system_admin,
        created_at=datetime_to_timestamp(user.created_at),
        updated_at=datetime_to_timestamp(user.updated_at),
        has_avatar=user.avatar_key is not None,
    )

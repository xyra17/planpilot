"""Only reviewed observations can be used as assistant preferences."""

from sqlalchemy import or_

from src.models import LearnerPattern


def reviewed_pattern_filters():
    return (
        LearnerPattern.status == "active",
        LearnerPattern.confidence >= 0.5,
        LearnerPattern.user_review_status.in_(("confirmed", "corrected")),
    )


def applicable_scope(goal_id: str | None):
    shared = LearnerPattern.goal_id.is_(None) & (LearnerPattern.scope == "user")
    return or_(shared, LearnerPattern.goal_id == goal_id) if goal_id else shared

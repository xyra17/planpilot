"""Add personal work-hour entries.

Revision ID: o8p9q0r1s2
Revises: n7o8p9q0r1
"""

import sqlalchemy as sa

from alembic import op

revision = "o8p9q0r1s2"
down_revision = "n7o8p9q0r1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "work_hour_entries",
        sa.Column(
            "user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("work_date", sa.Date(), primary_key=True),
        sa.Column("start_time", sa.String(5), nullable=False),
        sa.Column("end_time", sa.String(5), nullable=False),
        sa.Column("ends_next_day", sa.Boolean(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("work_hour_entries")

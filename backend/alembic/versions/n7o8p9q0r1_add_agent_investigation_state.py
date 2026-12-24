"""add persisted agent investigation state

Revision ID: n7o8p9q0r1
Revises: m6n7o8p9q0
"""

import sqlalchemy as sa

from alembic import op

revision = "n7o8p9q0r1"
down_revision = "m6n7o8p9q0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "agent_runs",
        sa.Column("investigation_state", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
    )
    op.alter_column("agent_runs", "investigation_state", server_default=None)


def downgrade() -> None:
    op.drop_column("agent_runs", "investigation_state")

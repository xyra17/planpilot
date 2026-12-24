"""User-confirmed chat preferences, scoped to an account or one goal."""

import sqlalchemy as sa

from alembic import op

revision = "p9q0r1s2t3"
down_revision = "o8p9q0r1s2"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "chat_memories",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column(
            "user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("goal_id", sa.String(), sa.ForeignKey("goals.id", ondelete="CASCADE")),
        sa.Column("slot", sa.String(), nullable=False),
        sa.Column("content", sa.String(160), nullable=False),
        sa.Column("revision", sa.String(), nullable=False),
        sa.Column("expires_at", sa.DateTime()),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("user_id", "slot", name="uq_chat_memory_slot"),
    )


def downgrade():
    op.drop_table("chat_memories")

"""Disposable native AgentOS workflow history with optional persisted events.

Run from tests/ using Python 3.12 and agno[os]==3.2.1, SQLAlchemy and
OpenTelemetry SDK. Bind only to loopback on port 7819. See native-compare.mjs.
"""

from pathlib import Path
from tempfile import TemporaryDirectory

from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from agno.os import AgentOS
from agno.workflow import Step, Steps, Workflow
from fastapi.middleware.cors import CORSMiddleware
from native_fixture import LocalReply


_temp = TemporaryDirectory(prefix="native-compare-")


def app():
    db = SqliteDb(id="compare", db_file=str(Path(_temp.name) / "history.db"))
    writer = Agent(
        id="writer", name="Writer", db=db, telemetry=False,
        model=LocalReply(id="local-reply", name="Local reply", provider="Offline"),
    )
    workflows = []
    for workflow_id, store_events in (("review", True), ("plain", False)):
        stages = [
            Step(name="Compose", step_id="compose", agent=writer),
            Steps(name="Review", steps=[Step(name="Edit", step_id="edit", agent=writer)]),
        ]
        workflows.append(Workflow(
            id=workflow_id, name=workflow_id.title(), db=db,
            steps=stages, store_events=store_events, telemetry=False,
        ))
    server = AgentOS(
        db=db, agents=[writer], workflows=workflows,
        auto_provision_dbs=False, tracing=True, telemetry=False,
    ).get_app()
    server.add_middleware(
        CORSMiddleware,
        allow_origins=[f"http://127.0.0.1:{port}" for port in (3215, 3216)],
        allow_methods=["GET", "POST"], allow_headers=["*"],
    )
    return server

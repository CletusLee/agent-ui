"""Loopback-only native AgentOS for tests/native-browser.mjs.

With agno[os]==3.2.1 and sqlalchemy installed, run from tests/ in separate
terminals. Each process owns its temporary data and makes no model API calls.

    python -m uvicorn native_fixture:sqlite --port 7815
    python -m uvicorn native_fixture:minimal --port 7816
    python -m uvicorn native_fixture:bearer --port 7817

Use --fixture to select the matching services in the browser tests.
"""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time
from uuid import uuid4

from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from agno.models.base import Model
from agno.models.response import ModelResponse
from agno.os import AgentOS
from agno.os.settings import AgnoAPISettings
from agno.team import Team
from agno.workflow import Step, Workflow
from fastapi.middleware.cors import CORSMiddleware


class LocalReply(Model):
    """Deterministic model provider. AgentOS owns the stream and persistence."""

    def invoke(self, *args, **kwargs):
        return self._parse_provider_response("Hello from the local model.")

    async def ainvoke(self, *args, **kwargs):
        return self.invoke()

    def invoke_stream(self, *args, **kwargs):
        yield self._parse_provider_response_delta("Hello from ")
        yield self._parse_provider_response_delta("the local model.")

    async def ainvoke_stream(self, *args, **kwargs):
        for chunk in self.invoke_stream():
            yield chunk

    def _parse_provider_response(self, response, **kwargs):
        return ModelResponse(role="assistant", content=response)

    def _parse_provider_response_delta(self, response, **kwargs):
        return self._parse_provider_response(response)


_temp = TemporaryDirectory(prefix="agent-ui-native-")


def make_app(*, storage=True, secured=False, postgres_db=None):
    db = postgres_db
    if storage and db is None:
        db = SqliteDb(db_file=str(Path(_temp.name) / "history.db"))
    knowledge = []
    if postgres_db is not None:
        from agno.knowledge import Knowledge
        knowledge.append(Knowledge(name="Local guide", content_db=db))
    # Give Configuration Diff a known difference without using another provider.
    model_id = "local-reply-pg" if postgres_db is not None else "local-reply"
    model = LocalReply(id=model_id, name="Local reply", provider="Offline")
    writer = Agent(id="writer", name="Writer", db=db, model=model, telemetry=False)
    teams, workflows = [], []
    if storage:
        teams.append(Team(id="editors", name="Editors", members=[writer],
                          db=db, model=model, telemetry=False))
        workflows.append(Workflow(id="draft", name="Draft", db=db,
                                  steps=[Step(name="Compose", agent=writer)],
                                  telemetry=False))
    settings = AgnoAPISettings(os_security_key="native-example-local" if secured else None)
    app = AgentOS(
        db=db, agents=[writer], teams=teams, workflows=workflows,
        auto_provision_dbs=False, telemetry=False, settings=settings,
        knowledge=knowledge, tracing=postgres_db is not None,
    ).get_app()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[f"http://127.0.0.1:{port}" for port in (3214, 3215, 3216)],
        allow_methods=["*"], allow_headers=["*"],
    )
    return app


def sqlite():
    return make_app()


def minimal():
    return make_app(storage=False)


def bearer():
    return make_app(secured=True)


def postgres():
    """Use only with the disposable container described in docs/native-agentos.md."""
    if os.getenv("CAP_DISPOSABLE_POSTGRES") != "1":
        raise RuntimeError("This fixture requires a dedicated, disposable database.")
    from agno.db.postgres import PostgresDb
    from agno.db.schemas.evals import EvalRunRecord, EvalType
    from agno.db.schemas.knowledge import KnowledgeRow
    from agno.db.schemas.memory import UserMemory

    db = PostgresDb(db_url="postgresql+psycopg://postgres@127.0.0.1/cap_fixture")
    db.upsert_user_memory(UserMemory(
        memory="Sample memory for Writer", agent_id="writer", user_id="fixture",
    ))
    db.upsert_knowledge_content(KnowledgeRow(
        id=str(uuid4()), name="Local guide", description="Sample content metadata",
        type="text", linked_to="Local guide", status="completed",
        created_at=int(time()), updated_at=int(time()),
    ))
    db.create_eval_run(EvalRunRecord(
        name="Sample reliability", agent_id="writer", run_id=str(uuid4()),
        eval_type=EvalType.RELIABILITY, eval_data={"passed": True},
    ))
    return make_app(postgres_db=db)

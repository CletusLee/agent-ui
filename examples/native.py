"""Run with uvicorn native:app --port 7777 from this directory."""
import os

from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from agno.models.openai import OpenAIChat
from agno.os import AgentOS
from agno.team import Team
from agno.workflow import Step, Workflow
from fastapi.middleware.cors import CORSMiddleware

db = SqliteDb(db_file="example.db")
model = OpenAIChat(id=os.getenv("MODEL_ID", "gpt-4o-mini"),
                   base_url=os.getenv("OPENAI_BASE_URL"))
writer = Agent(id="writer", name="Writer", db=db, model=model,
               instructions="Write a short answer in one sentence.")
editors = Team(id="editors", name="Editors", members=[writer], db=db, model=model)
draft = Workflow(id="draft", name="Draft", db=db,
                 steps=[Step(name="Compose", agent=writer)])
app = AgentOS(db=db, agents=[writer], teams=[editors], workflows=[draft]).get_app()
app.add_middleware(CORSMiddleware, allow_origins=[
    os.getenv("UI_ORIGIN", "http://localhost:3000")
], allow_methods=["*"], allow_headers=["*"])

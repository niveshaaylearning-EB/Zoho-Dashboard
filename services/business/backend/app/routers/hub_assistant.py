"""Question tools for the hub's AI assistant (built in apps/api): read-only lookups on this section's data.

The hub asks for the catalog (what the data is, the dashboard's definitions, the tools), lets its model
pick lookups, and has this engine run them on the in-memory dataset (app.assistant_data). The same
three lookups and definitions as this section's own admin assistant (app/assistant_tools.py), but open
to every role that has the section, so private columns (PAN, DOB, contacts, identifiers…) are blocked:
they can't be listed, filtered, grouped or sorted on; PAN / Investor ID may only be counted.

  GET  /api/hub-assistant/catalog   {"brief", "tools"}; changes only when a new file is uploaded
  POST /api/hub-assistant/run       {"tool", "input"} -> {"result"}; 404 unknown tool, 400 bad input

Nothing is written: no audit row, no database change (the dataset is read from memory, or loaded with
SELECTs the first time).
"""
import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app import assistant_data as ad
from app import assistant_tools as at
from app.hub_auth import HubUser, current_user

router = APIRouter()
log = logging.getLogger("uvicorn.error")


def _dataset():
    ds = ad.get_dataset()
    return ds if ds is not None and ds.n else None


@router.get("/catalog")
def catalog(_: HubUser = Depends(current_user)):
    ds = _dataset()
    if ds is None:
        return {"brief": "Business analysis: no subscriber data has been uploaded yet, so there is nothing "
                         "to look up in this section.", "tools": []}
    return {"brief": at.hub_brief(ds), "tools": at.hub_tools()}


class RunRequest(BaseModel):
    tool: str = Field(..., min_length=1, max_length=100)
    input: Any = None   # checked in assistant_tools.hub_check, so a wrong shape is a 400 the model can read


@router.post("/run")
def run(body: RunRequest, _: HubUser = Depends(current_user)):
    if body.tool not in at.HUB_TOOL_NAMES:
        raise HTTPException(404, f"Unknown tool {body.tool!r}. Tools: {', '.join(at.HUB_TOOL_NAMES)}")
    ds = _dataset()
    if ds is None:
        raise HTTPException(400, "No subscriber data has been uploaded yet, so there is nothing to look up.")
    try:
        return {"result": at.hub_run(ds, body.tool, {} if body.input is None else body.input)}
    except ad.QueryError as e:
        raise HTTPException(400, str(e))
    except (TypeError, ValueError, KeyError, AttributeError, OverflowError) as e:
        log.info("hub-assistant %s: bad input (%s)", body.tool, type(e).__name__)
        raise HTTPException(400, f"The input for {body.tool} doesn't fit its schema ({type(e).__name__}). "
                                 "Check the field types against the tool's input_schema.")

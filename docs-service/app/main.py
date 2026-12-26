"""HTTP front of the document service. It keeps nothing: a workbook comes in, fields go out."""

import json
from typing import Annotated

from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from .extract import Unreadable, extract

app = FastAPI(title="Document service", docs_url=None, redoc_url=None)
MAX_BYTES = 30 * 1024 * 1024


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/extract")
def extract_workbook(file: Annotated[UploadFile, File()], currency: Annotated[str, Form(pattern="^[A-Z]{3}$")], items: Annotated[str, Form()]) -> dict:
    # A plain "def" runs in a worker thread, so a slow workbook does not hold up the health check.
    data = file.file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "The file is larger than 30 MB.")
    try:
        return extract(data, currency, [str(i) for i in json.loads(items)])
    except json.JSONDecodeError as error:
        raise HTTPException(400, "items must be a JSON list") from error
    except Unreadable as error:
        raise HTTPException(422, str(error)) from error

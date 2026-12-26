# Supplier portal

A buyer sends a request for quotation (RFQ) to approved suppliers. Suppliers upload cost breakdown workbooks, a service reads them and flags what it is unsure of, and the buyer corrects, compares and awards. Both sides discuss the part on a 3D model.

| | |
|---|---|
| `web/` | React, TypeScript, React Three Fiber, served by nginx |
| `api/` | Express, TypeScript, MongoDB: rules, access, audit log, deadlines |
| `docs-service/` | Python, FastAPI: reads the workbooks |
| `tools/` | Prepares the 3D model for the web |
| `scripts/` | End-to-end checks against a running portal |
| `docs/` | Architecture diagram as a picture and as `architecture.drawio`, editable in diagrams.net. `architecture.py` writes both |

## Run it

```sh
docker compose up --build
```

Open <http://localhost:8080>. Another port: `PORT=9000 docker compose up --build`. Start again with empty data: `docker compose down -v`.

**Without Docker** (Node 22 or newer, Python 3.13), in three terminals. The first start downloads a MongoDB binary, and data is lost when the API stops.

```sh
cd docs-service && pip install -r requirements.txt && python -m uvicorn app.main:app --port 8000
cd api && npm ci && npm run dev:no-docker
cd web && npm ci && npm run dev        # http://localhost:5173
```

### Demo accounts

The sign-in page has a button for each. All use the password `demo1234`.

| Account | Who | State |
|---|---|---|
| `buyer@portal.test` | Bea, buyer | |
| `manager@portal.test` | Max, manager: approves, blocks, reads the audit log | |
| `approved@portal.test` | Nordform Components, Sweden | Approved |
| `active@portal.test` | Sahyadri Auto Systems, India | Active |
| `candidate@portal.test` | Hanseong Panels, South Korea | Candidate, cannot be invited |
| `blocked@portal.test` | Delta Pressworks, Italy | Blocked, cannot be invited |

### Things to try

1. Send an RFQ (below), then upload `docs-service/samples/sample-3-missing-inconsistent.xlsx` as Nordform. Watch the status change without reloading.
2. As the buyer, settle the highlighted figures. The workbook's own value stays visible beside each correction. A corrected part of the price makes the total be checked again.
3. Click the 3D model to pin a comment, then open the exploded view. The pin moves with its part.
4. As Nordform, copy the link of your uploaded workbook. Sign in as Sahyadri and open it. The answer is the same as for a file that does not exist.
5. Move the portal's clock with the buttons at the top. A reminder appears 24 hours before the deadline, only for suppliers that have not quoted. After the deadline an upload is refused.
6. `docker compose stop docs`, upload a quote, `docker compose start docs`. The upload is accepted and read later.

### From the RFQ list to a sent RFQ: 4 clicks

| | Who | Click |
|---|---|---|
| 1 | Buyer | **New RFQ**. Part, quantity, currency and all suppliers who may be invited are filled in |
| 2 | Buyer | **Send for approval** |
| 3 | Manager | **Approve bid list**, in the list |
| 4 | Buyer | **Send to suppliers**, in the list |

Counted by a script that clicks the real buttons. Signing in is not counted.

## The 3D view, measured

On a laptop with integrated graphics: Intel Core i3-10110U, Intel UHD Graphics, 8 GB RAM, Windows 11, Chrome, 1280 × 900 window. The connection was limited to 10 Mbit/s with 40 ms added delay, and the browser cache was off.

| | Original model | Served model |
|---|---|---|
| File | 11.8 MB | 2.2 MB |
| Sent over the network (gzip) | 9.2 MB | 1.7 MB |
| Triangles | 213,347 | 100,085 |
| Page opened to part visible, first visit | 13.8 s | 4.4 s |
| The same, later visits | 8.9 s and 14.9 s | 2.0 s |
| Frame rate while turning (screen limit 60) | 53 to 60 fps | 59 to 60 fps |
| Frame rate with the limit off | 63 fps, 95% of frames within 30 ms | 151 to 155 fps, 95% within 10 ms |

- The first visit is slower because the graphics driver compiles the materials once.
- The frame rate stayed at 60 fps while twelve comments arrived during the measurement.
- **Measure frame rate** under the model repeats the test on your own machine. It turns the model once in five seconds.

![The original model, one simplified by shape only with damaged edges, and the served one](docs/model-before-after.jpg)

The first version (middle) was simplified by shape only. The numbers were good, but the panel gaps had streaks and jagged edges, which is exactly what a reviewer looks at. The served version (right) also weighs the shading. It is cleaner and smaller. Glass is plain see-through material, because real refraction makes the graphics card draw the scene twice. Rebuild it with `cd tools && npm ci && npm run optimize`.

How it stays smooth: the canvas sits outside the parts of the page that change, reads only a small store of its own, and draws a frame only when something moves. The 3D code is a separate download, so other pages do not wait for it.

## How it works

- **Isolation.** A supplier's company comes from its session, never from the request. Every supplier route passes one check for an invitation, and every query also filters by company. "Not yours" and "does not exist" give the same answer.
- **State machines.** Supplier and RFQ moves are tables in `api/src/domain/`. Each update also names the state it expects, so two people cannot move the same RFQ twice.
- **Deadlines.** The time decides if an upload is accepted. A job that runs every two seconds sends reminders, closes RFQs and escalates approvals older than 48 hours, but a late job never lets a late quote in.
- **Reading workbooks.** The upload and its job are saved together, so a quote counts from the moment it arrives, even if the reader is down. The reader recognises renamed and reordered columns, checks totals, and never guesses silently: every doubt has a reason and, where the figures imply one, a suggestion.
- **Audit log.** Each entry is written in the same transaction as the change and holds the hash of the entry before it. The manager's page checks the chain. This shows tampering; it cannot stop a database administrator from rewriting the whole chain, which needs a copy of the latest hash kept elsewhere.
- **Live updates.** The WebSocket only says what to read again. The data always comes through the normal, checked API.

Beyond the basics I chose: an optimised model with measurements, live updates, a split award and approval escalation.

## Tests

```sh
cd api && npm ci && npm test
cd docs-service && pip install -r requirements-dev.txt && python -m pytest
node scripts/end-to-end.mjs http://localhost:8080      # on a freshly started portal
node scripts/docs-outage.mjs http://localhost:8080     # Docker only
```

- **Not yet run: the Docker setup.** My laptop has no Docker, so the tests, both scripts' steps and the measurements above ran with the setup without Docker. `.github/workflows/ci.yml` builds the containers and runs both scripts against them.

- `api/test/isolation.test.ts` lists every supplier route that takes an id and fails if a new one is not covered.
- To test the tests, eight protections were removed one at a time (the invitation check, the file filter, the staff-only gate, the session signature and others). Seven were caught. The session signature was not, because the test used a user that did not exist. That test is fixed, and all eight are caught now.

## Use of AI

I used **Claude Code** (Anthropic's coding agent, model Claude Opus 5.6). It wrote most of the code, the tests and the documents from the assignment, and it ran the checks and measurements above on my laptop. Commits carry a `Co-Authored-By` line. I answer for the result and for explaining or changing any part of it.

The portal itself uses no AI model: reading workbooks is done with rules, which can be tested and explained cell by cell.

## Assumptions and limits

- All suppliers quote in the RFQ's currency. A workbook in another currency is flagged, and the buyer confirms what the figures are in. Nothing is converted.
- An award is made for the whole RFQ, by share of the yearly quantity, not per item.
- If a newer file cannot be read, the supplier's last readable version still counts.
- Reminders appear in the portal. Email is not connected.
- One API instance. Live signals travel in memory, so a second instance would need MongoDB change streams or a message broker.
- Not built: registration forms, single sign-on, virus scanning, scanned PDFs, other languages, connections to other systems.
- The demo session secret must be replaced with `JWT_SECRET`, and the portal put behind HTTPS with the session cookie marked `Secure`, before any real use.

## Credits

3D model: "Car Concept" from the [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), changed as described above.
